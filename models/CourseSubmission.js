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
}, { _id: false });

const courseSubmissionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'User ID is required'],
    index: true,
  },
  courseId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
    required: [true, 'Course ID is required'],
    index: true,
  },
  moduleId: {
    type: mongoose.Schema.Types.ObjectId,
    required: [true, 'Module ID is required'],
    index: true,
  },
  itemId: {
    type: mongoose.Schema.Types.ObjectId, // Quiz or Assignment ID within module
    required: [true, 'Item ID is required'],
    index: true,
  },
  itemType: {
    type: String,
    enum: ['quiz', 'assignment'],
    required: [true, 'Item type is required'],
  },
  answers: {
    type: [answerSchema],
    default: [],
  },
  status: {
    type: String,
    enum: ['Submitted', 'Graded', 'Late'],
    default: 'Submitted',
  },
  score: {
    type: Number, // Points or percentage
    // No default - only set when graded
  },
  grade: {
    type: String, // Letter grade (A, B, C, D, F) or points
    // No default - only set when graded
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
  maxAttempts: {
    type: Number,
    required: false, // Not required - null means unlimited attempts
    default: null,
    min: [1, 'Max attempts must be at least 1 if specified'],
    validate: {
      validator: function(v) {
        // Allow null/undefined for unlimited, or positive integers
        return v === null || v === undefined || (Number.isInteger(v) && v > 0);
      },
      message: 'Max attempts must be null (unlimited) or a positive integer'
    }
  },
  timeSpent: {
    type: Number, // Time spent in minutes (for quizzes)
    default: 0,
  },
  isDraft: {
    type: Boolean,
    default: false,
  },
  // Snapshot of quiz/assignment data at submission time
  quizData: {
    type: mongoose.Schema.Types.Mixed, // Store quiz snapshot
  },
  assignmentData: {
    type: mongoose.Schema.Types.Mixed, // Store assignment snapshot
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

// Update the updatedAt field before saving
courseSubmissionSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// Compound index for unique constraint: one submission per user per item
courseSubmissionSchema.index({ userId: 1, courseId: 1, moduleId: 1, itemId: 1 }, { unique: true });

// Indexes for faster queries
courseSubmissionSchema.index({ userId: 1, courseId: 1 });
courseSubmissionSchema.index({ courseId: 1, moduleId: 1 });
courseSubmissionSchema.index({ itemType: 1 });
courseSubmissionSchema.index({ status: 1 });
courseSubmissionSchema.index({ submittedAt: -1 });

module.exports = mongoose.model('CourseSubmission', courseSubmissionSchema);

