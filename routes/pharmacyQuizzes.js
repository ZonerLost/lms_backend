const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const PharmacyQuiz = require('../models/PharmacyQuiz');
const { body, validationResult } = require('express-validator');

// @route   POST /api/pharmacy-quizzes
// @desc    Create a new pharmacy quiz
// @access  Private
router.post(
  '/',
  protect,
  [
    body('title').trim().notEmpty().withMessage('Title is required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      // Only save title and description - ignore all other fields
      const quizData = {
        title: req.body.title,
        description: req.body.description || '',
        order: req.body.order || 0,
        status: req.body.status || 'draft',
        createdBy: req.user.id,
      };

      const quiz = new PharmacyQuiz(quizData);
      await quiz.save();

      res.status(201).json({
        success: true,
        message: 'Pharmacy quiz created successfully',
        data: quiz,
      });
    } catch (error) {
      console.error('Error creating pharmacy quiz:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating pharmacy quiz',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/pharmacy-quizzes
// @desc    Get all pharmacy quizzes
// @access  Private
router.get('/', protect, async (req, res) => {
  try {
    const { search, status, pharmacyId } = req.query;
    const query = {};

    // Search filter
    if (search) {
      query.$or = [
        { title: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
      ];
    }

    // Status filter
    if (status) {
      query.status = status;
    }

    // Pharmacy filter
    if (pharmacyId) {
      query.assignedPharmacies = pharmacyId;
    }

    // Use lean() for faster queries, limit populate to essential fields only
    const quizzes = await PharmacyQuiz.find(query)
      .select('_id title description order status assignedPharmacies instructions submissionSettings gradingSettings totalPoints dueDate questions createdAt')
      .populate('assignedPharmacies', 'organizationName')
      .lean()
      .sort({ order: 1, createdAt: -1 });

    res.status(200).json({
      success: true,
      count: quizzes.length,
      data: quizzes,
    });
  } catch (error) {
    console.error('Error fetching pharmacy quizzes:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy quizzes',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacy-quizzes/:id
// @desc    Get a single pharmacy quiz by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    const quiz = await PharmacyQuiz.findById(req.params.id)
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    if (!quiz) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy quiz not found',
      });
    }

    res.status(200).json({
      success: true,
      data: quiz,
    });
  } catch (error) {
    console.error('Error fetching pharmacy quiz:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy quiz',
      error: error.message,
    });
  }
});

// @route   PUT /api/pharmacy-quizzes/:id
// @desc    Update a pharmacy quiz
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const quiz = await PharmacyQuiz.findById(req.params.id);

    if (!quiz) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy quiz not found',
      });
    }

    // Check if user is the creator or superadmin
    if (quiz.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this quiz',
      });
    }

    // Only update title and description - ignore all other fields
    const updateData = {
      title: req.body.title,
      description: req.body.description !== undefined ? req.body.description : quiz.description,
      order: req.body.order !== undefined ? req.body.order : quiz.order,
      status: req.body.status !== undefined ? req.body.status : quiz.status,
    };

    const updatedQuiz = await PharmacyQuiz.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true, runValidators: true }
    )
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    res.status(200).json({
      success: true,
      message: 'Pharmacy quiz updated successfully',
      data: updatedQuiz,
    });
  } catch (error) {
    console.error('Error updating pharmacy quiz:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating pharmacy quiz',
      error: error.message,
    });
  }
});

// @route   DELETE /api/pharmacy-quizzes/:id
// @desc    Delete a pharmacy quiz
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const quiz = await PharmacyQuiz.findById(req.params.id);

    if (!quiz) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy quiz not found',
      });
    }

    // Check if user is the creator or superadmin
    if (quiz.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this quiz',
      });
    }

    await PharmacyQuiz.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Pharmacy quiz deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting pharmacy quiz:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting pharmacy quiz',
      error: error.message,
    });
  }
});

module.exports = router;
