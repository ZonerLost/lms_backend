const mongoose = require('mongoose');

// MCQ question schema for pharmacy quizzes
const pharmacyQuizQuestionSchema = new mongoose.Schema({
  type: {
    type: String,
    required: true,
    enum: ['multiple-choice', 'true-false', 'multipleChoice'],
    default: 'multiple-choice',
  },
  question: {
    type: String,
    required: [true, 'Question text is required'],
    trim: true,
  },
  options: {
    type: [String],
    required: [true, 'Question options are required'],
    validate: {
      validator: function (options) {
        // Multiple choice needs at least 2 options, true-false needs exactly 2
        if (this.type === 'true-false') {
          return options.length === 2;
        }
        return options.length >= 2;
      },
      message: 'Multiple choice questions need at least 2 options, true-false needs exactly 2',
    },
  },
  correctAnswer: {
    type: Number,
    required: [true, 'Correct answer index is required'],
    validate: {
      validator: function (value) {
        return value >= 0 && value < this.options.length;
      },
      message: 'Correct answer index must be within the options array bounds',
    },
  },
  order: {
    type: Number,
    default: 0,
  },
  points: {
    type: Number,
    required: false,
    min: [0, 'Points cannot be negative'],
  },
});

const pharmacyQuizSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Quiz title is required'],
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
  totalPoints: {
    type: Number,
    default: 100,
    min: [1, 'Total points must be at least 1'],
  },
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
    timeLimit: {
      type: Number, // in minutes
      default: 30,
      min: [1, 'Time limit must be at least 1 minute'],
    },
  },
  questions: {
    type: [pharmacyQuizQuestionSchema],
    default: [],
  },
  gradingSettings: {
    gradingType: {
      type: String,
      enum: ['points', 'percentage', 'letter'],
      default: 'percentage',
    },
    passingGrade: {
      type: Number,
      default: 80,
      min: [0, 'Passing grade cannot be negative'],
      max: [100, 'Passing grade cannot exceed 100'],
    },
    autoGrade: {
      type: Boolean,
      default: false,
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
pharmacyQuizSchema.index({ createdBy: 1 });
pharmacyQuizSchema.index({ status: 1 });
pharmacyQuizSchema.index({ order: 1, createdAt: -1 });
pharmacyQuizSchema.index({ assignedPharmacies: 1 });

module.exports = mongoose.model('PharmacyQuiz', pharmacyQuizSchema);
