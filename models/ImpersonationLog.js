const mongoose = require('mongoose');

const impersonationLogSchema = new mongoose.Schema({
  adminId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Admin ID is required'],
    index: true,
  },
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Student ID is required'],
    index: true,
  },
  reason: {
    type: String,
    trim: true,
    default: null,
  },
  startTime: {
    type: Date,
    required: [true, 'Start time is required'],
    default: Date.now,
  },
  endTime: {
    type: Date,
    default: null,
  },
  ipAddress: {
    type: String,
    trim: true,
    default: null,
  },
  status: {
    type: String,
    enum: ['active', 'ended'],
    default: 'active',
    index: true,
  },
  duration: {
    type: Number, // Duration in milliseconds
    default: null,
  },
}, {
  timestamps: true, // Adds createdAt and updatedAt fields
});

// Index for faster queries
impersonationLogSchema.index({ adminId: 1, startTime: -1 });
impersonationLogSchema.index({ studentId: 1, startTime: -1 });
impersonationLogSchema.index({ status: 1, startTime: -1 });

// Method to calculate and set duration when ending impersonation
impersonationLogSchema.methods.endImpersonation = function() {
  this.endTime = new Date();
  this.status = 'ended';
  if (this.startTime) {
    this.duration = this.endTime - this.startTime;
  }
  return this.save();
};

module.exports = mongoose.model('ImpersonationLog', impersonationLogSchema);

