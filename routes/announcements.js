const express = require('express');
const router = express.Router();
const Announcement = require('../models/Announcement');
const { protect } = require('../middleware/auth');

// @route   POST /api/announcements
// @desc    Create a new announcement
// @access  Private (Instructor/Admin)
router.post('/', protect, async (req, res) => {
  try {
    const { title, content, moduleId, pharmacyId, isPinned, attachments, status } = req.body;

    // Validation
    if (!title || !content || !moduleId || !pharmacyId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide title, content, moduleId, and pharmacyId',
      });
    }

    // Check if user has permission (instructor or admin)
    if (req.user.role !== 'instructor' && req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Only instructors and admins can create announcements',
      });
    }

    const announcement = new Announcement({
      title,
      content,
      moduleId,
      pharmacyId,
      createdBy: req.user.id,
      isPinned: isPinned || false,
      attachments: attachments || [],
      status: status || 'published',
    });

    await announcement.save();
    
    // Populate createdBy, moduleId, and pharmacyId for response
    await announcement.populate('createdBy', 'firstName lastName name email');
    await announcement.populate('moduleId', 'title id');
    await announcement.populate('pharmacyId', 'organizationName');

    res.status(201).json({
      success: true,
      message: 'Announcement created successfully',
      data: announcement,
    });
  } catch (error) {
    console.error('Error creating announcement:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/announcements/module/:moduleId
// @desc    Get all announcements for a specific module and pharmacy
// @access  Private
router.get('/module/:moduleId', protect, async (req, res) => {
  try {
    const { moduleId } = req.params;
    const { status, pharmacyId } = req.query;

    // Build query - require both moduleId and pharmacyId
    const query = { moduleId };
    
    // pharmacyId is required
    if (!pharmacyId) {
      return res.status(400).json({
        success: false,
        message: 'pharmacyId is required',
      });
    }
    query.pharmacyId = pharmacyId;
    
    // Filter by status if provided
    if (status) {
      query.status = status;
    } else {
      // Default: only show published announcements for learners
      // Instructors and admins can see all announcements (including drafts)
      if (req.user.role !== 'instructor' && req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        query.status = 'published';
      }
      // If instructor/admin, don't filter by status (show all)
    }

    const announcements = await Announcement.find(query)
      .populate('createdBy', 'firstName lastName name email avatar')
      .populate('moduleId', 'title id')
      .populate('pharmacyId', 'organizationName')
      .sort({ isPinned: -1, createdAt: -1 }); // Pinned first, then by date

    res.json({
      success: true,
      count: announcements.length,
      data: announcements,
    });
  } catch (error) {
    console.error('Error fetching announcements:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/announcements/:id
// @desc    Get a single announcement by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    const announcement = await Announcement.findById(req.params.id)
      .populate('createdBy', 'firstName lastName name email avatar')
      .populate('moduleId', 'title id description')
      .populate('pharmacyId', 'organizationName');

    if (!announcement) {
      return res.status(404).json({
        success: false,
        message: 'Announcement not found',
      });
    }

    res.json({
      success: true,
      data: announcement,
    });
  } catch (error) {
    console.error('Error fetching announcement:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/announcements/:id
// @desc    Update an announcement
// @access  Private (Instructor/Admin/Owner)
router.put('/:id', protect, async (req, res) => {
  try {
    const { title, content, isPinned, attachments, status } = req.body;

    const announcement = await Announcement.findById(req.params.id);

    if (!announcement) {
      return res.status(404).json({
        success: false,
        message: 'Announcement not found',
      });
    }

    // Check if user has permission (owner, instructor, or admin)
    const isOwner = announcement.createdBy.toString() === req.user.id;
    const isAuthorized = req.user.role === 'instructor' || req.user.role === 'admin' || req.user.role === 'superadmin';

    if (!isOwner && !isAuthorized) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this announcement',
      });
    }

    // Update fields
    if (title !== undefined) announcement.title = title;
    if (content !== undefined) announcement.content = content;
    if (isPinned !== undefined) announcement.isPinned = isPinned;
    if (attachments !== undefined) announcement.attachments = attachments;
    if (status !== undefined) announcement.status = status;

    await announcement.save();

    // Populate for response
    await announcement.populate('createdBy', 'firstName lastName name email avatar');
    await announcement.populate('moduleId', 'title id');
    await announcement.populate('pharmacyId', 'organizationName');

    res.json({
      success: true,
      message: 'Announcement updated successfully',
      data: announcement,
    });
  } catch (error) {
    console.error('Error updating announcement:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   DELETE /api/announcements/:id
// @desc    Delete an announcement
// @access  Private (Instructor/Admin/Owner)
router.delete('/:id', protect, async (req, res) => {
  try {
    const announcement = await Announcement.findById(req.params.id);

    if (!announcement) {
      return res.status(404).json({
        success: false,
        message: 'Announcement not found',
      });
    }

    // Check if user has permission (owner, instructor, or admin)
    const isOwner = announcement.createdBy.toString() === req.user.id;
    const isAuthorized = req.user.role === 'instructor' || req.user.role === 'admin' || req.user.role === 'superadmin';

    if (!isOwner && !isAuthorized) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this announcement',
      });
    }

    await announcement.deleteOne();

    res.json({
      success: true,
      message: 'Announcement deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting announcement:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/announcements
// @desc    Get all announcements (with optional filters)
// @access  Private (Instructor/Admin)
router.get('/', protect, async (req, res) => {
  try {
    // Only instructors and admins can see all announcements
    if (req.user.role !== 'instructor' && req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view all announcements',
      });
    }

    const { moduleId, pharmacyId, status, createdBy } = req.query;

    // Build query
    const query = {};
    
    if (moduleId) query.moduleId = moduleId;
    if (pharmacyId) query.pharmacyId = pharmacyId;
    if (status) query.status = status;
    if (createdBy) query.createdBy = createdBy;

    const announcements = await Announcement.find(query)
      .populate('createdBy', 'firstName lastName name email avatar')
      .populate('moduleId', 'title id')
      .populate('pharmacyId', 'organizationName')
      .sort({ isPinned: -1, createdAt: -1 });

    res.json({
      success: true,
      count: announcements.length,
      data: announcements,
    });
  } catch (error) {
    console.error('Error fetching announcements:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

module.exports = router;

