const mongoose = require('mongoose');

// Answer schema for submissions
const answerSchema = new mongoose.Schema({
  questionId: {
    type: Number, // Index of the question in the assignment/quiz
    required: true,
  },
  answer: {
    type: mongoose.Schema.Types.Mixed, // Can be string, number (for MCQ), or file reference
  },
  fileUrl: {
    type: String, // URL from Cloudinary if file upload
  },
  fileType: {
    type: String,
    enum: ['pdf', 'doc', 'docx', 'txt', 'jpg', 'jpeg', 'png'],
  },
  fileName: {
    type: String, // Original filename when uploaded
  },
  publicId: {
    type: String, // Cloudinary public ID for deletion
  },
});

const submissionSchema = new mongoose.Schema({
  assignment: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Assignment',
    required: false, // Optional if it's a quiz submission
  },
  quiz: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Quiz',
    required: false, // Optional if it's an assignment submission
  },
  learner: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Learner is required'],
  },
  course: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
    required: [true, 'Course is required'],
  },
  answers: {
    type: [answerSchema],
    default: [],
  },
  status: {
    type: String,
    enum: ['Pending', 'Submitted', 'Graded', 'Late'],
    default: 'Pending',
  },
  score: {
    type: Number, // Points or percentage
    default: 0,
  },
  grade: {
    type: String, // Letter grade (A, B, C, D, F) or points
    default: null,
  },
  feedback: {
    type: String,
    trim: true,
  },
  gradedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  gradedAt: {
    type: Date,
  },
  submittedAt: {
    type: Date,
    default: Date.now,
  },
  attemptNumber: {
    type: Number,
    default: 1,
    min: [1, 'Attempt number must be at least 1'],
  },
  timeSpent: {
    type: Number, // Time spent in minutes (for quizzes)
    default: 0,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

// Validation: Either assignment or quiz must be provided
submissionSchema.pre('validate', function (next) {
  if (!this.assignment && !this.quiz) {
    return next(new Error('Either assignment or quiz must be provided'));
  }
  if (this.assignment && this.quiz) {
    return next(new Error('Cannot have both assignment and quiz'));
  }
  next();
});

// Update the updatedAt field before saving
submissionSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// Index for faster queries
submissionSchema.index({ assignment: 1, learner: 1 });
submissionSchema.index({ quiz: 1, learner: 1 });
submissionSchema.index({ learner: 1 });
submissionSchema.index({ course: 1 });
submissionSchema.index({ status: 1 });
submissionSchema.index({ submittedAt: 1 });

// Compound index to prevent duplicate submissions (same assignment/quiz, learner, attempt)
submissionSchema.index({ assignment: 1, learner: 1, attemptNumber: 1 }, { unique: true, sparse: true });
submissionSchema.index({ quiz: 1, learner: 1, attemptNumber: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Submission', submissionSchema);

