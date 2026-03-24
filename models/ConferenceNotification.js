const mongoose = require('mongoose');

const conferenceNotificationSchema = new mongoose.Schema({
  conferenceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Conference',
    required: true,
    index: true,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  createdByRole: {
    type: String,
    enum: ['admin', 'instructor'],
    required: true,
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
    timestamp: {
      type: Date,
      default: Date.now,
    },
  }],
}, {
  timestamps: true,
  collection: 'conferencenotifications',
});

conferenceNotificationSchema.index({ 'users.userId': 1 });
conferenceNotificationSchema.index({ createdAt: -1 });

module.exports = mongoose.model('ConferenceNotification', conferenceNotificationSchema);
