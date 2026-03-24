const mongoose = require('mongoose');

const courseEnrollmentSchema = new mongoose.Schema({
  course: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
    required: true,
    index: true,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  status: {
    type: String,
    enum: ['active', 'expired', 'dropped', 'pending'],
    default: 'active',
    index: true,
  },
  // Enrollment details
  enrolledDate: {
    type: Date,
    required: false,
    default: null,
  },
  expiryDate: {
    type: Date,
    default: null, // null means lifetime access
  },
  // Progress tracking
  progress: {
    type: Number,
    default: 0,
    min: 0,
    max: 100,
  },
  completedModules: [{
    type: mongoose.Schema.Types.ObjectId,
  }],
  lastAccessedAt: {
    type: Date,
    default: Date.now,
  },
}, {
  timestamps: true,
  collection: 'courseenrollments',
});

// Compound index to prevent duplicate enrollments
courseEnrollmentSchema.index({ user: 1, course: 1 });
courseEnrollmentSchema.index({ user: 1, status: 1 });
courseEnrollmentSchema.index({ course: 1, status: 1 });

// Method to check if enrollment is active
courseEnrollmentSchema.methods.isActive = function() {
  if (this.status !== 'active') return false;
  if (!this.expiryDate) return true; // Lifetime access
  return new Date() < this.expiryDate;
};

module.exports = mongoose.model('CourseEnrollment', courseEnrollmentSchema);
