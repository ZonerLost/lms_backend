const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { protect, authorize } = require('../middleware/auth');
const MessageNotification = require('../models/MessageNotification');

// @route   GET /api/message-notifications
// @desc    Get all message notifications for logged-in learner
// @access  Private (Learner only)
router.get('/', protect, authorize('learner'), async (req, res) => {
  try {
    const notifications = await MessageNotification.find({
      learnerId: req.user.id,
    })
      .populate('messageId', 'content')
      .populate('chatId', 'title type logo')
      .populate('repliers', 'firstName lastName avatar role')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      data: notifications,
    });
  } catch (error) {
    console.error('Error fetching message notifications:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

// @route   GET /api/message-notifications/unread-count
// @desc    Get unread message notifications count
// @access  Private (Learner only)
router.get('/unread-count', protect, authorize('learner'), async (req, res) => {
  try {
    const unreadCount = await MessageNotification.countDocuments({
      learnerId: req.user.id,
      isRead: false,
    });

    res.status(200).json({
      success: true,
      count: unreadCount,
    });
  } catch (error) {
    console.error('Error fetching unread count:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

// @route   PUT /api/message-notifications/:id/read
// @desc    Mark message notification as read
// @access  Private (Learner only)
router.put('/:id/read', protect, authorize('learner'), async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    const notification = await MessageNotification.findOne({
      _id: id,
      learnerId: req.user.id,
    });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    notification.isRead = true;
    await notification.save();

    res.status(200).json({
      success: true,
      data: notification,
    });
  } catch (error) {
    console.error('Error marking notification as read:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

// @route   PUT /api/message-notifications/:id/archive
// @desc    Archive message notification
// @access  Private (Learner only)
router.put('/:id/archive', protect, authorize('learner'), async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    const notification = await MessageNotification.findOne({
      _id: id,
      learnerId: req.user.id,
    });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    notification.isArchived = true;
    await notification.save();

    res.status(200).json({
      success: true,
      data: notification,
    });
  } catch (error) {
    console.error('Error archiving notification:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

// @route   DELETE /api/message-notifications/:id
// @desc    Delete message notification
// @access  Private (Learner only)
router.delete('/:id', protect, authorize('learner'), async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    const notification = await MessageNotification.findOneAndDelete({
      _id: id,
      learnerId: req.user.id,
    });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    res.status(200).json({
      success: true,
      message: 'Notification deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting notification:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

// @route   PUT /api/message-notifications/mark-all-read
// @desc    Mark all message notifications as read
// @access  Private (Learner only)
router.put('/mark-all-read', protect, authorize('learner'), async (req, res) => {
  try {
    await MessageNotification.updateMany(
      { learnerId: req.user.id, isRead: false },
      { isRead: true }
    );

    res.status(200).json({
      success: true,
      message: 'All notifications marked as read',
    });
  } catch (error) {
    console.error('Error marking all notifications as read:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

module.exports = router;

