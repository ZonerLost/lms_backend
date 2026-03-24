const mongoose = require('mongoose');

const planSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Plan name is required'],
    trim: true,
    unique: true,
  },
  displayName: {
    type: String,
    required: [true, 'Display name is required'],
    trim: true,
  },
  price: {
    type: Number,
    required: [true, 'Price is required'],
    min: [0, 'Price cannot be negative'],
  },
  billingCycle: {
    type: String,
    enum: ['monthly', 'yearly'],
    default: 'monthly',
    required: true,
  },
  currency: {
    type: String,
    default: 'USD',
  },
  stripePriceId: {
    type: String,
    default: null,
    index: true,
  },
  stripeProductId: {
    type: String,
    default: null,
    index: true,
  },
  description: {
    type: String,
    trim: true,
  },
  features: [{
    type: String,
    trim: true,
  }],
  isActive: {
    type: Boolean,
    default: true,
  },
  sortOrder: {
    type: Number,
    default: 0,
  },
}, {
  timestamps: true,
});

// Index for faster queries
planSchema.index({ name: 1, billingCycle: 1 });
planSchema.index({ isActive: 1 });

module.exports = mongoose.model('Plan', planSchema);

