const mongoose = require('mongoose');

const gradeSchema = new mongoose.Schema({
  submission: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Submission',
    required: [true, 'Submission is required'],
  },
  assignment: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Assignment',
    required: false, // Optional if it's a quiz
  },
  quiz: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Quiz',
    required: false, // Optional if it's an assignment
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
  instructor: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Instructor is required'],
  },
  gradedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Graded by is required'],
  },
  score: {
    type: Number,
    required: [true, 'Score is required'],
    min: [0, 'Score cannot be negative'],
  },
  grade: {
    type: String, // Letter grade (A, B, C, D, F) or points
    required: false,
  },
  feedback: {
    type: String,
    trim: true,
  },
  gradingType: {
    type: String,
    enum: ['points', 'percentage', 'letter'],
    required: [true, 'Grading type is required'],
  },
  maxScore: {
    type: Number,
    required: [true, 'Max score is required'],
    min: [1, 'Max score must be at least 1'],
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
gradeSchema.pre('validate', function (next) {
  if (!this.assignment && !this.quiz) {
    return next(new Error('Either assignment or quiz must be provided'));
  }
  if (this.assignment && this.quiz) {
    return next(new Error('Cannot have both assignment and quiz'));
  }
  next();
});

// Update the updatedAt field before saving
gradeSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// Indexes for faster queries
gradeSchema.index({ submission: 1 }, { unique: true }); // One grade per submission
gradeSchema.index({ learner: 1 });
gradeSchema.index({ course: 1 });
gradeSchema.index({ assignment: 1 });
gradeSchema.index({ quiz: 1 });
gradeSchema.index({ instructor: 1 });
gradeSchema.index({ createdAt: -1 });

module.exports = mongoose.model('Grade', gradeSchema);

