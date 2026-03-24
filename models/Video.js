const mongoose = require('mongoose');

const videoSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Video title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
    default: '',
  },
  tags: {
    type: String,
    trim: true,
    default: '',
  },
  category: {
    type: String,
    enum: ['Tutorial', 'Lecture', 'Reference', 'Guide'],
    default: 'Tutorial',
  },
  videoUrl: {
    type: String,
    required: [true, 'Video URL is required'],
  },
  thumbnail: {
    type: String,
    default: '',
  },
  thumbnailPublicId: {
    type: String,
    default: '',
  },
  videoPublicId: {
    type: String,
    required: [true, 'Video public ID is required'],
  },
  duration: {
    type: Number, // Duration in seconds
    default: 0,
  },
  fileSize: {
    type: Number, // File size in bytes
    default: 0,
  },
  usageStats: {
    totalViews: {
      type: Number,
      default: 0,
    },
    activeUsers: {
      type: Number,
      default: 0,
    },
    completionRate: {
      type: Number,
      default: 0,
    },
    lastAccessed: {
      type: Date,
      default: Date.now,
    },
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  assignedPharmacies: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Pharmacy',
  }],
  status: {
    type: String,
    enum: ['draft', 'published', 'archived'],
    default: 'draft',
  },
}, {
  timestamps: true,
});

// Index for search
videoSchema.index({ title: 'text', description: 'text', tags: 'text' });
// Indexes for faster queries on commonly used fields
videoSchema.index({ createdAt: -1 });
videoSchema.index({ assignedPharmacies: 1 });
videoSchema.index({ status: 1 });

module.exports = mongoose.model('Video', videoSchema);

