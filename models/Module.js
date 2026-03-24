const mongoose = require('mongoose');

const contentItemSchema = new mongoose.Schema({
  id: {
    type: String,
    required: true,
  },
  type: {
    type: String,
    enum: ['video', 'document', 'text', 'quiz', 'assignment', 'link'],
    required: true,
  },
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
  order: {
    type: Number,
    required: true,
    default: 0,
  },
  parentId: {
    type: String,
    default: null,
  },
  // For videos
  videoId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Video',
    default: null,
  },
  // For documents
  documentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Document',
    default: null,
  },
  // For links
  url: {
    type: String,
    default: '',
  },
  // For text content
  content: {
    type: String,
    default: '',
  },
  // For quiz
  quizData: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
  // For assignment
  assignmentData: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
}, {
  _id: false,
  strict: false, // Allow additional fields
});

const moduleSchema = new mongoose.Schema({
  id: {
    type: String,
    required: true,
    unique: true,
  },
  title: {
    type: String,
    required: [true, 'Module title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
    default: '',
  },
  order: {
    type: Number,
    required: true,
    default: 0,
  },
  expanded: {
    type: Boolean,
    default: false,
  },
  children: {
    type: [contentItemSchema],
    default: [],
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  status: {
    type: String,
    enum: ['draft', 'published'],
    default: 'draft',
  },
}, {
  timestamps: true,
});

// Index for faster queries
moduleSchema.index({ createdBy: 1, order: 1 });
moduleSchema.index({ id: 1 });

module.exports = mongoose.model('Module', moduleSchema);

