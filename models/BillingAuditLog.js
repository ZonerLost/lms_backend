const mongoose = require('mongoose');

const billingAuditLogSchema = new mongoose.Schema({
  admin: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  pharmacy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  subscription: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'PharmacySubscription',
    required: true,
  },
  stripeSubscriptionId: {
    type: String,
    required: true,
  },
  stripeScheduleId: {
    type: String,
    required: true,
  },
  previousBillingDate: {
    type: Date,
    required: true,
  },
  requestedBillingDate: {
    type: Date,
    required: true,
  },
  action: {
    type: String,
    enum: ['billing_date_change'],
    default: 'billing_date_change',
  },
}, {
  timestamps: true,
});

billingAuditLogSchema.index({ admin: 1, createdAt: -1 });
billingAuditLogSchema.index({ pharmacy: 1, createdAt: -1 });
billingAuditLogSchema.index({ stripeScheduleId: 1 });

module.exports = mongoose.model('BillingAuditLog', billingAuditLogSchema);
