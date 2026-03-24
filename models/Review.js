const mongoose = require('mongoose');

const reviewSchema = new mongoose.Schema({
  moduleId: {
    type: String,
    required: false, // Made optional for course-level reviews
    index: true,
  },
  pharmacyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Pharmacy',
    required: [true, 'Pharmacy ID is required'],
    index: true,
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'User ID is required'],
    index: true,
  },
  rating: {
    type: Number,
    default: null, // Optional, will use instructorRating value
    min: 1,
    max: 5,
  },
  instructorRating: {
    type: Number,
    required: [true, 'Rating is required'],
    min: 1,
    max: 5,
  },
  review: {
    type: String,
    required: [true, 'Review text is required'],
    trim: true,
  },
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected'],
    default: 'approved',
  },
}, {
  timestamps: true,
});

// Index for faster queries
reviewSchema.index({ moduleId: 1, pharmacyId: 1 });
reviewSchema.index({ userId: 1, pharmacyId: 1 }); // Prevent duplicate reviews from same user for same course

// Prevent duplicate reviews - one review per user per course
reviewSchema.index({ userId: 1, pharmacyId: 1 }, { unique: true });

module.exports = mongoose.model('Review', reviewSchema);

