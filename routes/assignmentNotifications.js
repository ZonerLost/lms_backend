const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const { protect, authorize } = require('../middleware/auth');
const AssignmentNotification = require('../models/AssignmentNotification');
const Course = require('../models/Course');
const CourseEnrollment = require('../models/CourseEnrollment');
const { uploadFileToCloudinary } = require('../utils/uploadFileToCloudinary');
const { emitAssignmentQuizNotification } = require('../utils/notificationService');

const router = express.Router();

// Configure multer to store files in memory
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit for images
  },
  fileFilter: (req, file, cb) => {
    // Allow only images
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'), false);
    }
  },
});

// @route   POST /api/notifications/assignment-quiz
// @desc    Create assignment/quiz notification
// @access  Private (Instructor only)
router.post('/assignment-quiz', protect, authorize('instructor'), upload.single('image'), async (req, res) => {
  try {
    const { title, description, type, itemId, receiverType, selectedLearnerIds } = req.body;

    // Validation
    if (!title || !type || !itemId || !receiverType) {
      return res.status(400).json({
        success: false,
        message: 'Title, type, itemId, and receiverType are required',
      });
    }

    if (type !== 'assignment' && type !== 'quiz') {
      return res.status(400).json({
        success: false,
        message: 'Type must be either "assignment" or "quiz"',
      });
    }

    if (receiverType !== 'all' && receiverType !== 'specific') {
      return res.status(400).json({
        success: false,
        message: 'ReceiverType must be either "all" or "specific"',
      });
    }

    if (receiverType === 'specific' && (!selectedLearnerIds || selectedLearnerIds.length === 0)) {
      return res.status(400).json({
        success: false,
        message: 'SelectedLearnerIds is required when receiverType is "specific"',
      });
    }

    // Validate itemId
    if (!mongoose.Types.ObjectId.isValid(itemId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid itemId',
      });
    }

    // Find the course that contains this item
    let course = null;
    let courseId = null;
    let itemFound = false;
    let itemTitle = null;

    // Find course by searching through modules
    const courses = await Course.find({
      instructor: req.user.id,
      status: 'Published',
    }).select('_id name code modules');

    for (const courseDoc of courses) {
      if (!courseDoc.modules || !Array.isArray(courseDoc.modules)) continue;

      for (const module of courseDoc.modules) {
        const items = type === 'assignment' ? module.assignments : module.quizzes;
        if (items && Array.isArray(items)) {
          const found = items.find(
            (item) => item._id && item._id.toString() === itemId.toString()
          );
          if (found) {
            course = courseDoc;
            courseId = courseDoc._id;
            itemTitle = found.title || null;
            itemFound = true;
            break;
          }
        }
      }
      if (itemFound) break;
    }

    if (!itemFound || !course) {
      return res.status(404).json({
        success: false,
        message: 'Assignment/Quiz not found or you do not have access to it',
      });
    }

    // Get recipient learner IDs
    let recipientIds = [];

    if (receiverType === 'all') {
      // Fetch all active enrolled learners for this course
      const enrollments = await CourseEnrollment.find({
        course: courseId,
        status: 'active',
      })
        .populate('user', '_id role')
        .select('user');

      recipientIds = enrollments
        .filter((enrollment) => enrollment.user && enrollment.user.role === 'learner')
        .map((enrollment) => enrollment.user._id);
    } else {
      // Use selected learners
      let parsedLearnerIds = [];
      try {
        parsedLearnerIds = typeof selectedLearnerIds === 'string' 
          ? JSON.parse(selectedLearnerIds) 
          : selectedLearnerIds;
      } catch (e) {
        return res.status(400).json({
          success: false,
          message: 'Invalid selectedLearnerIds format',
        });
      }

      // Validate that all selected learners are enrolled and active
      const enrollments = await CourseEnrollment.find({
        course: courseId,
        status: 'active',
        user: { $in: parsedLearnerIds },
      })
        .populate('user', '_id role')
        .select('user');

      recipientIds = enrollments
        .filter((enrollment) => enrollment.user && enrollment.user.role === 'learner')
        .map((enrollment) => enrollment.user._id);

      if (recipientIds.length !== parsedLearnerIds.length) {
        return res.status(400).json({
          success: false,
          message: 'Some selected learners are not enrolled or not active in this course',
        });
      }
    }

    if (recipientIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No eligible learners found for this notification',
      });
    }

    // Upload image to Cloudinary if provided
    let imageData = null;
    if (req.file) {
      try {
        const result = await uploadFileToCloudinary(
          req.file.buffer,
          'lms-notifications',
          'image'
        );
        imageData = {
          url: result.secure_url,
          publicId: result.public_id,
        };
      } catch (uploadError) {
        console.error('Error uploading image to Cloudinary:', uploadError);
        return res.status(500).json({
          success: false,
          message: 'Error uploading image',
          error: uploadError.message,
        });
      }
    }

    // Create link with query parameters
    const link = `/learner-dashboard/course-details/${courseId}?itemId=${itemId}&itemType=${type}`;

    // Create users array with initial read status
    const users = recipientIds.map((userId) => ({
      userId,
      isRead: false,
      readAt: null,
    }));

    // Create notification
    const notification = await AssignmentNotification.create({
      itemId,
      itemType: type,
      itemTitle: itemTitle || null,
      courseId,
      title,
      description: description || '',
      image: imageData,
      instructorId: req.user.id,
      users,
      link,
    });

    // Emit Socket.IO notifications
    emitAssignmentQuizNotification(recipientIds, notification);

    res.status(201).json({
      success: true,
      message: 'Notification created and sent successfully',
      data: notification,
    });
  } catch (error) {
    console.error('Error creating assignment/quiz notification:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/notifications/assignment-quiz
// @desc    Get assignment/quiz notifications for logged-in learner
// @access  Private (Learner only)
router.get('/assignment-quiz', protect, authorize('learner'), async (req, res) => {
  try {
    const { isRead, type, page = 1, limit = 20 } = req.query;

    const query = {
      'users.userId': req.user.id,
      isArchived: false,
    };

    if (type && (type === 'assignment' || type === 'quiz')) {
      query.itemType = type;
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const notifications = await AssignmentNotification.find(query)
      .populate('courseId', 'name code')
      .populate('instructorId', 'firstName lastName')
      .sort({ createdAt: -1 })
      .lean();

    // Format response with read status
    const learnerIdStr = req.user.id.toString();
    let formattedNotifications = notifications.map((notification) => {
      const userEntry = notification.users.find(
        (u) => u.userId && u.userId.toString() === learnerIdStr
      );
      return {
        ...notification,
        isRead: userEntry ? userEntry.isRead : false,
        readAt: userEntry ? userEntry.readAt : null,
      };
    });

    // Filter by read status if specified
    if (isRead !== undefined) {
      formattedNotifications = formattedNotifications.filter(
        (notification) => notification.isRead === (isRead === 'true')
      );
    }

    const total = formattedNotifications.length;
    const paginatedNotifications = formattedNotifications.slice(skip, skip + parseInt(limit));

    res.status(200).json({
      success: true,
      data: paginatedNotifications,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (error) {
    console.error('Error fetching assignment/quiz notifications:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

// @route   PUT /api/notifications/assignment-quiz/:notificationId/read
// @desc    Mark notification as read for logged-in learner
// @access  Private (Learner only)
router.put('/assignment-quiz/:notificationId/read', protect, authorize('learner'), async (req, res) => {
  try {
    const { notificationId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(notificationId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    // Find notification where learner is in users array
    const notification = await AssignmentNotification.findOne({
      _id: notificationId,
      'users.userId': req.user.id,
    });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    // Update user's read status
    const userIndex = notification.users.findIndex(
      (u) => u.userId && u.userId.toString() === req.user.id.toString()
    );

    if (userIndex !== -1) {
      notification.users[userIndex].isRead = true;
      notification.users[userIndex].readAt = new Date();
      await notification.save();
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

// @route   GET /api/notifications/assignment-quiz/unread-count
// @desc    Get unread assignment/quiz notification count
// @access  Private (Learner only)
router.get('/assignment-quiz/unread-count', protect, authorize('learner'), async (req, res) => {
  try {
    const notifications = await AssignmentNotification.find({
      'users.userId': req.user.id,
      isArchived: false,
    }).lean();

    const learnerIdStr = req.user.id.toString();
    const unreadCount = notifications.filter((notification) => {
      const userEntry = notification.users.find(
        (u) => u.userId && u.userId.toString() === learnerIdStr
      );
      return userEntry ? !userEntry.isRead : false;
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

// @route   GET /api/notifications/assignment-quiz/sent
// @desc    Get all notifications sent by the logged-in instructor
// @access  Private (Instructor only)
router.get('/assignment-quiz/sent', protect, authorize('instructor'), async (req, res) => {
  try {
    const notifications = await AssignmentNotification.find({
      instructorId: req.user.id,
    })
      .populate('courseId', 'name code')
      .populate('instructorId', 'firstName lastName email')
      .sort({ createdAt: -1 })
      .lean();

    // Transform notifications to include recipient count
    const transformedNotifications = notifications.map((notification) => {
      return {
        ...notification,
        recipientCount: notification.users ? notification.users.length : 0,
      };
    });

    res.status(200).json({
      success: true,
      data: transformedNotifications,
    });
  } catch (error) {
    console.error('Error fetching sent notifications:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

// @route   PUT /api/notifications/assignment-quiz/:notificationId/archive
// @desc    Archive notification (instructor only, must be creator)
// @access  Private (Instructor only)
router.put('/assignment-quiz/:notificationId/archive', protect, authorize('instructor'), async (req, res) => {
  try {
    const { notificationId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(notificationId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    const notification = await AssignmentNotification.findOneAndUpdate(
      {
        _id: notificationId,
        instructorId: req.user.id,
      },
      {
        isArchived: true,
      },
      {
        new: true,
        runValidators: true,
      }
    );

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found or you are not authorized to archive it',
      });
    }

    res.status(200).json({
      success: true,
      message: 'Notification archived successfully',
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

// @route   PUT /api/notifications/assignment-quiz/:notificationId/unarchive
// @desc    Unarchive notification (instructor only, must be creator)
// @access  Private (Instructor only)
router.put('/assignment-quiz/:notificationId/unarchive', protect, authorize('instructor'), async (req, res) => {
  try {
    const { notificationId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(notificationId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    const notification = await AssignmentNotification.findOneAndUpdate(
      {
        _id: notificationId,
        instructorId: req.user.id,
      },
      {
        isArchived: false,
      },
      {
        new: true,
        runValidators: true,
      }
    );

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found or you are not authorized to unarchive it',
      });
    }

    res.status(200).json({
      success: true,
      message: 'Notification unarchived successfully',
      data: notification,
    });
  } catch (error) {
    console.error('Error unarchiving notification:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Server error',
    });
  }
});

// @route   DELETE /api/notifications/assignment-quiz/:notificationId
// @desc    Delete notification (instructor only, must be creator)
// @access  Private (Instructor only)
router.delete('/assignment-quiz/:notificationId', protect, authorize('instructor'), async (req, res) => {
  try {
    const { notificationId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(notificationId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification ID',
      });
    }

    const notification = await AssignmentNotification.findOneAndDelete({
      _id: notificationId,
      instructorId: req.user.id,
    });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found or you are not authorized to delete it',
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

module.exports = router;

