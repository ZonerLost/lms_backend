const express = require('express');
const { body, validationResult } = require('express-validator');
const crypto = require('crypto');
const Group = require('../models/Group');
const User = require('../models/User');
const Course = require('../models/Course');
const { protect } = require('../middleware/auth');
const { requireInstructorPermission } = require('../middleware/instructorPermission');
const { logInstructorActivity } = require('../utils/instructorActivityLogger');

const router = express.Router();

const getScopedGroupQueryForUser = async (user) => {
  if (user.role === 'superadmin') {
    return {};
  }

  if (user.role === 'admin') {
    const instructorsAddedByAdmin = await User.find({
      role: 'instructor',
      createdBy: user._id,
    }).select('_id');

    const instructorIds = instructorsAddedByAdmin.map((inst) => inst._id);
    return {
      $or: [
        { createdBy: user._id },
        { createdBy: { $in: instructorIds } },
      ],
    };
  }

  return { instructor: user._id };
};

// @route   GET /api/groups
// @desc    Get all groups
// @access  Private (Admin, Superadmin, Instructor)
router.get('/', protect, async (req, res) => {
  try {
    // Check if user is admin, superadmin, or instructor
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view groups',
      });
    }

    // Build query based on user role
    let query = {};
    
    if (req.user.role === 'admin') {
      // Admin: show groups created by this admin OR by instructors added by this admin
      const instructorsAddedByAdmin = await User.find({
        role: 'instructor',
        createdBy: req.user._id
      }).select('_id');
      
      const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
      
      query = {
        $or: [
          { createdBy: req.user._id }, // Groups created by this admin
          { createdBy: { $in: instructorIds } } // Groups created by instructors added by this admin
        ]
      };
    } else if (req.user.role === 'instructor') {
      // Instructor: show only groups where they are the instructor
      query = { instructor: req.user._id };
    }
    // For superadmin, query remains empty (show all groups)

    const groups = await Group.find(query)
      .populate('instructor', 'firstName lastName email employeeId')
      .populate('courses', 'name code')
      .populate('members', 'firstName lastName email studentId')
      .populate('createdBy', 'firstName lastName email')
      .sort({ createdAt: -1 });

    const formattedGroups = groups.map((group) => ({
      id: group._id.toString(),
      name: group.name,
      groupId: group.groupCode ? `#${group.groupCode}` : null,
      groupCode: group.groupCode,
      description: group.description,
      branch: group.branch,
      department: group.department,
      maxMembers: group.maxMembers,
      memberCount: group.members ? group.members.length : 0,
      instructor: group.instructor
        ? {
            id: group.instructor._id.toString(),
            name: `${group.instructor.firstName} ${group.instructor.lastName}`,
            email: group.instructor.email,
            employeeId: group.instructor.employeeId,
          }
        : null,
      location: group.location,
      timing: group.timing,
      courses: group.courses
        ? group.courses.map((course) => ({
            id: course._id.toString(),
            name: course.name,
            code: course.code,
          }))
        : [],
      tags: group.tags || [],
      members: group.members
        ? group.members.map((member) => ({
            id: member._id.toString(),
            name: `${member.firstName} ${member.lastName}`,
            email: member.email,
            studentId: member.studentId,
          }))
        : [],
      groupLink: group.groupLink,
      profileImage: group.profileImage,
      status: group.status,
      createdDate: group.createdAt.toISOString().split('T')[0],
      lastModified: group.updatedAt.toISOString().split('T')[0],
      createdBy: group.createdBy
        ? {
            id: group.createdBy._id.toString(),
            name: `${group.createdBy.firstName} ${group.createdBy.lastName}`,
          }
        : null,
    }));

    res.status(200).json({
      success: true,
      count: formattedGroups.length,
      data: {
        groups: formattedGroups,
      },
    });
  } catch (error) {
    console.error('Get groups error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/groups/my
// @desc    Get groups for the logged-in learner
// @access  Private (Learner)
router.get('/my', protect, async (req, res) => {
  try {
    if (req.user.role !== 'learner') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view learner groups',
      });
    }

    const learnerId = req.user._id;

    const groups = await Group.find({ members: learnerId })
      .populate('instructor', 'firstName lastName email employeeId')
      .populate('courses', 'name code')
      .populate('members', 'firstName lastName email studentId profilePicture')
      .populate('createdBy', 'firstName lastName email')
      .sort({ createdAt: -1 });

    const formattedGroups = groups.map((group) => ({
      id: group._id.toString(),
      name: group.name,
      groupId: group.groupCode ? `#${group.groupCode}` : null,
      groupCode: group.groupCode,
      description: group.description,
      branch: group.branch,
      department: group.department,
      maxMembers: group.maxMembers,
      memberCount: group.members ? group.members.length : 0,
      instructor: group.instructor
        ? {
            id: group.instructor._id.toString(),
            name: `${group.instructor.firstName} ${group.instructor.lastName}`,
            email: group.instructor.email,
            employeeId: group.instructor.employeeId,
          }
        : null,
      location: group.location,
      timing: group.timing,
      courses: group.courses
        ? group.courses.map((course) => ({
            id: course._id.toString(),
            name: course.name,
            code: course.code,
          }))
        : [],
      tags: group.tags || [],
      members: group.members
        ? group.members.map((member) => ({
            id: member._id.toString(),
            name: `${member.firstName} ${member.lastName}`,
            email: member.email,
            studentId: member.studentId,
            profileImage: member.profilePicture || null,
          }))
        : [],
      groupLink: group.groupLink,
      profileImage: group.profileImage,
      status: group.status,
      createdDate: group.createdAt.toISOString().split('T')[0],
      lastModified: group.updatedAt.toISOString().split('T')[0],
      createdBy: group.createdBy
        ? {
            id: group.createdBy._id.toString(),
            name: `${group.createdBy.firstName} ${group.createdBy.lastName}`,
          }
        : null,
    }));

    res.status(200).json({
      success: true,
      count: formattedGroups.length,
      data: {
        groups: formattedGroups,
      },
    });
  } catch (error) {
    console.error('Get learner groups error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   POST /api/groups
// @desc    Create a new group
// @access  Private (Admin, Superadmin)
router.post(
  '/',
  protect,
  requireInstructorPermission('canManageGroups', 'You do not have permission to manage groups'),
  [
    body('name')
      .trim()
      .notEmpty()
      .withMessage('Group name is required')
      .isLength({ min: 2 })
      .withMessage('Group name must be at least 2 characters'),
    body('department')
      .trim()
      .notEmpty()
      .withMessage('Department is required')
      .isLength({ min: 2, max: 100 })
      .withMessage('Department must be between 2 and 100 characters'),
    body('maxMembers')
      .isInt({ min: 1 })
      .withMessage('Max members must be a positive integer'),
    body('instructor')
      .notEmpty()
      .withMessage('Instructor is required')
      .isMongoId()
      .withMessage('Invalid instructor ID'),
  ],
  async (req, res) => {
    try {
      // Check if user is admin, superadmin, or instructor
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to create groups',
        });
      }
      
      // If user is instructor, set instructor to current user
      if (req.user.role === 'instructor') {
        req.body.instructor = req.user.id;
      }

      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const {
        name,
        groupCode,
        description,
        branch,
        department,
        maxMembers,
        instructor,
        location,
        timing,
        courses,
        tags,
        initialMembers,
        groupLink,
        profileImage,
      } = req.body;

      // Verify instructor exists and is an instructor
      const instructorUser = await User.findById(instructor);
      if (!instructorUser) {
        return res.status(404).json({
          success: false,
          message: 'Instructor not found',
        });
      }
      if (instructorUser.role !== 'instructor') {
        return res.status(400).json({
          success: false,
          message: 'Selected user is not an instructor',
        });
      }

      // Verify courses exist and belong to the instructor
      if (courses && courses.length > 0) {
        const courseDocs = await Course.find({ _id: { $in: courses } });
        if (courseDocs.length !== courses.length) {
          return res.status(400).json({
            success: false,
            message: 'One or more courses not found',
          });
        }
        // Check if all courses belong to the selected instructor
        const invalidCourses = courseDocs.filter((course) => {
          const courseInstructorId = course.instructor?.toString();
          return courseInstructorId !== instructor.toString();
        });
        if (invalidCourses.length > 0) {
          return res.status(400).json({
            success: false,
            message: 'One or more courses do not belong to the selected instructor',
          });
        }
      }

      // Verify initial members exist and are learners
      if (initialMembers && initialMembers.length > 0) {
        const memberDocs = await User.find({ _id: { $in: initialMembers } });
        if (memberDocs.length !== initialMembers.length) {
          return res.status(400).json({
            success: false,
            message: 'One or more members not found',
          });
        }
        const invalidMembers = memberDocs.filter((member) => member.role !== 'learner');
        if (invalidMembers.length > 0) {
          return res.status(400).json({
            success: false,
            message: 'One or more selected users are not learners',
          });
        }
        // Check if initial members count exceeds maxMembers
        if (initialMembers.length > maxMembers) {
          return res.status(400).json({
            success: false,
            message: `Cannot add ${initialMembers.length} members. Maximum allowed is ${maxMembers} members.`,
          });
        }
      }

      // Check if group code already exists (if provided)
      if (groupCode) {
        const existingGroup = await Group.findOne({ groupCode });
        if (existingGroup) {
          return res.status(400).json({
            success: false,
            message: 'Group code already exists',
          });
        }
      }

      const group = await Group.create({
        name,
        groupCode,
        description,
        branch,
        department,
        maxMembers,
        instructor,
        location,
        timing,
        courses: courses || [],
        tags: tags || [],
        members: initialMembers || [],
        groupLink,
        profileImage,
        createdBy: req.user.id,
        status: 'Active',
      });

      const populatedGroup = await Group.findById(group._id)
        .populate('instructor', 'firstName lastName email employeeId')
        .populate('courses', 'name code')
        .populate('members', 'firstName lastName email studentId')
        .populate('createdBy', 'firstName lastName email');

      // Log activity for instructors
      if (req.user.role === 'instructor' && instructor.toString() === req.user.id.toString()) {
        await logInstructorActivity(
          req.user.id,
          'Group Created',
          `Created group "${name}"`,
          { groupId: group._id, groupName: name }
        );
      }

      res.status(201).json({
        success: true,
        message: 'Group created successfully',
        data: {
          group: {
            id: populatedGroup._id.toString(),
            name: populatedGroup.name,
            groupId: populatedGroup.groupCode ? `#${populatedGroup.groupCode}` : null,
            groupCode: populatedGroup.groupCode,
            description: populatedGroup.description,
            branch: populatedGroup.branch,
            department: populatedGroup.department,
            maxMembers: populatedGroup.maxMembers,
            memberCount: populatedGroup.members ? populatedGroup.members.length : 0,
            instructor: populatedGroup.instructor
              ? {
                  id: populatedGroup.instructor._id.toString(),
                  name: `${populatedGroup.instructor.firstName} ${populatedGroup.instructor.lastName}`,
                  email: populatedGroup.instructor.email,
                }
              : null,
            location: populatedGroup.location,
            timing: populatedGroup.timing,
            courses: populatedGroup.courses || [],
            tags: populatedGroup.tags || [],
            members: populatedGroup.members || [],
            groupLink: populatedGroup.groupLink,
            profileImage: populatedGroup.profileImage,
            status: populatedGroup.status,
            createdDate: populatedGroup.createdAt.toISOString().split('T')[0],
            lastModified: populatedGroup.updatedAt.toISOString().split('T')[0],
          },
        },
      });
    } catch (error) {
      console.error('Create group error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during group creation',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/groups/join
// @desc    Learner joins a group using link and access code
// @access  Private (Learner)
router.post('/join', protect, async (req, res) => {
  try {
    if (req.user.role !== 'learner') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to join groups',
      });
    }

    const { link, code } = req.body;

    if (!link || !code) {
      return res.status(400).json({
        success: false,
        message: 'Group link and access code are required',
      });
    }

    // Check if group exists with the link
    const groupByLink = await Group.findOne({
      groupLink: link,
      status: 'Active',
    });

    if (!groupByLink) {
      return res.status(404).json({
        success: false,
        message: 'Invalid group link. Please check the link and try again.',
      });
    }

    // Check if access code matches
    if (groupByLink.groupCode !== code) {
      return res.status(400).json({
        success: false,
        message: 'Invalid access code. Please check the access code and try again.',
      });
    }

    const group = await Group.findById(groupByLink._id).populate('members', 'id');

    // Restrict to groups created by the learner's admin or that admin's instructors
    // Determine admin who ultimately owns this learner
    let adminId = null;
    if (req.user.createdBy) {
      const creator = await User.findById(req.user.createdBy).select('role createdBy');
      if (creator) {
        if (creator.role === 'admin') {
          adminId = creator._id;
        } else if (creator.role === 'instructor' && creator.createdBy) {
          adminId = creator.createdBy;
        }
      }
    }

    if (!adminId) {
      return res.status(403).json({
        success: false,
        message: 'You are not allowed to join this group',
      });
    }

    // All instructors created by this admin
    const instructorsOfAdmin = await User.find({
      role: 'instructor',
      createdBy: adminId,
    }).select('_id');

    const instructorIds = instructorsOfAdmin.map((inst) => inst._id.toString());

    const groupCreatorId = group.createdBy ? group.createdBy.toString() : null;
    const isCreatedByAdminOrInstructor =
      groupCreatorId &&
      (groupCreatorId === adminId.toString() || instructorIds.includes(groupCreatorId));

    if (!isCreatedByAdminOrInstructor) {
      return res.status(403).json({
        success: false,
        message: 'You cannot join this group because it is not managed by your admin',
      });
    }

    const learnerId = req.user._id.toString();

    // Check if already a member
    const isAlreadyMember = group.members.some(
      (memberId) => memberId.toString() === learnerId
    );

    if (isAlreadyMember) {
      return res.status(400).json({
        success: false,
        message: 'You are already a member of this group',
      });
    }

    // Enforce maxMembers
    if (group.members.length >= group.maxMembers) {
      return res.status(400).json({
        success: false,
        message: `This group is full. Maximum members: ${group.maxMembers}`,
      });
    }

    // Add learner to group members
    group.members.push(req.user._id);
    await group.save();

    return res.status(200).json({
      success: true,
      message: 'Successfully joined the group',
    });
  } catch (error) {
    console.error('Join group error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/groups/instructors
// @desc    Get all instructors for dropdown
// @access  Private (Admin, Superadmin)
router.get('/instructors', protect, async (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized',
      });
    }

    // Filter instructors by createdBy - only show instructors added by this admin
    const query = { role: 'instructor', isActive: true };
    if (req.user.role === 'admin') {
      query.createdBy = req.user._id;
    }
    // For superadmin, show all instructors (no filter)

    const instructors = await User.find(query)
      .select('_id firstName lastName email employeeId department')
      .sort({ firstName: 1, lastName: 1 });

    const formattedInstructors = instructors.map((instructor) => ({
      id: instructor._id.toString(),
      name: `${instructor.firstName} ${instructor.lastName}`,
      firstName: instructor.firstName,
      lastName: instructor.lastName,
      email: instructor.email,
      employeeId: instructor.employeeId,
      department: instructor.department,
    }));

    res.status(200).json({
      success: true,
      data: {
        instructors: formattedInstructors,
      },
    });
  } catch (error) {
    console.error('Get instructors error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/groups/courses/:instructorId
// @desc    Get courses for a specific instructor
// @access  Private (Admin, Superadmin, Instructor - own courses only)
router.get('/courses/:instructorId', protect, async (req, res) => {
  try {
    // Check if user is admin, superadmin, or instructor
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized',
      });
    }

    const { instructorId } = req.params;

    // If user is instructor, they can only access their own courses
    if (req.user.role === 'instructor') {
      if (req.user.id.toString() !== instructorId) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to access courses for this instructor',
        });
      }
    }

    // Verify instructor exists
    const instructor = await User.findById(instructorId);
    if (!instructor || instructor.role !== 'instructor') {
      return res.status(404).json({
        success: false,
        message: 'Instructor not found',
      });
    }

    const courses = await Course.find({ instructor: instructorId })
      .select('_id name code description')
      .sort({ name: 1 });

    const formattedCourses = courses.map((course) => ({
      id: course._id.toString(),
      name: course.name,
      code: course.code,
      description: course.description,
    }));

    res.status(200).json({
      success: true,
      data: {
        courses: formattedCourses,
      },
    });
  } catch (error) {
    console.error('Get courses error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/groups/learners
// @desc    Get all learners for dropdown
// @access  Private (Admin, Superadmin, Instructor)
router.get('/learners', protect, async (req, res) => {
  try {
    // Check if user is admin, superadmin, or instructor
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized',
      });
    }

    let query = { role: 'learner' };
    
    // For admin: show learners created by this admin OR by any instructor of this admin
    if (req.user.role === 'admin') {
      // Get all instructor IDs created by this admin
      const instructors = await User.find({ role: 'instructor', createdBy: req.user._id }).select('_id');
      const instructorIds = instructors.map(i => i._id);
      
      // Learners created by admin OR by any instructor of this admin
      query.createdBy = { $in: [req.user._id, ...instructorIds] };
    }
    // For superadmin: show all learners (no filter)
    // For instructor: show learners created by the admin who created this instructor OR by any instructor created by that admin
    else if (req.user.role === 'instructor') {
      const adminId = req.user.createdBy;

      // Get all instructor IDs created by this admin
      const instructors = await User.find({ role: 'instructor', createdBy: adminId }).select('_id');
      const instructorIds = instructors.map(i => i._id);

      // Learners created by admin OR by any instructor of this admin
      query.createdBy = { $in: [adminId, ...instructorIds] };
    }

    const learners = await User.find(query)
      .select('_id firstName lastName email studentId department')
      .sort({ firstName: 1, lastName: 1 });

    const formattedLearners = learners.map((learner) => ({
      id: learner._id.toString(),
      name: `${learner.firstName} ${learner.lastName}`,
      firstName: learner.firstName,
      lastName: learner.lastName,
      email: learner.email,
      studentId: learner.studentId,
      department: learner.department,
    }));

    res.status(200).json({
      success: true,
      data: {
        learners: formattedLearners,
      },
    });
  } catch (error) {
    console.error('Get learners error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/groups/bulk-status
// @desc    Bulk update group status (Active/Inactive)
// @access  Private (Admin, Superadmin, Instructor)
router.put(
  '/bulk-status',
  protect,
  requireInstructorPermission('canManageGroups', 'You do not have permission to manage groups'),
  [
    body('groupIds')
      .isArray({ min: 1 })
      .withMessage('groupIds must be a non-empty array'),
    body('groupIds.*')
      .isMongoId()
      .withMessage('Each group ID must be a valid Mongo ID'),
    body('status')
      .isIn(['Active', 'Inactive'])
      .withMessage('Status must be either Active or Inactive'),
  ],
  async (req, res) => {
    try {
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update group status',
        });
      }

      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { groupIds, status } = req.body;
      const scopeQuery = await getScopedGroupQueryForUser(req.user);

      const updateResult = await Group.updateMany(
        {
          _id: { $in: groupIds },
          ...scopeQuery,
        },
        { $set: { status } }
      );

      if (req.user.role === 'instructor' && updateResult.modifiedCount > 0) {
        await logInstructorActivity(
          req.user.id,
          'Group Status Updated',
          `Updated status to ${status} for ${updateResult.modifiedCount} group(s)`,
          { count: updateResult.modifiedCount, status }
        );
      }

      return res.status(200).json({
        success: true,
        message: `${updateResult.modifiedCount} group(s) updated successfully`,
        data: {
          matchedCount: updateResult.matchedCount,
          updatedCount: updateResult.modifiedCount,
          status,
        },
      });
    } catch (error) {
      console.error('Bulk status update error:', error);
      return res.status(500).json({
        success: false,
        message: 'Server error during bulk status update',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/groups/:id
// @desc    Update a group
// @access  Private (Admin, Superadmin)
router.put(
  '/:id',
  protect,
  requireInstructorPermission('canManageGroups', 'You do not have permission to manage groups'),
  [
    body('name')
      .optional()
      .trim()
      .isLength({ min: 2 })
      .withMessage('Group name must be at least 2 characters'),
    body('department')
      .optional()
      .trim()
      .isLength({ min: 2, max: 100 })
      .withMessage('Department must be between 2 and 100 characters'),
    body('maxMembers')
      .optional()
      .isInt({ min: 1 })
      .withMessage('Max members must be a positive integer'),
  ],
  async (req, res) => {
    try {
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update groups',
        });
      }

      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const group = await Group.findById(req.params.id);
      if (!group) {
        return res.status(404).json({
          success: false,
          message: 'Group not found',
        });
      }
      
      // If user is instructor, ensure they can only update their own groups
      if (req.user.role === 'instructor') {
        if (group.instructor.toString() !== req.user.id.toString()) {
          return res.status(403).json({
            success: false,
            message: 'Not authorized to update this group',
          });
        }
      }

      const updateData = { ...req.body };
      
      // If user is instructor, ensure instructor cannot be changed
      if (req.user.role === 'instructor') {
        updateData.instructor = req.user.id;
      }
      delete updateData.id;
      delete updateData._id;

      // If instructor is being updated, verify it exists
      if (updateData.instructor) {
        const instructorUser = await User.findById(updateData.instructor);
        if (!instructorUser || instructorUser.role !== 'instructor') {
          return res.status(400).json({
            success: false,
            message: 'Invalid instructor',
          });
        }
      }

      // If courses are being updated, verify they belong to the instructor
      if (updateData.courses && Array.isArray(updateData.courses)) {
        const instructorId = updateData.instructor || group.instructor;
        const courseDocs = await Course.find({ _id: { $in: updateData.courses } });
        const invalidCourses = courseDocs.filter((course) => {
          const courseInstructorId = course.instructor?.toString();
          return courseInstructorId !== instructorId.toString();
        });
        if (invalidCourses.length > 0) {
          return res.status(400).json({
            success: false,
            message: 'One or more courses do not belong to the selected instructor',
          });
        }
      }

      // If members are being updated, verify they are learners
      if (updateData.members && Array.isArray(updateData.members)) {
        const memberDocs = await User.find({ _id: { $in: updateData.members } });
        const invalidMembers = memberDocs.filter((member) => member.role !== 'learner');
        if (invalidMembers.length > 0) {
          return res.status(400).json({
            success: false,
            message: 'One or more selected users are not learners',
          });
        }
        // Check if members count exceeds maxMembers
        const maxMembersLimit = updateData.maxMembers !== undefined ? updateData.maxMembers : group.maxMembers;
        if (updateData.members.length > maxMembersLimit) {
          return res.status(400).json({
            success: false,
            message: `Cannot add ${updateData.members.length} members. Maximum allowed is ${maxMembersLimit} members.`,
          });
        }
      }

      Object.assign(group, updateData);
      await group.save();

      // Log activity for instructors
      if (req.user.role === 'instructor' && group.instructor && group.instructor.toString() === req.user.id.toString()) {
        await logInstructorActivity(
          req.user.id,
          'Group Updated',
          `Updated group "${group.name}"`,
          { groupId: group._id, groupName: group.name }
        );
      }

      const populatedGroup = await Group.findById(group._id)
        .populate('instructor', 'firstName lastName email employeeId')
        .populate('courses', 'name code')
        .populate('members', 'firstName lastName email studentId');

      res.status(200).json({
        success: true,
        message: 'Group updated successfully',
        data: {
          group: {
            id: populatedGroup._id.toString(),
            name: populatedGroup.name,
            groupId: populatedGroup.groupCode ? `#${populatedGroup.groupCode}` : null,
            groupCode: populatedGroup.groupCode,
            description: populatedGroup.description,
            branch: populatedGroup.branch,
            department: populatedGroup.department,
            maxMembers: populatedGroup.maxMembers,
            memberCount: populatedGroup.members ? populatedGroup.members.length : 0,
            instructor: populatedGroup.instructor
              ? {
                  id: populatedGroup.instructor._id.toString(),
                  name: `${populatedGroup.instructor.firstName} ${populatedGroup.instructor.lastName}`,
                  email: populatedGroup.instructor.email,
                }
              : null,
            location: populatedGroup.location,
            timing: populatedGroup.timing,
            courses: populatedGroup.courses || [],
            tags: populatedGroup.tags || [],
            members: populatedGroup.members || [],
            groupLink: populatedGroup.groupLink,
            profileImage: populatedGroup.profileImage,
            status: populatedGroup.status,
            createdDate: populatedGroup.createdAt.toISOString().split('T')[0],
            lastModified: populatedGroup.updatedAt.toISOString().split('T')[0],
          },
        },
      });
    } catch (error) {
      console.error('Update group error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during group update',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/groups/generate-link
// @desc    Generate a unique group link
// @access  Private (Admin, Superadmin, Instructor)
router.post(
  '/generate-link',
  protect,
  requireInstructorPermission('canManageGroups', 'You do not have permission to manage groups'),
  async (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized',
      });
    }

    // Generate unique token
    let token;
    let isUnique = false;
    let attempts = 0;
    const maxAttempts = 10;

    while (!isUnique && attempts < maxAttempts) {
      // Generate a random token (32 characters)
      token = crypto.randomBytes(16).toString('hex');
      
      // Check if token already exists in any group's groupLink
      const existingGroup = await Group.findOne({ 
        groupLink: { $regex: token } 
      });
      
      if (!existingGroup) {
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
    const groupLink = `${frontendUrl}/join-group/${token}`;

    res.status(200).json({
      success: true,
      data: {
        groupLink,
      },
    });
  } catch (error) {
    console.error('Generate group link error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
  }
);

// @route   POST /api/groups/archive-all
// @desc    Archive all groups in current user's scope
// @access  Private (Admin, Superadmin, Instructor)
router.post(
  '/archive-all',
  protect,
  requireInstructorPermission('canManageGroups', 'You do not have permission to manage groups'),
  async (req, res) => {
    try {
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to archive groups',
        });
      }

      // Build scope query based on role
      let scopeQuery = {};

      if (req.user.role === 'admin') {
        const instructorsAddedByAdmin = await User.find({
          role: 'instructor',
          createdBy: req.user._id,
        }).select('_id');

        const instructorIds = instructorsAddedByAdmin.map((inst) => inst._id);
        scopeQuery = {
          $or: [
            { createdBy: req.user._id }, // Groups created by this admin
            { createdBy: { $in: instructorIds } }, // Groups created by this admin's instructors
          ],
        };
      } else if (req.user.role === 'instructor') {
        scopeQuery = { instructor: req.user._id };
      }
      // For superadmin: scopeQuery remains {} (all groups)

      // Update only groups that are not already archived
      const updateResult = await Group.updateMany(
        {
          ...scopeQuery,
          status: { $ne: 'Archived' },
        },
        {
          $set: { status: 'Archived' },
        }
      );

      // Optional activity logging for instructor actions
      if (req.user.role === 'instructor' && updateResult.modifiedCount > 0) {
        await logInstructorActivity(
          req.user.id,
          'Groups Archived',
          `Archived ${updateResult.modifiedCount} group(s)`,
          { count: updateResult.modifiedCount }
        );
      }

      return res.status(200).json({
        success: true,
        message:
          updateResult.modifiedCount > 0
            ? `${updateResult.modifiedCount} group(s) archived successfully`
            : 'No active or inactive groups found to archive',
        data: {
          matchedCount: updateResult.matchedCount,
          archivedCount: updateResult.modifiedCount,
        },
      });
    } catch (error) {
      console.error('Archive all groups error:', error);
      return res.status(500).json({
        success: false,
        message: 'Server error while archiving groups',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/groups/bulk-delete
// @desc    Bulk delete groups
// @access  Private (Admin, Superadmin, Instructor)
router.delete(
  '/bulk-delete',
  protect,
  requireInstructorPermission('canManageGroups', 'You do not have permission to manage groups'),
  [
    body('groupIds')
      .isArray({ min: 1 })
      .withMessage('groupIds must be a non-empty array'),
    body('groupIds.*')
      .isMongoId()
      .withMessage('Each group ID must be a valid Mongo ID'),
  ],
  async (req, res) => {
    try {
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to delete groups',
        });
      }

      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { groupIds } = req.body;
      const scopeQuery = await getScopedGroupQueryForUser(req.user);

      const deleteResult = await Group.deleteMany({
        _id: { $in: groupIds },
        ...scopeQuery,
      });

      if (req.user.role === 'instructor' && deleteResult.deletedCount > 0) {
        await logInstructorActivity(
          req.user.id,
          'Groups Deleted',
          `Deleted ${deleteResult.deletedCount} group(s)`,
          { count: deleteResult.deletedCount }
        );
      }

      return res.status(200).json({
        success: true,
        message: `${deleteResult.deletedCount} group(s) deleted successfully`,
        data: {
          deletedCount: deleteResult.deletedCount,
        },
      });
    } catch (error) {
      console.error('Bulk delete groups error:', error);
      return res.status(500).json({
        success: false,
        message: 'Server error during bulk delete',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/groups/:id
// @desc    Delete a group
// @access  Private (Admin, Superadmin)
router.delete(
  '/:id',
  protect,
  requireInstructorPermission('canManageGroups', 'You do not have permission to manage groups'),
  async (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete groups',
      });
    }

    const group = await Group.findById(req.params.id);
    if (!group) {
      return res.status(404).json({
        success: false,
        message: 'Group not found',
      });
    }
    
    // If user is instructor, ensure they can only delete their own groups
    if (req.user.role === 'instructor') {
      if (group.instructor.toString() !== req.user.id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to delete this group',
        });
      }
    }

    await Group.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Group deleted successfully',
    });
  } catch (error) {
    console.error('Delete group error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error during group deletion',
      error: error.message,
    });
  }
  }
);

// @route   GET /api/groups/active
// @desc    Get all active groups for dropdown (Admin, Superadmin, Instructor)
// @access  Private (Admin, Superadmin, Instructor)
router.get('/active', protect, async (req, res) => {
  try {
    // Check if user is admin, superadmin, or instructor
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view groups',
      });
    }

    // Build query based on user role - only Active groups
    let query = { status: 'Active' };
    
    if (req.user.role === 'admin') {
      // Admin: show groups created by this admin OR by instructors added by this admin
      const instructorsAddedByAdmin = await User.find({
        role: 'instructor',
        createdBy: req.user._id
      }).select('_id');
      
      const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
      
      query.$or = [
        { createdBy: req.user._id }, // Groups created by this admin
        { createdBy: { $in: instructorIds } } // Groups created by instructors added by this admin
      ];
    } else if (req.user.role === 'instructor') {
      // Instructor: show only groups where they are the instructor
      query.instructor = req.user._id;
    }
    // For superadmin, query remains { status: 'Active' } (show all active groups)

    const groups = await Group.find(query)
      .select('_id name maxMembers members')
      .sort({ name: 1 });

    const formattedGroups = groups.map((group) => ({
      id: group._id.toString(),
      name: group.name,
      maxMembers: group.maxMembers,
      memberCount: group.members ? group.members.length : 0,
    }));

    res.status(200).json({
      success: true,
      count: formattedGroups.length,
      data: {
        groups: formattedGroups,
      },
    });
  } catch (error) {
    console.error('Get active groups error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

module.exports = router;

