
const express = require('express');
const Razorpay = require('razorpay');
const Order = require('../models/Order');
const emailQueue = require('../queues/emailQueue');

const router = express.Router();

// express.raw() is required here (not express.json()) so req.body arrives
// as the exact original byte buffer -- signature verification hashes the
// raw bytes Razorpay sent, and a re-serialized JSON object won't match.
router.post(
  '/',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    try {
      const razorpaySignature = req.headers['x-razorpay-signature'];
      const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
      const rawBodyString = req.body.toString();

      const isValid = Razorpay.validateWebhookSignature(
        rawBodyString,
        razorpaySignature,
        webhookSecret
      );

      if (!isValid) {
        console.error('Invalid Razorpay signature -- rejecting request');
        return res.status(400).send('Invalid signature');
      }

      console.log('Razorpay Webhook Verified!');

            const eventBody = JSON.parse(rawBodyString);

      // Razorpay also sends payment.failed, payment.authorized, etc. Only
      // payment.captured means money was taken. Returning 200 for the rest
      // acknowledges them so Razorpay stops retrying events we don't act on.
      if (eventBody.event !== 'payment.captured') {
        console.log('Ignoring event type:', eventBody.event);
        return res.status(200).send('Event ignored');
      }

      // payment.entity.id is used as the idempotency key -- it's stable
      // across retries, so a resent webhook always carries the same id.
            const payment = eventBody?.payload?.payment?.entity;
            const razorpayPaymentId = payment?.id;

      if (!razorpayPaymentId) {
        console.error('No razorpay_payment_id found in payload -- rejecting');
        return res.status(400).send('Missing payment identifier');
      }

            // No findOne() check first: check-then-insert lets two simultaneous
      // duplicates both pass the check, and the loser then hits the unique
      // index and gets a 400. Making the insert itself the check is atomic;
      // error 11000 means "already recorded".
      try {
        await Order.create({
          orderId: razorpayPaymentId,
          paymentReferenceId: razorpayPaymentId,
          paymentStatus: 'paid',
          amount: payment.amount, // paise, as Razorpay sends it
        });
        console.log('New payment recorded:', razorpayPaymentId);
      } catch (err) {
        if (err.code !== 11000) throw err;
        // Deliberately not returning: if an earlier attempt saved the order
        // but crashed before queueing the email, falling through re-adds the
        // job. The jobId below makes that safe when the job already exists.
        console.log('Duplicate event -- order already recorded:', razorpayPaymentId);
      }

      // jobId makes add() idempotent: BullMQ ignores a second add with the
      // same id while the first job is still stored.
      await emailQueue.add(
        'sendEmail',
        { orderId: razorpayPaymentId },
        { jobId: razorpayPaymentId }
      );

      console.log('Email job queued for order:', razorpayPaymentId);

      return res.status(200).send('Webhook processed');
    } catch (error) {
      console.error('Webhook processing error:', error.message);
      return res.status(500).send('Webhook processing failed');
    }
  }
);

module.exports = router;