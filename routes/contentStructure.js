const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const ContentStructure = require('../models/ContentStructure');

// @route   GET /api/content-structure
// @desc    Get content structure
// @access  Private
router.get('/', protect, async (req, res) => {
  try {
    let contentStructure = await ContentStructure.findOne({ createdBy: req.user.id })
      .sort({ createdAt: -1 });

    // If no structure exists, create a default one
    if (!contentStructure) {
      contentStructure = new ContentStructure({
        structure: [],
        createdBy: req.user.id,
        status: 'draft',
      });
      await contentStructure.save();
    }

    res.status(200).json({
      success: true,
      data: contentStructure,
    });
  } catch (error) {
    console.error('Error fetching content structure:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching content structure',
      error: error.message,
    });
  }
});

// @route   POST /api/content-structure
// @desc    Create or update content structure
// @access  Private
router.post('/', protect, async (req, res) => {
  try {
    const { structure, status } = req.body;

    let contentStructure = await ContentStructure.findOne({ createdBy: req.user.id })
      .sort({ createdAt: -1 });

    if (contentStructure) {
      // Update existing structure
      contentStructure.structure = structure || contentStructure.structure;
      contentStructure.updatedBy = req.user.id;
      contentStructure.version += 1;
      if (status) {
        contentStructure.status = status;
      }
      await contentStructure.save();
    } else {
      // Create new structure
      contentStructure = new ContentStructure({
        structure: structure || [],
        createdBy: req.user.id,
        status: status || 'draft',
      });
      await contentStructure.save();
    }

    res.status(200).json({
      success: true,
      message: 'Content structure saved successfully',
      data: contentStructure,
    });
  } catch (error) {
    console.error('Error saving content structure:', error);
    res.status(500).json({
      success: false,
      message: 'Error saving content structure',
      error: error.message,
    });
  }
});

// @route   PUT /api/content-structure/:id
// @desc    Update content structure
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const { structure, status } = req.body;

    const contentStructure = await ContentStructure.findById(req.params.id);

    if (!contentStructure) {
      return res.status(404).json({
        success: false,
        message: 'Content structure not found',
      });
    }

    // Check if user is the creator or admin
    if (contentStructure.createdBy.toString() !== req.user.id && req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this content structure',
      });
    }

    if (structure) {
      contentStructure.structure = structure;
    }
    if (status) {
      contentStructure.status = status;
    }
    contentStructure.updatedBy = req.user.id;
    contentStructure.version += 1;
    await contentStructure.save();

    res.status(200).json({
      success: true,
      message: 'Content structure updated successfully',
      data: contentStructure,
    });
  } catch (error) {
    console.error('Error updating content structure:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating content structure',
      error: error.message,
    });
  }
});

// @route   DELETE /api/content-structure/:id
// @desc    Delete content structure
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const contentStructure = await ContentStructure.findById(req.params.id);

    if (!contentStructure) {
      return res.status(404).json({
        success: false,
        message: 'Content structure not found',
      });
    }

    // Check if user is the creator or admin
    if (contentStructure.createdBy.toString() !== req.user.id && req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this content structure',
      });
    }

    await ContentStructure.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Content structure deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting content structure:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting content structure',
      error: error.message,
    });
  }
});

module.exports = router;

