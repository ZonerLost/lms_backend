const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const PharmacyTextLesson = require('../models/PharmacyTextLesson');
const { body, validationResult } = require('express-validator');

// @route   POST /api/pharmacy-text-lessons
// @desc    Create a new pharmacy text lesson
// @access  Private
router.post(
  '/',
  protect,
  [
    body('title').trim().notEmpty().withMessage('Title is required'),
    body('content').trim().notEmpty().withMessage('Content is required'),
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

      const textLessonData = {
        ...req.body,
        createdBy: req.user.id,
      };

      const textLesson = new PharmacyTextLesson(textLessonData);
      await textLesson.save();

      res.status(201).json({
        success: true,
        message: 'Pharmacy text lesson created successfully',
        data: textLesson,
      });
    } catch (error) {
      console.error('Error creating pharmacy text lesson:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating pharmacy text lesson',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/pharmacy-text-lessons
// @desc    Get all pharmacy text lessons
// @access  Private
router.get('/', protect, async (req, res) => {
  try {
    const { search, status, pharmacyId } = req.query;
    const query = {};

    // Search filter
    if (search) {
      query.$text = { $search: search };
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
    const textLessons = await PharmacyTextLesson.find(query)
      .select('_id title description content order status assignedPharmacies createdAt')
      .populate('assignedPharmacies', 'organizationName')
      .lean()
      .sort({ order: 1, createdAt: -1 });

    res.status(200).json({
      success: true,
      count: textLessons.length,
      data: textLessons,
    });
  } catch (error) {
    console.error('Error fetching pharmacy text lessons:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy text lessons',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacy-text-lessons/:id
// @desc    Get a single pharmacy text lesson by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    const textLesson = await PharmacyTextLesson.findById(req.params.id)
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    if (!textLesson) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy text lesson not found',
      });
    }

    res.status(200).json({
      success: true,
      data: textLesson,
    });
  } catch (error) {
    console.error('Error fetching pharmacy text lesson:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy text lesson',
      error: error.message,
    });
  }
});

// @route   PUT /api/pharmacy-text-lessons/:id
// @desc    Update a pharmacy text lesson
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const textLesson = await PharmacyTextLesson.findById(req.params.id);

    if (!textLesson) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy text lesson not found',
      });
    }

    // Check if user is the creator or superadmin
    if (textLesson.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this text lesson',
      });
    }

    const updatedTextLesson = await PharmacyTextLesson.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true }
    )
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    res.status(200).json({
      success: true,
      message: 'Pharmacy text lesson updated successfully',
      data: updatedTextLesson,
    });
  } catch (error) {
    console.error('Error updating pharmacy text lesson:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating pharmacy text lesson',
      error: error.message,
    });
  }
});

// @route   DELETE /api/pharmacy-text-lessons/:id
// @desc    Delete a pharmacy text lesson
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const textLesson = await PharmacyTextLesson.findById(req.params.id);

    if (!textLesson) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy text lesson not found',
      });
    }

    // Check if user is the creator or superadmin
    if (textLesson.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this text lesson',
      });
    }

    await PharmacyTextLesson.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Pharmacy text lesson deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting pharmacy text lesson:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting pharmacy text lesson',
      error: error.message,
    });
  }
});

module.exports = router;
