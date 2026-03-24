const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { body, validationResult } = require('express-validator');
const { protect, authorize } = require('../middleware/auth');
const Event = require('../models/Event');
const User = require('../models/User');

const router = express.Router();

// @route   POST /api/events/generate-link
// @desc    Generate a unique meeting link based on category
// @access  Private (Admin, Super Admin, Instructor)
router.post(
  '/generate-link',
  protect,
  authorize('admin', 'superadmin', 'instructor'),
  async (req, res) => {
    try {
      const { category } = req.body;

      // Validate category
      if (!category || category === 'Select category') {
        return res.status(400).json({
          success: false,
          message: 'Category is required to generate link',
        });
      }

      const validCategories = ['Class', 'Meeting', 'Webinar'];
      if (!validCategories.includes(category)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid category. Must be Class, Meeting, or Webinar',
        });
      }

      // Generate unique meeting ID
      const meetingId = uuidv4().replace(/-/g, '').substring(0, 12); // 12 character alphanumeric ID
      
      // Create link based on category
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
      let meetingLink;
      
      switch (category) {
        case 'Class':
          meetingLink = `${frontendUrl}/class/${meetingId}`;
          break;
        case 'Meeting':
          meetingLink = `${frontendUrl}/meeting/${meetingId}`;
          break;
        case 'Webinar':
          meetingLink = `${frontendUrl}/webinar/${meetingId}`;
          break;
        default:
          meetingLink = `${frontendUrl}/meeting/${meetingId}`;
      }

      res.status(200).json({
        success: true,
        data: {
          meetingLink,
          meetingId,
          category,
          generatedAt: new Date(),
        },
      });
    } catch (error) {
      console.error('Generate link error:', error);
      res.status(500).json({
        success: false,
        message: 'Error generating meeting link',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/events
// @desc    Create a new event
// @access  Private (Admin, Super Admin, Instructor)
router.post(
  '/',
  protect,
  authorize('admin', 'superadmin', 'instructor'),
  [
    body('title')
      .trim()
      .notEmpty()
      .withMessage('Event title is required')
      .isLength({ min: 3, max: 100 })
      .withMessage('Title must be between 3 and 100 characters'),
    body('category')
      .isIn(['Class', 'Meeting', 'Webinar'])
      .withMessage('Category must be Class, Meeting, or Webinar'),
    body('eventDate')
      .notEmpty()
      .withMessage('Event date is required')
      .isISO8601()
      .withMessage('Invalid date format'),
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

      const { title, description, category, eventDate, startTime, endTime, meetingLink, meetingId, image, participants } = req.body;

      // Create event
      const event = await Event.create({
        title,
        description,
        category,
        eventDate: new Date(eventDate),
        startTime,
        endTime,
        meetingLink,
        meetingId,
        image,
        createdBy: req.user._id,
        participants: participants || [],
        status: 'Upcoming',
      });

      // Populate creator info
      await event.populate('createdBy', 'firstName lastName email');

      res.status(201).json({
        success: true,
        message: 'Event created successfully',
        data: {
          event,
        },
      });
    } catch (error) {
      console.error('Create event error:', error);
      
      // Handle duplicate meetingId error
      if (error.code === 11000 && error.keyPattern?.meetingId) {
        return res.status(400).json({
          success: false,
          message: 'Meeting ID already exists. Please generate a new link.',
        });
      }

      res.status(500).json({
        success: false,
        message: 'Error creating event',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/events
// @desc    Get all events (filtered based on user role and relationships)
// @access  Private
router.get(
  '/',
  protect,
  async (req, res) => {
    try {
      const currentUser = req.user;
      const userRole = currentUser.role;
      let query = {};

      if (userRole === 'admin' || userRole === 'superadmin') {
        // Admin can see:
        // 1. Events created by themselves
        // 2. Events created by instructors who were created by this admin
        
        // Get all instructor IDs created by this admin
        const instructorsCreatedByAdmin = await User.find({
          role: 'instructor',
          createdBy: currentUser._id,
          isActive: true
        }).select('_id');

        const instructorIds = instructorsCreatedByAdmin.map(inst => inst._id);

        // Build query: events created by admin OR by instructors created by this admin
        query = {
          createdBy: { $in: [currentUser._id, ...instructorIds] }
        };
      } else if (userRole === 'instructor') {
        // Instructor can see:
        // 1. Events created by themselves
        // 2. Events created by the admin who created this instructor
        
        const adminId = currentUser.createdBy;
        
        if (adminId) {
          // Build query: events created by instructor OR by the admin who created this instructor
          query = {
            createdBy: { $in: [currentUser._id, adminId] }
          };
        } else {
          // If instructor has no createdBy admin, only show their own events
          query = {
            createdBy: currentUser._id
          };
        }
      } else if (userRole === 'learner') {
        // Learner can see events from: admin who created this learner, or instructors added by that admin;
        // OR if created by instructor: that instructor, the admin who created that instructor, and all instructors added by that admin
        const parentId = currentUser.createdBy;
        if (!parentId) {
          query = { createdBy: currentUser._id };
        } else {
          const parent = await User.findById(parentId).select('role createdBy');
          if (!parent) {
            query = { createdBy: currentUser._id };
          } else if (parent.role === 'admin' || parent.role === 'superadmin') {
            const instructorsCreatedByAdmin = await User.find({
              role: 'instructor',
              createdBy: parentId,
              isActive: true
            }).select('_id');
            const instructorIds = instructorsCreatedByAdmin.map(inst => inst._id);
            query = { createdBy: { $in: [parentId, ...instructorIds] } };
          } else if (parent.role === 'instructor') {
            const adminId = parent.createdBy;
            const instructorIds = [parentId];
            if (adminId) instructorIds.push(adminId);
            const otherInstructors = await User.find({
              role: 'instructor',
              createdBy: adminId,
              isActive: true
            }).select('_id');
            otherInstructors.forEach(inst => instructorIds.push(inst._id));
            query = { createdBy: { $in: instructorIds } };
          } else {
            query = { createdBy: currentUser._id };
          }
        }
      } else {
        // For other roles, only show events created by themselves
        query = {
          createdBy: currentUser._id
        };
      }

      const events = await Event.find(query)
        .populate('createdBy', 'firstName lastName email profilePicture')
        .populate('participants', 'firstName lastName email')
        .sort({ eventDate: -1, createdAt: -1 });

      res.status(200).json({
        success: true,
        count: events.length,
        data: {
          events,
        },
      });
    } catch (error) {
      console.error('Get events error:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching events',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/events/meeting/:meetingId
// @desc    Get event by meetingId (for joining Class/Meeting/Webinar)
// @access  Private (optional - can be public if needed)
router.get(
  '/meeting/:meetingId',
  protect,
  async (req, res) => {
    try {
      const { meetingId } = req.params;

      if (!meetingId) {
        return res.status(400).json({
          success: false,
          message: 'Meeting ID is required',
        });
      }

      const event = await Event.findOne({ meetingId })
        .populate('createdBy', 'firstName lastName email profilePicture')
        .populate('participants', 'firstName lastName email');

      if (!event) {
        return res.status(404).json({
          success: false,
          message: 'Event not found. Please check the link and try again.',
        });
      }

      // Check if event is cancelled
      if (event.status === 'Cancelled') {
        return res.status(400).json({
          success: false,
          message: 'This event has been cancelled',
        });
      }

      res.status(200).json({
        success: true,
        data: {
          event,
        },
      });
    } catch (error) {
      console.error('Get event by meetingId error:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching event',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/events/:id
// @desc    Get single event by ID
// @access  Private
router.get(
  '/:id',
  protect,
  async (req, res) => {
    try {
      const event = await Event.findById(req.params.id)
        .populate('createdBy', 'firstName lastName email')
        .populate('participants', 'firstName lastName email');

      if (!event) {
        return res.status(404).json({
          success: false,
          message: 'Event not found',
        });
      }

      res.status(200).json({
        success: true,
        data: {
          event,
        },
      });
    } catch (error) {
      console.error('Get event error:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching event',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/events/:id
// @desc    Update event
// @access  Private (Admin, Super Admin, Instructor - can update own events)
router.put(
  '/:id',
  protect,
  authorize('admin', 'superadmin', 'instructor'),
  [
    body('title')
      .optional()
      .trim()
      .isLength({ min: 3, max: 100 })
      .withMessage('Title must be between 3 and 100 characters'),
    body('category')
      .optional()
      .isIn(['Class', 'Meeting', 'Webinar'])
      .withMessage('Category must be Class, Meeting, or Webinar'),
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

      let event = await Event.findById(req.params.id);

      if (!event) {
        return res.status(404).json({
          success: false,
          message: 'Event not found',
        });
      }

      // Check if user is creator or admin
      if (event.createdBy.toString() !== req.user._id.toString() && 
          !['admin', 'superadmin'].includes(req.user.role)) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update this event',
        });
      }

      const { title, description, category, eventDate, startTime, endTime, meetingLink, meetingId, image, participants, status } = req.body;

      // Update fields
      if (title) event.title = title;
      if (description !== undefined) event.description = description;
      if (category) event.category = category;
      if (eventDate) event.eventDate = new Date(eventDate);
      if (startTime !== undefined) event.startTime = startTime;
      if (endTime !== undefined) event.endTime = endTime;
      if (meetingLink !== undefined) event.meetingLink = meetingLink;
      if (meetingId !== undefined) event.meetingId = meetingId;
      if (image !== undefined) event.image = image;
      if (participants !== undefined) event.participants = participants;
      if (status) event.status = status;

      await event.save();

      // Populate creator info
      await event.populate('createdBy', 'firstName lastName email');
      await event.populate('participants', 'firstName lastName email');

      res.status(200).json({
        success: true,
        message: 'Event updated successfully',
        data: {
          event,
        },
      });
    } catch (error) {
      console.error('Update event error:', error);
      res.status(500).json({
        success: false,
        message: 'Error updating event',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/events/:id
// @desc    Delete event
// @access  Private (Admin, Super Admin, Instructor - can delete own events)
router.delete(
  '/:id',
  protect,
  authorize('admin', 'superadmin', 'instructor'),
  async (req, res) => {
    try {
      const event = await Event.findById(req.params.id);

      if (!event) {
        return res.status(404).json({
          success: false,
          message: 'Event not found',
        });
      }

      // Check if user is creator or admin
      if (event.createdBy.toString() !== req.user._id.toString() && 
          !['admin', 'superadmin'].includes(req.user.role)) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to delete this event',
        });
      }

      await event.deleteOne();

      res.status(200).json({
        success: true,
        message: 'Event deleted successfully',
      });
    } catch (error) {
      console.error('Delete event error:', error);
      res.status(500).json({
        success: false,
        message: 'Error deleting event',
        error: error.message,
      });
    }
  }
);

module.exports = router;

