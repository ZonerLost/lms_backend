const mongoose = require('mongoose');

const financialAlertSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ['subscription_created', 'subscription_renewed', 'subscription_expired'],
    required: true
  },
  pharmacy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  pharmacySubscription: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'PharmacySubscription',
    required: true
  },
  pharmacyName: {
    type: String,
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
  message: {
    type: String,
    required: true
  },
  status: {
    type: String,
    enum: ['unread', 'read'],
    default: 'unread'
  }
}, {
  timestamps: true
});

// Indexes for faster queries
financialAlertSchema.index({ type: 1, createdAt: -1 });
financialAlertSchema.index({ status: 1, createdAt: -1 });
financialAlertSchema.index({ pharmacy: 1 });

module.exports = mongoose.model('FinancialAlert', financialAlertSchema);

