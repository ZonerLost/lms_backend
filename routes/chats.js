const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { protect, authorize } = require('../middleware/auth');
const { requireInstructorPermission } = require('../middleware/instructorPermission');
const Chat = require('../models/Chat');
const Message = require('../models/Message');
const User = require('../models/User');
const Course = require('../models/Course');
const Group = require('../models/Group');
const CourseEnrollment = require('../models/CourseEnrollment');
const multer = require('multer');
const { uploadFileToCloudinary, getResourceType, deleteFileFromCloudinary } = require('../utils/uploadFileToCloudinary');
const { getIO } = require('../socket/socketInstance');
const { createOrUpdateMessageReplyNotification } = require('../utils/notificationService');
const { logInstructorActivity } = require('../utils/instructorActivityLogger');

// Helper function to format replyTo with sender name
const formatReplyTo = (replyTo) => {
  if (!replyTo) return null;
  
  // If replyTo is already an object with sender populated
  if (replyTo.sender && typeof replyTo.sender === 'object' && replyTo.sender.firstName) {
    return {
      id: replyTo._id || replyTo.id,
      content: replyTo.content || '',
      sender: `${replyTo.sender.firstName} ${replyTo.sender.lastName}`,
      senderId: replyTo.sender._id || replyTo.sender.id,
    };
  }
  
  // If replyTo is just an ID or unpopulated, return as is (shouldn't happen after fix)
  return replyTo;
};

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 100 * 1024 * 1024, // 100MB limit
  },
  fileFilter: (req, file, cb) => {
    // Allow images, videos, documents, audio
    if (
      file.mimetype.startsWith('image/') ||
      file.mimetype.startsWith('video/') ||
      file.mimetype.startsWith('audio/') ||
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'application/msword' ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      file.mimetype === 'application/vnd.ms-excel' ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ) {
      cb(null, true);
    } else {
      cb(new Error('File type not allowed'), false);
    }
  },
});

// @route   GET /api/chats/participants/general
// @desc    Get all admins, instructors, and learners for General type discussion
// @access  Private (Admin, Superadmin, Instructor)
router.get('/participants/general', protect, authorize('admin', 'superadmin', 'instructor'), async (req, res) => {
  try {
    let adminsQuery, instructorsQuery, learnersQuery;

    // For admin: only show instructors and learners created by this admin or by instructors created by this admin
    if (req.user.role === 'admin') {
      const adminId = req.user._id;
      
      console.log('Fetching participants for admin:', adminId);
      
      // Get all instructor IDs created by this admin (same approach as groups endpoint)
      const instructorsAddedByAdmin = await User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true
      }).select('_id');

      const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
      console.log('Instructors found:', instructorIds.length, 'IDs:', instructorIds);

      // Don't show other admins - return empty array
      adminsQuery = Promise.resolve([]);
      
      // Only instructors created by this admin (same approach as groups endpoint)
      instructorsQuery = User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true
      }).select('firstName lastName email avatar role')
        .sort({ firstName: 1, lastName: 1 });

      // Learners created by admin OR by instructors created by this admin
      // Use same approach as groups endpoint: $in with array of IDs
      const learnerQuery = {
        role: 'learner',
        isActive: true,
        createdBy: { $in: [adminId, ...instructorIds] }
      };
      
      console.log('Learner query:', JSON.stringify(learnerQuery));
      
      learnersQuery = User.find(learnerQuery)
        .select('firstName lastName email avatar role studentId')
        .sort({ firstName: 1, lastName: 1 });
    } else if (req.user.role === 'instructor') {
      // For instructor: show admin who created this instructor, all instructors created by that admin, 
      // and all learners created by this instructor, the admin, or instructors created by that admin
      const instructorId = req.user._id;
      const adminId = req.user.createdBy;
      
      console.log('Fetching participants for instructor:', instructorId);
      console.log('Admin who created this instructor:', adminId);
      
      if (!adminId) {
        // If instructor has no createdBy, return empty (shouldn't happen but handle gracefully)
        adminsQuery = Promise.resolve([]);
        instructorsQuery = Promise.resolve([]);
        learnersQuery = Promise.resolve([]);
      } else {
        // Get the admin who created this instructor
        adminsQuery = User.find({
          _id: adminId,
          role: 'admin',
          isActive: true
        }).select('firstName lastName email avatar role')
          .sort({ firstName: 1, lastName: 1 });
        
        // Get all instructors created by that admin (including this instructor potentially, but we'll filter it out in frontend)
        instructorsQuery = User.find({
          role: 'instructor',
          createdBy: adminId,
          isActive: true
        }).select('firstName lastName email avatar role')
          .sort({ firstName: 1, lastName: 1 });
        
        // Get all instructor IDs created by that admin
        const instructorsAddedByAdmin = await User.find({
          role: 'instructor',
          createdBy: adminId,
          isActive: true
        }).select('_id');
        
        const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
        console.log('Instructors found:', instructorIds.length, 'IDs:', instructorIds);
        
        // Learners created by: this instructor OR the admin OR instructors created by that admin
        const learnerQuery = {
          role: 'learner',
          isActive: true,
          createdBy: { $in: [instructorId, adminId, ...instructorIds] }
        };
        
        console.log('Learner query:', JSON.stringify(learnerQuery));
        
        learnersQuery = User.find(learnerQuery)
          .select('firstName lastName email avatar role studentId')
          .sort({ firstName: 1, lastName: 1 });
      }
    } else {
      // For superadmin: keep original behavior (show all)
      adminsQuery = User.find({ role: 'admin', isActive: true })
        .select('firstName lastName email avatar role')
        .sort({ firstName: 1, lastName: 1 });
      instructorsQuery = User.find({ role: 'instructor', isActive: true })
        .select('firstName lastName email avatar role')
        .sort({ firstName: 1, lastName: 1 });
      learnersQuery = User.find({ role: 'learner', isActive: true })
        .select('firstName lastName email avatar role studentId')
        .sort({ firstName: 1, lastName: 1 });
    }

    const [admins, instructors, learners] = await Promise.all([
      adminsQuery,
      instructorsQuery,
      learnersQuery,
    ]);

    console.log('Query results - Admins:', Array.isArray(admins) ? admins.length : 0);
    console.log('Query results - Instructors:', Array.isArray(instructors) ? instructors.length : 0);
    console.log('Query results - Learners:', Array.isArray(learners) ? learners.length : 0);

    res.json({
      success: true,
      data: {
        admins: Array.isArray(admins) ? admins.map(u => ({
          id: u._id,
          name: `${u.firstName} ${u.lastName}`,
          email: u.email,
          avatar: u.avatar,
          role: u.role,
        })) : [],
        instructors: Array.isArray(instructors) ? instructors.map(u => ({
          id: u._id,
          name: `${u.firstName} ${u.lastName}`,
          email: u.email,
          avatar: u.avatar,
          role: u.role,
        })) : [],
        learners: Array.isArray(learners) ? learners.map(u => ({
          id: u._id,
          name: `${u.firstName} ${u.lastName}`,
          email: u.email,
          avatar: u.avatar,
          role: u.role,
          studentId: u.studentId,
        })) : [],
      },
    });
  } catch (error) {
    console.error('Error fetching general participants:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch participants',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/courses-with-discussions
// @desc    Get course IDs that already have discussions
// @access  Private (Admin, Superadmin, Instructor)
router.get('/courses-with-discussions', protect, authorize('admin', 'superadmin', 'instructor'), async (req, res) => {
  try {
    const discussions = await Chat.find({
      type: 'Course',
      course: { $ne: null }
    }).select('course').lean();
    
    const courseIds = discussions.map(d => d.course.toString()).filter(Boolean);
    
    res.json({
      success: true,
      data: courseIds,
    });
  } catch (error) {
    console.error('Error fetching courses with discussions:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch courses with discussions',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/groups-with-discussions
// @desc    Get group IDs that already have discussions
// @access  Private (Admin, Superadmin, Instructor)
router.get('/groups-with-discussions', protect, authorize('admin', 'superadmin', 'instructor'), async (req, res) => {
  try {
    const discussions = await Chat.find({
      type: 'Group',
      group: { $ne: null }
    }).select('group').lean();
    
    const groupIds = discussions.map(d => d.group.toString()).filter(Boolean);
    
    res.json({
      success: true,
      data: groupIds,
    });
  } catch (error) {
    console.error('Error fetching groups with discussions:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch groups with discussions',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/courses
// @desc    Get all courses for Course type discussion
// @access  Private (Admin, Superadmin, Instructor)
router.get('/courses', protect, authorize('admin', 'superadmin', 'instructor'), async (req, res) => {
  try {
    const userId = req.user._id;
    const userRole = req.user.role;
    
    // Build query based on user role
    let query = { status: 'Published' };
    
    if (userRole === 'instructor') {
      // Instructors only see their own courses
      query.instructor = userId;
    } else if (userRole === 'admin') {
      // Admin: show courses created by this admin OR by instructors created by this admin
      // First, get all instructors created by this admin
      const instructorsCreatedByAdmin = await User.find({
        role: 'instructor',
        createdBy: userId,
        isActive: true
      }).select('_id');
      
      const instructorIds = instructorsCreatedByAdmin.map(instructor => instructor._id);
      
      // Build query: courses created by admin OR by instructors created by admin
      query.$or = [
        { createdBy: userId }, // Courses created by this admin
        { createdBy: { $in: instructorIds } } // Courses created by instructors created by this admin
      ];
    }
    // For superadmin, query remains { status: 'Published' } (show all published courses)
    
    const courses = await Course.find(query)
      .select('name code description instructor')
      .populate('instructor', 'firstName lastName email')
      .sort({ name: 1 });

    res.json({
      success: true,
      count: courses.length,
      data: courses.map(course => ({
        id: course._id,
        name: course.name,
        code: course.code,
        description: course.description,
        instructor: course.instructor ? {
          id: course.instructor._id,
          name: `${course.instructor.firstName} ${course.instructor.lastName}`,
          email: course.instructor.email,
        } : null,
      })),
    });
  } catch (error) {
    console.error('Error fetching courses:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch courses',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/courses/:courseId/participants
// @desc    Get participants for a specific course (admins, course instructor, all learners)
// @access  Private (Admin, Superadmin, Instructor)
router.get('/courses/:courseId/participants', protect, authorize('admin', 'superadmin', 'instructor'), async (req, res) => {
  try {
    const { courseId } = req.params;
    const userId = req.user._id;
    const userRole = req.user.role;
    
    const course = await Course.findById(courseId).populate('instructor', 'firstName lastName email avatar role');

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Verify instructor can access this course
    if (userRole === 'instructor' && course.instructor._id.toString() !== userId.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to access this course',
      });
    }

    let adminsQuery, instructorsQuery, learnersQuery;

    if (userRole === 'admin') {
      // For admin: filter participants based on ownership
      const adminId = userId;
      
      // Don't show other admins - return empty array
      adminsQuery = Promise.resolve([]);
      
      // Get all instructor IDs created by this admin
      const instructorsCreatedByAdmin = await User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true
      }).select('_id');
      
      const instructorIds = instructorsCreatedByAdmin.map(inst => inst._id);
      
      // Show ALL instructors created by this admin (not just the course instructor)
      instructorsQuery = User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true
      }).select('firstName lastName email avatar role')
        .sort({ firstName: 1, lastName: 1 });
      
      // Learners: created by admin OR by instructors created by this admin
      const learnerQuery = {
        role: 'learner',
        isActive: true,
        createdBy: { $in: [adminId, ...instructorIds] }
      };
      
      learnersQuery = User.find(learnerQuery)
        .select('firstName lastName email avatar role department studentId')
        .sort({ firstName: 1, lastName: 1 });
    } else if (userRole === 'instructor') {
      // For instructor: show admin who created this instructor, all instructors created by that admin,
      // and learners created by this instructor, the admin, or instructors created by that admin
      const instructorId = userId;
      const adminId = req.user.createdBy; // The admin who created this instructor
      
      if (!adminId) {
        // If instructor has no createdBy, return empty (shouldn't happen but handle gracefully)
        adminsQuery = Promise.resolve([]);
        instructorsQuery = Promise.resolve([]);
        learnersQuery = Promise.resolve([]);
      } else {
        // Get the admin who created this instructor
        adminsQuery = User.find({
          _id: adminId,
          role: 'admin',
          isActive: true
        }).select('firstName lastName email avatar role')
          .sort({ firstName: 1, lastName: 1 });
        
        // Get all instructors created by that admin (excluding current instructor)
        instructorsQuery = User.find({
          role: 'instructor',
          createdBy: adminId,
          isActive: true,
          _id: { $ne: instructorId } // Exclude current instructor
        }).select('firstName lastName email avatar role')
          .sort({ firstName: 1, lastName: 1 });
        
        // Get all instructor IDs created by that admin
        const instructorsCreatedByAdmin = await User.find({
          role: 'instructor',
          createdBy: adminId,
          isActive: true
        }).select('_id');
        
        const instructorIds = instructorsCreatedByAdmin.map(inst => inst._id);
        
        // Learners created by: this instructor OR the admin OR instructors created by that admin
        const learnerQuery = {
          role: 'learner',
          isActive: true,
          createdBy: { $in: [instructorId, adminId, ...instructorIds] }
        };
        
        learnersQuery = User.find(learnerQuery)
          .select('firstName lastName email avatar role department studentId')
          .sort({ firstName: 1, lastName: 1 });
      }
    } else {
      // For superadmin: keep original behavior
      adminsQuery = User.find({ role: 'admin', isActive: true })
        .select('firstName lastName email avatar role')
        .sort({ firstName: 1, lastName: 1 });
      
      learnersQuery = User.find({
        role: 'learner',
        isActive: true,
        // Only include learners from the same department as the course (if course has a department)
        ...(course.department ? { department: course.department } : {}),
      })
        .select('firstName lastName email avatar role department studentId')
        .sort({ firstName: 1, lastName: 1 });
      
      // For superadmins, include course instructor
      instructorsQuery = (course.instructor ? Promise.resolve([course.instructor]) : Promise.resolve([]));
    }

    const [admins, instructors, learners] = await Promise.all([
      adminsQuery,
      instructorsQuery,
      learnersQuery,
    ]);

    // Fetch enrolled learners for this course
    const enrollments = await CourseEnrollment.find({
      course: courseId,
      status: 'active'
    }).select('user').populate('user', 'firstName lastName email avatar role department studentId');

    const enrolledLearnerIds = enrollments
      .filter(enrollment => enrollment.user && enrollment.user._id)
      .map(enrollment => enrollment.user._id.toString());
    
    const enrolledLearners = enrollments
      .map(enrollment => enrollment.user)
      .filter(user => user && user._id && user.role === 'learner')
      .map(u => ({
        id: u._id,
        name: `${u.firstName} ${u.lastName}`,
        email: u.email,
        avatar: u.avatar,
        role: u.role,
        department: u.department,
        studentId: u.studentId,
      }));

    // Get course instructor ID for auto-selection
    const courseInstructorId = course.instructor ? course.instructor._id.toString() : null;

    // Format instructors - handle both query results and manually created arrays
    let formattedInstructors = [];
    if (Array.isArray(instructors)) {
      formattedInstructors = instructors.map(u => {
        // If it's a User document from query
        if (u._id) {
          return {
            id: u._id,
            name: `${u.firstName} ${u.lastName}`,
            email: u.email,
            avatar: u.avatar,
            role: u.role,
          };
        }
        // If it's already formatted
        return u;
      });
    }

    // Format admins - handle both query results and empty arrays
    let formattedAdmins = [];
    if (Array.isArray(admins)) {
      formattedAdmins = admins.map(u => ({
        id: u._id,
        name: `${u.firstName} ${u.lastName}`,
        email: u.email,
        avatar: u.avatar,
        role: u.role,
      }));
    }

    res.json({
      success: true,
      data: {
        admins: formattedAdmins,
        instructor: formattedInstructors,
        learners: learners.map(u => ({
          id: u._id,
          name: `${u.firstName} ${u.lastName}`,
          email: u.email,
          avatar: u.avatar,
          role: u.role,
          department: u.department,
          studentId: u.studentId,
        })),
        // Auto-select data
        autoSelect: {
          courseInstructorId: courseInstructorId,
          enrolledLearnerIds: enrolledLearnerIds,
        },
      },
    });
  } catch (error) {
    console.error('Error fetching course participants:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch course participants',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/groups
// @desc    Get all groups for Group type discussion
// @access  Private (Admin, Superadmin, Instructor)
router.get('/groups', protect, authorize('admin', 'superadmin', 'instructor'), async (req, res) => {
  try {
    const userId = req.user._id;
    const userRole = req.user.role;
    
    // Build query based on user role
    let query = { status: 'Active' };
    
    if (userRole === 'admin') {
      // Admin: show groups created by this admin OR by instructors added by this admin
      const instructorsAddedByAdmin = await User.find({
        role: 'instructor',
        createdBy: req.user._id,
        isActive: true
      }).select('_id');
      
      const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
      
      query.$or = [
        { createdBy: req.user._id }, // Groups created by this admin
        { createdBy: { $in: instructorIds } } // Groups created by instructors added by this admin
      ];
    } else if (userRole === 'instructor') {
      // Instructor: show only groups where they are the instructor
      query.instructor = userId;
    }
    // For superadmin, query remains { status: 'Active' } (show all active groups)
    
    const groups = await Group.find(query)
      .select('name groupCode description instructor')
      .populate('instructor', 'firstName lastName email')
      .sort({ name: 1 });

    res.json({
      success: true,
      count: groups.length,
      data: groups.map(group => ({
        id: group._id,
        name: group.name,
        code: group.groupCode,
        description: group.description,
        instructor: group.instructor ? {
          id: group.instructor._id,
          name: `${group.instructor.firstName} ${group.instructor.lastName}`,
          email: group.instructor.email,
        } : null,
      })),
    });
  } catch (error) {
    console.error('Error fetching groups:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch groups',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/groups/:groupId/participants
// @desc    Get participants for a specific group (admins, group instructor, all learners)
// @access  Private (Admin, Superadmin, Instructor)
router.get('/groups/:groupId/participants', protect, authorize('admin', 'superadmin', 'instructor'), async (req, res) => {
  try {
    const { groupId } = req.params;
    const userId = req.user._id;
    const userRole = req.user.role;
    
    const group = await Group.findById(groupId)
      .populate('instructor', 'firstName lastName email avatar role createdBy');

    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'Group not found',
      });
    }

    // Verify instructor can access this group
    if (userRole === 'instructor' && group.instructor._id.toString() !== userId.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to access this group',
      });
    }

    let adminsQuery, instructorsQuery, learnersQuery;

    // For admin: filter participants based on ownership
    if (userRole === 'admin') {
      const adminId = req.user._id;
      
      // Don't show other admins - return empty array
      adminsQuery = Promise.resolve([]);
      
      // Get all instructor IDs created by this admin
      const instructorsAddedByAdmin = await User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true
      }).select('_id');
      
      const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
      
      // Show ALL instructors created by this admin (not just the group instructor)
      instructorsQuery = User.find({
        role: 'instructor',
        createdBy: adminId,
        isActive: true
      }).select('firstName lastName email avatar role')
        .sort({ firstName: 1, lastName: 1 });
      
      // Learners: created by admin OR by instructors created by this admin (no department filter)
      const learnerQuery = {
        role: 'learner',
        isActive: true,
        createdBy: { $in: [adminId, ...instructorIds] }
      };
      
      learnersQuery = User.find(learnerQuery)
        .select('firstName lastName email avatar role department studentId')
        .sort({ firstName: 1, lastName: 1 });
    } else if (userRole === 'instructor') {
      // For instructor: show admin who created this instructor, instructors created by that admin, 
      // and learners created by this instructor, the admin, or instructors created by that admin
      const instructorId = userId;
      const adminId = req.user.createdBy; // The admin who created this instructor
      
      if (!adminId) {
        // If instructor has no createdBy, return empty (shouldn't happen but handle gracefully)
        adminsQuery = Promise.resolve([]);
        instructorsQuery = Promise.resolve([]);
        learnersQuery = Promise.resolve([]);
      } else {
        // Get the admin who created this instructor
        adminsQuery = User.find({
          _id: adminId,
          role: 'admin',
          isActive: true
        }).select('firstName lastName email avatar role')
          .sort({ firstName: 1, lastName: 1 });
        
        // Get all instructors created by that admin (excluding current instructor)
        instructorsQuery = User.find({
          role: 'instructor',
          createdBy: adminId,
          isActive: true,
          _id: { $ne: instructorId } // Exclude current instructor
        }).select('firstName lastName email avatar role')
          .sort({ firstName: 1, lastName: 1 });
        
        // Get all instructor IDs created by that admin
        const instructorsCreatedByAdmin = await User.find({
          role: 'instructor',
          createdBy: adminId,
          isActive: true
        }).select('_id');
        
        const instructorIds = instructorsCreatedByAdmin.map(inst => inst._id);
        
        // Learners created by: this instructor OR the admin OR instructors created by that admin
        const learnerQuery = {
          role: 'learner',
          isActive: true,
          createdBy: { $in: [instructorId, adminId, ...instructorIds] }
        };
        
        learnersQuery = User.find(learnerQuery)
          .select('firstName lastName email avatar role department studentId')
          .sort({ firstName: 1, lastName: 1 });
      }
    } else {
      // For superadmin: keep original behavior
      adminsQuery = User.find({ role: 'admin', isActive: true })
        .select('firstName lastName email avatar role')
        .sort({ firstName: 1, lastName: 1 });
      
      learnersQuery = User.find({
        role: 'learner',
        isActive: true,
        // Only include learners from the same department as the group (if group has a department)
        ...(group.department ? { department: group.department } : {}),
      })
        .select('firstName lastName email avatar role department studentId')
        .sort({ firstName: 1, lastName: 1 });
      
      // For superadmins, include group instructor
      instructorsQuery = (group.instructor ? Promise.resolve([group.instructor]) : Promise.resolve([]));
    }

    const [admins, instructors, learners] = await Promise.all([
      adminsQuery,
      instructorsQuery,
      learnersQuery,
    ]);

    // Format instructors - handle both query results and manually created arrays
    let formattedInstructors = [];
    if (Array.isArray(instructors)) {
      formattedInstructors = instructors.map(u => {
        // If it's a User document from query
        if (u._id) {
          return {
            id: u._id,
            name: `${u.firstName} ${u.lastName}`,
            email: u.email,
            avatar: u.avatar,
            role: u.role,
          };
        }
        // If it's already formatted
        return u;
      });
    }

    res.json({
      success: true,
      data: {
        admins: admins.map(u => ({
          id: u._id,
          name: `${u.firstName} ${u.lastName}`,
          email: u.email,
          avatar: u.avatar,
          role: u.role,
        })),
        instructor: formattedInstructors,
        learners: learners.map(u => ({
          id: u._id,
          name: `${u.firstName} ${u.lastName}`,
          email: u.email,
          avatar: u.avatar,
          role: u.role,
          department: u.department,
          studentId: u.studentId,
        })),
      },
    });
  } catch (error) {
    console.error('Error fetching group participants:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch group participants',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/admins
// @desc    Get list of admins (for superadmin only - for direct chat)
// @access  Private (Superadmin only)
router.get('/admins', protect, authorize('superadmin'), async (req, res) => {
  try {
    const admins = await User.find({ role: 'admin', isActive: true })
      .select('firstName lastName email profilePicture avatar role')
      .sort({ firstName: 1, lastName: 1 });

    res.json({
      success: true,
      count: admins.length,
      data: admins,
    });
  } catch (error) {
    console.error('Error fetching admins:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch admins',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/superadmins
// @desc    Get list of superadmins (for admin only - for direct chat)
// @access  Private (Admin only)
router.get('/superadmins', protect, authorize('admin'), async (req, res) => {
  try {
    const superadmins = await User.find({ role: 'superadmin', isActive: true })
      .select('firstName lastName email avatar role')
      .sort({ firstName: 1, lastName: 1 });

    res.json({
      success: true,
      count: superadmins.length,
      data: superadmins,
    });
  } catch (error) {
    console.error('Error fetching superadmins:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch superadmins',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/superadmin
// @desc    Get superadmin info (for admin to see who they're chatting with)
// @access  Private (Admin only)
router.get('/superadmin', protect, authorize('admin'), async (req, res) => {
  try {
    const superadmin = await User.findOne({ role: 'superadmin', isActive: true })
      .select('firstName lastName email avatar role');

    if (!superadmin) {
      return res.status(404).json({
        success: false,
        message: 'Superadmin not found',
      });
    }

    res.json({
      success: true,
      data: superadmin,
    });
  } catch (error) {
    console.error('Error fetching superadmin:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch superadmin',
      error: error.message,
    });
  }
});

// @route   GET /api/chats
// @desc    Get all chats/discussions for the current user
// @access  Private
router.get('/', protect, async (req, res) => {
  try {
    const userId = req.user._id;
    const userRole = req.user.role;
    const userIdStr = userId.toString();

    // Get all chats where user is a participant (include archived ones, filter on frontend)
    // Handle both ObjectId and string formats for backward compatibility with existing data
    // Use $in operator which handles both ObjectId and string matching automatically
    const participantQuery = {
      participants: { 
        $in: [
          userId, // ObjectId format
          userIdStr, // String format (for existing data)
          mongoose.Types.ObjectId.isValid(userIdStr) ? new mongoose.Types.ObjectId(userIdStr) : userId // Converted ObjectId
        ].filter(Boolean) // Remove any null/undefined values
      }
    };
    
    // Add type filter if needed
    let query = participantQuery;
    if (userRole !== 'superadmin' && userRole !== 'admin') {
      // For other roles (instructor, learner), only show discussions they're part of (exclude Direct)
      query = {
        $and: [
          participantQuery,
          { type: { $in: ['General', 'Course', 'Group'] } }
        ]
      };
    }
    // For superadmin and admin, include all types (Direct, General, Course, Group)

    // Debug logging
    console.log(`[GET /api/chats] User: ${userIdStr}, Role: ${userRole}`);
    console.log(`[GET /api/chats] Query:`, JSON.stringify(query, null, 2));

    const chats = await Chat.find(query)
      .populate('participants', 'firstName lastName email avatar role')
      .populate({
        path: 'lastMessage',
        populate: {
          path: 'sender',
          select: 'firstName lastName email avatar role'
        }
      })
      .populate('course', 'name code')
      .populate('group', 'name groupCode')
      .populate('createdBy', 'firstName lastName email avatar role')
      .sort({ lastMessageAt: -1 })
      .lean();

    console.log(`[GET /api/chats] Found ${chats.length} chats before filtering`);
    chats.forEach((chat, index) => {
      console.log(`[GET /api/chats] Chat ${index + 1}:`, {
        id: chat._id,
        type: chat.type,
        title: chat.title,
        participants: chat.participants?.map(p => {
          if (p && p._id) return p._id.toString();
          if (p && typeof p.toString === 'function') return p.toString();
          return String(p);
        }) || []
      });
    });

    // Deduplicate Direct chats - keep only the most recent one per participant pair
    const directChatMap = new Map();
    const otherChats = [];
    
    chats.forEach(chat => {
      if (chat.type === 'Direct') {
        // Create a unique key for the participant pair
        // Handle both populated objects and raw ObjectIds/strings
        const participantIds = chat.participants
          .map(p => {
            if (p && p._id) return p._id.toString();
            if (p && typeof p.toString === 'function') return p.toString();
            return String(p);
          })
          .sort()
          .join('-');
        
        // Keep only the most recent Direct chat for each participant pair
        if (!directChatMap.has(participantIds)) {
          directChatMap.set(participantIds, chat);
        } else {
          const existingChat = directChatMap.get(participantIds);
          // If current chat is more recent, replace it
          const currentTime = new Date(chat.lastMessageAt || chat.createdAt);
          const existingTime = new Date(existingChat.lastMessageAt || existingChat.createdAt);
          if (currentTime > existingTime) {
            directChatMap.set(participantIds, chat);
          }
        }
      } else {
        otherChats.push(chat);
      }
    });
    
    // Combine deduplicated Direct chats with other chats
    const deduplicatedChats = [...Array.from(directChatMap.values()), ...otherChats];
    
    // Filter to ensure user is actually a participant (handle both ObjectId and string formats)
    // This is important because participants might be stored as strings in existing data
    const filteredChats = deduplicatedChats.filter(chat => {
      if (!chat.participants || chat.participants.length === 0) {
        console.log(`[GET /api/chats] Chat ${chat._id} has no participants`);
        return false;
      }
      
      // Check if user is in participants array
      // Handle both populated objects (with _id) and raw ObjectIds/strings
      const isParticipant = chat.participants.some(p => {
        let participantId;
        if (p && p._id) {
          // Populated object
          participantId = p._id.toString();
        } else if (p && typeof p.toString === 'function') {
          // ObjectId or string
          participantId = p.toString();
        } else {
          // Fallback
          participantId = String(p);
        }
        const matches = participantId === userIdStr;
        if (matches) {
          console.log(`[GET /api/chats] User ${userIdStr} found in chat ${chat._id} (${chat.type})`);
        }
        return matches;
      });
      
      if (!isParticipant) {
        console.log(`[GET /api/chats] User ${userIdStr} NOT found in chat ${chat._id} (${chat.type}). Participants:`, 
          chat.participants.map(p => {
            if (p && p._id) return p._id.toString();
            if (p && typeof p.toString === 'function') return p.toString();
            return String(p);
          })
        );
      }
      
      return isParticipant;
    });
    
    console.log(`[GET /api/chats] After filtering: ${filteredChats.length} chats`);
    
    // Sort again by lastMessageAt after deduplication
    filteredChats.sort((a, b) => {
      const timeA = new Date(a.lastMessageAt || a.createdAt);
      const timeB = new Date(b.lastMessageAt || b.createdAt);
      return timeB - timeA;
    });

    // Format chats
    const formattedChats = filteredChats.map(chat => {
      // Handle Map type for unreadCount
      const unreadCountMap = chat.unreadCount instanceof Map 
        ? chat.unreadCount 
        : new Map(Object.entries(chat.unreadCount || {}));
      const unreadCount = unreadCountMap.get(userId.toString()) || 0;

      // For Direct chats, show other participant's name
      // For other types, show discussion title
      let displayName = chat.title;
      let displayAvatar = null;
      let displayRole = null;

      if (chat.type === 'Direct') {
        const otherParticipant = chat.participants.find(
          p => p._id.toString() !== userId.toString()
        );
        if (otherParticipant) {
          displayName = `${otherParticipant.firstName} ${otherParticipant.lastName}`;
          displayAvatar = otherParticipant.avatar;
          displayRole = otherParticipant.role;
        }
      } else {
        // For General/Course/Group, use title
        displayName = chat.title;
        // Could add a default avatar or course/group image
      }

      // Get last message sender name
      let lastMessageSender = null;
      if (chat.lastMessage && chat.lastMessage.sender) {
        lastMessageSender = `${chat.lastMessage.sender.firstName} ${chat.lastMessage.sender.lastName}`;
      }

      // Format last message preview based on content and files
      let lastMessagePreview = '';
      if (chat.lastMessage) {
        // Check if message is deleted
        if (chat.lastMessage.deletedAt) {
          lastMessagePreview = 'Message deleted';
        } else {
          const hasContent = chat.lastMessage.content && chat.lastMessage.content.trim().length > 0;
          const hasFiles = chat.lastMessage.attachments && chat.lastMessage.attachments.length > 0;
          
          if (hasFiles) {
            const firstFile = chat.lastMessage.attachments[0];
            const fileType = firstFile.type || 'file';
            const fileName = firstFile.fileName || firstFile.name || '';
            const mimeType = firstFile.mimeType || '';
            
            if (fileType === 'image') {
              lastMessagePreview = '📷 Image';
            } else if (fileType === 'video') {
              lastMessagePreview = '🎥 Video';
            } else if (fileType === 'file' || fileType === 'raw') {
              if (fileName.toLowerCase().endsWith('.pdf') || mimeType === 'application/pdf') {
                lastMessagePreview = '📄 PDF';
              } else if (fileName.toLowerCase().endsWith('.doc') || fileName.toLowerCase().endsWith('.docx') || 
                         mimeType.includes('application/msword') || mimeType.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document')) {
                lastMessagePreview = '📝 Document';
              } else {
                lastMessagePreview = '📎 File';
              }
            } else if (fileType === 'audio') {
              lastMessagePreview = '🎵 Audio';
            } else {
              lastMessagePreview = '📎 File';
            }
          } else if (hasContent) {
            // Get first line of text content
            lastMessagePreview = chat.lastMessage.content.trim().split('\n')[0];
          } else {
            lastMessagePreview = '📎 File';
          }
        }
      }

      // Check if current user has starred this chat
      const isStarred = chat.starredBy && chat.starredBy.some(
        starredUserId => starredUserId.toString() === userId.toString()
      );

      // Deduplicate participants by ID to fix counting bug
      const uniqueParticipants = (chat.participants || []).filter((participant, index, self) => {
        if (!participant) return false;
        const participantId = (participant._id || participant.id || participant)?.toString();
        if (!participantId) return false;
        return index === self.findIndex(p => {
          const pId = (p?._id || p?.id || p)?.toString();
          return pId === participantId;
        });
      });

      return {
        _id: chat._id,
        id: chat._id,
        title: chat.title,
        description: chat.description,
        type: chat.type,
        name: displayName,
        role: displayRole,
        avatar: displayAvatar,
        logo: chat.logo || null, // Add logo field
        course: chat.course,
        group: chat.group,
        lastMessage: lastMessagePreview,
        lastMessageSender: lastMessageSender,
        lastMessageAt: chat.lastMessageAt,
        time: formatTime(chat.lastMessageAt),
        unreadCount,
        isOnline: false, // Will be updated via socket
        participants: uniqueParticipants, // Deduplicated participants
        createdBy: chat.createdBy,
        status: chat.status,
        isStarred: isStarred || false,
        isArchived: chat.isArchived || false, // Global archive status (affects all participants)
      };
    });

    res.json({
      success: true,
      count: formattedChats.length,
      data: formattedChats,
    });
  } catch (error) {
    console.error('Error fetching chats:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch chats',
      error: error.message,
    });
  }
});

// @route   GET /api/chats/:chatId/messages
// @desc    Get messages for a specific chat
// @access  Private
router.get('/:chatId/messages', protect, async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user._id;
    const { page = 1, limit = 50 } = req.query;

    // Verify user is a participant in this chat
    const chat = await Chat.findById(chatId);
    if (!chat) {
      return res.status(404).json({
        success: false,
        message: 'Chat not found',
      });
    }

    if (!chat.participants.some(p => p.toString() === userId.toString())) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to access this chat',
      });
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const messages = await Message.find({
      chat: chatId,
    })
      .populate('sender', 'firstName lastName email avatar role')
      .populate('deletedBy', '_id')
      .populate({
        path: 'replyTo',
        select: 'content sender',
        populate: {
          path: 'sender',
          select: 'firstName lastName'
        }
      })
      .sort({ createdAt: -1 })
      .limit(parseInt(limit))
      .skip(skip)
      .lean();
    
    // Convert userId to string for comparison
    const userIdStr = userId.toString();

    // Reverse to show oldest first
    messages.reverse();

    // Format messages
    const formattedMessages = messages.map(msg => {
      const isDeleted = !!msg.deletedAt;
      
      if (!isDeleted) {
        // Message not deleted, return normally
        return {
          id: msg._id,
          sender: msg.sender ? `${msg.sender.firstName} ${msg.sender.lastName}` : 'Unknown',
          senderId: msg.sender?._id,
          content: msg.content,
          time: formatTime(msg.createdAt),
          createdAt: msg.createdAt,
          isYou: msg.sender?._id?.toString() === userIdStr,
          files: msg.attachments || [],
          replyTo: formatReplyTo(msg.replyTo),
          isDeleted: false,
          deletedBy: null,
          deletedBySender: false,
        };
      }
      
      // Message is deleted - determine who should see it as deleted
      // Helper function to extract ID as string
      const getIdAsString = (obj) => {
        if (!obj) return null;
        if (typeof obj === 'string') return obj;
        // Handle populated object with _id
        if (obj._id) {
          return obj._id.toString ? obj._id.toString() : String(obj._id);
        }
        // Handle ObjectId directly
        if (obj.toString && typeof obj.toString === 'function') {
          return obj.toString();
        }
        return String(obj);
      };
      
      // Get IDs as strings for comparison
      const deletedById = getIdAsString(msg.deletedBy);
      const senderId = getIdAsString(msg.sender?._id);
      
      // Check if deleted by sender (everyone sees it as deleted)
      const deletedBySender = deletedById && senderId && deletedById === senderId;
      
      // Check if deleted by current user (only they see it as deleted)
      const deletedByCurrentUser = deletedById && deletedById === userIdStr;
      
      // Show as deleted if:
      // 1. Deleted by sender (everyone sees it) - ALWAYS show as deleted
      // 2. Deleted by current user (only they see it) - show as deleted only to the deleter
      const shouldShowAsDeleted = deletedBySender || deletedByCurrentUser;
      
      return {
        id: msg._id,
        sender: msg.sender ? `${msg.sender.firstName} ${msg.sender.lastName}` : 'Unknown',
        senderId: msg.sender?._id,
        content: msg.content,
        time: formatTime(msg.createdAt),
        createdAt: msg.createdAt,
        isYou: senderId === userIdStr,
        files: msg.attachments || [],
        replyTo: formatReplyTo(msg.replyTo),
        isDeleted: shouldShowAsDeleted,
        deletedBy: deletedById,
        deletedBySender: deletedBySender,
      };
    });

    // Update unread count to 0 for this user
    await Chat.findByIdAndUpdate(chatId, {
      $set: { [`unreadCount.${userId}`]: 0 },
    });

    res.json({
      success: true,
      count: formattedMessages.length,
      data: formattedMessages,
    });
  } catch (error) {
    console.error('Error fetching messages:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch messages',
      error: error.message,
    });
  }
});

// @route   POST /api/chats/:chatId/messages
// @desc    Send a message (with optional file attachments)
// @access  Private
router.post('/:chatId/messages', protect, upload.array('files', 10), async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user._id;
    const { content, replyTo } = req.body;

    // Verify user is a participant in this chat
    const chat = await Chat.findById(chatId);
    if (!chat) {
      return res.status(404).json({
        success: false,
        message: 'Chat not found',
      });
    }

    if (!chat.participants.some(p => p.toString() === userId.toString())) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to send messages in this chat',
      });
    }

    // Check if chat is archived - prevent sending messages to archived discussions
    if (chat.isArchived) {
      return res.status(403).json({
        success: false,
        message: 'Cannot send messages to an archived discussion',
      });
    }

    // Upload files to Cloudinary if any
    const attachments = [];
    if (req.files && req.files.length > 0) {
      for (const file of req.files) {
        try {
          const resourceType = getResourceType(file.mimetype);
          
          // Generate thumbnail for images and videos
          const shouldGenerateThumbnail = resourceType === 'image' || resourceType === 'video';
          const result = await uploadFileToCloudinary(
            file.buffer,
            'lms-chat-attachments',
            resourceType,
            shouldGenerateThumbnail
          );

          // Determine attachment type for frontend display
          let attachmentType = resourceType;
          if (resourceType === 'raw') {
            attachmentType = 'file';
          } else if (file.mimetype.startsWith('audio/')) {
            attachmentType = 'audio'; // Mark as audio for frontend
          }

          // Extract thumbnail URL from eager transformations
          let thumbnailUrl = null;
          if (shouldGenerateThumbnail && result.eager && result.eager.length > 0) {
            thumbnailUrl = result.eager[0].secure_url;
          }

          attachments.push({
            type: attachmentType,
            url: result.secure_url,
            thumbnail: thumbnailUrl,
            publicId: result.public_id,
            fileName: file.originalname,
            fileSize: file.size,
            mimeType: file.mimetype,
          });
        } catch (uploadError) {
          console.error('Error uploading file to Cloudinary:', uploadError);
          // Continue with other files even if one fails
        }
      }
    }

    // Create message
    const message = await Message.create({
      chat: chatId,
      sender: userId,
      content: content || '',
      attachments,
      replyTo: replyTo || null,
      status: 'sent',
    });

    // Populate message for response
    await message.populate('sender', 'firstName lastName email avatar role');
    if (replyTo) {
      await message.populate({
        path: 'replyTo',
        select: 'content sender',
        populate: {
          path: 'sender',
          select: 'firstName lastName'
        }
      });
    }

    // Get all participants except the sender
    const otherParticipants = chat.participants.filter(
      p => p.toString() !== userId.toString()
    );

    // Build update object to increment unreadCount for all participants except sender
    const unreadCountUpdate = {};
    otherParticipants.forEach(participantId => {
      unreadCountUpdate[`unreadCount.${participantId}`] = 1;
    });

    // Update chat's last message
    await Chat.findByIdAndUpdate(chatId, {
      lastMessage: message._id,
      lastMessageAt: message.createdAt,
      ...(Object.keys(unreadCountUpdate).length > 0 && { $inc: unreadCountUpdate }),
    });

    // Format message for socket emission
    const formattedMessage = {
      id: message._id,
      sender: `${message.sender.firstName} ${message.sender.lastName}`,
      senderId: message.sender._id,
      content: message.content,
      time: formatTime(message.createdAt),
      createdAt: message.createdAt,
      isYou: false, // Will be set to true on sender's client
      files: message.attachments,
      replyTo: formatReplyTo(message.replyTo),
    };

    // Emit socket event to all participants in the chat room
    const io = getIO();
    if (io) {
      io.to(chatId).emit('new_message', {
        chatId,
        message: formattedMessage,
      });
      
      // Also emit chat_updated event
      io.emit('chat_updated', {
        chatId,
        lastMessage: formattedMessage.content || 'File',
        lastMessageAt: formattedMessage.time,
        unreadCount: chat.unreadCount,
        participants: chat.participants,
      });
    }

    // Create notification if this is a reply to a learner's message
    if (replyTo) {
      try {
        // Fetch the original message to check if sender is a learner
        const originalMessage = await Message.findById(replyTo).populate('sender', 'role');
        
        if (originalMessage && originalMessage.sender && originalMessage.sender.role === 'learner') {
          // Only create notification if the replier is different from the original message sender
          // (prevent notifications when learner replies to their own message)
          if (userId.toString() !== originalMessage.sender._id.toString()) {
            // Create or update notification for the learner
            await createOrUpdateMessageReplyNotification(
              userId.toString(),
              replyTo,
              chatId,
              originalMessage.sender._id.toString(),
              originalMessage.content || ''
            );
          }
        }
      } catch (notificationError) {
        // Don't block message creation if notification fails
        console.error('Error creating message reply notification:', notificationError);
      }
    }

    res.json({
      success: true,
      message: 'Message sent successfully',
      data: {
        id: message._id,
        sender: `${message.sender.firstName} ${message.sender.lastName}`,
        senderId: message.sender._id,
        content: message.content,
        time: formatTime(message.createdAt),
        createdAt: message.createdAt,
        isYou: true,
        files: message.attachments,
        replyTo: formatReplyTo(message.replyTo),
      },
    });
  } catch (error) {
    console.error('Error sending message:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to send message',
      error: error.message,
    });
  }
});

// @route   DELETE /api/chats/messages/:messageId
// @desc    Soft delete a message
// @access  Private
router.delete('/messages/:messageId', protect, async (req, res) => {
  try {
    const { messageId } = req.params;
    const userId = req.user._id;

    // Find the message
    const message = await Message.findById(messageId);
    if (!message) {
      return res.status(404).json({
        success: false,
        message: 'Message not found',
      });
    }

    // Verify user is a participant in the chat
    const chat = await Chat.findById(message.chat);
    if (!chat) {
      return res.status(404).json({
        success: false,
        message: 'Chat not found',
      });
    }

    if (!chat.participants.some(p => p.toString() === userId.toString())) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this message',
      });
    }

    // Always populate sender to ensure we have the full object for comparison
    // message.sender from findById is an ObjectId reference, not a populated object
    await message.populate('sender', '_id');
    
    // Check if message was deleted by sender (everyone sees deleted) or by someone else (only they see deleted)
    // After populate, message.sender will be an object with _id property
    // Extract sender ID - handle both populated object and ObjectId
    let senderId = null;
    if (message.sender) {
      // If populated, it will have _id property
      if (message.sender._id) {
        senderId = message.sender._id.toString();
      } 
      // If it's still an ObjectId (populate didn't work), convert it directly
      else if (typeof message.sender.toString === 'function') {
        senderId = message.sender.toString();
      } else {
        senderId = String(message.sender);
      }
    }
    
    const userIdStr = userId.toString();
    const isDeletedBySender = senderId && senderId === userIdStr;
    
    // Check if this is the last message in the chat
    const isLastMessage = chat.lastMessage && chat.lastMessage.toString() === messageId.toString();
    
    // Soft delete the message
    message.deletedAt = new Date();
    message.deletedBy = userId;
    await message.save();

    // If this was the last message, find the new last message
    let newLastMessage = null;
    let newLastMessageAt = chat.lastMessageAt;
    if (isLastMessage) {
      const previousMessage = await Message.findOne({
        chat: message.chat,
        _id: { $ne: messageId },
        deletedAt: null, // Only get non-deleted messages
      })
        .sort({ createdAt: -1 })
        .populate('sender', 'firstName lastName email avatar role')
        .lean();
      
      if (previousMessage) {
        newLastMessage = previousMessage._id;
        newLastMessageAt = previousMessage.createdAt;
      } else {
        // No previous messages, set to null
        newLastMessage = null;
        newLastMessageAt = chat.createdAt || new Date();
      }
      
      // Update chat's last message
      await Chat.findByIdAndUpdate(message.chat, {
        lastMessage: newLastMessage,
        lastMessageAt: newLastMessageAt,
      });
    }

    // Emit socket event to notify other participants
    const io = getIO();
    if (io) {
      io.to(message.chat.toString()).emit('message_deleted', {
        chatId: message.chat.toString(),
        messageId: message._id.toString(),
        deletedBy: userIdStr,
        deletedBySender: isDeletedBySender,
        senderId: senderId, // Include sender ID for verification
        isLastMessage: isLastMessage, // Indicate if this was the last message
      });
      
      // If this was the last message, emit chat_updated event to refresh sidebar
      // Frontend will fetch chats again to get the properly formatted lastMessage
      if (isLastMessage) {
        chat.participants.forEach(participantId => {
          io.to(`user:${participantId.toString()}`).emit('chat_updated', {
            chatId: message.chat.toString(),
          });
        });
      }
    }

    res.json({
      success: true,
      message: 'Message deleted successfully',
      data: {
        messageId: message._id.toString(),
        isDeleted: true,
        deletedBy: userIdStr,
        deletedBySender: isDeletedBySender,
      },
    });
  } catch (error) {
    console.error('Error deleting message:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete message',
      error: error.message,
    });
  }
});

// @route   POST /api/chats/create
// @desc    Create a new discussion (General, Course, or Group type)
// @access  Private (Admin, Superadmin)
router.post(
  '/create',
  protect,
  authorize('admin', 'superadmin', 'instructor'),
  requireInstructorPermission('canManageDiscussions', 'You do not have permission to manage discussions'),
  upload.single('logo'),
  async (req, res) => {
  try {
    const { title, description, type, courseId, groupId, participantIds: participantIdsStr } = req.body;
    const userId = req.user._id;
    const userRole = req.user.role;
    
    // Parse participantIds from JSON string (FormData sends it as string)
    let participantIds = [];
    if (participantIdsStr) {
      try {
        participantIds = typeof participantIdsStr === 'string' ? JSON.parse(participantIdsStr) : participantIdsStr;
      } catch (e) {
        participantIds = Array.isArray(participantIdsStr) ? participantIdsStr : [];
      }
    }
    
    // Handle logo upload if provided
    let logoUrl = null;
    let logoPublicId = null;
    if (req.file) {
      try {
        const resourceType = getResourceType(req.file.mimetype);
        // Only allow images for logo
        if (resourceType !== 'image') {
          return res.status(400).json({
            success: false,
            message: 'Logo must be an image file',
          });
        }
        const result = await uploadFileToCloudinary(
          req.file.buffer,
          'lms-discussion-logos',
          'image',
          false // No thumbnail needed for logo
        );
        logoUrl = result.secure_url;
        logoPublicId = result.public_id;
      } catch (uploadError) {
        console.error('Error uploading logo to Cloudinary:', uploadError);
        return res.status(500).json({
          success: false,
          message: 'Failed to upload logo',
          error: uploadError.message,
        });
      }
    }

    // Validation
    if (!title || !title.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Title is required and cannot be empty',
      });
    }
    
    if (!type) {
      return res.status(400).json({
        success: false,
        message: 'Discussion type is required',
      });
    }

    // participantIds can be empty - creator will be added automatically
    if (!participantIds || !Array.isArray(participantIds)) {
      return res.status(400).json({
        success: false,
        message: 'participantIds must be an array',
      });
    }

    // Validate type-specific requirements
    if (type === 'Course' && !courseId) {
      return res.status(400).json({
        success: false,
        message: 'Course ID is required for Course type discussion',
      });
    }

    if (type === 'Group' && !groupId) {
      return res.status(400).json({
        success: false,
        message: 'Group ID is required for Group type discussion',
      });
    }

    // Verify course exists if Course type and get course instructor
    let courseInstructor = null;
    if (type === 'Course') {
      const course = await Course.findById(courseId);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }
      
      // Check if a discussion already exists for this course (including archived ones)
      const existingCourseDiscussion = await Chat.findOne({
        type: 'Course',
        course: courseId,
      });
      
      if (existingCourseDiscussion) {
        return res.status(400).json({
          success: false,
          message: 'A discussion already exists for this course',
        });
      }
      
      // Get course instructor
      courseInstructor = course.instructor;
    }

    // Verify group exists if Group type and get group members
    let groupMembers = [];
    let groupInstructor = null;
    if (type === 'Group') {
      const group = await Group.findById(groupId);
      if (!group) {
        return res.status(404).json({
          success: false,
          message: 'Group not found',
        });
      }
      
      // Check if a discussion already exists for this group (including archived ones)
      const existingGroupDiscussion = await Chat.findOne({
        type: 'Group',
        group: groupId,
      });
      
      if (existingGroupDiscussion) {
        return res.status(400).json({
          success: false,
          message: 'A discussion already exists for this group',
        });
      }
      
      // Get all group members (students) and instructor
      groupMembers = group.members || [];
      groupInstructor = group.instructor;
    }

    // Verify all participants exist and are valid (if any are provided)
    if (participantIds.length > 0) {
      const participants = await User.find({ _id: { $in: participantIds }, isActive: true });
      if (participants.length !== participantIds.length) {
        return res.status(400).json({
          success: false,
          message: 'One or more participants are invalid',
        });
      }
    }

    // Build participant list: creator + manually selected + course instructor (for Course type) + group members + group instructor (for Group type)
    const participantIdSet = new Set();
    
    // Add creator
    const creatorId = mongoose.Types.ObjectId.isValid(userId) ? (typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId) : userId;
    participantIdSet.add(creatorId.toString());
    
    // Add manually selected participants
    participantIds.forEach(id => {
      if (mongoose.Types.ObjectId.isValid(id)) {
        const objectId = typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id;
        participantIdSet.add(objectId.toString());
      }
    });
    
    // For Course type: automatically add course instructor
    if (type === 'Course') {
      // Add course instructor
      if (courseInstructor) {
        const instructorId = mongoose.Types.ObjectId.isValid(courseInstructor) 
          ? (typeof courseInstructor === 'string' ? new mongoose.Types.ObjectId(courseInstructor) : courseInstructor) 
          : courseInstructor;
        participantIdSet.add(instructorId.toString());
      }
    }
    
    // For Group type: automatically add all group members and instructor
    if (type === 'Group') {
      // Add group instructor
      if (groupInstructor) {
        const instructorId = mongoose.Types.ObjectId.isValid(groupInstructor) 
          ? (typeof groupInstructor === 'string' ? new mongoose.Types.ObjectId(groupInstructor) : groupInstructor) 
          : groupInstructor;
        participantIdSet.add(instructorId.toString());
      }
      
      // Add all group members (students)
      groupMembers.forEach(memberId => {
        if (mongoose.Types.ObjectId.isValid(memberId)) {
          const objectId = typeof memberId === 'string' ? new mongoose.Types.ObjectId(memberId) : memberId;
          participantIdSet.add(objectId.toString());
        }
      });
    }
    
    // Convert Set back to array of ObjectIds
    const allParticipantIds = Array.from(participantIdSet).map(idStr => new mongoose.Types.ObjectId(idStr));

    // Initialize unread count map (use string IDs for Map keys)
    const unreadCountMap = new Map();
    allParticipantIds.forEach(pid => {
      const pidStr = pid.toString();
      unreadCountMap.set(pidStr, 0);
    });

    // Create chat
    let chat;
    try {
      chat = await Chat.create({
        title,
        description: description || '',
        type,
        course: type === 'Course' ? courseId : null,
        group: type === 'Group' ? groupId : null,
        participants: allParticipantIds, // Store as ObjectIds
        createdBy: userId,
        unreadCount: Object.fromEntries(unreadCountMap),
        status: 'Active',
        logo: logoUrl,
        logoPublicId: logoPublicId,
      });
    } catch (error) {
      // Handle unique index violation (duplicate course/group discussion)
      if (error.code === 11000) {
        if (error.keyPattern && error.keyPattern.course) {
          return res.status(400).json({
            success: false,
            message: 'A discussion already exists for this course',
          });
        }
        if (error.keyPattern && error.keyPattern.group) {
          return res.status(400).json({
            success: false,
            message: 'A discussion already exists for this group',
          });
        }
      }
      throw error; // Re-throw if it's not a duplicate error
    }

    // Populate chat data
    await chat.populate('participants', 'firstName lastName email avatar role');
    if (type === 'Course') {
      await chat.populate('course', 'name code');
    }
    if (type === 'Group') {
      await chat.populate('group', 'name groupCode');
    }

    // Log activity for instructors
    if (userRole === 'instructor') {
      const discussionContext = type === 'Course' 
        ? `for course "${chat.course?.name || 'Unknown'}"`
        : type === 'Group'
        ? `for group "${chat.group?.name || 'Unknown'}"`
        : '';
      
      await logInstructorActivity(
        userId,
        'Discussion Created',
        `Created discussion "${title}" ${discussionContext}`,
        {
          discussionId: chat._id,
          discussionTitle: title,
          type: type,
          courseId: type === 'Course' ? courseId : null,
          groupId: type === 'Group' ? groupId : null,
        }
      );
    }

    res.json({
      success: true,
      message: 'Discussion created successfully',
      data: {
        _id: chat._id,
        id: chat._id,
        title: chat.title,
        description: chat.description,
        type: chat.type,
        course: chat.course,
        group: chat.group,
        participants: chat.participants,
        createdBy: userId,
        lastMessage: '',
        lastMessageAt: chat.createdAt,
        time: formatTime(chat.createdAt),
        unreadCount: 0,
        status: chat.status,
      },
    });
  } catch (error) {
    console.error('Error creating discussion:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create discussion',
      error: error.message,
    });
  }
  }
);

// @route   PUT /api/chats/:chatId/archive
// @desc    Archive or unarchive a discussion (global archive - affects all participants)
// @access  Private (Admin, Superadmin, Instructor)
router.put(
  '/:chatId/archive',
  protect,
  authorize('admin', 'superadmin', 'instructor'),
  requireInstructorPermission('canManageDiscussions', 'You do not have permission to manage discussions'),
  async (req, res) => {
  try {
    const { chatId } = req.params;
    const { archive } = req.body; // true to archive, false to unarchive
    const userId = req.user._id;
    const userRole = req.user.role;

    // Find the chat
    const chat = await Chat.findById(chatId);
    if (!chat) {
      return res.status(404).json({
        success: false,
        message: 'Discussion not found',
      });
    }

    // Check permissions:
    // - Admins and superadmins can archive any discussion
    // - Instructors can only archive discussions they created
    if (userRole === 'instructor') {
      const creatorId = (chat.createdBy?._id || chat.createdBy)?.toString();
      if (creatorId !== userId.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Instructors can only archive discussions they created',
        });
      }
    }

    // Check if user is a participant (can archive)
    if (!chat.participants.some(p => p.toString() === userId.toString())) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to archive this discussion',
      });
    }

    // Global archive - affects all participants
    chat.isArchived = archive !== false; // true to archive, false to unarchive
    chat.status = archive !== false ? 'Archived' : 'Active';

    // Track who archived it (for history/audit)
    if (archive !== false) {
      // Add to archivedBy if not already there
      const alreadyArchived = chat.archivedBy.some(
        entry => entry.user.toString() === userId.toString()
      );
      if (!alreadyArchived) {
        chat.archivedBy.push({
          user: userId,
          archivedAt: new Date(),
        });
      }
    } else {
      // When unarchiving, clear archivedBy (or keep for history - your choice)
      // For now, we'll keep the history but mark as unarchived
      // chat.archivedBy = []; // Uncomment if you want to clear history on unarchive
    }

    await chat.save();

    res.json({
      success: true,
      message: `Discussion ${archive !== false ? 'archived' : 'unarchived'} successfully`,
      data: {
        _id: chat._id,
        id: chat._id,
        isArchived: chat.isArchived, // Global archive status
        status: chat.status,
      },
    });
  } catch (error) {
    console.error('Error archiving discussion:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to archive discussion',
      error: error.message,
    });
  }
  }
);

// @route   DELETE /api/chats/:chatId
// @desc    Delete a discussion (Admin/Superadmin can delete any, Instructor can delete only their own)
// @access  Private (Admin, Superadmin, Instructor)
router.delete(
  '/:chatId',
  protect,
  authorize('admin', 'superadmin', 'instructor'),
  requireInstructorPermission('canManageDiscussions', 'You do not have permission to manage discussions'),
  async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user._id;
    const userRole = req.user.role;

    // Find the chat
    const chat = await Chat.findById(chatId);
    if (!chat) {
      return res.status(404).json({
        success: false,
        message: 'Discussion not found',
      });
    }

    // Check permissions:
    // - Admins and superadmins can delete any discussion
    // - Instructors can only delete discussions they created
    if (userRole === 'instructor') {
      const creatorId = (chat.createdBy?._id || chat.createdBy)?.toString();
      if (creatorId !== userId.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Instructors can only delete discussions they created',
        });
      }
    }

    // Get all participants before deletion for socket notification
    const participantIds = chat.participants.map(p => p.toString());

    // Fetch all messages to get their attachments for Cloudinary cleanup
    const messages = await Message.find({ chat: chatId });
    
    // Delete all attachment files from Cloudinary
    const deletePromises = [];
    
    // Delete discussion logo from Cloudinary if it exists
    if (chat.logoPublicId) {
      deletePromises.push(
        deleteFileFromCloudinary(chat.logoPublicId).catch(error => {
          // Log error but don't fail the entire deletion
          console.error(`Error deleting discussion logo from Cloudinary ${chat.logoPublicId}:`, error);
        })
      );
    }
    
    // Delete all message attachments from Cloudinary
    for (const message of messages) {
      if (message.attachments && message.attachments.length > 0) {
        for (const attachment of message.attachments) {
          if (attachment.publicId) {
            deletePromises.push(
              deleteFileFromCloudinary(attachment.publicId).catch(error => {
                // Log error but don't fail the entire deletion
                console.error(`Error deleting Cloudinary file ${attachment.publicId}:`, error);
              })
            );
          }
        }
      }
    }
    
    // Wait for all Cloudinary deletions to complete (or fail gracefully)
    await Promise.all(deletePromises);

    // Delete all messages associated with this chat from database
    await Message.deleteMany({ chat: chatId });

    // Delete the chat itself
    await Chat.findByIdAndDelete(chatId);

    // Emit socket event to notify all participants that the chat was deleted
    const io = getIO();
    if (io) {
      participantIds.forEach(participantId => {
        io.to(`user:${participantId}`).emit('chat_deleted', {
          chatId: chatId,
          deletedBy: userId.toString(),
        });
      });
    }

    res.json({
      success: true,
      message: 'Discussion deleted successfully',
      data: {
        chatId: chatId,
      },
    });
  } catch (error) {
    console.error('Error deleting discussion:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete discussion',
      error: error.message,
    });
  }
  }
);

// @route   PUT /api/chats/:chatId
// @desc    Update a discussion
// @access  Private (Admin, Superadmin, Instructor)
router.put(
  '/:chatId',
  protect,
  authorize('admin', 'superadmin', 'instructor'),
  requireInstructorPermission('canManageDiscussions', 'You do not have permission to manage discussions'),
  upload.single('logo'),
  async (req, res) => {
  try {
    const { chatId } = req.params;
    const { title, description, type, courseId, groupId, participantIds: participantIdsStr } = req.body;
    const userId = req.user._id;
    const userRole = req.user.role;

    // Find the chat
    const chat = await Chat.findById(chatId);
    if (!chat) {
      return res.status(404).json({
        success: false,
        message: 'Discussion not found',
      });
    }

    // Check if user is a participant (can edit)
    if (!chat.participants.some(p => p.toString() === userId.toString())) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to edit this discussion',
      });
    }

    // Parse participantIds from JSON string (FormData sends it as string)
    let participantIds = [];
    if (participantIdsStr) {
      try {
        participantIds = typeof participantIdsStr === 'string' ? JSON.parse(participantIdsStr) : participantIdsStr;
      } catch (e) {
        participantIds = Array.isArray(participantIdsStr) ? participantIdsStr : [];
      }
    }

    // Handle logo upload if provided
    let logoUrl = chat.logo; // Keep existing logo by default
    let logoPublicId = chat.logoPublicId; // Keep existing publicId by default
    
    if (req.file) {
      try {
        const resourceType = getResourceType(req.file.mimetype);
        // Only allow images for logo
        if (resourceType !== 'image') {
          return res.status(400).json({
            success: false,
            message: 'Logo must be an image file',
          });
        }
        
        // Delete old logo from Cloudinary if it exists
        if (chat.logoPublicId) {
          try {
            const cloudinary = require('cloudinary').v2;
            await cloudinary.uploader.destroy(chat.logoPublicId);
          } catch (deleteError) {
            console.error('Error deleting old logo from Cloudinary:', deleteError);
            // Continue even if deletion fails
          }
        }
        
        const result = await uploadFileToCloudinary(
          req.file.buffer,
          'lms-discussion-logos',
          'image',
          false // No thumbnail needed for logo
        );
        logoUrl = result.secure_url;
        logoPublicId = result.public_id;
      } catch (uploadError) {
        console.error('Error uploading logo to Cloudinary:', uploadError);
        return res.status(500).json({
          success: false,
          message: 'Failed to upload logo',
          error: uploadError.message,
        });
      }
    }

    // Validate type-specific requirements if type is being changed
    if (type && type !== chat.type) {
      if (type === 'Course' && !courseId) {
        return res.status(400).json({
          success: false,
          message: 'Course ID is required for Course type discussion',
        });
      }

      if (type === 'Group' && !groupId) {
        return res.status(400).json({
          success: false,
          message: 'Group ID is required for Group type discussion',
        });
      }
    }

    // Verify course exists if Course type
    if (type === 'Course' && courseId) {
      const course = await Course.findById(courseId);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }
      
      // Check if another discussion already exists for this course (excluding current chat)
      const existingCourseDiscussion = await Chat.findOne({
        type: 'Course',
        course: courseId,
        _id: { $ne: chatId },
      });
      
      if (existingCourseDiscussion) {
        return res.status(400).json({
          success: false,
          message: 'A discussion already exists for this course',
        });
      }
    }

    // Verify group exists if Group type and get group members
    let groupMembers = [];
    let groupInstructor = null;
    const finalType = type || chat.type;
    if (finalType === 'Group') {
      const groupIdToUse = groupId || chat.group;
      if (groupIdToUse) {
        const group = await Group.findById(groupIdToUse);
        if (!group) {
          return res.status(404).json({
            success: false,
            message: 'Group not found',
          });
        }
        
        // Check if another discussion already exists for this group (excluding current chat)
        const existingGroupDiscussion = await Chat.findOne({
          type: 'Group',
          group: groupIdToUse,
          _id: { $ne: chatId },
        });
        
        if (existingGroupDiscussion) {
          return res.status(400).json({
            success: false,
            message: 'A discussion already exists for this group',
          });
        }
        
        // Get all group members (students) and instructor
        groupMembers = group.members || [];
        groupInstructor = group.instructor;
      }
    }

    // Verify all participants exist and are valid (if any are provided)
    if (participantIds.length > 0) {
      const participants = await User.find({ _id: { $in: participantIds }, isActive: true });
      if (participants.length !== participantIds.length) {
        return res.status(400).json({
          success: false,
          message: 'One or more participants are invalid',
        });
      }
    }

    // Build participant list: creator + manually selected + group members + group instructor (for Group type)
    let allParticipantIds;
    if (participantIds.length > 0 || finalType === 'Group') {
      const participantIdSet = new Set();
      
      // Add creator
      const creatorId = mongoose.Types.ObjectId.isValid(chat.createdBy) 
        ? (typeof chat.createdBy === 'string' ? new mongoose.Types.ObjectId(chat.createdBy) : chat.createdBy) 
        : chat.createdBy;
      participantIdSet.add(creatorId.toString());
      
      // Add manually selected participants (if any)
      participantIds.forEach(id => {
        if (mongoose.Types.ObjectId.isValid(id)) {
          const objectId = typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id;
          participantIdSet.add(objectId.toString());
        }
      });
      
      // For Group type: automatically add all group members and instructor
      if (finalType === 'Group') {
        // Add group instructor
        if (groupInstructor) {
          const instructorId = mongoose.Types.ObjectId.isValid(groupInstructor) 
            ? (typeof groupInstructor === 'string' ? new mongoose.Types.ObjectId(groupInstructor) : groupInstructor) 
            : groupInstructor;
          participantIdSet.add(instructorId.toString());
        }
        
        // Add all group members (students)
        groupMembers.forEach(memberId => {
          if (mongoose.Types.ObjectId.isValid(memberId)) {
            const objectId = typeof memberId === 'string' ? new mongoose.Types.ObjectId(memberId) : memberId;
            participantIdSet.add(objectId.toString());
          }
        });
      }
      
      // Convert Set back to array of ObjectIds
      allParticipantIds = Array.from(participantIdSet).map(idStr => new mongoose.Types.ObjectId(idStr));
    } else {
      // Keep existing participants if no new participants provided and not Group type
      allParticipantIds = chat.participants;
    }

    // Update chat
    const updateData = {};
    if (title) updateData.title = title;
    if (description !== undefined) updateData.description = description || '';
    if (type) updateData.type = type;
    if (type === 'Course') {
      updateData.course = courseId || null;
      updateData.group = null;
    } else if (type === 'Group') {
      updateData.group = groupId || null;
      updateData.course = null;
    } else if (type === 'General') {
      updateData.course = null;
      updateData.group = null;
    }
    if (participantIds.length > 0) {
      updateData.participants = allParticipantIds; // Store as ObjectIds
    }
    updateData.logo = logoUrl;
    updateData.logoPublicId = logoPublicId;

    const updatedChat = await Chat.findByIdAndUpdate(chatId, updateData, { new: true });

    // Populate chat data
    await updatedChat.populate('participants', 'firstName lastName email avatar role');
    if (updatedChat.type === 'Course') {
      await updatedChat.populate('course', 'name code');
    }
    if (updatedChat.type === 'Group') {
      await updatedChat.populate('group', 'name groupCode');
    }

    res.json({
      success: true,
      message: 'Discussion updated successfully',
      data: {
        _id: updatedChat._id,
        id: updatedChat._id,
        title: updatedChat.title,
        description: updatedChat.description,
        type: updatedChat.type,
        course: updatedChat.course,
        group: updatedChat.group,
        participants: updatedChat.participants,
        createdBy: updatedChat.createdBy,
        logo: updatedChat.logo,
        status: updatedChat.status,
      },
    });
  } catch (error) {
    console.error('Error updating discussion:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update discussion',
      error: error.message,
    });
  }
  }
);

// @route   POST /api/chats/create-direct
// @desc    Create or get existing direct chat between superadmin and admin
// @access  Private
router.post('/create-direct', protect, async (req, res) => {
  try {
    const { otherUserId } = req.body;
    const userId = req.user._id;
    const userRole = req.user.role;

    if (!otherUserId) {
      return res.status(400).json({
        success: false,
        message: 'Other user ID is required',
      });
    }

    // Verify role restrictions
    if (userRole === 'superadmin') {
      const otherUser = await User.findById(otherUserId);
      if (!otherUser || otherUser.role !== 'admin') {
        return res.status(403).json({
          success: false,
          message: 'Superadmin can only chat with admins',
        });
      }
    } else if (userRole === 'admin') {
      const otherUser = await User.findById(otherUserId);
      if (!otherUser || otherUser.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Admin can only chat with superadmin',
        });
      }
    } else {
      return res.status(403).json({
        success: false,
        message: 'Only superadmin and admin can use direct chat',
      });
    }

    // Find or create direct chat
    let chat = await Chat.findOne({
      type: 'Direct',
      participants: { $all: [userId, otherUserId], $size: 2 },
    });

    if (!chat) {
      const unreadCountMap = new Map();
      unreadCountMap.set(userId.toString(), 0);
      unreadCountMap.set(otherUserId.toString(), 0);

      chat = await Chat.create({
        title: 'Direct Chat',
        type: 'Direct',
        participants: [userId, otherUserId],
        createdBy: userId,
        unreadCount: Object.fromEntries(unreadCountMap),
        status: 'Active',
      });
    }

    // Populate chat data
    await chat.populate('participants', 'firstName lastName email avatar role');
    await chat.populate('lastMessage');

    const otherParticipant = chat.participants.find(
      p => p._id.toString() !== userId.toString()
    );

    // Format last message preview based on content and files
    let lastMessagePreview = '';
    if (chat.lastMessage) {
      // Check if message is deleted
      if (chat.lastMessage.deletedAt) {
        lastMessagePreview = 'Message deleted';
      } else {
        const hasContent = chat.lastMessage.content && chat.lastMessage.content.trim().length > 0;
        const hasFiles = chat.lastMessage.attachments && chat.lastMessage.attachments.length > 0;
        
        if (hasFiles) {
          const firstFile = chat.lastMessage.attachments[0];
          const fileType = firstFile.type || 'file';
          const fileName = firstFile.fileName || firstFile.name || '';
          const mimeType = firstFile.mimeType || '';
          
          if (fileType === 'image') {
            lastMessagePreview = '📷 Image';
          } else if (fileType === 'video') {
            lastMessagePreview = '🎥 Video';
          } else if (fileType === 'file' || fileType === 'raw') {
            if (fileName.toLowerCase().endsWith('.pdf') || mimeType === 'application/pdf') {
              lastMessagePreview = '📄 PDF';
            } else if (fileName.toLowerCase().endsWith('.doc') || fileName.toLowerCase().endsWith('.docx') || 
                       mimeType.includes('application/msword') || mimeType.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document')) {
              lastMessagePreview = '📝 Document';
            } else {
              lastMessagePreview = '📎 File';
            }
          } else if (fileType === 'audio') {
            lastMessagePreview = '🎵 Audio';
          } else {
            lastMessagePreview = '📎 File';
          }
        } else if (hasContent) {
          // Get first line of text content
          lastMessagePreview = chat.lastMessage.content.trim().split('\n')[0];
        } else {
          lastMessagePreview = '📎 File';
        }
      }
    }

    res.json({
      success: true,
      message: 'Chat retrieved/created successfully',
      data: {
        _id: chat._id,
        id: chat._id,
        name: otherParticipant ? `${otherParticipant.firstName} ${otherParticipant.lastName}` : 'Unknown',
        role: otherParticipant?.role || 'Unknown',
        avatar: otherParticipant?.avatar || null,
        lastMessage: lastMessagePreview,
        lastMessageAt: chat.lastMessageAt,
        time: formatTime(chat.lastMessageAt),
        unreadCount: (() => {
          const unreadCountMap = chat.unreadCount instanceof Map 
            ? chat.unreadCount 
            : new Map(Object.entries(chat.unreadCount || {}));
          return unreadCountMap.get(userId.toString()) || 0;
        })(),
        participants: chat.participants,
      },
    });
  } catch (error) {
    console.error('Error creating/retrieving direct chat:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create/retrieve chat',
      error: error.message,
    });
  }
});

// @route   POST /api/chats/:chatId/toggle-star
// @desc    Toggle star status for a discussion
// @access  Private
router.post('/:chatId/toggle-star', protect, async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user._id;

    // Verify user is a participant in this chat
    const chat = await Chat.findById(chatId);
    if (!chat) {
      return res.status(404).json({
        success: false,
        message: 'Chat not found',
      });
    }

    if (!chat.participants.some(p => p.toString() === userId.toString())) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to star this chat',
      });
    }

    // Check if user has already starred
    const isStarred = chat.starredBy && chat.starredBy.some(
      starredUserId => starredUserId.toString() === userId.toString()
    );

    let updatedChat;
    if (isStarred) {
      // Remove star
      updatedChat = await Chat.findByIdAndUpdate(
        chatId,
        { $pull: { starredBy: userId } },
        { new: true }
      );
    } else {
      // Add star
      updatedChat = await Chat.findByIdAndUpdate(
        chatId,
        { $addToSet: { starredBy: userId } },
        { new: true }
      );
    }

    res.json({
      success: true,
      message: isStarred ? 'Discussion unstarred' : 'Discussion starred',
      data: {
        chatId: updatedChat._id,
        isStarred: !isStarred,
      },
    });
  } catch (error) {
    console.error('Error toggling star:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to toggle star',
      error: error.message,
    });
  }
});

// Helper function to format time
function formatTime(date) {
  if (!date) return '';
  const now = new Date();
  const messageDate = new Date(date);
  const diffInSeconds = Math.floor((now - messageDate) / 1000);

  if (diffInSeconds < 60) {
    return 'Just now';
  } else if (diffInSeconds < 3600) {
    const minutes = Math.floor(diffInSeconds / 60);
    return `${minutes} minute${minutes > 1 ? 's' : ''} ago`;
  } else if (diffInSeconds < 86400) {
    const hours = Math.floor(diffInSeconds / 3600);
    return `${hours} hour${hours > 1 ? 's' : ''} ago`;
  } else if (diffInSeconds < 604800) {
    const days = Math.floor(diffInSeconds / 86400);
    return `${days} day${days > 1 ? 's' : ''} ago`;
  } else {
    return messageDate.toLocaleDateString();
  }
}

module.exports = router;

