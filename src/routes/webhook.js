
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

      // payment.entity.id is used as the idempotency key -- it's stable
      // across retries, so a resent webhook always carries the same id.
      const razorpayPaymentId = eventBody?.payload?.payment?.entity?.id;

      if (!razorpayPaymentId) {
        console.error('No razorpay_payment_id found in payload -- rejecting');
        return res.status(400).send('Missing payment identifier');
      }

      const existingOrder = await Order.findOne({
        paymentReferenceId: razorpayPaymentId,
      });

      if (existingOrder) {
        // Return 200, not an error -- Razorpay did deliver successfully,
        // we're just intentionally skipping reprocessing on our end.
        console.log('Duplicate event detected -- already processed, skipping');
        return res.status(200).send('Already processed');
      }

      await Order.create({
        orderId: razorpayPaymentId,
        paymentReferenceId: razorpayPaymentId,
        paymentStatus: 'paid',
      });

      console.log('New payment recorded:', razorpayPaymentId);

      // Queued only after the DB write succeeds, so a confirmation email
      // is never sent for a payment that failed to persist. add() returns
      // as soon as the job is written to Redis -- it does not wait for
      // the email to actually send, which is what keeps this response fast.
      await emailQueue.add('sendEmail', {
        orderId: razorpayPaymentId,
      });

      console.log('Email job queued for order:', razorpayPaymentId);

      return res.status(200).send('Webhook processed');
    } catch (error) {
      console.error('Webhook processing error:', error.message);
      return res.status(400).send('Webhook processing failed');
    }
  }
);

module.exports = router;