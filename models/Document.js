const mongoose = require('mongoose');

const documentSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Document title is required'],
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
    default: 'Reference',
  },
  fileUrl: {
    type: String,
    required: [true, 'Document file URL is required'],
  },
  filePublicId: {
    type: String,
    required: [true, 'Document public ID is required'],
  },
  fileType: {
    type: String, // pdf, doc, docx, etc.
    default: 'pdf',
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
documentSchema.index({ title: 'text', description: 'text', tags: 'text' });
// Indexes for faster queries on commonly used fields
documentSchema.index({ createdAt: -1 });
documentSchema.index({ assignedPharmacies: 1 });
documentSchema.index({ status: 1 });

module.exports = mongoose.model('Document', documentSchema);

