const mongoose = require('mongoose');

const instructorAuditLogSchema = new mongoose.Schema({
  action: {
    type: String,
    required: true,
    enum: ['Instructor Created', 'Instructor Updated', 'Instructor Deleted', 'Status Changed', 'Password Reset'],
  },
  targetInstructor: {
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
    enum: ['admin', 'superadmin'],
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
instructorAuditLogSchema.index({ adminId: 1, timestamp: -1 });
instructorAuditLogSchema.index({ targetInstructor: 1, timestamp: -1 });

module.exports = mongoose.model('InstructorAuditLog', instructorAuditLogSchema);

