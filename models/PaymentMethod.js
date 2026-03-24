const mongoose = require('mongoose');

const paymentMethodSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  pharmacy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Pharmacy',
    default: null,
  },
  type: {
    type: String,
    enum: ['card', 'paypal', 'stripe'],
    required: true,
  },
  gateway: {
    type: String,
    enum: ['stripe', 'paypal', null],
    default: null, // null means card is stored locally, not connected to any gateway
  },
  // For Stripe
  stripePaymentMethodId: {
    type: String,
    default: null,
    index: true,
  },
  stripeCustomerId: {
    type: String,
    default: null,
    index: true,
  },
  // For PayPal (for future use)
  paypalAccountId: {
    type: String,
    default: null,
  },
  // Card details (masked/stored for display)
  last4: {
    type: String,
    default: null,
  },
  brand: {
    type: String,
    default: null, // visa, mastercard, amex, etc.
  },
  expiryMonth: {
    type: Number,
    default: null,
  },
  expiryYear: {
    type: Number,
    default: null,
  },
  cardholderName: {
    type: String,
    default: null,
  },
  isDefault: {
    type: Boolean,
    default: false,
  },
  status: {
    type: String,
    enum: ['active', 'inactive', 'expired'],
    default: 'active',
  },
}, {
  timestamps: true,
});

// Index for faster queries
paymentMethodSchema.index({ user: 1 });
paymentMethodSchema.index({ pharmacy: 1 });
paymentMethodSchema.index({ user: 1, isDefault: 1 });

module.exports = mongoose.model('PaymentMethod', paymentMethodSchema);

