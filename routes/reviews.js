const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Review = require('../models/Review');
const { protect } = require('../middleware/auth');

// @route   GET /api/reviews/course/:pharmacyId
// @desc    Get all reviews for a specific course
// @access  Private
router.get('/course/:pharmacyId', protect, async (req, res) => {
  try {
    const { pharmacyId } = req.params;

    // Validate pharmacyId is a valid MongoDB ObjectId
    if (!mongoose.Types.ObjectId.isValid(pharmacyId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid course ID format',
      });
    }

    const reviews = await Review.find({
      pharmacyId: new mongoose.Types.ObjectId(pharmacyId),
      status: 'approved',
    })
      .populate('userId', 'firstName lastName email')
      .sort({ createdAt: -1 });

    // Calculate average ratings (only instructor rating)
    const totalReviews = reviews.length;
    const avgInstructorRating = totalReviews > 0
      ? reviews.reduce((sum, review) => sum + review.instructorRating, 0) / totalReviews
      : 0;

    res.status(200).json({
      success: true,
      data: {
        reviews,
        averageInstructorRating: Math.round(avgInstructorRating * 10) / 10,
        totalReviews,
      },
    });
  } catch (error) {
    console.error('Error fetching reviews:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching reviews',
      error: error.message,
    });
  }
});

// @route   GET /api/reviews/module/:moduleId
// @desc    Get all reviews for a specific module (kept for backward compatibility)
// @access  Private
router.get('/module/:moduleId', protect, async (req, res) => {
  try {
    const { moduleId } = req.params;
    const { pharmacyId } = req.query;

    if (!pharmacyId) {
      return res.status(400).json({
        success: false,
        message: 'Pharmacy ID is required',
      });
    }

    const reviews = await Review.find({
      moduleId,
      pharmacyId,
      status: 'approved',
    })
      .populate('userId', 'firstName lastName email')
      .sort({ createdAt: -1 });

    // Calculate average ratings (only instructor rating)
    const totalReviews = reviews.length;
    const avgInstructorRating = totalReviews > 0
      ? reviews.reduce((sum, review) => sum + review.instructorRating, 0) / totalReviews
      : 0;

    res.status(200).json({
      success: true,
      data: {
        reviews,
        averageInstructorRating: Math.round(avgInstructorRating * 10) / 10,
        totalReviews,
      },
    });
  } catch (error) {
    console.error('Error fetching reviews:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching reviews',
      error: error.message,
    });
  }
});

// @route   POST /api/reviews
// @desc    Create a new review (course-level)
// @access  Private
router.post('/', protect, async (req, res) => {
  try {
    const { moduleId, pharmacyId, instructorRating, review } = req.body;

    // Validation - pharmacyId, instructorRating, and review are required
    if (!pharmacyId || !instructorRating || !review) {
      return res.status(400).json({
        success: false,
        message: 'Pharmacy ID, rating, and review are required',
      });
    }

    if (instructorRating < 1 || instructorRating > 5) {
      return res.status(400).json({
        success: false,
        message: 'Rating must be between 1 and 5',
      });
    }

    // Check if user already reviewed this course
    const existingReview = await Review.findOne({
      userId: req.user.id,
      pharmacyId,
    });

    if (existingReview) {
      return res.status(400).json({
        success: false,
        message: 'You have already reviewed this course. Please update your existing review.',
      });
    }

    const newReview = new Review({
      moduleId: moduleId || null, // Optional, for backward compatibility
      pharmacyId,
      userId: req.user.id,
      rating: instructorRating, // Use instructorRating as the main rating
      instructorRating,
      review,
      status: 'approved', // Auto-approve for now
    });

    await newReview.save();

    // Populate user data
    await newReview.populate('userId', 'firstName lastName email');

    res.status(201).json({
      success: true,
      message: 'Review submitted successfully',
      data: newReview,
    });
  } catch (error) {
    console.error('Error creating review:', error);
    
    // Handle duplicate key error
    if (error.code === 11000) {
      return res.status(400).json({
        success: false,
        message: 'You have already reviewed this course. Please update your existing review.',
      });
    }

    res.status(500).json({
      success: false,
      message: 'Error creating review',
      error: error.message,
    });
  }
});

// @route   PUT /api/reviews/:id
// @desc    Update a review
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const { instructorRating, review } = req.body;

    const reviewDoc = await Review.findById(req.params.id);

    if (!reviewDoc) {
      return res.status(404).json({
        success: false,
        message: 'Review not found',
      });
    }

    // Check if user owns this review
    if (reviewDoc.userId.toString() !== req.user.id) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this review',
      });
    }

    if (instructorRating !== undefined) {
      if (instructorRating < 1 || instructorRating > 5) {
        return res.status(400).json({
          success: false,
          message: 'Rating must be between 1 and 5',
        });
      }
      reviewDoc.instructorRating = instructorRating;
      reviewDoc.rating = instructorRating; // Update rating field as well
    }

    if (review !== undefined) {
      reviewDoc.review = review;
    }

    await reviewDoc.save();
    await reviewDoc.populate('userId', 'firstName lastName email');

    res.status(200).json({
      success: true,
      message: 'Review updated successfully',
      data: reviewDoc,
    });
  } catch (error) {
    console.error('Error updating review:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating review',
      error: error.message,
    });
  }
});

// @route   DELETE /api/reviews/:id
// @desc    Delete a review
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const review = await Review.findById(req.params.id);

    if (!review) {
      return res.status(404).json({
        success: false,
        message: 'Review not found',
      });
    }

    // Check if user owns this review
    if (review.userId.toString() !== req.user.id) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this review',
      });
    }

    await Review.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Review deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting review:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting review',
      error: error.message,
    });
  }
});

module.exports = router;

