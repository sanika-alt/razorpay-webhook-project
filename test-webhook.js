// Manually sends a signed mock Razorpay webhook to the local server --
// useful for testing the full pipeline without depending on Razorpay's
// checkout UI. Run with `node test-webhook.js` while the server and
// worker are both running.
//
// The payment id is fixed on purpose: running this script twice in a
// row sends the same id both times, which exercises the idempotency
// check in webhook.js. Change FIXED_PAYMENT_ID to test a "new" event.

require('dotenv').config();
const crypto = require('crypto');
const http = require('http');

const FIXED_PAYMENT_ID = 'pay_test_idempotency_check_001';

const payload = {
  entity: 'event',
  account_id: 'acc_test123',
  event: 'payment.captured',
  contains: ['payment'],
  payload: {
    payment: {
      entity: {
        id: FIXED_PAYMENT_ID,
        amount: 1000, // paise -- Rs. 10
        currency: 'INR',
        status: 'captured',
      },
    },
  },
  created_at: Math.floor(Date.now() / 1000),
};

const body = JSON.stringify(payload);

// Mirrors exactly how Razorpay signs a real webhook, so the server has
// no way to distinguish this from a genuine request.
const signature = crypto
  .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
  .update(body)
  .digest('hex');

const options = {
  hostname: 'localhost',
  port: process.env.PORT || 3000,
  path: '/webhook',
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'x-razorpay-signature': signature,
  },
};

const req = http.request(options, (res) => {
  console.log(`Response status: ${res.statusCode}`);
  res.on('data', (chunk) => console.log(`Response body: ${chunk}`));
});

req.on('error', (error) => console.error('Request failed:', error.message));

req.write(body);
req.end();

console.log('Mock webhook sent to http://localhost:3000/webhook');