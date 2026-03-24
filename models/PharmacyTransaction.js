const mongoose = require('mongoose');

const pharmacyTransactionSchema = new mongoose.Schema({
  pharmacy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  subscription: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'PharmacySubscription',
    required: true
  },
  transactionId: {
    type: String,
    required: true,
    unique: true
  },
  stripePaymentIntentId: {
    type: String,
    required: false
  },
  stripeInvoiceId: {
    type: String
  },
  stripeChargeId: {
    type: String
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
    enum: ['pending', 'succeeded', 'failed', 'refunded', 'canceled'],
    default: 'pending'
  },
  paymentMethod: {
    type: String,
    enum: ['card', 'bank_transfer', 'wallet'],
    default: 'card'
  },
  cardBrand: {
    type: String
  },
  cardLast4: {
    type: String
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
  billingPeriodStart: {
    type: Date
  },
  billingPeriodEnd: {
    type: Date
  },
  description: {
    type: String
  },
  receiptUrl: {
    type: String
  },
  invoiceUrl: {
    type: String
  },
  failureReason: {
    type: String
  },
  refundedAmount: {
    type: Number,
    default: 0
  },
  refundedAt: {
    type: Date
  },
  metadata: {
    type: Map,
    of: String
  }
}, {
  timestamps: true
});

// Indexes for faster queries
pharmacyTransactionSchema.index({ pharmacy: 1, createdAt: -1 });
pharmacyTransactionSchema.index({ subscription: 1 });
pharmacyTransactionSchema.index({ transactionId: 1 });
pharmacyTransactionSchema.index({ stripePaymentIntentId: 1 });
pharmacyTransactionSchema.index({ status: 1 });

module.exports = mongoose.model('PharmacyTransaction', pharmacyTransactionSchema);
