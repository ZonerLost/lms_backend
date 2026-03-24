const mongoose = require('mongoose');

const replySchema = new mongoose.Schema({
  content: {
    type: String,
    required: [true, 'Reply content is required'],
    trim: true,
  },
  repliedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  isInstructor: {
    type: Boolean,
    default: false,
  },
}, {
  timestamps: true,
});

const questionSchema = new mongoose.Schema({
  question: {
    type: String,
    required: [true, 'Question is required'],
    trim: true,
  },
  moduleId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Module',
    required: [true, 'Module ID is required'],
    index: true,
  },
  pharmacyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Pharmacy',
    required: [true, 'Pharmacy ID is required'],
    index: true,
  },
  askedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'User ID is required'],
    index: true,
  },
  replies: [replySchema],
  isResolved: {
    type: Boolean,
    default: false,
  },
  status: {
    type: String,
    enum: ['open', 'resolved', 'closed'],
    default: 'open',
  },
}, {
  timestamps: true,
});

// Index for efficient queries
questionSchema.index({ moduleId: 1, pharmacyId: 1, createdAt: -1 });
questionSchema.index({ pharmacyId: 1, createdAt: -1 });

module.exports = mongoose.model('Question', questionSchema);

