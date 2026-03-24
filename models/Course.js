const mongoose = require('mongoose');

const lessonSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Lesson title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
  },
  content: {
    type: String, // Text content or HTML
    trim: true,
  },
  fileUrl: {
    type: String, // URL from Cloudinary for PDF, Word, images, etc.
  },
  fileType: {
    type: String, // 'pdf', 'doc', 'docx', 'jpg', 'png', 'gif', 'video', etc.
    enum: ['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png', 'gif', 'video', 'text', 'html'],
    required: false,
  },
  duration: {
    type: String, // e.g., "30 minutes"
    trim: true,
  },
  order: {
    type: Number,
    default: 0,
  },
  isCompleted: {
    type: Boolean,
    default: false,
  },
  createdAt: {
    type: Date,
    default: Date.now,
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
    trim: true,
  },
  questions: [
    {
      type: {
        type: String,
        required: true,
        enum: ['multiple-choice', 'true-false'],
        default: 'multiple-choice',
      },
      question: {
        type: String,
        required: true,
      },
      options: [String],
      correctAnswer: {
        type: Number, // Index of correct option
        required: true,
      },
      points: {
        type: Number,
        default: 1, // Default points per question
      },
    },
  ],
  fileUrl: {
    type: String, // URL from Cloudinary if quiz has attached files
  },
  fileType: {
    type: String,
    enum: ['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png', 'gif'],
    required: false,
  },
  instructions: {
    type: String,
    trim: true,
  },
  duration: {
    type: Number, // Duration in minutes
  },
  timeLimit: {
    type: Number, // Time limit in minutes (alternative to duration)
  },
  maxAttempts: {
    type: Number, // Maximum number of attempts allowed
  },
  totalPoints: {
    type: Number, // Total points for the quiz
  },
  dueDate: {
    type: Date, // Due date for the quiz
  },
  gradingType: {
    type: String, // Type of grading (e.g., 'points', 'percentage', etc.)
    trim: true,
  },
  passingScore: {
    type: Number,
    default: 70, // Percentage
  },
  allowLateSubmission: {
    type: Boolean,
    default: false,
  },
  order: {
    type: Number,
    default: 0,
  },
  createdAt: {
    type: Date,
    default: Date.now,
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
    trim: true,
  },
  instructions: {
    type: String,
    trim: true,
  },
  fileUrl: {
    type: String, // URL from Cloudinary for assignment files
  },
  fileType: {
    type: String,
    enum: ['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png', 'gif'],
    required: false,
  },
  dueDate: {
    type: Date,
  },
  maxPoints: {
    type: Number,
    min: [1, 'Max points must be at least 1'],
  },
  passingScore: {
    type: Number,
    required: [true, 'Passing score is required'],
    min: [0, 'Passing score cannot be negative'],
    max: [100, 'Passing score cannot exceed 100'],
    default: 70, // Percentage
  },
  allowLateSubmission: {
    type: Boolean,
    default: false,
  },
  submissionType: {
    type: [String],
    enum: ['text', 'file', 'file_upload', 'url'],
    default: ['text', 'file'],
  },
  gradingRubric: [{
    criteria: {
      type: String,
      trim: true,
    },
    points: {
      type: Number,
      min: [0, 'Points cannot be negative'],
    },
    order: {
      type: Number,
      default: 0,
    },
  }],
  maxScore: {
    type: Number,
  },
  order: {
    type: Number,
    default: 0,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

const pdfSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'PDF title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
  },
  fileUrl: {
    type: String,
    required: [true, 'PDF URL is required'],
  },
  fileType: {
    type: String,
    default: 'pdf',
  },
  order: {
    type: Number,
    default: 0,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

const videoSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Video title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
  },
  videoUrl: {
    type: String,
  },
  videoType: {
    type: String,
  },
  thumbnailUrl: {
    type: String,
  },
  thumbnailType: {
    type: String,
  },
  duration: {
    type: String, // Store as "MM:SS" format (e.g., "33:08")
    trim: true,
  },
  durationInSeconds: {
    type: Number, // Store actual seconds for sorting/filtering
  },
  order: {
    type: Number,
    default: 0,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

const externalUrlSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'External URL title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
  },
  url: {
    type: String,
    required: [true, 'URL is required'],
    trim: true,
  },
  order: {
    type: Number,
    default: 0,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

const moduleSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Module title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
  },
  learningObjectives: {
    type: [String],
    default: [],
  },
  order: {
    type: Number,
    default: 0,
  },
  lessons: [lessonSchema],
  pdfs: [pdfSchema],
  videos: [videoSchema],
  quizzes: [quizSchema],
  assignments: [assignmentSchema],
  externalUrls: [externalUrlSchema],
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

const courseSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Course name is required'],
    trim: true,
  },
  code: {
    type: String,
    required: [true, 'Course code is required'],
    trim: true,
    unique: true,
  },
  description: {
    type: String,
    required: [true, 'Course description is required'],
    trim: true,
  },
  category: {
    type: String,
    required: [true, 'Category is required'],
    trim: true,
  },
  level: {
    type: String,
    required: [true, 'Level is required'],
    enum: ['Beginner', 'Intermediate', 'Advanced'],
  },
  duration: {
    type: String,
    required: [true, 'Duration is required'],
    trim: true,
  },
  department: {
    type: String,
    trim: true,
    enum: ['Computer Science', 'Mathematics', 'Physics', 'Chemistry', 'Biology', 'Engineering', 'Business', 'Administration'],
    required: false, // Made optional for backward compatibility with existing courses
  },
  instructor: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false, // Made optional to allow imported courses without instructor initially
  },
  coInstructors: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false,
  }],
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false, // Optional for backward compatibility
  },
  thumbnail: {
    type: String, // URL from Cloudinary
  },
  maxEnrollment: {
    type: Number,
    required: false, // Optional - null means unlimited enrollment
    default: null,
    validate: {
      validator: function(value) {
        // Allow null (unlimited) or a number >= 1
        return value === null || value === undefined || (typeof value === 'number' && value >= 1);
      },
      message: 'Max enrollment must be at least 1 or null for unlimited'
    }
  },
  enrollmentType: {
    type: String,
    required: [true, 'Enrollment type is required'],
    enum: ['Open', 'Restricted', 'Closed'],
  },
  status: {
    type: String,
    required: [true, 'Initial status is required'],
    enum: ['Draft', 'Published', 'Under Review', 'Archived'],
    default: 'Draft',
  },
  certificate: {
    type: Boolean,
    default: false,
  },
  certificateTemplate: {
    type: String, // URL from Cloudinary for certificate template
  },
  autoEnroll: [String], // Store as strings like tags, no validation
  prerequisites: [String], // Store as strings like tags, no validation
  tags: [String],
  modules: [moduleSchema],
  enrollmentCount: {
    type: Number,
    default: 0,
  },
  // Import tracking fields
  importedFromSuperAdmin: {
    type: Boolean,
    default: false,
  },
  superAdminCourseId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SuperAdminCourse',
    required: false,
  },
  importedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false,
  },
  importedAt: {
    type: Date,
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
courseSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// OPTIMIZED: Add indexes for faster queries
courseSchema.index({ instructor: 1, status: 1 }); // For instructor queries with status filter
courseSchema.index({ instructor: 1 }); // For instructor queries
courseSchema.index({ coInstructors: 1 }); // For co-instructor queries
courseSchema.index({ status: 1 }); // For status queries
courseSchema.index({ createdBy: 1 }); // For admin dashboard course scope queries

module.exports = mongoose.model('Course', courseSchema);

