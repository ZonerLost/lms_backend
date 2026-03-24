const mongoose = require('mongoose');

const learnerAuditLogSchema = new mongoose.Schema({
  action: {
    type: String,
    required: true,
    enum: ['Student Created', 'Student Updated', 'Student Deleted', 'Status Changed', 'Password Reset'],
  },
  targetStudent: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  performedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  performedByRole: {
    type: String,
    required: true,
    enum: ['admin', 'superadmin', 'instructor'],
  },
  adminId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  timestamp: {
    type: Date,
    default: Date.now,
  },
  details: {
    type: String,
    required: true,
  },
  changes: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
});

// Index for efficient querying
learnerAuditLogSchema.index({ adminId: 1, timestamp: -1 });
learnerAuditLogSchema.index({ targetStudent: 1, timestamp: -1 });

module.exports = mongoose.model('LearnerAuditLog', learnerAuditLogSchema);

