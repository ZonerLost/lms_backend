const mongoose = require('mongoose');

const superAdminNotificationSchema = new mongoose.Schema({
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
  content: {
    type: String,
    required: [true, 'Content is required'],
  },
  from: {
    type: String,
    required: [true, 'Sender name is required'],
    trim: true,
  },
  senderType: {
    type: String,
    enum: ['System', 'Admin', 'Marketing', 'Security'],
    default: 'Admin',
  },
  recipients: [{
    type: String,
    required: true,
  }],
  recipientIds: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  readBy: [{
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    readAt: {
      type: Date,
      default: Date.now,
    },
  }],
  notificationType: {
    type: String,
    enum: ['announcement', 'alert'],
    default: 'announcement',
  },
  deliveryMethod: {
    type: String,
    enum: ['in-app', 'email', 'both'],
    required: [true, 'Delivery method is required'],
  },
  priority: {
    type: String,
    enum: ['low', 'medium', 'high'],
    default: 'medium',
  },
  status: {
    type: String,
    enum: ['sent', 'scheduled', 'draft', 'failed'],
    default: 'draft',
  },
  scheduledFor: {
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
  sentAt: {
    type: Date,
    default: null,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  emailSent: {
    type: Boolean,
    default: false,
  },
  emailSentTo: [{
    type: String, // Email addresses
  }],
  emailFailed: [{
    email: String,
    error: String,
  }],
}, {
  timestamps: true,
});

// Index for faster queries
superAdminNotificationSchema.index({ createdBy: 1, createdAt: -1 });
superAdminNotificationSchema.index({ status: 1 });
superAdminNotificationSchema.index({ scheduledFor: 1 });

module.exports = mongoose.model('SuperAdminNotification', superAdminNotificationSchema);
