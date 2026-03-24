const express = require('express');
const mongoose = require('mongoose');
const { protect, authorize } = require('../middleware/auth');
const LearnerNotification = require('../models/LearnerNotification');

const router = express.Router();

// GET /api/learner-notifications
// Get all notifications for the logged-in learner
router.get('/', protect, authorize('learner'), async (req, res) => {
  try {
    const { isRead, type, limit = 20, page = 1 } = req.query;

    const query = {
      $or: [
        { learnerId: req.user.id },
        { learnerIds: req.user.id },
      ],
      isArchived: false,
    };

    if (isRead !== undefined) {
      query.isRead = isRead === 'true';
    }

    if (type) {
      query.type = type;
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const notifications = await LearnerNotification.find(query)
      .populate('courseId', 'name code thumbnail')
      .sort({ createdAt: -1 })
      .limit(parseInt(limit))
      .skip(skip)
      .lean();

    // Add computed isRead field for bulk notifications
    const learnerIdStr = req.user.id.toString();
    const notificationsWithReadStatus = notifications.map((notification) => {
      // For bulk notifications, check if learner is in readBy array
      if (notification.learnerIds && notification.learnerIds.length > 0) {
        const isRead = notification.readBy && notification.readBy.some(
          (r) => r.learnerId && r.learnerId.toString() === learnerIdStr
        );
        return {
          ...notification,
          isRead: isRead || false,
        };
      }
      // For individual notifications, use existing isRead field
      return notification;
    });

    const total = await LearnerNotification.countDocuments(query);

    res.status(200).json({
      success: true,
      data: notificationsWithReadStatus,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (error) {
    console.error('Error fetching notifications:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

// GET /api/learner-notifications/unread-count
// Get unread notification count
router.get('/unread-count', protect, authorize('learner'), async (req, res) => {
  try {
    const learnerIdStr = req.user.id.toString();
    
    // Count unread notifications
    // For individual: isRead = false
    // For bulk: learner not in readBy array
    const notifications = await LearnerNotification.find({
      $or: [
        { learnerId: req.user.id },
        { learnerIds: req.user.id },
      ],
      isArchived: false,
    }).lean();

    const unreadCount = notifications.filter((notification) => {
      if (notification.learnerIds && notification.learnerIds.length > 0) {
        // Bulk notification: check if learner is in readBy
        const isRead = notification.readBy && notification.readBy.some(
          (r) => r.learnerId && r.learnerId.toString() === learnerIdStr
        );
        return !isRead;
      } else {
        // Individual notification: check isRead field
        return !notification.isRead;
      }
    }).length;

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

// PUT /api/learner-notifications/:id/read
// Mark notification as read
router.put('/:id/read', protect, authorize('learner'), async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    // Find notification - check both individual and bulk
    let notification = await LearnerNotification.findOne({
      _id: id,
      $or: [
        { learnerId: req.user.id },
        { learnerIds: req.user.id },
      ],
    });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    // Handle bulk notification (has learnerIds array)
    if (notification.learnerIds && notification.learnerIds.length > 0) {
      // Check if learner already marked as read
      const learnerIdStr = req.user.id.toString();
      const alreadyRead = notification.readBy && notification.readBy.some(
        (r) => r.learnerId && r.learnerId.toString() === learnerIdStr
      );

      if (!alreadyRead) {
        // Add learner to readBy array
        notification = await LearnerNotification.findByIdAndUpdate(
          id,
          {
            $push: {
              readBy: {
                learnerId: req.user.id,
                readAt: new Date(),
              },
            },
          },
          { new: true }
        );
      }
    } else {
      // Handle individual notification
      notification = await LearnerNotification.findByIdAndUpdate(
        id,
        {
          $set: { isRead: true },
        },
        { new: true }
      );
    }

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

// PUT /api/learner-notifications/:id/archive
// Archive notification
router.put('/:id/archive', protect, authorize('learner'), async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    const notification = await LearnerNotification.findOneAndUpdate(
      {
        _id: id,
        learnerId: req.user.id,
      },
      {
        $set: { isArchived: true },
      },
      { new: true }
    );

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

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

// DELETE /api/learner-notifications/:id
// Delete notification
router.delete('/:id', protect, authorize('learner'), async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    const notification = await LearnerNotification.findOneAndDelete({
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

// PUT /api/learner-notifications/mark-all-read
// Mark all notifications as read
router.put('/mark-all-read', protect, authorize('learner'), async (req, res) => {
  try {
    const result = await LearnerNotification.updateMany(
      {
        learnerId: req.user.id,
        isRead: false,
        isArchived: false,
      },
      {
        $set: { isRead: true },
      }
    );

    res.status(200).json({
      success: true,
      updatedCount: result.modifiedCount,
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

