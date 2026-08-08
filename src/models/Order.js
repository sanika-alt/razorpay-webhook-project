const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema(
  {
    orderId: {
      type: String,
      required: true,
      unique: true,
    },

    // Razorpay's payment.entity.id. Used as the idempotency key --
    // stable across webhook retries, so `unique: true` here acts as a
    // DB-level safety net on top of the findOne() check in webhook.js.
    paymentReferenceId: {
      type: String,
      required: true,
      unique: true,
    },

    paymentStatus: {
      type: String,
      enum: ['pending', 'paid'],
      default: 'pending',
      required: true,
    },

    // Stored in paise, not rupees, to avoid floating-point rounding issues.
    amount: {
      type: Number,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Order', orderSchema);