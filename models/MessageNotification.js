const mongoose = require('mongoose');

const messageNotificationSchema = new mongoose.Schema({
  learnerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  messageId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Message',
    required: true,
    index: true,
  },
  chatId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Chat',
    required: true,
  },
  originalMessageSenderId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  repliers: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  title: {
    type: String,
    required: true,
    default: 'New Reply to Your Message',
    trim: true,
  },
  description: {
    type: String,
    trim: true,
  },
  isRead: {
    type: Boolean,
    default: false,
    index: true,
  },
  isArchived: {
    type: Boolean,
    default: false,
  },
  link: {
    type: String,
    default: '/learner-dashboard/messages',
  },
}, {
  timestamps: true,
  collection: 'messagenotifications',
});

// Unique index: one notification per message per learner
messageNotificationSchema.index(
  { messageId: 1, learnerId: 1 },
  { unique: true }
);

// Index for faster queries
messageNotificationSchema.index({ learnerId: 1, isRead: 1 });
messageNotificationSchema.index({ learnerId: 1, createdAt: -1 });

module.exports = mongoose.model('MessageNotification', messageNotificationSchema);

