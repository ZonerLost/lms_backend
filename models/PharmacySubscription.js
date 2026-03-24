const mongoose = require('mongoose');

const pharmacySubscriptionSchema = new mongoose.Schema({
  pharmacy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  planType: {
    type: String,
    enum: ['basic', 'standard', 'premium'],
    required: true
  },
  planName: {
    type: String,
    required: true
  },
  amount: {
    type: Number,
    required: true
  },
  currency: {
    type: String,
    default: 'usd'
  },
  status: {
    type: String,
    enum: ['active', 'inactive', 'expired', 'canceled', 'past_due'],
    default: 'active'
  },
  stripeSubscriptionId: {
    type: String,
    required: true,
    unique: true
  },
  stripeCustomerId: {
    type: String,
    required: true
  },
  stripePriceId: {
    type: String,
    required: true
  },
  stripeProductId: {
    type: String,
    required: true
  },
  stripeScheduleId: {
    type: String
  },
  currentPeriodStart: {
    type: Date,
    required: true
  },
  currentPeriodEnd: {
    type: Date,
    required: true
  },
  scheduledBillingDate: {
    type: Date
  },
  cancelAtPeriodEnd: {
    type: Boolean,
    default: false
  },
  canceledAt: {
    type: Date
  },
  billingCycle: {
    type: String,
    enum: ['monthly', 'yearly'],
    default: 'monthly'
  },
  autoRenew: {
    type: Boolean,
    default: true
  },
  metadata: {
    type: Map,
    of: String
  }
}, {
  timestamps: true
});

// Index for faster queries
pharmacySubscriptionSchema.index({ pharmacy: 1, status: 1 });
pharmacySubscriptionSchema.index({ stripeSubscriptionId: 1 });
pharmacySubscriptionSchema.index({ currentPeriodEnd: 1 });

// Method to check if subscription is expired
pharmacySubscriptionSchema.methods.isExpired = function() {
  return this.currentPeriodEnd < new Date();
};

// Method to check if subscription is active
pharmacySubscriptionSchema.methods.isActive = function() {
  return this.status === 'active' && !this.isExpired();
};

module.exports = mongoose.model('PharmacySubscription', pharmacySubscriptionSchema);
