const mongoose = require('mongoose');

// Answer schema for pharmacy submissions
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

const pharmacySubmissionSchema = new mongoose.Schema({
  // A stable identifier for the submitted item within a course/pharmacy for a learner.
  // This prevents collisions across different quizzes/assignments and allows "replace latest answers" behavior.
  // Examples:
  // - quiz:<mongoObjectId>
  // - assignment:<mongoObjectId>
  // - embedded-quiz:<moduleId>:<moduleItemId>
  // - embedded-assignment:<moduleId>:<moduleItemId>
  itemKey: {
    type: String,
    required: [true, 'Item key is required'],
    index: true,
  },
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
  pharmacy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Pharmacy',
    required: false, // Optional, for tracking which pharmacy/course this is from
  },
  // For embedded content in modules, store the parent module ObjectId to avoid collisions
  // when moduleItemId values are reused across modules.
  moduleId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Module',
    required: false,
  },
  moduleItemId: {
    type: String,
    required: false, // For embedded quizzes/assignments from modules, store the item ID
  },
  answers: {
    type: [answerSchema],
    default: [],
  },
  status: {
    type: String,
    enum: ['Draft', 'Pending', 'Submitted', 'Graded', 'Late'],
    default: 'Pending',
  },
  score: {
    type: Number, // Points or percentage
    default: 0,
  },
  // Points the learner has earned (entered by instructor)
  points: {
    type: Number,
    required: false,
    min: [0, 'Points cannot be negative'],
  },
  // Total/max points for this item (derived from quiz/assignment or module content)
  totalPoints: {
    type: Number,
    required: false,
    min: [1, 'Total points must be at least 1'],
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

// Validation: Either assignment or quiz must be provided, OR moduleItemId (for embedded content),
// OR itemKey (for pharmacy submissions keyed by itemKey).
pharmacySubmissionSchema.pre('validate', function (next) {
  // itemKey is the canonical identity; if present, allow missing assignment/quiz/moduleItemId.
  if (!this.itemKey && !this.assignment && !this.quiz && !this.moduleItemId) {
    return next(new Error('Either itemKey, assignment, quiz, or moduleItemId must be provided'));
  }
  if (this.assignment && this.quiz) {
    return next(new Error('Cannot have both assignment and quiz'));
  }
  next();
});

// Update the updatedAt field before saving
pharmacySubmissionSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// Index for faster queries
pharmacySubmissionSchema.index({ assignment: 1, learner: 1 });
pharmacySubmissionSchema.index({ quiz: 1, learner: 1 });
pharmacySubmissionSchema.index({ moduleItemId: 1, learner: 1 });
pharmacySubmissionSchema.index({ moduleId: 1, learner: 1 });
pharmacySubmissionSchema.index({ itemKey: 1, learner: 1 });
pharmacySubmissionSchema.index({ learner: 1 });
pharmacySubmissionSchema.index({ course: 1 });
pharmacySubmissionSchema.index({ pharmacy: 1 });
pharmacySubmissionSchema.index({ status: 1 });
pharmacySubmissionSchema.index({ submittedAt: 1 });

// Canonical uniqueness: one submission document per learner+course+itemKey.
// Use a partial index so legacy documents missing itemKey don't block index creation.
pharmacySubmissionSchema.index(
  { learner: 1, course: 1, itemKey: 1 },
  {
    unique: true,
    partialFilterExpression: { itemKey: { $exists: true, $type: 'string' } },
  }
);

module.exports = mongoose.model('PharmacySubmission', pharmacySubmissionSchema);
