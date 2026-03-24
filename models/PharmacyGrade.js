const mongoose = require('mongoose');

const pharmacyGradeSchema = new mongoose.Schema({
  submission: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'PharmacySubmission',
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
  moduleItemId: {
    type: String,
    required: false, // For embedded quizzes/assignments from modules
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
  attemptNumber: {
    type: Number,
    default: 1,
    min: [1, 'Attempt number must be at least 1'],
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

// Validation: Either assignment or quiz or moduleItemId must be provided
pharmacyGradeSchema.pre('validate', function (next) {
  if (!this.assignment && !this.quiz && !this.moduleItemId) {
    return next(new Error('Either assignment, quiz, or moduleItemId must be provided'));
  }
  if (this.assignment && this.quiz) {
    return next(new Error('Cannot have both assignment and quiz'));
  }
  next();
});

// Update the updatedAt field before saving
pharmacyGradeSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// Indexes for faster queries
pharmacyGradeSchema.index({ submission: 1 }, { unique: true }); // One grade per submission
pharmacyGradeSchema.index({ learner: 1 });
pharmacyGradeSchema.index({ course: 1 });
pharmacyGradeSchema.index({ pharmacy: 1 });
pharmacyGradeSchema.index({ assignment: 1 });
pharmacyGradeSchema.index({ quiz: 1 });
pharmacyGradeSchema.index({ instructor: 1 });
pharmacyGradeSchema.index({ createdAt: -1 });

module.exports = mongoose.model('PharmacyGrade', pharmacyGradeSchema);
