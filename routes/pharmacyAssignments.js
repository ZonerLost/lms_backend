const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const PharmacyAssignment = require('../models/PharmacyAssignment');
const { body, validationResult } = require('express-validator');

// @route   POST /api/pharmacy-assignments
// @desc    Create a new pharmacy assignment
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
      const assignmentData = {
        title: req.body.title,
        description: req.body.description || '',
        order: req.body.order || 0,
        status: req.body.status || 'draft',
        createdBy: req.user.id,
      };

      const assignment = new PharmacyAssignment(assignmentData);
      await assignment.save();

      res.status(201).json({
        success: true,
        message: 'Pharmacy assignment created successfully',
        data: assignment,
      });
    } catch (error) {
      console.error('Error creating pharmacy assignment:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating pharmacy assignment',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/pharmacy-assignments
// @desc    Get all pharmacy assignments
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
    const assignments = await PharmacyAssignment.find(query)
      .select('_id title description order status assignedPharmacies instructions dueDate maxPoints submissionTypes rubric createdAt')
      .populate('assignedPharmacies', 'organizationName')
      .lean()
      .sort({ order: 1, createdAt: -1 });

    res.status(200).json({
      success: true,
      count: assignments.length,
      data: assignments,
    });
  } catch (error) {
    console.error('Error fetching pharmacy assignments:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy assignments',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacy-assignments/:id
// @desc    Get a single pharmacy assignment by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    const assignment = await PharmacyAssignment.findById(req.params.id)
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy assignment not found',
      });
    }

    res.status(200).json({
      success: true,
      data: assignment,
    });
  } catch (error) {
    console.error('Error fetching pharmacy assignment:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy assignment',
      error: error.message,
    });
  }
});

// @route   PUT /api/pharmacy-assignments/:id
// @desc    Update a pharmacy assignment
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const assignment = await PharmacyAssignment.findById(req.params.id);

    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy assignment not found',
      });
    }

    // Check if user is the creator or superadmin
    if (assignment.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this assignment',
      });
    }

    // Only update title and description - ignore all other fields
    const updateData = {
      title: req.body.title,
      description: req.body.description !== undefined ? req.body.description : assignment.description,
      order: req.body.order !== undefined ? req.body.order : assignment.order,
      status: req.body.status !== undefined ? req.body.status : assignment.status,
    };

    const updatedAssignment = await PharmacyAssignment.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true, runValidators: true }
    )
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    res.status(200).json({
      success: true,
      message: 'Pharmacy assignment updated successfully',
      data: updatedAssignment,
    });
  } catch (error) {
    console.error('Error updating pharmacy assignment:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating pharmacy assignment',
      error: error.message,
    });
  }
});

// @route   DELETE /api/pharmacy-assignments/:id
// @desc    Delete a pharmacy assignment
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const assignment = await PharmacyAssignment.findById(req.params.id);

    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy assignment not found',
      });
    }

    // Check if user is the creator or superadmin
    if (assignment.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this assignment',
      });
    }

    await PharmacyAssignment.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Pharmacy assignment deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting pharmacy assignment:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting pharmacy assignment',
      error: error.message,
    });
  }
});

module.exports = router;
