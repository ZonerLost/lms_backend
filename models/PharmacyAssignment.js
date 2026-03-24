const mongoose = require('mongoose');

// Question schema for pharmacy assignments
const pharmacyAssignmentQuestionSchema = new mongoose.Schema({
  type: {
    type: String,
    required: true,
    enum: ['text', 'paragraph', 'file'],
  },
  question: {
    type: String,
    required: [true, 'Question text is required'],
    trim: true,
  },
  required: {
    type: Boolean,
    default: true,
  },
  order: {
    type: Number,
    default: 0,
  },
});

const pharmacyAssignmentSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Assignment title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
    default: '',
  },
  instructions: {
    type: String,
    trim: true,
    default: '',
  },
  dueDate: {
    type: Date,
  },
  maxPoints: {
    type: Number,
    default: 25,
    min: [1, 'Max points must be at least 1'],
  },
  submissionTypes: {
    type: [String],
    enum: ['text', 'file'],
    default: ['text', 'file'],
  },
  rubric: [{
    criteria: {
      type: String,
      trim: true,
    },
    points: {
      type: Number,
      min: 0,
    },
    order: {
      type: Number,
      default: 0,
    },
  }],
  order: {
    type: Number,
    default: 0,
  },
  submissionSettings: {
    allowLateSubmissions: {
      type: Boolean,
      default: false,
    },
    maxAttempts: {
      type: Number,
      default: 1,
      min: [1, 'Max attempts must be at least 1'],
    },
    fileTypes: {
      type: [String],
      enum: ['pdf', 'doc', 'docx', 'txt', 'jpg', 'jpeg', 'png'],
      default: ['pdf'],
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

// Indexes for faster queries
pharmacyAssignmentSchema.index({ createdBy: 1 });
pharmacyAssignmentSchema.index({ status: 1 });
pharmacyAssignmentSchema.index({ order: 1, createdAt: -1 });
pharmacyAssignmentSchema.index({ assignedPharmacies: 1 });

module.exports = mongoose.model('PharmacyAssignment', pharmacyAssignmentSchema);
