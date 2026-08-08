# Razorpay Webhook Processor

A backend service that receives, verifies, and processes payment webhooks from Razorpay — built to demonstrate real production concerns around payment infrastructure: signature verification, idempotency, and decoupled async processing.

## What this does

When a payment succeeds on Razorpay, their servers send a webhook (an HTTP POST) to notify your backend. This project:

1. **Verifies** the webhook is genuinely from Razorpay (HMAC-SHA256 signature check)
2. **Deduplicates** — Razorpay retries webhooks on timeout, so the same event can arrive more than once; this system detects and skips duplicates instead of double-processing a payment
3. **Persists** the payment record to MongoDB
4. **Queues** a confirmation email job via Redis/BullMQ — decoupled from the webhook response, so a slow or failing email provider can never delay or break payment confirmation
5. A separate **worker process** consumes that queue independently

## Architecture

```
Razorpay → POST /webhook → Signature Verification → Idempotency Check
                                                            ↓
                                                     MongoDB (Order saved)
                                                            ↓
                                                  Respond 200 OK (fast)
                                                            ↓
                                              BullMQ Queue (Redis) → Worker Process
                                                                          ↓
                                                                  Send Confirmation Email
```

The webhook handler's only job is to confirm and record that a payment happened, as fast as possible. Everything downstream of that (sending an email, in this case) is pushed to a separate queue and handled by an independent worker — so a slow third-party service (like an email provider) can never risk delaying the payment confirmation response Razorpay is waiting on.

## Tech stack

- **Node.js / Express** — HTTP server and routing
- **MongoDB / Mongoose** — persistent order storage, with a unique index on the payment reference for idempotency
- **Redis / BullMQ** — job queue for decoupled async processing
- **Razorpay SDK** — webhook signature verification

## Key engineering decisions

**Why HMAC signature verification?**
Anyone can POST to a public webhook URL. Verifying the signature (computed by Razorpay using a shared secret) confirms both that the request genuinely came from Razorpay and that the payload wasn't tampered with in transit.

**Why `express.raw()` instead of `express.json()` on the webhook route?**
Signature verification hashes the *exact bytes* Razorpay sent. If Express parses the body into a JSON object first, re-serializing it for verification can produce different bytes than the original — even a single whitespace difference breaks the signature match. The raw body must be preserved until after verification.

**Why idempotency, and why at the database level too?**
Razorpay retries webhooks if it doesn't receive a fast 200 response. Without deduplication, a retried "payment succeeded" event could be processed twice — for example, sending a duplicate confirmation email, or worse, double-crediting an account in a system with that kind of logic. The idempotency check happens in application code (`findOne` before processing) and is backed by a `unique` index in MongoDB as a hard safety net against race conditions.

**Why a queue instead of sending the email directly in the webhook handler?**
Three reasons: (1) Razorpay expects a response within a few seconds — a slow email API call inside the handler risks a timeout and an unnecessary retry; (2) if the email provider is down, it shouldn't block or fail the payment confirmation logic; (3) a queue gives independent retry behavior for the email job, separate from Razorpay's own retry logic for the webhook itself.

## Project structure

```
src/
├── models/
│   └── Order.js          # Mongoose schema, idempotency key indexed
├── queues/
│   └── emailQueue.js      # BullMQ queue definition
├── routes/
│   └── webhook.js         # Signature verification + idempotency + DB write
├── workers/
│   └── emailWorker.js     # Consumes the queue, independent process
└── server.js               # Express app entry point

test-webhook.js             # Sends a signed mock webhook for local testing
```

## Running locally

**Prerequisites:** Node.js, MongoDB running locally, Redis running (Docker recommended), a Razorpay test-mode account.

```bash
npm install
```

Create a `.env` file (see `.env.example` for the required variables — MongoDB URI, Redis URL, Razorpay test API keys, and a webhook secret you choose yourself).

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

## Notes

This project uses Razorpay rather than Stripe, since Stripe's India onboarding has been invite-only for individual developers since mid-2024. The core webhook architecture (signature verification, idempotency, decoupled queue) is provider-agnostic and applies the same way regardless of payment gateway.