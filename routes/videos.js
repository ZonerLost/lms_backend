const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const Video = require('../models/Video');
const { body, validationResult } = require('express-validator');

// @route   POST /api/videos
// @desc    Create a new video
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
 
      const video = new Video(videoData);
      await video.save();

      res.status(201).json({
        success: true,
        message: 'Video created successfully',
        data: video,
      });
    } catch (error) {
      console.error('Error creating video:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating video',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/videos
// @desc    Get all videos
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
    const videos = await Video.find(query)
      .select('_id title description tags category videoUrl thumbnail status assignedPharmacies createdAt usageStats')
      .populate('assignedPharmacies', 'organizationName')
      .lean()
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: videos.length,
      data: videos,
    });
  } catch (error) {
    console.error('Error fetching videos:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching videos',
      error: error.message,
    });
  }
});

// @route   GET /api/videos/:id
// @desc    Get a single video by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    const video = await Video.findById(req.params.id)
      .populate('createdBy', 'name email')
      .populate('assignedPharmacies', 'organizationName');

    if (!video) {
      return res.status(404).json({
        success: false,
        message: 'Video not found',
      });
    }

    // Update usage stats
    video.usageStats.totalViews += 1;
    video.usageStats.lastAccessed = new Date();
    await video.save();

    res.status(200).json({
      success: true,
      data: video,
    });
  } catch (error) {
    console.error('Error fetching video:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching video',
      error: error.message,
    });
  }
});

// @route   PUT /api/videos/:id
// @desc    Update a video
// @access  Private
router.put('/:id', protect, async (req, res) => {
  try {
    const video = await Video.findById(req.params.id);

    if (!video) {
      return res.status(404).json({
        success: false,
        message: 'Video not found',
      });
    }

    // Check if user is the creator or admin
    if (video.createdBy.toString() !== req.user.id && req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this video',
      });
    }

    const updatedVideo = await Video.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true }
    )
      .populate('createdBy', 'name email')
      .populate('assignedPharmacies', 'organizationName');

    res.status(200).json({
      success: true,
      message: 'Video updated successfully',
      data: updatedVideo,
    });
  } catch (error) {
    console.error('Error updating video:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating video',
      error: error.message,
    });
  }
});

// @route   DELETE /api/videos/:id
// @desc    Delete a video
// @access  Private
router.delete('/:id', protect, async (req, res) => {
  try {
    const video = await Video.findById(req.params.id);

    if (!video) {
      return res.status(404).json({
        success: false,
        message: 'Video not found',
      });
    }

    // Check if user is the creator or admin
    if (video.createdBy.toString() !== req.user.id && req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this video',
      });
    }

    // TODO: Delete from Cloudinary using videoPublicId and thumbnailPublicId
    // const { deleteFileFromCloudinary } = require('../utils/uploadFileToCloudinary');
    // if (video.videoPublicId) {
    //   await deleteFileFromCloudinary(video.videoPublicId);
    // }
    // if (video.thumbnailPublicId) {
    //   await deleteFileFromCloudinary(video.thumbnailPublicId);
    // }

    await Video.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Video deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting video:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting video',
      error: error.message,
    });
  }
});

// @route   PUT /api/videos/:id/assign-pharmacies
// @desc    Assign video to pharmacies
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

    const video = await Video.findById(req.params.id);

    if (!video) {
      return res.status(404).json({
        success: false,
        message: 'Video not found',
      });
    }

    video.assignedPharmacies = pharmacyIds;
    await video.save();

    const updatedVideo = await Video.findById(req.params.id)
      .populate('assignedPharmacies', 'organizationName');

    res.status(200).json({
      success: true,
      message: 'Pharmacies assigned successfully',
      data: updatedVideo,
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

