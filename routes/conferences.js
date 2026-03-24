const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const multer = require('multer');
const { body, validationResult } = require('express-validator');
const { protect, authorize } = require('../middleware/auth');
const User = require('../models/User');
const Conference = require('../models/Conference');
const ConferenceNotification = require('../models/ConferenceNotification');
const { getIO } = require('../socket/socketInstance');
const { uploadFileToCloudinary, getResourceType } = require('../utils/uploadFileToCloudinary');

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 100 * 1024 * 1024, // 100MB limit
  },
  fileFilter: (req, file, cb) => {
    // Only allow images
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('File must be an image'), false);
    }
  },
});

// @route   GET /api/conferences/my-conferences
// @desc    Get all conferences where the current user is a participant
// @access  Private (Admin, Instructor)
router.get('/my-conferences', protect, authorize('admin', 'instructor'), async (req, res) => {
  try {
    const userId = req.user._id;

    // Find all conferences where the user is in the participants array
    const conferences = await Conference.find({
      participants: userId,
    })
      .populate('createdBy', 'firstName lastName email profilePicture')
      .populate('participants', 'firstName lastName email profilePicture')
      .sort({ createdAt: -1 }); // Sort by newest first

    res.status(200).json({
      success: true,
      data: {
        conferences,
      },
    });
  } catch (error) {
    console.error('Error fetching user conferences:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch conferences',
      error: error.message,
    });
  }
});

// @route   GET /api/conferences/notifications
// @desc    Get conference notifications for current user
// @access  Private (Admin, Instructor)
router.get('/notifications', protect, authorize('admin', 'instructor'), async (req, res) => {
  try {
    const userId = req.user._id.toString();

    const notifications = await ConferenceNotification.find({
      'users.userId': req.user._id,
    })
      .populate('conferenceId', 'name time')
      .populate('createdBy', 'firstName lastName role')
      .sort({ createdAt: -1 });

    const formatted = notifications.map((notification) => {
      const userEntry = (notification.users || []).find(
        (u) => u.userId && u.userId.toString() === userId
      );

      const creatorName = notification.createdBy
        ? `${notification.createdBy.firstName || ''} ${notification.createdBy.lastName || ''}`.trim()
        : 'Someone';

      const conferenceName = notification.conferenceId?.name || 'Conference';
      const conferenceTime = notification.conferenceId?.time || 'No time set';

      return {
        id: notification._id,
        conferenceId: notification.conferenceId?._id || null,
        title: 'Upcoming Conference',
        message: `${creatorName} created "${conferenceName}" scheduled for ${conferenceTime}.`,
        createdAt: notification.createdAt,
        timestamp: userEntry?.timestamp || notification.createdAt,
        isRead: userEntry?.isRead || false,
      };
    });

    res.status(200).json({
      success: true,
      data: formatted,
    });
  } catch (error) {
    console.error('Error fetching conference notifications:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch conference notifications',
      error: error.message,
    });
  }
});

// @route   PUT /api/conferences/notifications/:id/read
// @desc    Mark a conference notification as read for current user
// @access  Private (Admin, Instructor)
router.put('/notifications/:id/read', protect, authorize('admin', 'instructor'), async (req, res) => {
  try {
    const notificationId = req.params.id;
    const userId = req.user._id;

    const notification = await ConferenceNotification.findOneAndUpdate(
      {
        _id: notificationId,
        'users.userId': userId,
      },
      {
        $set: { 'users.$.isRead': true },
      },
      { new: true }
    );

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Conference notification not found',
      });
    }

    res.status(200).json({
      success: true,
      message: 'Conference notification marked as read',
    });
  } catch (error) {
    console.error('Error marking conference notification as read:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to mark conference notification as read',
      error: error.message,
    });
  }
});

// @route   GET /api/conferences/participants
// @desc    Get all active instructors, students, and admin for conference participants
// @access  Private (Admin, Instructor)
router.get('/participants', protect, authorize('admin', 'instructor'), async (req, res) => {
  try {
    const currentUser = req.user;
    const currentUserId = currentUser._id;
    const userRole = currentUser.role;

    // Build queries based on role
    let adminsQuery, instructorsQuery, learnersQuery;

    if (userRole === 'admin') {
      // For admin: show instructors created by this admin and learners created by this admin or by instructors created by this admin
      const adminId = currentUserId;
      
      // Instructors: all active instructors created by this admin
      instructorsQuery = User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true,
      })
        .select('_id firstName lastName email profilePicture employeeId department')
        .sort({ firstName: 1, lastName: 1 });

      // Get all instructor IDs created by this admin
      const instructorsAddedByAdmin = await User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true,
      }).select('_id');

      const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);

      // Learners: created by this admin OR by instructors created by this admin
      learnersQuery = User.find({
        role: 'learner',
        isActive: true,
        createdBy: { $in: [adminId, ...instructorIds] },
      })
        .select('_id firstName lastName email profilePicture studentId department')
        .sort({ firstName: 1, lastName: 1 });

      // No admins (admin is creating, so exclude)
      adminsQuery = Promise.resolve([]);

    } else if (userRole === 'instructor') {
      // For instructor: show admin who created this instructor, instructors created by that admin, 
      // and learners created by that admin or by instructors created by that admin
      const instructorId = currentUserId;
      const adminId = currentUser.createdBy;
      
      if (!adminId) {
        // If instructor has no createdBy, return empty
        adminsQuery = Promise.resolve([]);
        instructorsQuery = Promise.resolve([]);
        learnersQuery = Promise.resolve([]);
      } else {
        // Admin: the admin who created this instructor
        adminsQuery = User.find({
          _id: adminId,
          role: 'admin',
          isActive: true,
        })
          .select('_id firstName lastName email profilePicture')
          .sort({ firstName: 1, lastName: 1 });

        // Instructors: all active instructors created by that admin EXCEPT the current instructor
        instructorsQuery = User.find({
          role: 'instructor',
          createdBy: adminId,
          isActive: true,
          _id: { $ne: instructorId }, // Exclude current instructor
        })
          .select('_id firstName lastName email profilePicture employeeId department')
          .sort({ firstName: 1, lastName: 1 });

        // Get all instructor IDs created by that admin
        const instructorsAddedByAdmin = await User.find({
          role: 'instructor',
          createdBy: adminId,
          isActive: true,
        }).select('_id');

        const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);

        // Learners: created by the admin OR by instructors created by that admin
        learnersQuery = User.find({
          role: 'learner',
          isActive: true,
          createdBy: { $in: [adminId, ...instructorIds] },
        })
          .select('_id firstName lastName email profilePicture studentId department')
          .sort({ firstName: 1, lastName: 1 });
      }
    }

    // Execute queries
    const [admins, instructors, learners] = await Promise.all([
      adminsQuery,
      instructorsQuery,
      learnersQuery,
    ]);

    // Format response
    res.status(200).json({
      success: true,
      data: {
        admins: Array.isArray(admins) ? admins.map(u => ({
          id: u._id,
          _id: u._id,
          name: `${u.firstName} ${u.lastName}`,
          firstName: u.firstName,
          lastName: u.lastName,
          email: u.email,
          profilePicture: u.profilePicture,
          role: 'admin',
        })) : [],
        instructors: Array.isArray(instructors) ? instructors.map(u => ({
          id: u._id,
          _id: u._id,
          name: `${u.firstName} ${u.lastName}`,
          firstName: u.firstName,
          lastName: u.lastName,
          email: u.email,
          profilePicture: u.profilePicture,
          employeeId: u.employeeId,
          department: u.department,
          role: 'instructor',
        })) : [],
        learners: Array.isArray(learners) ? learners.map(u => ({
          id: u._id,
          _id: u._id,
          name: `${u.firstName} ${u.lastName}`,
          firstName: u.firstName,
          lastName: u.lastName,
          email: u.email,
          profilePicture: u.profilePicture,
          studentId: u.studentId,
          department: u.department,
          role: 'learner',
        })) : [],
      },
    });
  } catch (error) {
    console.error('Error fetching conference participants:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch conference participants',
      error: error.message,
    });
  }
});

// @route   POST /api/conferences/generate-link
// @desc    Generate a unique conference link
// @access  Private (Admin, Instructor)
router.post('/generate-link', protect, authorize('admin', 'instructor'), async (req, res) => {
  try {
    // Generate unique token
    let token;
    let isUnique = false;
    let attempts = 0;
    const maxAttempts = 10;

    while (!isUnique && attempts < maxAttempts) {
      // Generate a random token (32 characters)
      token = crypto.randomBytes(16).toString('hex');
      
      // Check if token already exists in any conference link
      const existingConference = await Conference.findOne({ 
        conferenceLink: { $regex: token } 
      });
      
      if (!existingConference) {
        isUnique = true;
      }
      attempts++;
    }

    if (!isUnique) {
      return res.status(500).json({
        success: false,
        message: 'Failed to generate unique link. Please try again.',
      });
    }

    // Get frontend URL from environment or use default
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
    const conferenceLink = `${frontendUrl}/join-conference/${token}`;

    res.status(200).json({
      success: true,
      data: {
        conferenceLink,
      },
    });
  } catch (error) {
    console.error('Generate conference link error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   POST /api/conferences
// @desc    Create a new conference
// @access  Private (Admin, Instructor)
router.post(
  '/',
  protect,
  authorize('admin', 'instructor'),
  upload.single('image'),
  [
    body('name')
      .trim()
      .notEmpty()
      .withMessage('Conference name is required')
      .isLength({ min: 2, max: 200 })
      .withMessage('Conference name must be between 2 and 200 characters'),
  ],
  async (req, res) => {
    try {
      // Check for validation errors
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation error',
          errors: errors.array(),
        });
      }

      const { name, time, participantIds: participantIdsStr, conferenceLink } = req.body;
      const userId = req.user._id;

      // Parse participantIds from JSON string (FormData sends it as string)
      let participantIds = [];
      if (participantIdsStr) {
        try {
          participantIds = typeof participantIdsStr === 'string' ? JSON.parse(participantIdsStr) : participantIdsStr;
        } catch (e) {
          participantIds = Array.isArray(participantIdsStr) ? participantIdsStr : [];
        }
      }

      // Handle image upload if provided
      let imageUrl = null;
      if (req.file) {
        try {
          const resourceType = getResourceType(req.file.mimetype);
          // Only allow images
          if (resourceType !== 'image') {
            return res.status(400).json({
              success: false,
              message: 'File must be an image',
            });
          }
          const result = await uploadFileToCloudinary(
            req.file.buffer,
            'lms-conference-images',
            'image',
            false // No thumbnail needed
          );
          imageUrl = result.secure_url;
        } catch (uploadError) {
          console.error('Error uploading image to Cloudinary:', uploadError);
          return res.status(500).json({
            success: false,
            message: 'Failed to upload image',
            error: uploadError.message,
          });
        }
      }

      // Validate participants if provided
      if (participantIds && participantIds.length > 0) {
        const participants = await User.find({
          _id: { $in: participantIds },
          isActive: true,
        }).select('_id');

        if (participants.length !== participantIds.length) {
          return res.status(400).json({
            success: false,
            message: 'One or more participants not found or inactive',
          });
        }
      }

      // Automatically add the creator to participants if not already included
      const allParticipantIds = Array.isArray(participantIds) ? [...participantIds] : [];
      const creatorIdString = userId.toString();
      
      // Check if creator is already in the participants list (handle both string and ObjectId formats)
      const creatorAlreadyIncluded = allParticipantIds.some(id => {
        const idString = id?.toString ? id.toString() : String(id);
        return idString === creatorIdString;
      });
      
      if (!creatorAlreadyIncluded) {
        allParticipantIds.push(userId);
      }

      // Create conference
      const conference = await Conference.create({
        name,
        time: time || null,
        image: imageUrl,
        conferenceLink: conferenceLink || null,
        participants: allParticipantIds,
        createdBy: userId,
        status: 'Upcoming',
      });

      // Create conference notification document for all participants except creator
      const recipientUserIds = [...new Set(
        allParticipantIds
          .map((id) => id?.toString ? id.toString() : String(id))
          .filter((id) => id !== creatorIdString)
      )];

      if (recipientUserIds.length > 0) {
        const conferenceNotification = await ConferenceNotification.create({
          conferenceId: conference._id,
          createdBy: userId,
          createdByRole: req.user.role,
          users: recipientUserIds.map((recipientId) => ({
            userId: recipientId,
            isRead: false,
            timestamp: new Date(),
          })),
        });

        // Emit real-time notification to each recipient
        const io = getIO();
        if (io) {
          recipientUserIds.forEach((recipientId) => {
            io.to(`user:${recipientId}`).emit('conference_notification', {
              id: conferenceNotification._id.toString(),
              conferenceId: conference._id.toString(),
              userId: recipientId,
              isRead: false,
              timestamp: conferenceNotification.createdAt,
            });
          });
        }
      }

      // Populate creator info
      await conference.populate('createdBy', 'firstName lastName email');
      await conference.populate('participants', 'firstName lastName email');

      res.status(201).json({
        success: true,
        message: 'Conference created successfully',
        data: {
          conference,
        },
      });
    } catch (error) {
      console.error('Create conference error:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating conference',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/conferences/:id
// @desc    Delete a conference
// @access  Private (Admin, Instructor)
router.delete('/:id', protect, authorize('admin', 'instructor'), async (req, res) => {
  try {
    const conferenceId = req.params.id;
    const userId = req.user._id;
    const userRole = req.user.role;

    // Find the conference
    const conference = await Conference.findById(conferenceId);

    if (!conference) {
      return res.status(404).json({
        success: false,
        message: 'Conference not found',
      });
    }

    // Check permissions:
    // - Admins can delete any conference
    // - Instructors can only delete conferences they created
    if (userRole === 'instructor') {
      const creatorId = (conference.createdBy?._id || conference.createdBy)?.toString();
      if (creatorId !== userId.toString()) {
        return res.status(403).json({
          success: false,
          message: 'You can only delete conferences you created',
        });
      }
    }

    // Delete the conference
    await Conference.findByIdAndDelete(conferenceId);

    res.status(200).json({
      success: true,
      message: 'Conference deleted successfully',
    });
  } catch (error) {
    console.error('Delete conference error:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting conference',
      error: error.message,
    });
  }
});

module.exports = router;

