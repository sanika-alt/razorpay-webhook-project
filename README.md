# Razorpay Webhook Processing Pipeline

A backend service that receives, verifies, and processes payment webhooks from Razorpay — built to demonstrate real production concerns around payment infrastructure: signature verification, idempotency, and decoupled async processing.

## What this does

When a payment succeeds on Razorpay, their servers send a webhook (an HTTP POST) to notify backend. This project:

1. **Verifies** the webhook is genuinely from Razorpay (HMAC-SHA256 signature check)
2. **Filters events** — only `payment.captured` is acted on; other event types (like `payment.failed`) are acknowledged with `200` and ignored, so a failed payment is never recorded as paid
3. **Deduplicates** — Razorpay retries webhooks on timeout, so the same event can arrive more than once, even at the same instant; this system detects and skips duplicates instead of double-processing a payment
4. **Persists** the payment record to MongoDB (including the amount, in paise)
5. **Queues** a confirmation email job via Redis/BullMQ — decoupled from the webhook response, so a slow or failing email provider can never delay or break payment confirmation. The job ID is the payment ID, and failed jobs retry up to 7 attempts with exponential backoff
6. A separate **worker process** consumes that queue independently

## Architecture

```
Razorpay → POST /webhook → Signature Verification → Event Type Check (payment.captured only)
                                                            ↓
                                  MongoDB (Order saved; unique index = atomic duplicate check)
                                                            ↓
                           BullMQ Queue (Redis; jobId = payment id; 7 attempts with backoff)
                                                            ↓
                                                     Respond 200 OK
                                                            ↓
                                              Worker Process consumes the queue
                                                            ↓
                                                  Send Confirmation Email
```

The webhook handler's only job is to confirm and record that a payment happened, as fast as possible. Everything downstream of that (sending an email, in this case) is pushed to a separate queue and handled by an independent worker — so a slow third-party service (like an email provider) can never risk delaying the payment confirmation response Razorpay is waiting on.

## Tech stack

- **Node.js / Express** — HTTP server and routing
- **MongoDB / Mongoose** — persistent order storage, with a unique index on the payment reference for idempotency
- **Redis / BullMQ** — job queue for decoupled async processing, with retries and exponential backoff
- **Razorpay SDK** — webhook signature verification

## Key engineering decisions

**Why HMAC signature verification?**
Anyone can POST to a public webhook URL. Verifying the signature (computed by Razorpay using a shared secret) confirms both that the request genuinely came from Razorpay and that the payload wasn't tampered with in transit.

**Why `express.raw()` instead of `express.json()` on the webhook route?**
Signature verification hashes the *exact bytes* Razorpay sent. If Express parses the body into a JSON object first, re-serializing it for verification can produce different bytes than the original — even a single whitespace difference breaks the signature match. The raw body must be preserved until after verification.

**Why idempotency, and why at the database level too?**
Razorpay retries webhooks if it doesn't receive a fast 200 response. Without deduplication, a retried "payment succeeded" event could be processed twice — for example, sending a duplicate confirmation email, or worse, double-crediting an account in a system with that kind of logic. The first version checked with `findOne` and then called `create`, which is a check-then-act race: two simultaneous duplicates both pass the check, and the loser hits the unique index and returns `400`, so Razorpay keeps retrying an event that was already handled. Firing 20 identical events at once reproduced it (19 returned `400`). Now the insert itself is the check: the `unique` indexes in MongoDB make it atomic, a duplicate-key error (code 11000) is treated as "already recorded", and the same test returns `200` for all 20 requests with exactly one email job.

**Why does a duplicate still reach the queue step?**
If the server crashes after saving the order but before queueing the email, returning early on Razorpay's retry would leave that email unqueued forever. Instead, a duplicate falls through to `emailQueue.add`, and the `jobId` (the payment ID) makes the add a no-op when the job already exists. The next delivery repairs the gap.

**Why a queue instead of sending the email directly in the webhook handler?**
Three reasons: (1) Razorpay expects a response within a few seconds — a slow email API call inside the handler risks a timeout and an unnecessary retry; (2) if the email provider is down, it shouldn't block or fail the payment confirmation logic; (3) a queue gives independent retry behavior for the email job (up to 7 attempts with exponential backoff), separate from Razorpay's own retry logic for the webhook itself. Completed jobs are kept for 24 hours, which bounds Redis memory and keeps the `jobId` dedup window open; failed jobs are kept so they can be inspected.

**Why ignore events other than `payment.captured`?**
Razorpay also sends events like `payment.failed` and `payment.authorized`. Only `payment.captured` means money was taken. Before this check, a `payment.failed` event was saved as a paid order. Other event types now get a `200` so Razorpay stops retrying them, and nothing is recorded.

**Why fail fast and return `500` when Redis is down?**
The web server's queue connection sets `enableOfflineQueue: false`, so `add()` fails immediately instead of hanging until Razorpay times out. The route returns `500` for its own failures, which tells Razorpay to resend, while the worker uses a separate connection that keeps waiting for Redis to come back.

## Project structure

```
src/
├── models/
│   └── Order.js          # Mongoose schema, unique indexes for idempotency
├── queues/
│   └── emailQueue.js      # BullMQ queue definition: retries, backoff, job retention
├── routes/
│   └── webhook.js         # Signature verification + event filter + DB write + queue add
├── workers/
│   └── emailWorker.js     # Consumes the queue, independent process
└── server.js               # Express app entry point

test-webhook.js             # Sends a signed mock webhook for local testing
test-bad-signature.js       # Sends a webhook with a forged signature
test-failed-event.js        # Sends a payment.failed webhook (should be ignored)
test-concurrent.js          # Sends the same event 20 times at once
```

## Running locally

**Prerequisites:** Node.js, MongoDB running locally, Redis running (Docker recommended), a Razorpay test-mode account.

```bash
npm install
```

Create a `.env` file (see `.env.example` for the required variables — MongoDB URI, Redis URL, Razorpay test API keys, and a webhook secret).

Run the server and worker in separate terminals:
```bash
npm run dev      # Express server
npm run worker   # BullMQ worker
```

**Testing without a live Razorpay webhook:** `test-webhook.js` sends a properly signed mock payload directly to the local server, exercising the full pipeline (verification → idempotency → DB write → queue) without depending on Razorpay's checkout UI:
```bash
node test-webhook.js
```
Running it twice in a row with the same fixed payment ID demonstrates the idempotency check — the second run is detected and skipped.

**Additional tests** (run from the project root while the server and worker are running):

| Scenario | Command | Expected result |
|---|---|---|
| Forged signature | `node test-bad-signature.js` | `400`, nothing saved or queued |
| Non-captured event | `node test-failed-event.js` | `200` "Event ignored", nothing saved |
| 20 concurrent duplicates | `node test-concurrent.js` | `{ '200': 20 }`, one email job |

With the original `findOne`-then-`create` code, `test-concurrent.js` printed `{ '200': 1, '400': 19 }`. After switching to insert-first handling with `jobId`, it prints `{ '200': 20 }`.

**Retries (verified manually):** temporarily add `if (job.attemptsMade < 3) throw new Error('Injected failure (test only)');` at the start of the worker's processor and send a new event. The attempts appear about 1 s, 2 s, and 4 s apart, and the fourth attempt succeeds. Remove the line afterwards.

**Redis outage (verified manually):** run `docker stop redis` and send a new event: the response is `500`, the order is saved, and no email job is queued. Then run `docker start redis`, wait about 10 seconds, and send the same event again: the response is `200`, the missing job is queued, and the worker processes it.

## Notes

This project uses Razorpay rather than Stripe, since Stripe's India onboarding has been invite-only for individual developers since mid-2024. The core webhook architecture (signature verification, idempotency, decoupled queue) is provider-agnostic and applies the same way regardless of payment gateway.
