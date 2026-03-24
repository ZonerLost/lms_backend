const mongoose = require('mongoose');

const subscriptionSchema = new mongoose.Schema({
  pharmacy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Pharmacy',
    required: true,
    index: true,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  plan: {
    type: String,
    enum: ['basic', 'standard', 'premium'],
    required: true,
  },
  planId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Plan',
    required: true,
  },
  amount: {
    type: Number,
    required: true,
  },
  currency: {
    type: String,
    default: 'USD',
  },
  startDate: {
    type: Date,
    required: true,
  },
  endDate: {
    type: Date,
    required: true,
  },
  nextBillingDate: {
    type: Date,
    default: null,
  },
  status: {
    type: String,
    enum: ['active', 'expired', 'canceled', 'pending'],
    default: 'pending',
    index: true,
  },
  paymentMethod: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'PaymentMethod',
    required: true,
  },
  gateway: {
    type: String,
    enum: ['stripe', 'paypal'],
    required: true,
  },
  // Gateway-specific subscription IDs
  stripeSubscriptionId: {
    type: String,
    default: null,
    index: true,
  },
  paypalSubscriptionId: {
    type: String,
    default: null,
  },
  // Plan details
  billingCycle: {
    type: String,
    enum: ['monthly', 'yearly'],
    default: 'monthly',
  },
  autoRenew: {
    type: Boolean,
    default: true,
  },
}, {
  timestamps: true,
  collection: 'usersubscriptions', // Collection name: user subscription
});

// Index for faster queries
subscriptionSchema.index({ pharmacy: 1, status: 1 });
subscriptionSchema.index({ user: 1, status: 1 });
subscriptionSchema.index({ status: 1, nextBillingDate: 1 });

module.exports = mongoose.model('Subscription', subscriptionSchema);

