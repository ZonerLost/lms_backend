const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const PharmacyDocument = require('../models/PharmacyDocument');
const { body, validationResult } = require('express-validator');

// @route   POST /api/pharmacy-documents
// @desc    Create a new pharmacy document
// @access  Private
router.post(
  '/',
  protect,
  [
    body('title').trim().notEmpty().withMessage('Title is required'),
    body('fileUrl').notEmpty().withMessage('File URL is required'),
    body('filePublicId').notEmpty().withMessage('File public ID is required'),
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

      const documentData = {
        ...req.body,
        createdBy: req.user.id,
      };

      const document = new PharmacyDocument(documentData);
      await document.save();

      res.status(201).json({
        success: true,
        message: 'Pharmacy document created successfully',
        data: document,
      });
    } catch (error) {
      console.error('Error creating pharmacy document:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating pharmacy document',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/pharmacy-documents
// @desc    Get all pharmacy documents
// @access  Private
router.get('/', protect, async (req, res) => {
  try {
    const { search, category, status, pharmacyId } = req.query;
    const query = {};

    // Search filter
    if (search) {
      query.$text = { $search: search };
    }

    // Category filter
    if (category) {
      query.category = category;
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
    const documents = await PharmacyDocument.find(query)
      .select('_id title description tags category fileUrl fileType order status assignedPharmacies createdAt')
      .populate('assignedPharmacies', 'organizationName')
      .lean()
      .sort({ order: 1, createdAt: -1 });

    res.status(200).json({
      success: true,
      count: documents.length,
      data: documents,
    });
  } catch (error) {
    console.error('Error fetching pharmacy documents:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy documents',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacy-documents/:id
// @desc    Get a single pharmacy document by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    const document = await PharmacyDocument.findById(req.params.id)
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy document not found',
      });
    }

    res.status(200).json({
      success: true,
      data: document,
    });
  } catch (error) {
    console.error('Error fetching pharmacy document:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy document',
      error: error.message,
    });
  }
});

// @route   PUT /api/pharmacy-documents/:id
// @desc    Update a pharmacy document
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const document = await PharmacyDocument.findById(req.params.id);

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy document not found',
      });
    }

    // Check if user is the creator or superadmin
    if (document.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this document',
      });
    }

    const updatedDocument = await PharmacyDocument.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true }
    )
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    res.status(200).json({
      success: true,
      message: 'Pharmacy document updated successfully',
      data: updatedDocument,
    });
  } catch (error) {
    console.error('Error updating pharmacy document:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating pharmacy document',
      error: error.message,
    });
  }
});

// @route   DELETE /api/pharmacy-documents/:id
// @desc    Delete a pharmacy document
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const document = await PharmacyDocument.findById(req.params.id);

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy document not found',
      });
    }

    // Check if user is the creator or superadmin
    if (document.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this document',
      });
    }

    await PharmacyDocument.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Pharmacy document deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting pharmacy document:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting pharmacy document',
      error: error.message,
    });
  }
});

module.exports = router;
