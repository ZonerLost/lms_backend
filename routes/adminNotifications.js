const express = require('express');
const multer = require('multer');
const router = express.Router();
const User = require('../models/User');
const AdminNotification = require('../models/AdminNotification');
const { protect } = require('../middleware/auth');
const { authorize } = require('../middleware/auth');
const { uploadFileToCloudinary, getResourceType } = require('../utils/uploadFileToCloudinary');
const { getIO } = require('../socket/socketInstance');

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB limit
  },
  fileFilter: (req, file, cb) => {
    // Allow images, videos, and documents
    if (
      file.mimetype.startsWith('image/') ||
      file.mimetype.startsWith('video/') ||
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'application/msword' ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      file.mimetype.startsWith('application/')
    ) {
      cb(null, true);
    } else {
      cb(new Error('File type not allowed'), false);
    }
  },
});

// @route   GET /api/admin-notifications/available-users
// @desc    Get all active instructors and learners available for the admin to send notifications to
// @access  Private (Admin only)
// Returns:
//   - All active instructors added by this admin
//   - All active learners added by this admin OR added by any instructor that was added by this admin
router.get('/available-users', protect, authorize('admin'), async (req, res) => {
  try {
    const adminId = req.user._id;

    // Get all active instructors created by this admin
    const instructors = await User.find({
      role: 'instructor',
      createdBy: adminId,
      isActive: true,
    })
      .select('_id firstName lastName email profilePicture employeeId department')
      .sort({ firstName: 1, lastName: 1 });

    // Get all instructor IDs created by this admin
    const instructorIds = instructors.map(inst => inst._id);

    // Get all active learners created by this admin OR by instructors created by this admin
    const learners = await User.find({
      role: 'learner',
      isActive: true,
      createdBy: { $in: [adminId, ...instructorIds] },
    })
      .select('_id firstName lastName email profilePicture studentId department')
      .sort({ firstName: 1, lastName: 1 });

    res.status(200).json({
      success: true,
      data: {
        instructors: instructors,
        learners: learners,
      },
    });
  } catch (error) {
    console.error('Error fetching available users:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   POST /api/admin-notifications
// @desc    Create a new admin notification
// @access  Private (Admin only)
router.post('/', protect, authorize('admin'), upload.fields([
  { name: 'picture', maxCount: 1 },
  { name: 'documents', maxCount: 10 }
]), async (req, res) => {
  try {
    const adminId = req.user._id;
    const { title, description, receiverType, selectedUsers, deadline } = req.body;

    // Validation
    if (!title || !description || !receiverType) {
      return res.status(400).json({
        success: false,
        message: 'Please provide title, description, and receiver type',
      });
    }

    if (receiverType === 'specific' && (!selectedUsers || JSON.parse(selectedUsers).length === 0)) {
      return res.status(400).json({
        success: false,
        message: 'Please select at least one user for specific notification',
      });
    }

    // Determine recipients based on receiverType
    let recipientIds = [];
    
    if (receiverType === 'all') {
      // Get all active instructors created by this admin
      const instructors = await User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true,
      }).select('_id');

      // Get all instructor IDs created by this admin
      const instructorIds = instructors.map(inst => inst._id);

      // Get all active learners created by this admin OR by instructors created by this admin
      const learners = await User.find({
        role: 'learner',
        isActive: true,
        createdBy: { $in: [adminId, ...instructorIds] },
      }).select('_id');

      recipientIds = [...instructors.map(i => i._id), ...learners.map(l => l._id)];
    } else if (receiverType === 'students') {
      // Get all instructor IDs created by this admin
      const instructors = await User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true,
      }).select('_id');

      const instructorIds = instructors.map(inst => inst._id);

      // Get all active learners created by this admin OR by instructors created by this admin
      const learners = await User.find({
        role: 'learner',
        isActive: true,
        createdBy: { $in: [adminId, ...instructorIds] },
      }).select('_id');

      recipientIds = learners.map(l => l._id);
    } else if (receiverType === 'instructors') {
      // Get all active instructors created by this admin
      const instructors = await User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true,
      }).select('_id');

      recipientIds = instructors.map(i => i._id);
    } else if (receiverType === 'specific') {
      // Use selected users
      const parsedSelectedUsers = JSON.parse(selectedUsers);
      // Validate that all user IDs exist and are active
      const users = await User.find({
        _id: { $in: parsedSelectedUsers },
        isActive: true,
      }).select('_id');

      recipientIds = users.map(u => u._id);
    }

    if (recipientIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No recipients found for the selected receiver type',
      });
    }

    // Handle picture upload to Cloudinary
    let logoData = null;
    if (req.files && req.files.picture && req.files.picture.length > 0) {
      try {
        const pictureFile = req.files.picture[0];
        const resourceType = getResourceType(pictureFile.mimetype);
        
        // Only allow images for picture
        if (resourceType !== 'image') {
          return res.status(400).json({
            success: false,
            message: 'Picture must be an image file',
          });
        }

        const folder = `lms-admin-notifications/${adminId}/pictures`;
        const result = await uploadFileToCloudinary(
          pictureFile.buffer,
          folder,
          'image',
          false // No thumbnail needed for logo
        );

        logoData = {
          url: result.secure_url,
          publicId: result.public_id,
        };
      } catch (uploadError) {
        console.error('Error uploading picture to Cloudinary:', uploadError);
        return res.status(500).json({
          success: false,
          message: 'Failed to upload picture',
          error: uploadError.message,
        });
      }
    }

    // Handle documents upload to Cloudinary
    const attachments = [];
    if (req.files && req.files.documents && req.files.documents.length > 0) {
      for (const file of req.files.documents) {
        try {
          const resourceType = getResourceType(file.mimetype);
          const folder = `lms-admin-notifications/${adminId}/documents`;

          const result = await uploadFileToCloudinary(
            file.buffer,
            folder,
            resourceType,
            resourceType === 'image' || resourceType === 'video'
          );

          let thumbnailUrl = null;
          if ((resourceType === 'image' || resourceType === 'video') && result.eager && result.eager.length > 0) {
            thumbnailUrl = result.eager[0].secure_url;
          }

          attachments.push({
            type: resourceType,
            url: result.secure_url,
            thumbnail: thumbnailUrl,
            publicId: result.public_id,
            fileName: file.originalname,
            fileSize: file.size,
            mimeType: file.mimetype,
          });
        } catch (uploadError) {
          console.error('Error uploading document to Cloudinary:', uploadError);
          // Continue with other files even if one fails
        }
      }
    }

    // Parse deadline if provided
    let deadlineDate = null;
    if (deadline) {
      try {
        deadlineDate = new Date(deadline);
        if (isNaN(deadlineDate.getTime())) {
          deadlineDate = null;
        }
      } catch (error) {
        console.error('Error parsing deadline:', error);
        deadlineDate = null;
      }
    }

    // Create recipients array
    const recipients = recipientIds.map(userId => ({
      userId,
      isRead: false,
      readAt: null,
      isArchived: false,
      archivedAt: null,
    }));

    // Create notification
    const notification = new AdminNotification({
      title,
      description,
      receiverType,
      deadline: deadlineDate,
      logo: logoData,
      attachments,
      recipients,
      status: 'sent',
      sentAt: new Date(),
      createdBy: adminId,
    });

    await notification.save();

    // Emit Socket.IO notifications to all recipients
    const io = getIO();
    if (io) {
      const notificationData = {
        id: notification._id.toString(),
        title: notification.title,
        description: notification.description,
        receiverType: notification.receiverType,
        deadline: notification.deadline,
        logo: notification.logo,
        attachments: notification.attachments,
        createdAt: notification.createdAt,
        sentAt: notification.sentAt,
      };

      // Emit to each recipient
      recipientIds.forEach((userId) => {
        try {
          const userIdStr = userId.toString();
          // Find user's read status from recipients array
          const recipientEntry = notification.recipients.find(
            (r) => r.userId && r.userId.toString() === userIdStr
          );
          notificationData.isRead = recipientEntry ? recipientEntry.isRead : false;
          
          io.to(`user:${userIdStr}`).emit('admin_notification', notificationData);
        } catch (err) {
          console.error(`Error emitting notification to user ${userId}:`, err);
          // Continue with other users
        }
      });
    }

    res.status(201).json({
      success: true,
      message: 'Notification sent successfully',
      data: notification,
    });
  } catch (error) {
    console.error('Error creating notification:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/admin-notifications/sent
// @desc    Get all notifications sent by the admin
// @access  Private (Admin only)
router.get('/sent', protect, authorize('admin'), async (req, res) => {
  try {
    const notifications = await AdminNotification.find({ createdBy: req.user._id })
      .populate('createdBy', 'firstName lastName email')
      .populate('recipients.userId', 'firstName lastName email role')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      data: notifications,
    });
  } catch (error) {
    console.error('Error fetching sent notifications:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/admin-notifications/received
// @desc    Get all notifications received by the user (instructor or learner)
// @access  Private (Instructor, Learner)
router.get('/received', protect, authorize('instructor', 'learner'), async (req, res) => {
  try {
    const notifications = await AdminNotification.find({
      'recipients.userId': req.user._id,
      isArchived: { $ne: true },
    })
      .populate('createdBy', 'firstName lastName email')
      .sort({ createdAt: -1 });

    // Transform notifications to include user-specific read/archive status
    const transformedNotifications = notifications.map(notification => {
      const recipientEntry = notification.recipients.find(
        r => r.userId && r.userId.toString() === req.user._id.toString()
      );
      
      return {
        ...notification.toObject(),
        isRead: recipientEntry ? recipientEntry.isRead : false,
        readAt: recipientEntry ? recipientEntry.readAt : null,
        isArchived: recipientEntry ? recipientEntry.isArchived : false,
        archivedAt: recipientEntry ? recipientEntry.archivedAt : null,
      };
    });

    res.status(200).json({
      success: true,
      data: transformedNotifications,
    });
  } catch (error) {
    console.error('Error fetching received notifications:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/admin-notifications/:id/read
// @desc    Mark notification as read
// @access  Private (Instructor, Learner)
router.put('/:id/read', protect, authorize('instructor', 'learner'), async (req, res) => {
  try {
    const notification = await AdminNotification.findById(req.params.id);

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    // Update recipient's read status
    const recipientIndex = notification.recipients.findIndex(
      r => r.userId && r.userId.toString() === req.user._id.toString()
    );

    if (recipientIndex === -1) {
      return res.status(403).json({
        success: false,
        message: 'You are not a recipient of this notification',
      });
    }

    notification.recipients[recipientIndex].isRead = true;
    notification.recipients[recipientIndex].readAt = new Date();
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

// @route   PUT /api/admin-notifications/:id/archive
// @desc    Archive notification
// @access  Private (Instructor, Learner)
router.put('/:id/archive', protect, authorize('instructor', 'learner'), async (req, res) => {
  try {
    const notification = await AdminNotification.findById(req.params.id);

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    // Update recipient's archive status
    const recipientIndex = notification.recipients.findIndex(
      r => r.userId && r.userId.toString() === req.user._id.toString()
    );

    if (recipientIndex === -1) {
      return res.status(403).json({
        success: false,
        message: 'You are not a recipient of this notification',
      });
    }

    notification.recipients[recipientIndex].isArchived = true;
    notification.recipients[recipientIndex].archivedAt = new Date();
    await notification.save();

    res.status(200).json({
      success: true,
      message: 'Notification archived',
      data: notification,
    });
  } catch (error) {
    console.error('Error archiving notification:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/admin-notifications/:id/archive-admin
// @desc    Archive/Unarchive a notification (admin can only archive their own sent notifications)
// @access  Private (Admin only)
router.put('/:id/archive-admin', protect, authorize('admin'), async (req, res) => {
  try {
    const notification = await AdminNotification.findById(req.params.id);

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    // Verify that the admin created this notification
    if (notification.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to archive this notification',
      });
    }

    // Toggle archive status
    notification.isArchived = !notification.isArchived;
    await notification.save();

    res.status(200).json({
      success: true,
      message: notification.isArchived ? 'Notification archived successfully' : 'Notification unarchived successfully',
      data: notification,
    });
  } catch (error) {
    console.error('Error archiving/unarchiving notification:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   DELETE /api/admin-notifications/:id
// @desc    Delete a notification (admin can only delete their own sent notifications)
// @access  Private (Admin only)
router.delete('/:id', protect, authorize('admin'), async (req, res) => {
  try {
    const notification = await AdminNotification.findById(req.params.id);

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    // Verify that the admin created this notification
    if (notification.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this notification',
      });
    }

    // Delete logo from Cloudinary if exists
    if (notification.logo && notification.logo.publicId) {
      try {
        const { deleteFileFromCloudinary } = require('../utils/uploadFileToCloudinary');
        await deleteFileFromCloudinary(notification.logo.publicId);
      } catch (error) {
        console.error('Error deleting logo from Cloudinary:', error);
        // Continue with notification deletion even if logo deletion fails
      }
    }

    // Delete attachments from Cloudinary if exist
    if (notification.attachments && notification.attachments.length > 0) {
      try {
        const { deleteFileFromCloudinary } = require('../utils/uploadFileToCloudinary');
        for (const attachment of notification.attachments) {
          if (attachment.publicId) {
            await deleteFileFromCloudinary(attachment.publicId);
          }
        }
      } catch (error) {
        console.error('Error deleting attachments from Cloudinary:', error);
        // Continue with notification deletion even if attachment deletion fails
      }
    }

    // Delete the notification from database
    await notification.deleteOne();

    res.status(200).json({
      success: true,
      message: 'Notification deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting notification:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

module.exports = router;

