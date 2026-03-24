const mongoose = require('mongoose');

const assignmentNotificationSchema = new mongoose.Schema({
  itemId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
    index: true,
  },
  itemType: {
    type: String,
    enum: ['assignment', 'quiz'],
    required: true,
    index: true,
  },
  itemTitle: {
    type: String,
    trim: true,
  },
  courseId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
    required: true,
    index: true,
  },
  title: {
    type: String,
    required: true,
    trim: true,
  },
  description: {
    type: String,
    trim: true,
  },
  image: {
    url: {
      type: String,
    },
    publicId: {
      type: String,
    },
  },
  instructorId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  users: [{
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    readAt: {
      type: Date,
    },
  }],
  link: {
    type: String,
    required: true,
  },
  isArchived: {
    type: Boolean,
    default: false,
    index: true,
  },
}, {
  timestamps: true,
  collection: 'assignmentnotifications',
});

// Indexes for faster queries
assignmentNotificationSchema.index({ courseId: 1 });
assignmentNotificationSchema.index({ itemId: 1, itemType: 1 });
assignmentNotificationSchema.index({ 'users.userId': 1 });
assignmentNotificationSchema.index({ instructorId: 1 });
assignmentNotificationSchema.index({ createdAt: -1 });

module.exports = mongoose.model('AssignmentNotification', assignmentNotificationSchema);

