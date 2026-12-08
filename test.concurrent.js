// Fires the same signed event 20 times at once, to test duplicates that
// arrive simultaneously (Razorpay retries can overlap like this).
require('dotenv').config();
const crypto = require('crypto');

const PAYMENT_ID = `pay_concurrent_${Date.now()}`;
const N = 20;

const body = JSON.stringify({
  entity: 'event',
  account_id: 'acc_test123',
  event: 'payment.captured',
  contains: ['payment'],
  payload: {
    payment: {
      entity: { id: PAYMENT_ID, amount: 1000, currency: 'INR', status: 'captured' },
    },
  },
  created_at: Math.floor(Date.now() / 1000),
});

const signature = crypto
  .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
  .update(body)
  .digest('hex');

async function main() {
  const statuses = await Promise.all(
    Array.from({ length: N }, () =>
      fetch(`http://localhost:${process.env.PORT || 3000}/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': signature },
        body,
      }).then((r) => r.status)
    )
  );
  const counts = {};
  statuses.forEach((s) => (counts[s] = (counts[s] || 0) + 1));
  console.log('Payment id:', PAYMENT_ID);
  console.log('Status codes:', counts);
}
main();