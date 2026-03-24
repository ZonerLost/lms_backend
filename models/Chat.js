const mongoose = require('mongoose');

const chatSchema = new mongoose.Schema({
  // Discussion metadata
  title: {
    type: String,
    required: true,
    trim: true,
  },
  description: {
    type: String,
    trim: true,
    default: '',
  },
  type: {
    type: String,
    enum: ['General', 'Course', 'Group', 'Direct'], // Direct for superadmin-admin 1-on-1
    required: true,
  },
  // For Course type discussions
  course: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
    default: null,
  },
  // For Group type discussions
  group: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Group',
    default: null,
  },
  // Participants - can be multiple for General/Course/Group discussions
  participants: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  }],
  // Created by
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  lastMessage: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Message',
    default: null,
  },
  lastMessageAt: {
    type: Date,
    default: Date.now,
  },
  unreadCount: {
    type: Map,
    of: Number,
    default: new Map(),
  },
  // Track unread count per user
  isArchived: {
    type: Boolean,
    default: false,
  },
  archivedBy: [{
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    archivedAt: {
      type: Date,
      default: Date.now,
    },
  }],
  starredBy: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  status: {
    type: String,
    enum: ['Active', 'Archived', 'Locked'],
    default: 'Active',
  },
  // Logo/avatar for the discussion
  logo: {
    type: String,
    default: null,
  },
  logoPublicId: {
    type: String,
    default: null,
  },
}, {
  timestamps: true,
});

// Index for faster queries
chatSchema.index({ participants: 1 });
chatSchema.index({ lastMessageAt: -1 });
chatSchema.index({ 'participants': 1, 'isArchived': 1 });
chatSchema.index({ type: 1, course: 1 });
chatSchema.index({ type: 1, group: 1 });
chatSchema.index({ createdBy: 1 });

// Unique indexes to ensure one discussion per course and one per group
// Sparse indexes only apply when course/group is not null
chatSchema.index({ type: 1, course: 1 }, { unique: true, sparse: true });
chatSchema.index({ type: 1, group: 1 }, { unique: true, sparse: true });


module.exports = mongoose.model('Chat', chatSchema);

