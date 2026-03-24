const mongoose = require('mongoose');

const cardSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  stripePaymentMethodId: {
    type: String,
    required: true,
    unique: true
  },
  stripeCustomerId: {
    type: String,
    required: true
  },
  brand: {
    type: String,
    required: true
  },
  last4: {
    type: String,
    required: true
  },
  expMonth: {
    type: Number,
    required: true
  },
  expYear: {
    type: Number,
    required: true
  },
  country: {
    type: String
  },
  funding: {
    type: String,
    enum: ['credit', 'debit', 'prepaid', 'unknown']
  },
  isDefault: {
    type: Boolean,
    default: false
  },
  isActive: {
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

// Indexes for faster queries
cardSchema.index({ user: 1, isActive: 1 });
cardSchema.index({ stripePaymentMethodId: 1 });
cardSchema.index({ stripeCustomerId: 1 });

module.exports = mongoose.model('Card', cardSchema);
