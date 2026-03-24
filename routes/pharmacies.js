const express = require('express');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const { protect } = require('../middleware/auth');
const Pharmacy = require('../models/Pharmacy');
const User = require('../models/User');
const generateToken = require('../utils/generateToken');
const { sendInvitationEmail, sendWelcomeEmail } = require('../utils/sendEmail');

// Helper function to generate random password
const generateRandomPassword = (length = 12) => {
  const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
  let password = '';
  for (let i = 0; i < length; i++) {
    password += charset.charAt(Math.floor(Math.random() * charset.length));
  }
  return password;
};
const Video = require('../models/Video');
const Document = require('../models/Document');
const Module = require('../models/Module');
const PharmacyVideo = require('../models/PharmacyVideo');
const PharmacyDocument = require('../models/PharmacyDocument');
const PharmacyQuiz = require('../models/PharmacyQuiz');
const PharmacyAssignment = require('../models/PharmacyAssignment');
const PharmacyTextLesson = require('../models/PharmacyTextLesson');
const Course = require('../models/Course');
const PharmacyTransaction = require('../models/PharmacyTransaction');
const InstructorAuditLog = require('../models/InstructorAuditLog');
const LearnerAuditLog = require('../models/LearnerAuditLog');
const SuperAdminImpersonationLog = require('../models/SuperAdminImpersonationLog');
const ImpersonationLog = require('../models/ImpersonationLog');
const BillingAuditLog = require('../models/BillingAuditLog');
const CourseCompletion = require('../models/CourseCompletion');
const Submission = require('../models/Submission');
const Card = require('../models/Card');
const CourseEnrollment = require('../models/CourseEnrollment');

const router = express.Router();

// @route   POST /api/pharmacies
// @desc    Create a new pharmacy/client
// @access  Private (Superadmin only)
router.post(
  '/',
  protect,
  [
    body('organizationName')
      .trim()
      .notEmpty()
      .withMessage('Organization name is required'),
    body('licenseNumber')
      .trim()
      .notEmpty()
      .withMessage('License number is required'),
    body('primaryContact')
      .trim()
      .notEmpty()
      .withMessage('Primary contact name is required'),
    body('email')
      .isEmail()
      .normalizeEmail()
      .withMessage('Please provide a valid email'),
    body('phoneCountryCode')
      .trim()
      .notEmpty()
      .withMessage('Phone country code is required'),
    body('phoneNumber')
      .trim()
      .notEmpty()
      .withMessage('Phone number is required'),
    body('subscriptionPlan')
      .isIn(['basic', 'standard', 'premium'])
      .withMessage('Please select a valid subscription plan'),
    body('passwordOption')
      .isIn(['auto', 'invitation'])
      .withMessage('Password option must be either auto or invitation'),
  ],
  async (req, res) => {
    try {
      // Check if user is superadmin
      if (req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized. Only superadmin can create clients.',
        });
      }

      // Check for validation errors
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const {
        organizationName,
        licenseNumber,
        primaryContact,
        email,
        phoneCountryCode,
        phoneNumber,
        subscriptionPlan,
        address,
        specialties,
        passwordOption = 'auto',
        sendWelcomeEmail: shouldSendWelcomeEmail = false,
        profilePicture,
      } = req.body;

      // Check if license number already exists in User collection (pharmacyDetails.licenseNumber)
      const existingLicense = await User.findOne({ 'pharmacyDetails.licenseNumber': licenseNumber });
      if (existingLicense) {
        return res.status(400).json({
          success: false,
          message: 'License number already exists',
        });
      }

      // Check if email already exists in User collection
      const existingUserEmail = await User.findOne({ email });
      if (existingUserEmail) {
        return res.status(400).json({
          success: false,
          message: 'Email already exists in system',
        });
      }

      // Generate password based on option
      let password;
      let plainPassword;
      let tempPassword;
      
      if (passwordOption === 'invitation') {
        // Generate temp password for invitation and set it as current password (hashed)
        tempPassword = generateRandomPassword();
        password = tempPassword;
        // Do NOT store plainPassword when sending invitation
        plainPassword = undefined;
      } else {
        // Auto-generate password
        password = generateRandomPassword();
        // Only store plainPassword when auto-generating
        plainPassword = password;
      }

      // Split primary contact name into first and last name
      // If no space, use the whole name as firstName and empty lastName
      const nameParts = primaryContact.trim().split(' ');
      const firstName = nameParts[0] || primaryContact.trim();
      const lastName = nameParts.slice(1).join(' ') || 'Admin';

      // Create admin user with pharmacy details embedded
      const adminUserData = {
        firstName,
        lastName,
        email,
        password,
        role: 'admin',
        pharmacy: organizationName, // Store organization name as string
        phoneCountryCode: phoneCountryCode || null,
        phoneNumber: phoneNumber || null,
        address: address || null,
        profilePicture: profilePicture || null,
        isActive: true,
        createdBy: req.user._id,
        pharmacyDetails: {
          organizationName,
          licenseNumber,
          subscriptionPlan,
          subscriptionStatus: 'inactive',
          address: address || '',
          specialties: specialties || [],
          activeUsers: 1,
          coursesEnrolled: 0,
          totalRevenue: 0,
          establishedDate: new Date(),
          lastActivity: new Date(),
        },
      };

      // Only include plainPassword when auto-generated
      if (plainPassword) {
        adminUserData.plainPassword = plainPassword;
      }

      const adminUser = await User.create(adminUserData);

      // Send emails if requested
      const emailResults = {
        invitationSent: false,
        welcomeSent: false,
      };

      try {
        if (passwordOption === 'invitation') {
          // Generate invitation token with tempPassword embedded (not stored in DB)
          const jwt = require('jsonwebtoken');
          const invitationToken = jwt.sign(
            { id: adminUser._id, email, tempPassword, mode: 'invitation' },
            process.env.JWT_SECRET,
            { expiresIn: process.env.JWT_EXPIRE || '7d' }
          );
          const invitationLink = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/auth/accept-invitation?token=${invitationToken}&email=${encodeURIComponent(email)}`;
          
          await sendInvitationEmail({
            email,
            firstName,
            lastName,
            invitationLink,
          });
          emailResults.invitationSent = true;
        }

        if (shouldSendWelcomeEmail) {
          // Regular signin page link for welcome email (no auto-login)
          const loginUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/login`;
          await sendWelcomeEmail({
            email,
            firstName,
            lastName,
            loginUrl,
          });
          emailResults.welcomeSent = true;
        }
      } catch (emailError) {
        console.error('Error sending emails:', emailError);
        // Don't fail the pharmacy creation if email fails
      }

      // Prepare response data
      const responseData = {
        adminUser: {
          id: adminUser._id,
          firstName: adminUser.firstName,
          lastName: adminUser.lastName,
          email: adminUser.email,
          role: adminUser.role,
          pharmacyDetails: adminUser.pharmacyDetails,
        },
        emailResults,
      };

      // Include plainPassword in response only when auto-generated (for display to superadmin)
      if (plainPassword && passwordOption === 'auto') {
        responseData.plainPassword = plainPassword;
      }

      res.status(201).json({
        success: true,
        message: 'Client created successfully',
        data: responseData,
      });
    } catch (error) {
      console.error('Create pharmacy error:', error);
      
      // Handle duplicate key error
      if (error.code === 11000) {
        const field = Object.keys(error.keyPattern)[0];
        return res.status(400).json({
          success: false,
          message: `${field} is already in use`,
        });
      }

      res.status(500).json({
        success: false,
        message: 'Server error during client creation',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/pharmacies
// @desc    Get all pharmacies/clients (from User collection where role='admin')
// @access  Private (Superadmin, Instructor, Learner)
router.get('/', protect, async (req, res) => {
  try {
    // Fetch admin users (which contain pharmacy details)
    let adminUsers;
    const activeUserCountByAdmin = new Map();
    const courseCountByAdmin = new Map();
    const revenueByAdmin = new Map();
    
    // If user is superadmin, return full data
    if (req.user.role === 'superadmin') {
      adminUsers = await User.find({
        role: 'admin',
        'pharmacyDetails.organizationName': { $exists: true, $ne: null },
      })
        .select(
          '_id firstName lastName email phoneCountryCode phoneNumber profilePicture isActive lastLogin address createdBy createdAt updatedAt pharmacyDetails'
        )
        .populate('createdBy', 'firstName lastName email')
        .sort({ createdAt: -1 })
        .lean();

      const adminIds = adminUsers.map((admin) => admin._id);
      const adminIdSet = new Set(adminIds.map((id) => id.toString()));

      if (adminIds.length > 0) {
        // Single instructor query reused for both active user and course ownership logic.
        const instructorsAddedByAdmins = await User.find({
          role: 'instructor',
          createdBy: { $in: adminIds },
        })
          .select('_id createdBy isActive')
          .lean();

        const activeInstructorCountByAdmin = new Map();
        const instructorToAdminMap = new Map();
        const instructorIds = [];

        instructorsAddedByAdmins.forEach((instructor) => {
          const adminId = instructor.createdBy?.toString();
          if (!adminId) return;

          const instructorId = instructor._id?.toString();
          if (!instructorId) return;

          instructorToAdminMap.set(instructorId, adminId);
          instructorIds.push(instructor._id);

          if (instructor.isActive) {
            activeInstructorCountByAdmin.set(
              adminId,
              (activeInstructorCountByAdmin.get(adminId) || 0) + 1
            );
          }
        });

        // Count active students by creator in DB, then map instructor-created rows back to owning admin.
        const studentCreatorIds = [...adminIds, ...instructorIds];
        const activeStudentsByCreator = await User.aggregate([
          {
            $match: {
              role: 'learner',
              isActive: true,
              createdBy: { $in: studentCreatorIds },
            },
          },
          {
            $group: {
              _id: '$createdBy',
              count: { $sum: 1 },
            },
          },
        ]);

        const activeStudentCountByAdmin = new Map();
        activeStudentsByCreator.forEach((row) => {
          const creatorId = row._id?.toString();
          if (!creatorId) return;

          const ownerAdminId = adminIdSet.has(creatorId)
            ? creatorId
            : instructorToAdminMap.get(creatorId);
          if (!ownerAdminId) return;

          activeStudentCountByAdmin.set(
            ownerAdminId,
            (activeStudentCountByAdmin.get(ownerAdminId) || 0) + (row.count || 0)
          );
        });

        // Final active users = active admin + active instructors + active students
        adminUsers.forEach((admin) => {
          const adminId = admin._id.toString();
          const adminCount = admin.isActive ? 1 : 0;
          const instructorCount = activeInstructorCountByAdmin.get(adminId) || 0;
          const studentCount = activeStudentCountByAdmin.get(adminId) || 0;
          activeUserCountByAdmin.set(adminId, adminCount + instructorCount + studentCount);
        });

        // Count courses by creator in DB, then map to owning admin.
        const courseCreatorIds = [...adminIds, ...instructorIds];
        const coursesByCreator = await Course.aggregate([
          {
            $match: {
              createdBy: { $in: courseCreatorIds },
            },
          },
          {
            $group: {
              _id: '$createdBy',
              count: { $sum: 1 },
            },
          },
        ]);

        coursesByCreator.forEach((row) => {
          const creatorId = row._id?.toString();
          if (!creatorId) return;

          const ownerAdminId = adminIdSet.has(creatorId)
            ? creatorId
            : instructorToAdminMap.get(creatorId);
          if (!ownerAdminId) return;

          courseCountByAdmin.set(
            ownerAdminId,
            (courseCountByAdmin.get(ownerAdminId) || 0) + (row.count || 0)
          );
        });

        // Total all-time revenue from pharmacytransactions collection
        // - succeeded: full amount
        // - refunded: amount - refundedAmount (handles partial refunds)
        const revenueAggregation = await PharmacyTransaction.aggregate([
          {
            $match: {
              pharmacy: { $in: adminIds },
              status: { $in: ['succeeded', 'refunded'] },
            },
          },
          {
            $project: {
              pharmacy: 1,
              revenueAmount: {
                $cond: [
                  { $eq: ['$status', 'refunded'] },
                  { $max: [{ $subtract: ['$amount', { $ifNull: ['$refundedAmount', 0] }] }, 0] },
                  '$amount',
                ],
              },
            },
          },
          {
            $group: {
              _id: '$pharmacy',
              totalRevenue: { $sum: '$revenueAmount' },
            },
          },
        ]);

        revenueAggregation.forEach((row) => {
          revenueByAdmin.set(row._id.toString(), row.totalRevenue || 0);
        });
      }
    }
    // For instructors and learners, return only active pharmacies
    else if (req.user.role === 'instructor' || req.user.role === 'learner') {
      adminUsers = await User.find({
        role: 'admin',
        'pharmacyDetails.organizationName': { $exists: true, $ne: null },
        'pharmacyDetails.subscriptionStatus': 'active',
      })
        .select(
          '_id firstName lastName email phoneCountryCode phoneNumber profilePicture isActive lastLogin address createdBy createdAt updatedAt pharmacyDetails'
        )
        .populate('createdBy', 'firstName lastName email')
        .sort({ createdAt: -1 })
        .lean();
    }
    // For other roles, return unauthorized
    else {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view pharmacies.',
      });
    }

    // Transform User data to match pharmacy format expected by frontend
    const pharmacies = adminUsers.map((adminUser) => {
      const pharmacyDetails = adminUser.pharmacyDetails || {};
      const computedActiveUsers = activeUserCountByAdmin.get(adminUser._id.toString());
      const computedCoursesCount = courseCountByAdmin.get(adminUser._id.toString());
      const computedRevenue = revenueByAdmin.get(adminUser._id.toString());
      return {
        _id: adminUser._id,
        organizationName: pharmacyDetails.organizationName || '',
        licenseNumber: pharmacyDetails.licenseNumber || '',
        email: adminUser.email,
        phoneCountryCode: adminUser.phoneCountryCode || '',
        phoneNumber: adminUser.phoneNumber || '',
        subscriptionPlan: pharmacyDetails.subscriptionPlan || 'basic',
        subscriptionStatus: pharmacyDetails.subscriptionStatus || 'active',
        address: pharmacyDetails.address || adminUser.address || '',
        specialties: pharmacyDetails.specialties || [],
        profilePicture: adminUser.profilePicture || null,
        activeUsers: typeof computedActiveUsers === 'number' ? computedActiveUsers : (pharmacyDetails.activeUsers || 0),
        coursesEnrolled: typeof computedCoursesCount === 'number' ? computedCoursesCount : (pharmacyDetails.coursesEnrolled || 0),
        totalRevenue: typeof computedRevenue === 'number' ? computedRevenue : (pharmacyDetails.totalRevenue || 0),
        establishedDate: pharmacyDetails.establishedDate || adminUser.createdAt,
        lastActivity: adminUser.lastLogin || null,
        primaryContact: {
          _id: adminUser._id,
          firstName: adminUser.firstName,
          lastName: adminUser.lastName,
          email: adminUser.email,
        },
        isAdminActive: adminUser.isActive,
        adminStatus: adminUser.isActive ? 'active' : 'inactive',
        createdBy: adminUser.createdBy,
        createdAt: adminUser.createdAt,
        updatedAt: adminUser.updatedAt,
      };
    });

    return res.status(200).json({
      success: true,
      count: pharmacies.length,
      data: pharmacies,
    });
  } catch (error) {
    console.error('Get pharmacies error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacies/:id
// @desc    Get single pharmacy/client
// @access  Private (Superadmin, Learner, Instructor - if primary contact)
// @route   GET /api/pharmacies/:id/users-courses-overview
// @desc    Get pharmacy users (admin/instructors/students) and courses overview
// @access  Private (Superadmin only)
router.get('/:id/users-courses-overview', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Only superadmin can view this overview.',
      });
    }

    const adminUser = await User.findById(req.params.id).select(
      '_id firstName lastName email isActive role'
    );

    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }

    const instructors = await User.find({
      role: 'instructor',
      createdBy: adminUser._id,
    }).select('_id firstName lastName email isActive role');

    const instructorIds = instructors.map((instructor) => instructor._id);

    const students = await User.find({
      role: 'learner',
      createdBy: { $in: [adminUser._id, ...instructorIds] },
    }).select('_id firstName lastName email isActive role');

    const countCourseItems = (course) => {
      let totalItems = 0;
      if (!course.modules || !Array.isArray(course.modules)) {
        return 0;
      }
      course.modules.forEach((module) => {
        if (module.videos && Array.isArray(module.videos)) totalItems += module.videos.length;
        if (module.pdfs && Array.isArray(module.pdfs)) totalItems += module.pdfs.length;
        if (module.lessons && Array.isArray(module.lessons)) totalItems += module.lessons.length;
        if (module.quizzes && Array.isArray(module.quizzes)) totalItems += module.quizzes.length;
        if (module.assignments && Array.isArray(module.assignments)) totalItems += module.assignments.length;
        if (module.externalUrls && Array.isArray(module.externalUrls)) totalItems += module.externalUrls.length;
      });
      return totalItems;
    };

    const courses = await Course.find({
      createdBy: { $in: [adminUser._id, ...instructorIds] },
    }).select('_id name status createdAt maxEnrollment modules');

    const courseIds = courses.map((course) => course._id);
    const enrollmentsByCourse = new Map();
    const enrolledUsersByCourse = new Map();
    const completionCountByLearnerCourse = new Map();

    if (courseIds.length > 0) {
      const enrollmentStats = await CourseEnrollment.aggregate([
        {
          $match: {
            course: { $in: courseIds },
            status: 'active',
          },
        },
        {
          $group: {
            _id: '$course',
            count: { $sum: 1 },
            users: { $addToSet: '$user' },
          },
        },
      ]);

      enrollmentStats.forEach((item) => {
        enrollmentsByCourse.set(item._id.toString(), item.count || 0);
        enrolledUsersByCourse.set(
          item._id.toString(),
          (item.users || []).map((id) => id.toString())
        );
      });

      const completionStats = await CourseCompletion.aggregate([
        {
          $match: {
            courseId: { $in: courseIds },
          },
        },
        {
          $group: {
            _id: {
              courseId: '$courseId',
              learnerId: '$learnerId',
            },
            completedItemsCount: { $sum: 1 },
          },
        },
      ]);

      completionStats.forEach((item) => {
        const key = `${item._id.learnerId.toString()}_${item._id.courseId.toString()}`;
        completionCountByLearnerCourse.set(key, item.completedItemsCount || 0);
      });
    }

    const users = [
      {
        id: adminUser._id,
        name: `${adminUser.firstName || ''} ${adminUser.lastName || ''}`.trim() || 'Admin',
        role: 'Admin',
        status: adminUser.isActive ? 'Active' : 'Inactive',
        email: adminUser.email || '',
      },
      ...instructors.map((instructor) => ({
        id: instructor._id,
        name: `${instructor.firstName || ''} ${instructor.lastName || ''}`.trim() || 'Instructor',
        role: 'Instructor',
        status: instructor.isActive ? 'Active' : 'Inactive',
        email: instructor.email || '',
      })),
      ...students.map((student) => ({
        id: student._id,
        name: `${student.firstName || ''} ${student.lastName || ''}`.trim() || 'Student',
        role: 'Student',
        status: student.isActive ? 'Active' : 'Inactive',
        email: student.email || '',
      })),
    ];

    const coursesOverview = courses.map((course) => ({
      id: course._id,
      name: course.name || 'Untitled Course',
      enrolled: enrollmentsByCourse.get(course._id.toString()) || 0,
      progress: (() => {
        const totalItems = countCourseItems(course);
        const courseId = course._id.toString();
        const enrolledUsers = enrolledUsersByCourse.get(courseId) || [];
        const enrolledCount = enrollmentsByCourse.get(courseId) || 0;

        const allowedEnrollments =
          typeof course.maxEnrollment === 'number' && course.maxEnrollment > 0
            ? course.maxEnrollment
            : enrolledCount;

        if (totalItems <= 0 || allowedEnrollments <= 0 || enrolledUsers.length === 0) {
          return 0;
        }

        let completedLearners = 0;
        enrolledUsers.forEach((learnerId) => {
          const key = `${learnerId}_${courseId}`;
          const completedItemsCount = completionCountByLearnerCourse.get(key) || 0;
          if (completedItemsCount >= totalItems) {
            completedLearners += 1;
          }
        });

        return Math.min(100, Math.round((completedLearners / allowedEnrollments) * 100));
      })(),
      status: course.status || 'Draft',
      createdAt: course.createdAt,
    }));

    res.status(200).json({
      success: true,
      data: {
        users,
        courses: coursesOverview,
      },
    });
  } catch (error) {
    console.error('Get users/courses overview error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacies/:id/activity-log
// @desc    Get all pharmacy activities except admin auth events
// @access  Private (Superadmin only)
router.get('/:id/activity-log', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Only superadmin can view activity logs.',
      });
    }

    const { page = 1, limit = 100 } = req.query;
    const pageNumber = Math.max(parseInt(page, 10) || 1, 1);
    const limitNumber = Math.max(parseInt(limit, 10) || 100, 1);

    const adminUser = await User.findById(req.params.id).select('_id firstName lastName role');
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }

    const adminId = adminUser._id;
    const adminName = `${adminUser.firstName || ''} ${adminUser.lastName || ''}`.trim() || 'Admin';

    const instructors = await User.find({
      role: 'instructor',
      createdBy: adminId,
    }).select('_id firstName lastName');
    const instructorIds = instructors.map((instructor) => instructor._id);

    const students = await User.find({
      role: 'learner',
      createdBy: { $in: [adminId, ...instructorIds] },
    }).select('_id firstName lastName');
    const studentIds = students.map((student) => student._id);

    const instructorNameMap = new Map(
      instructors.map((instructor) => [
        instructor._id.toString(),
        `${instructor.firstName || ''} ${instructor.lastName || ''}`.trim() || 'Instructor',
      ])
    );
    const studentNameMap = new Map(
      students.map((student) => [
        student._id.toString(),
        `${student.firstName || ''} ${student.lastName || ''}`.trim() || 'Student',
      ])
    );

    const events = [];

    const [instructorAuditLogs, learnerAuditLogs] = await Promise.all([
      InstructorAuditLog.find({ adminId })
        .populate('targetInstructor', 'firstName lastName')
        .populate('performedBy', 'firstName lastName role')
        .sort({ timestamp: -1 })
        .lean(),
      LearnerAuditLog.find({ adminId })
        .populate('targetStudent', 'firstName lastName')
        .populate('performedBy', 'firstName lastName role')
        .sort({ timestamp: -1 })
        .lean(),
    ]);

    instructorAuditLogs.forEach((log) => {
      const actor = log.performedBy
        ? `${log.performedBy.firstName || ''} ${log.performedBy.lastName || ''}`.trim()
        : 'Unknown';
      const target = log.targetInstructor
        ? `${log.targetInstructor.firstName || ''} ${log.targetInstructor.lastName || ''}`.trim()
        : 'Instructor';
      events.push({
        id: `instructor-audit-${log._id}`,
        category: 'users',
        title: log.action || 'Instructor Activity',
        description: log.details || `${target} activity`,
        actor,
        target,
        timestamp: log.timestamp,
      });
    });

    learnerAuditLogs.forEach((log) => {
      const actor = log.performedBy
        ? `${log.performedBy.firstName || ''} ${log.performedBy.lastName || ''}`.trim()
        : 'Unknown';
      const target = log.targetStudent
        ? `${log.targetStudent.firstName || ''} ${log.targetStudent.lastName || ''}`.trim()
        : 'Student';
      events.push({
        id: `learner-audit-${log._id}`,
        category: 'users',
        title: log.action || 'Student Activity',
        description: log.details || `${target} activity`,
        actor,
        target,
        timestamp: log.timestamp,
      });
    });

    const courseOwners = [adminId, ...instructorIds];
    const courses = await Course.find({
      createdBy: { $in: courseOwners },
    }).select('_id name createdBy createdAt updatedAt');

    const courseNameMap = new Map(
      courses.map((course) => [course._id.toString(), course.name || 'Untitled Course'])
    );
    const courseIds = courses.map((course) => course._id);

    courses.forEach((course) => {
      const creatorId = course.createdBy?.toString();
      const creatorName =
        creatorId === adminId.toString()
          ? adminName
          : (instructorNameMap.get(creatorId) || 'Instructor');

      events.push({
        id: `course-created-${course._id}`,
        category: 'courses',
        title: 'Course Created',
        description: `${creatorName} created course "${course.name || 'Untitled Course'}"`,
        actor: creatorName,
        target: course.name || 'Untitled Course',
        timestamp: course.createdAt,
      });

      if (
        course.updatedAt &&
        course.createdAt &&
        new Date(course.updatedAt).getTime() - new Date(course.createdAt).getTime() > 1000
      ) {
        events.push({
          id: `course-updated-${course._id}`,
          category: 'courses',
          title: 'Course Updated',
          description: `Course "${course.name || 'Untitled Course'}" was updated`,
          actor: creatorName,
          target: course.name || 'Untitled Course',
          timestamp: course.updatedAt,
        });
      }
    });

    if (courseIds.length > 0 && studentIds.length > 0) {
      const [courseCompletions, submissions] = await Promise.all([
        CourseCompletion.find({
          learnerId: { $in: studentIds },
          courseId: { $in: courseIds },
        })
          .select('learnerId courseId itemType dateTime createdAt')
          .sort({ dateTime: -1 })
          .lean(),
        Submission.find({
          learner: { $in: studentIds },
          course: { $in: courseIds },
        })
          .select('learner course status submittedAt gradedAt')
          .sort({ submittedAt: -1 })
          .lean(),
      ]);

      courseCompletions.forEach((completion) => {
        const learnerName = studentNameMap.get(completion.learnerId?.toString()) || 'Student';
        const courseName = courseNameMap.get(completion.courseId?.toString()) || 'Course';
        events.push({
          id: `completion-${completion._id}`,
          category: 'learning',
          title: 'Course Item Completed',
          description: `${learnerName} completed ${completion.itemType || 'item'} in "${courseName}"`,
          actor: learnerName,
          target: courseName,
          timestamp: completion.dateTime || completion.createdAt,
        });
      });

      submissions.forEach((submission) => {
        const learnerName = studentNameMap.get(submission.learner?.toString()) || 'Student';
        const courseName = courseNameMap.get(submission.course?.toString()) || 'Course';
        const isGraded = submission.status === 'Graded' && submission.gradedAt;
        events.push({
          id: `submission-${submission._id}-${isGraded ? 'graded' : 'submitted'}`,
          category: 'learning',
          title: isGraded ? 'Assessment Graded' : 'Assessment Submitted',
          description: isGraded
            ? `${learnerName}'s assessment was graded in "${courseName}"`
            : `${learnerName} submitted an assessment in "${courseName}"`,
          actor: learnerName,
          target: courseName,
          timestamp: isGraded ? submission.gradedAt : submission.submittedAt,
        });
      });
    }

    const [transactions, billingAuditLogs] = await Promise.all([
      PharmacyTransaction.find({ pharmacy: adminId })
        .select('amount status createdAt description transactionId')
        .sort({ createdAt: -1 })
        .lean(),
      BillingAuditLog.find({ pharmacy: adminId })
        .select('previousBillingDate requestedBillingDate createdAt')
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    transactions.forEach((txn) => {
      let title = 'Payment Event';
      if (txn.status === 'succeeded') title = 'Payment Succeeded';
      else if (txn.status === 'failed') title = 'Payment Failed';
      else if (txn.status === 'refunded') title = 'Payment Refunded';
      else if (txn.status === 'pending') title = 'Payment Pending';
      else if (txn.status === 'canceled') title = 'Payment Canceled';

      const amountLabel = typeof txn.amount === 'number' ? `$${txn.amount}` : '$0';
      events.push({
        id: `transaction-${txn._id}`,
        category: 'billing',
        title,
        description: txn.description || `${title} (${amountLabel})`,
        actor: 'System',
        target: txn.transactionId || 'Transaction',
        timestamp: txn.createdAt,
      });
    });

    billingAuditLogs.forEach((log) => {
      const previousDate = log.previousBillingDate
        ? new Date(log.previousBillingDate).toLocaleDateString()
        : 'N/A';
      const requestedDate = log.requestedBillingDate
        ? new Date(log.requestedBillingDate).toLocaleDateString()
        : 'N/A';
      events.push({
        id: `billing-audit-${log._id}`,
        category: 'billing',
        title: 'Billing Date Changed',
        description: `Billing date changed from ${previousDate} to ${requestedDate}`,
        actor: adminName,
        target: 'Subscription',
        timestamp: log.createdAt,
      });
    });

    const [superAdminImpersonations, adminStudentImpersonations] = await Promise.all([
      SuperAdminImpersonationLog.find({ pharmacyAdminId: adminId })
        .populate('superAdminId', 'firstName lastName')
        .sort({ startTime: -1 })
        .lean(),
      ImpersonationLog.find({ adminId })
        .populate('studentId', 'firstName lastName')
        .sort({ startTime: -1 })
        .lean(),
    ]);

    superAdminImpersonations.forEach((log) => {
      const superAdminName = log.superAdminId
        ? `${log.superAdminId.firstName || ''} ${log.superAdminId.lastName || ''}`.trim()
        : 'Superadmin';
      events.push({
        id: `superadmin-imp-start-${log._id}`,
        category: 'security',
        title: 'Login as Admin Started',
        description: `${superAdminName} started impersonating this admin`,
        actor: superAdminName,
        target: adminName,
        timestamp: log.startTime,
      });

      if (log.endTime) {
        events.push({
          id: `superadmin-imp-end-${log._id}`,
          category: 'security',
          title: 'Login as Admin Ended',
          description: `${superAdminName} ended impersonation`,
          actor: superAdminName,
          target: adminName,
          timestamp: log.endTime,
        });
      }
    });

    adminStudentImpersonations.forEach((log) => {
      const studentName = log.studentId
        ? `${log.studentId.firstName || ''} ${log.studentId.lastName || ''}`.trim()
        : 'Student';
      events.push({
        id: `admin-imp-start-${log._id}`,
        category: 'security',
        title: 'Student Impersonation Started',
        description: `${adminName} started impersonating ${studentName}`,
        actor: adminName,
        target: studentName,
        timestamp: log.startTime,
      });

      if (log.endTime) {
        events.push({
          id: `admin-imp-end-${log._id}`,
          category: 'security',
          title: 'Student Impersonation Ended',
          description: `${adminName} ended impersonation for ${studentName}`,
          actor: adminName,
          target: studentName,
          timestamp: log.endTime,
        });
      }
    });

    const normalizedEvents = events
      .filter((event) => event.timestamp)
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    const total = normalizedEvents.length;
    const skip = (pageNumber - 1) * limitNumber;
    const paginated = normalizedEvents.slice(skip, skip + limitNumber);

    return res.status(200).json({
      success: true,
      data: paginated,
      pagination: {
        page: pageNumber,
        limit: limitNumber,
        total,
        pages: Math.ceil(total / limitNumber),
      },
    });
  } catch (error) {
    console.error('Get pharmacy activity log error:', error);
    return res.status(500).json({
      success: false,
      message: 'Server error while fetching activity log',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacies/:id/billing-overview
// @desc    Get pharmacy billing overview (payment history + saved cards)
// @access  Private (Superadmin only)
router.get('/:id/billing-overview', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Only superadmin can view billing overview.',
      });
    }

    const adminUser = await User.findById(req.params.id).select('_id role');
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }

    const [transactions, cards] = await Promise.all([
      PharmacyTransaction.find({ pharmacy: adminUser._id })
        .select('createdAt amount status transactionId')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
      Card.find({ user: adminUser._id, isActive: true })
        .select('brand last4 expMonth expYear isDefault')
        .sort({ isDefault: -1, createdAt: -1 })
        .lean(),
    ]);

    const paymentHistory = transactions.map((txn) => ({
      id: txn._id,
      date: txn.createdAt,
      amount: txn.amount || 0,
      status: txn.status ? txn.status.charAt(0).toUpperCase() + txn.status.slice(1) : 'Pending',
      invoice: txn.transactionId || 'N/A',
    }));

    const paymentMethods = cards.map((card) => ({
      id: card._id,
      type: card.brand ? `${String(card.brand).toUpperCase()} Card` : 'Card',
      last4: card.last4 || '',
      expiry: card.expMonth && card.expYear ? `${card.expMonth}/${String(card.expYear).slice(-2)}` : '',
      isDefault: Boolean(card.isDefault),
    }));

    return res.status(200).json({
      success: true,
      data: {
        paymentHistory,
        paymentMethods,
      },
    });
  } catch (error) {
    console.error('Get billing overview error:', error);
    return res.status(500).json({
      success: false,
      message: 'Server error while fetching billing overview',
      error: error.message,
    });
  }
});

router.get('/:id', protect, async (req, res) => {
  try {
    // Check if user is superadmin, learner, or instructor
    if (req.user.role !== 'superadmin' && req.user.role !== 'learner' && req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view pharmacy details.',
      });
    }

    let pharmacy;
    if (req.user.role === 'superadmin') {
      pharmacy = await Pharmacy.findById(req.params.id)
        .populate('createdBy', 'firstName lastName email')
        .populate('primaryContact', 'firstName lastName email');
    } else if (req.user.role === 'instructor') {
      // For instructors, only return if they are the primary contact
      pharmacy = await Pharmacy.findById(req.params.id)
        .populate('createdBy', 'firstName lastName email')
        .populate('primaryContact', 'firstName lastName email');
      
      if (!pharmacy) {
        return res.status(404).json({
          success: false,
          message: 'Pharmacy not found',
        });
      }
      
      // Check if instructor is the primary contact
      const primaryContactId = pharmacy.primaryContact?._id?.toString() || pharmacy.primaryContact?.toString();
      if (primaryContactId !== req.user.id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view this pharmacy. You are not the primary contact.',
        });
      }
    } else {
      // For learners, return public data only
      pharmacy = await Pharmacy.findById(req.params.id)
        .populate('primaryContact', 'firstName lastName email')
        .select('organizationName primaryContact address specialties subscriptionPlan licenseNumber');
    }

    if (!pharmacy) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy not found',
      });
    }

    res.status(200).json({
      success: true,
      data: pharmacy,
    });
  } catch (error) {
    console.error('Get pharmacy error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/pharmacies/:id
// @desc    Update pharmacy/client
// @access  Private (Superadmin only)
router.put('/:id', protect, async (req, res) => {
  try {
    // Check if user is superadmin
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Only superadmin can update clients.',
      });
    }

    console.log('Update request body:', req.body);
    console.log('User ID:', req.params.id);

    const {
      organizationName,
      licenseNumber,
      primaryContact,
      email,
      phoneCountryCode,
      phoneNumber,
      subscriptionPlan,
      address,
      specialties,
    } = req.body;

    // Find the admin user
    const adminUser = await User.findById(req.params.id);
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }

    // Check if email is being changed and if it already exists
    if (email && email !== adminUser.email) {
      const existingUser = await User.findOne({ email, _id: { $ne: req.params.id } });
      if (existingUser) {
        return res.status(400).json({
          success: false,
          message: 'Email already exists in system',
        });
      }
    }

    // Check if license number is being changed and if it already exists
    if (licenseNumber && licenseNumber !== adminUser.pharmacyDetails?.licenseNumber) {
      const existingLicense = await User.findOne({
        'pharmacyDetails.licenseNumber': licenseNumber,
        _id: { $ne: req.params.id }
      });
      if (existingLicense) {
        return res.status(400).json({
          success: false,
          message: 'License number already exists',
        });
      }
    }

    // Split primary contact name into first and last name if provided
    if (primaryContact) {
      const nameParts = primaryContact.trim().split(' ');
      adminUser.firstName = nameParts[0] || primaryContact.trim();
      adminUser.lastName = nameParts.slice(1).join(' ') || 'Admin';
    }

    // Update user fields
    if (email !== undefined) adminUser.email = email;
    if (phoneCountryCode !== undefined) adminUser.phoneCountryCode = phoneCountryCode;
    if (phoneNumber !== undefined) adminUser.phoneNumber = phoneNumber;
    if (address !== undefined) adminUser.address = address;

    // Update pharmacy details
    if (!adminUser.pharmacyDetails) {
      adminUser.pharmacyDetails = {};
    }

    if (organizationName !== undefined) {
      adminUser.pharmacyDetails.organizationName = organizationName;
      adminUser.pharmacy = organizationName; // Also update pharmacy field
    }
    if (licenseNumber !== undefined) adminUser.pharmacyDetails.licenseNumber = licenseNumber;
    if (subscriptionPlan !== undefined) adminUser.pharmacyDetails.subscriptionPlan = subscriptionPlan;
    if (address !== undefined) adminUser.pharmacyDetails.address = address;
    if (specialties !== undefined) adminUser.pharmacyDetails.specialties = specialties;

    // Save the updated user
    await adminUser.save();

    // Populate createdBy for response
    await adminUser.populate('createdBy', 'firstName lastName email');

    // Transform response to match expected format
    const pharmacyDetails = adminUser.pharmacyDetails || {};
    const responseData = {
      _id: adminUser._id,
      organizationName: pharmacyDetails.organizationName || '',
      licenseNumber: pharmacyDetails.licenseNumber || '',
      email: adminUser.email,
      phoneCountryCode: adminUser.phoneCountryCode || '',
      phoneNumber: adminUser.phoneNumber || '',
      subscriptionPlan: pharmacyDetails.subscriptionPlan || 'basic',
      subscriptionStatus: pharmacyDetails.subscriptionStatus || 'active',
      address: pharmacyDetails.address || adminUser.address || '',
      specialties: pharmacyDetails.specialties || [],
      profilePicture: adminUser.profilePicture || null,
      activeUsers: pharmacyDetails.activeUsers || 0,
      coursesEnrolled: pharmacyDetails.coursesEnrolled || 0,
      totalRevenue: pharmacyDetails.totalRevenue || 0,
      establishedDate: pharmacyDetails.establishedDate || adminUser.createdAt,
      lastActivity: adminUser.lastLogin || null,
      primaryContact: {
        _id: adminUser._id,
        firstName: adminUser.firstName,
        lastName: adminUser.lastName,
        email: adminUser.email,
      },
      createdBy: adminUser.createdBy,
      createdAt: adminUser.createdAt,
      updatedAt: adminUser.updatedAt,
    };

    console.log('Updated client:', responseData);

    res.status(200).json({
      success: true,
      message: 'Client updated successfully',
      data: responseData,
    });
  } catch (error) {
    console.error('Update pharmacy error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PATCH /api/pharmacies/:id/status
// @desc    Activate/deactivate pharmacy admin status
// @access  Private (Superadmin only)
router.patch(
  '/:id/status',
  protect,
  [
    body('status')
      .isIn(['active', 'inactive'])
      .withMessage('Status must be either active or inactive'),
  ],
  async (req, res) => {
    try {
      // Check if user is superadmin
      if (req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized. Only superadmin can update client status.',
        });
      }

      // Check for validation errors
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { status } = req.body;
      const normalizedStatus = status.toLowerCase();

      // Find the admin user
      const adminUser = await User.findById(req.params.id);
      if (!adminUser || adminUser.role !== 'admin') {
        return res.status(404).json({
          success: false,
          message: 'Client not found',
        });
      }

      // Update status in users collection
      adminUser.isActive = normalizedStatus === 'active';

      await adminUser.save();

      res.status(200).json({
        success: true,
        message: `Client ${normalizedStatus} successfully`,
        data: {
          id: adminUser._id,
          isActive: adminUser.isActive,
          adminStatus: adminUser.isActive ? 'active' : 'inactive',
        },
      });
    } catch (error) {
      console.error('Update client status error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/pharmacies/:id
// @desc    Delete pharmacy/client
// @access  Private (Superadmin only)
router.delete('/:id', protect, async (req, res) => {
  try {
    // Check if user is superadmin
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Only superadmin can delete clients.',
      });
    }

    // Find and delete the admin user (which contains pharmacy details)
    const adminUser = await User.findById(req.params.id);

    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(404).json({
        success: false,
        message: 'Client not found',
      });
    }

    // Delete the admin user
    await User.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Client deleted successfully',
    });
  } catch (error) {
    console.error('Delete pharmacy error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacies/:id/assigned-content
// @desc    Get all assigned content (videos, documents, modules) for a pharmacy
// @access  Private (Superadmin, Learner, Instructor - if primary contact)
router.get('/:id/assigned-content', protect, async (req, res) => {
  try {
    // Check if user is superadmin, learner, or instructor
    if (req.user.role !== 'superadmin' && req.user.role !== 'learner' && req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view assigned content.',
      });
    }

    const pharmacyId = req.params.id;

    // Check if pharmacy exists
    const pharmacy = await Pharmacy.findById(pharmacyId);
    if (!pharmacy) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy not found',
      });
    }

    // For instructors, check if they are the primary contact
    if (req.user.role === 'instructor') {
      const primaryContactId = pharmacy.primaryContact?.toString();
      if (primaryContactId !== req.user.id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view assigned content. You are not the primary contact.',
        });
      }
    }

    // Fetch videos assigned to this pharmacy (from both Video and PharmacyVideo collections)
    const regularVideos = await Video.find({
      assignedPharmacies: pharmacyId,
    }).select('title description thumbnail videoUrl category tags duration createdAt');

    const pharmacyVideos = await PharmacyVideo.find({
      assignedPharmacies: pharmacyId,
    }).select('title description thumbnail videoUrl category tags duration createdAt');

    // Combine and format videos
    const videos = [
      ...regularVideos.map(v => ({ ...v.toObject(), source: 'regular' })),
      ...pharmacyVideos.map(v => ({ ...v.toObject(), source: 'pharmacy' }))
    ];

    // Fetch documents assigned to this pharmacy (from both Document and PharmacyDocument collections)
    const regularDocuments = await Document.find({
      assignedPharmacies: pharmacyId,
    }).select('title description fileUrl fileType category tags createdAt');

    const pharmacyDocuments = await PharmacyDocument.find({
      assignedPharmacies: pharmacyId,
    }).select('title description fileUrl fileType category tags createdAt');

    // Combine and format documents
    const documents = [
      ...regularDocuments.map(d => ({ ...d.toObject(), source: 'regular' })),
      ...pharmacyDocuments.map(d => ({ ...d.toObject(), source: 'pharmacy' }))
    ];

    // For learners, only return published items to avoid showing drafts that can't be submitted.
    const statusFilter = req.user.role === 'learner' ? { status: 'published' } : {};

    // Fetch quizzes assigned to this pharmacy - fetch all fields including questions, settings, etc.
    const quizzes = await PharmacyQuiz.find({
      assignedPharmacies: pharmacyId,
      ...statusFilter,
    }).lean();

    // Fetch assignments assigned to this pharmacy - fetch all fields including rubric, submissionTypes, etc.
    const assignments = await PharmacyAssignment.find({
      assignedPharmacies: pharmacyId,
      ...statusFilter,
    }).lean();

    // Fetch text lessons assigned to this pharmacy
    const textLessons = await PharmacyTextLesson.find({
      assignedPharmacies: pharmacyId,
    }).select('title description content createdAt').lean();

    // Fetch modules assigned to this pharmacy
    const modules = await Module.find({
      assignedPharmacies: pharmacyId,
    })
      .select('title description learningObjectives children order createdAt')
      .lean(false); // Keep as Mongoose document to access learningObjectives properly

    // Manually populate videoId and documentId for each child
    // Mongoose populate doesn't always work reliably for nested subdocuments in arrays
    const populatedModules = await Promise.all(
      modules.map(async (module) => {
        const moduleMongoId = (module._id || module.id)?.toString();
        // Get learningObjectives directly from Mongoose document (before toObject())
        // learningObjectives is an array of strings in the schema
        const learningObjectives = (module.learningObjectives && Array.isArray(module.learningObjectives)) 
          ? [...module.learningObjectives] 
          : [];
        
        const moduleObj = module.toObject();
        
        console.log('Backend - Module object:', {
          id: module.id || moduleObj.id,
          title: module.title || moduleObj.title,
          learningObjectivesFromDoc: module.learningObjectives,
          learningObjectivesFromObj: moduleObj.learningObjectives,
          learningObjectivesExtracted: learningObjectives,
          learningObjectivesType: typeof learningObjectives,
          learningObjectivesIsArray: Array.isArray(learningObjectives),
          learningObjectivesLength: learningObjectives?.length,
          moduleKeys: Object.keys(moduleObj),
          hasLearningObjectives: !!module.learningObjectives
        });
        const populatedChildren = await Promise.all(
          (moduleObj.children || []).map(async (child) => {
            // Attach parent module id to each child to avoid collisions for embedded items
            // (frontend submits this back for pharmacy quiz submissions).
            if (moduleMongoId) {
              child.moduleId = moduleMongoId;
            }
            // Populate videoId if it exists and is an ObjectId
            if (child.videoId) {
              try {
                // Check if it's already populated (has videoUrl) or is just an ObjectId
                if (typeof child.videoId === 'object' && child.videoId.videoUrl) {
                  // Already populated, use as is but ensure all fields are present
                  child.videoId = {
                    _id: child.videoId._id || child.videoId,
                    title: child.videoId.title || '',
                    videoUrl: child.videoId.videoUrl || '',
                    thumbnail: child.videoId.thumbnail || '',
                    duration: child.videoId.duration || 0,
                    description: child.videoId.description || '',
                  };
                } else {
                  // It's an ObjectId, fetch the video
                  const videoId = child.videoId.toString ? child.videoId.toString() : child.videoId;
                  const video = await Video.findById(videoId).select('title videoUrl thumbnail duration description');
                  if (video) {
                    child.videoId = {
                      _id: video._id,
                      title: video.title,
                      videoUrl: video.videoUrl,
                      thumbnail: video.thumbnail,
                      duration: video.duration,
                      description: video.description,
                    };
                  } else {
                    child.videoId = null;
                  }
                }
              } catch (err) {
                console.error('Error populating video:', err);
                child.videoId = null;
              }
            }
            
            // Populate documentId if it exists
            if (child.documentId) {
              try {
                if (typeof child.documentId === 'object' && child.documentId.fileUrl) {
                  // Already populated
                  child.documentId = {
                    _id: child.documentId._id || child.documentId,
                    title: child.documentId.title || '',
                    fileUrl: child.documentId.fileUrl || '',
                    fileType: child.documentId.fileType || 'pdf',
                    description: child.documentId.description || '',
                  };
                } else {
                  const docId = child.documentId.toString ? child.documentId.toString() : child.documentId;
                  const document = await Document.findById(docId).select('title fileUrl fileType description');
                  if (document) {
                    child.documentId = {
                      _id: document._id,
                      title: document.title,
                      fileUrl: document.fileUrl,
                      fileType: document.fileType,
                      description: document.description,
                    };
                  } else {
                    child.documentId = null;
                  }
                }
              } catch (err) {
                console.error('Error populating document:', err);
                child.documentId = null;
              }
            }
            
            return child;
          })
        );
        
        // Get the MongoDB _id - toObject() converts _id to id, but we want to ensure we have the actual _id
        const moduleId = (moduleObj._id || moduleObj.id || module._id || module.id)?.toString();
        
        const moduleResponse = {
          id: moduleId, // MongoDB ObjectId as string
          _id: moduleId, // Also include _id explicitly
          title: moduleObj.title,
          description: moduleObj.description || '',
          learningObjectives: learningObjectives, // Use the explicitly extracted value
          children: populatedChildren,
          order: moduleObj.order,
          date: moduleObj.createdAt ? moduleObj.createdAt.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
          type: 'module',
        };
        
        console.log('Backend - Module response being sent:', {
          id: moduleResponse.id,
          title: moduleResponse.title,
          learningObjectives: moduleResponse.learningObjectives,
          learningObjectivesLength: moduleResponse.learningObjectives?.length
        });
        
        return moduleResponse;
      })
    );

    res.status(200).json({
      success: true,
      data: {
        videos: videos.map(v => ({
          id: v._id,
          title: v.title,
          description: v.description || '',
          thumbnail: v.thumbnail || '/video-thumbnail-intro.png',
          videoUrl: v.videoUrl,
          category: v.category,
          tags: v.tags || '',
          duration: v.duration || 0,
          date: v.createdAt ? v.createdAt.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
          type: 'video',
        })),
        documents: documents.map(d => ({
          id: d._id,
          title: d.title,
          description: d.description || '',
          fileUrl: d.fileUrl,
          fileType: d.fileType || 'pdf',
          category: d.category,
          tags: d.tags || '',
          date: d.createdAt ? d.createdAt.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
          type: 'document',
        })),
        quizzes: quizzes.map(q => ({
          id: q._id,
          _id: q._id,
          title: q.title,
          description: q.description || '',
          instructions: q.instructions || '',
          totalPoints: q.totalPoints || 100,
          dueDate: q.dueDate || null,
          questions: q.questions || [],
          submissionSettings: q.submissionSettings || {
            allowLateSubmissions: false,
            maxAttempts: 1,
            timeLimit: 30,
          },
          // Auto-grading disabled for pharmacy quizzes
          gradingSettings: {
            gradingType: (q.gradingSettings && q.gradingSettings.gradingType) ? q.gradingSettings.gradingType : 'percentage',
            passingGrade: (q.gradingSettings && typeof q.gradingSettings.passingGrade === 'number') ? q.gradingSettings.passingGrade : 80,
            autoGrade: false,
          },
          date: q.createdAt ? q.createdAt.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
          type: 'quiz',
        })),
        assignments: assignments.map(a => ({
          id: a._id,
          _id: a._id,
          title: a.title,
          description: a.description || '',
          instructions: a.instructions || '',
          maxPoints: a.maxPoints || 25,
          dueDate: a.dueDate || null,
          submissionTypes: a.submissionTypes || ['text', 'file'],
          rubric: a.rubric || [],
          submissionSettings: a.submissionSettings || {
            allowLateSubmissions: false,
            maxAttempts: 1,
            fileTypes: ['pdf'],
          },
          date: a.createdAt ? a.createdAt.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
          type: 'assignment',
        })),
        textLessons: textLessons.map(t => ({
          id: t._id,
          title: t.title,
          description: t.description || '',
          content: t.content || '',
          date: t.createdAt ? t.createdAt.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
          type: 'text',
        })),
        modules: populatedModules,
      },
    });
  } catch (error) {
    console.error('Error fetching assigned content:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching assigned content',
      error: error.message,
    });
  }
});

module.exports = router;

