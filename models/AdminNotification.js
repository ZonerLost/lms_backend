const mongoose = require('mongoose');
 
const adminNotificationSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Title is required'],
    trim: true,
  },
  description: {
    type: String,
    required: [true, 'Description is required'],
    trim: true,
  },
  receiverType: {
    type: String,
    enum: ['all', 'students', 'instructors', 'specific'],
    required: [true, 'Receiver type is required'],
  },
  deadline: {
    type: Date,
    default: null,
  },
  logo: {
    url: {
      type: String,
      default: null,
    },
    publicId: {
      type: String,
      default: null,
    },
  },
  attachments: [{
    type: {
      type: String,
    },
    url: {
      type: String,
    },
    thumbnail: {
      type: String,
      default: null,
    },
    publicId: {
      type: String,
    },
    fileName: {
      type: String,
    },
    fileSize: {
      type: Number,
    },
    mimeType: {
      type: String,
    },
  }],
  recipients: [{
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
      default: null,
    },
    isArchived: {
      type: Boolean,
      default: false,
    },
    archivedAt: {
      type: Date,
      default: null,
    },
  }],
  status: {
    type: String,
    enum: ['sent', 'draft'],
    default: 'sent',
  },
  sentAt: {
    type: Date,
    default: Date.now,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  isArchived: {
    type: Boolean,
    default: false,
  },
}, {
  timestamps: true,
});

// Indexes for faster queries
adminNotificationSchema.index({ createdBy: 1, createdAt: -1 });
adminNotificationSchema.index({ 'recipients.userId': 1 });
adminNotificationSchema.index({ status: 1 });

module.exports = mongoose.model('AdminNotification', adminNotificationSchema);

