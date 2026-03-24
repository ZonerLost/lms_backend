const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const ImportCourseNotification = require('../models/ImportCourseNotification');

// @route   GET /api/import-course-notifications
// @desc    Get all import course notifications for super admin
// @access  Private (Super Admin only)
router.get('/', protect, authorize('superadmin'), async (req, res) => {
  try {
    const notifications = await ImportCourseNotification.find()
      .populate('courseId', 'name code thumbnail')
      .populate('importedBy', 'firstName lastName email')
      .populate('superAdminCourseId', 'name code')
      .sort({ createdAt: -1 })
      .limit(50); // Limit to last 50 notifications

    res.status(200).json({
      success: true,
      data: notifications,
    });
  } catch (error) {
    console.error('Error fetching import course notifications:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/import-course-notifications/:id/read
// @desc    Mark notification as read
// @access  Private (Super Admin only)
router.put('/:id/read', protect, authorize('superadmin'), async (req, res) => {
  try {
    const notification = await ImportCourseNotification.findById(req.params.id);

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    notification.isRead = true;
    notification.readAt = new Date();
    await notification.save();

    res.status(200).json({
      success: true,
      message: 'Notification marked as read',
      data: notification,
    });
  } catch (error) {
    console.error('Error marking notification as read:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

module.exports = router;

