const mongoose = require('mongoose');

const contentItemSchema = new mongoose.Schema({
  id: {
    type: String,
    required: true,
  },
  type: {
    type: String,
    enum: ['module', 'video', 'document', 'text', 'quiz', 'assignment', 'link'],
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
  expanded: {
    type: Boolean,
    default: false,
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
  children: [{
    type: mongoose.Schema.Types.Mixed,
    default: [],
  }],
}, {
  _id: false,
  strict: false, // Allow additional fields
});

const contentStructureSchema = new mongoose.Schema({
  structure: {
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
  version: {
    type: Number,
    default: 1,
  },
  status: {
    type: String,
    enum: ['draft', 'published'],
    default: 'draft',
  },
}, {
  timestamps: true,
});

module.exports = mongoose.model('ContentStructure', contentStructureSchema);

