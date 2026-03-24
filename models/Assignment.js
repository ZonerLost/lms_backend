const mongoose = require('mongoose');

// Question schema for assignments
const questionSchema = new mongoose.Schema({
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

const assignmentSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Assignment title is required'],
    trim: true,
  },
  description: {
    type: String,
    required: [true, 'Assignment description is required'],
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
    fileTypes: {
      type: [String],
      enum: ['pdf', 'doc', 'docx', 'txt', 'jpg', 'jpeg', 'png'],
      default: ['pdf'],
    },
  },
  questions: {
    type: [questionSchema],
    required: [true, 'Assignment must have at least one question'],
    validate: {
      validator: function (questions) {
        return questions && questions.length > 0;
      },
      message: 'Assignment must have at least one question',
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
    rubric: {
      type: String,
      trim: true,
    },
  },
  status: {
    type: String,
    enum: ['Draft', 'Published', 'Completed', 'Archived'],
    default: 'Draft',
  },
  superAdminAssignmentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SuperAdminAssignment',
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
assignmentSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// Index for faster queries
assignmentSchema.index({ course: 1 });
assignmentSchema.index({ instructor: 1 });
assignmentSchema.index({ createdBy: 1 });
assignmentSchema.index({ status: 1 });
assignmentSchema.index({ dueDate: 1 });

module.exports = mongoose.model('Assignment', assignmentSchema);

