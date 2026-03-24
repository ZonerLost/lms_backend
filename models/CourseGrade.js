const mongoose = require('mongoose');

const courseGradeSchema = new mongoose.Schema({
  courseSubmissionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'CourseSubmission',
    required: [true, 'Course submission ID is required'],
    index: true,
  },
  instructorId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Instructor ID is required'],
    index: true,
  },
  learnerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Learner ID is required'],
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
    type: mongoose.Schema.Types.ObjectId,
    required: [true, 'Item ID is required'],
    index: true,
  },
  itemType: {
    type: String,
    enum: ['quiz', 'assignment'],
    required: [true, 'Item type is required'],
    index: true,
  },
  score: {
    type: Number,
    required: false,
  },
  grade: {
    type: String,
    required: false,
  },
  feedback: {
    type: String,
    trim: true,
    required: false,
  },
  totalPoints: {
    type: Number,
    required: false,
  },
  pointsEarned: {
    type: Number,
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
courseGradeSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// Indexes for faster queries
courseGradeSchema.index({ courseSubmissionId: 1 });
courseGradeSchema.index({ instructorId: 1, courseId: 1 });
courseGradeSchema.index({ learnerId: 1, courseId: 1 });
courseGradeSchema.index({ courseId: 1, itemId: 1 });
courseGradeSchema.index({ createdAt: -1 });

module.exports = mongoose.model('CourseGrade', courseGradeSchema);

