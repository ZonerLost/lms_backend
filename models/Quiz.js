const mongoose = require('mongoose');

// MCQ question schema for quizzes
const quizQuestionSchema = new mongoose.Schema({
  type: {
    type: String,
    required: true,
    enum: ['multiple-choice', 'true-false'],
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
    required: false, // Optional - if not provided, points will be calculated from totalPoints
    min: [0, 'Points cannot be negative'],
  },
});

const quizSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Quiz title is required'],
    trim: true,
  },
  description: {
    type: String,
    required: [true, 'Quiz description is required'],
    trim: true,
  },
  course: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
    required: [true, 'Course is required'],
  },
  instructor: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Instructor is required'],
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Creator is required'],
  },
  dueDate: {
    type: Date,
    required: [true, 'Due date is required'],
  },
  totalPoints: {
    type: Number,
    required: [true, 'Total points is required'],
    min: [1, 'Total points must be at least 1'],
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
      required: [true, 'Time limit is required'],
      min: [1, 'Time limit must be at least 1 minute'],
    },
  },
  questions: {
    type: [quizQuestionSchema],
    required: [true, 'Quiz must have at least one question'],
    validate: {
      validator: function (questions) {
        return questions && questions.length > 0;
      },
      message: 'Quiz must have at least one question',
    },
  },
  documentation: {
    fileUrl: {
      type: String, // URL from Cloudinary
    },
    fileType: {
      type: String,
      enum: ['pdf', 'doc', 'docx'],
    },
    fileName: {
      type: String, // Original filename when uploaded
    },
    publicId: {
      type: String, // Cloudinary public ID for deletion
    },
  },
  gradingSettings: {
    gradingType: {
      type: String,
      required: [true, 'Grading type is required'],
      enum: ['points', 'percentage', 'letter'],
    },
    passingGrade: {
      type: Number,
      required: [true, 'Passing grade is required'],
      min: [0, 'Passing grade cannot be negative'],
      max: [100, 'Passing grade cannot exceed 100'],
    },
    autoGrade: {
      type: Boolean,
      default: true, // Quizzes have automatic grading enabled by default
    },
  },
  status: {
    type: String,
    enum: ['Draft', 'Published', 'Completed', 'Archived'],
    default: 'Draft',
  },
  superAdminQuizId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SuperAdminQuiz',
    required: false,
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
quizSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// Index for faster queries
quizSchema.index({ course: 1 });
quizSchema.index({ instructor: 1 });
quizSchema.index({ createdBy: 1 });
quizSchema.index({ status: 1 });
quizSchema.index({ dueDate: 1 });

module.exports = mongoose.model('Quiz', quizSchema);

