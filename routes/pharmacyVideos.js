const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const PharmacyVideo = require('../models/PharmacyVideo');
const { body, validationResult } = require('express-validator');

// @route   POST /api/pharmacy-videos
// @desc    Create a new pharmacy video
// @access  Private
router.post(
  '/',
  protect,
  [
    body('title').trim().notEmpty().withMessage('Title is required'),
    body('videoUrl').notEmpty().withMessage('Video URL is required'),
    body('videoPublicId').notEmpty().withMessage('Video public ID is required'),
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

      const videoData = {
        ...req.body,
        createdBy: req.user.id,
      };

      const video = new PharmacyVideo(videoData);
      await video.save();

      res.status(201).json({
        success: true,
        message: 'Pharmacy video created successfully',
        data: video,
      });
    } catch (error) {
      console.error('Error creating pharmacy video:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating pharmacy video',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/pharmacy-videos
// @desc    Get all pharmacy videos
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
    const videos = await PharmacyVideo.find(query)
      .select('_id title description tags category videoUrl thumbnail order status assignedPharmacies createdAt')
      .populate('assignedPharmacies', 'organizationName')
      .lean()
      .sort({ order: 1, createdAt: -1 });

    res.status(200).json({
      success: true,
      count: videos.length,
      data: videos,
    });
  } catch (error) {
    console.error('Error fetching pharmacy videos:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy videos',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacy-videos/:id
// @desc    Get a single pharmacy video by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    const video = await PharmacyVideo.findById(req.params.id)
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    if (!video) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy video not found',
      });
    }

    res.status(200).json({
      success: true,
      data: video,
    });
  } catch (error) {
    console.error('Error fetching pharmacy video:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching pharmacy video',
      error: error.message,
    });
  }
});

// @route   PUT /api/pharmacy-videos/:id
// @desc    Update a pharmacy video
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const video = await PharmacyVideo.findById(req.params.id);

    if (!video) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy video not found',
      });
    }

    // Check if user is the creator or superadmin
    if (video.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this video',
      });
    }

    const updatedVideo = await PharmacyVideo.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true }
    )
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedPharmacies', 'organizationName');

    res.status(200).json({
      success: true,
      message: 'Pharmacy video updated successfully',
      data: updatedVideo,
    });
  } catch (error) {
    console.error('Error updating pharmacy video:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating pharmacy video',
      error: error.message,
    });
  }
});

// @route   DELETE /api/pharmacy-videos/:id
// @desc    Delete a pharmacy video
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const video = await PharmacyVideo.findById(req.params.id);

    if (!video) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy video not found',
      });
    }

    // Check if user is the creator or superadmin
    if (video.createdBy.toString() !== req.user.id && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this video',
      });
    }

    await PharmacyVideo.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Pharmacy video deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting pharmacy video:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting pharmacy video',
      error: error.message,
    });
  }
});

module.exports = router;
