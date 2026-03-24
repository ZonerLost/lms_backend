const mongoose = require('mongoose');

const overviewNotificationSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ['course_completion', 'event_starting_soon', 'course_enrollment', 'payment_reminder'],
    required: true,
    index: true,
  },
  adminId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  courseId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
    default: null,
  },
  eventId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Event',
    default: null,
  },
  title: {
    type: String,
    required: true,
    trim: true,
  },
  message: {
    type: String,
    required: true,
    trim: true,
  },
  isRead: {
    type: Boolean,
    default: false,
    index: true,
  },
  readAt: {
    type: Date,
    default: null,
  },
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {},
  },
  expiresAt: {
    type: Date,
    default: null,
    index: true,
  },
}, {
  timestamps: true,
});

// Indexes for efficient queries
overviewNotificationSchema.index({ adminId: 1, isRead: 1, createdAt: -1 });
overviewNotificationSchema.index({ adminId: 1, type: 1, createdAt: -1 });
overviewNotificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('OverviewNotification', overviewNotificationSchema);

