const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const Document = require('../models/Document');
const { body, validationResult } = require('express-validator');

// @route   POST /api/documents
// @desc    Create a new document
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

      const document = new Document(documentData);
      await document.save();

      res.status(201).json({
        success: true,
        message: 'Document created successfully',
        data: document,
      });
    } catch (error) {
      console.error('Error creating document:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating document',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/documents
// @desc    Get all documents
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
    const documents = await Document.find(query)
      .select('_id title description tags category fileUrl fileType status assignedPharmacies createdAt usageStats')
      .populate('assignedPharmacies', 'organizationName')
      .lean()
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: documents.length,
      data: documents,
    });
  } catch (error) {
    console.error('Error fetching documents:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching documents',
      error: error.message,
    });
  }
});

// @route   GET /api/documents/:id
// @desc    Get a single document by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    const document = await Document.findById(req.params.id)
      .populate('createdBy', 'name email')
      .populate('assignedPharmacies', 'organizationName');

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    // Update usage stats
    document.usageStats.totalViews += 1;
    document.usageStats.lastAccessed = new Date();
    await document.save();

    res.status(200).json({
      success: true,
      data: document,
    });
  } catch (error) {
    console.error('Error fetching document:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching document',
      error: error.message,
    });
  }
});

// @route   PUT /api/documents/:id
// @desc    Update a document
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const document = await Document.findById(req.params.id);

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    // Check if user is the creator or admin
    if (document.createdBy.toString() !== req.user.id && req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this document',
      });
    }

    const updatedDocument = await Document.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true }
    )
      .populate('createdBy', 'name email')
      .populate('assignedPharmacies', 'organizationName');

    res.status(200).json({
      success: true,
      message: 'Document updated successfully',
      data: updatedDocument,
    });
  } catch (error) {
    console.error('Error updating document:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating document',
      error: error.message,
    });
  }
});

// @route   DELETE /api/documents/:id
// @desc    Delete a document
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const document = await Document.findById(req.params.id);

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    // Check if user is the creator or admin
    if (document.createdBy.toString() !== req.user.id && req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this document',
      });
    }

    // TODO: Delete from Cloudinary using filePublicId
    // const { deleteFileFromCloudinary } = require('../utils/uploadFileToCloudinary');
    // if (document.filePublicId) {
    //   await deleteFileFromCloudinary(document.filePublicId);
    // }

    await Document.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Document deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting document:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting document',
      error: error.message,
    });
  }
});

// @route   PUT /api/documents/:id/assign-pharmacies
// @desc    Assign document to pharmacies
// @access  Private
router.put('/:id/assign-pharmacies', protect, async (req, res) => {
  try {
    const { pharmacyIds } = req.body;

    if (!Array.isArray(pharmacyIds)) {
      return res.status(400).json({
        success: false,
        message: 'pharmacyIds must be an array',
      });
    }

    const document = await Document.findById(req.params.id);

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    document.assignedPharmacies = pharmacyIds;
    await document.save();

    const updatedDocument = await Document.findById(req.params.id)
      .populate('assignedPharmacies', 'organizationName');

    res.status(200).json({
      success: true,
      message: 'Pharmacies assigned successfully',
      data: updatedDocument,
    });
  } catch (error) {
    console.error('Error assigning pharmacies:', error);
    res.status(500).json({
      success: false,
      message: 'Error assigning pharmacies',
      error: error.message,
    });
  }
});

module.exports = router;

