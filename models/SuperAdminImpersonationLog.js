const mongoose = require('mongoose');

const superAdminImpersonationLogSchema = new mongoose.Schema({
  superAdminId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'SuperAdmin ID is required'],
    index: true,
  },
  pharmacyAdminId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Pharmacy Admin ID is required'],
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
superAdminImpersonationLogSchema.index({ superAdminId: 1, startTime: -1 });
superAdminImpersonationLogSchema.index({ pharmacyAdminId: 1, startTime: -1 });
superAdminImpersonationLogSchema.index({ status: 1, startTime: -1 });

// Method to calculate and set duration when ending impersonation
superAdminImpersonationLogSchema.methods.endImpersonation = function() {
  this.endTime = new Date();
  this.status = 'ended';
  if (this.startTime) {
    this.duration = this.endTime - this.startTime;
  }
  return this.save();
};

module.exports = mongoose.model('SuperAdminImpersonationLog', superAdminImpersonationLogSchema);

