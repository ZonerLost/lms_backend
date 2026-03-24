const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const User = require('../models/User');
const Course = require('../models/Course');
const CourseEnrollment = require('../models/CourseEnrollment');
const CourseCompletion = require('../models/CourseCompletion');
const Review = require('../models/Review');
const ImpersonationLog = require('../models/ImpersonationLog');
const LearnerAuditLog = require('../models/LearnerAuditLog');
const InstructorAuditLog = require('../models/InstructorAuditLog');
const InstructorActivityLog = require('../models/InstructorActivityLog');
const InstructorPermission = require('../models/InstructorPermission');
const { logInstructorActivity } = require('../utils/instructorActivityLogger');
const {
  DEFAULT_INSTRUCTOR_PERMISSIONS,
  sanitizeInstructorPermissions,
  getInstructorPermissions,
  ensureInstructorPermissionRecord,
} = require('../utils/instructorPermissionUtils');
const generateToken = require('../utils/generateToken');
const { protect } = require('../middleware/auth');
const { requireInstructorPermission } = require('../middleware/instructorPermission');
const { uploadFileToCloudinary } = require('../utils/uploadFileToCloudinary');
const { sendInvitationEmail, sendWelcomeEmail, sendPasswordResetEmail, sendTemporaryPasswordEmail, sendCustomEmail } = require('../utils/sendEmail');

const router = express.Router();

// Configure multer for profile picture uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'), false);
    }
  },
});

// @route   POST /api/auth/signin
// @desc    Authenticate user and get token
// @access  Public
router.post(
  '/signin',
  [
    body('email')
      .isEmail()
      .normalizeEmail()
      .withMessage('Please provide a valid email'),
    body('password')
      .notEmpty()
      .withMessage('Password is required'),
  ],
  async (req, res) => {
    try {
      // Check for validation errors
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { email, password, role } = req.body;

      // Find user and include password field
      const user = await User.findOne({ email }).select('+password');

      if (!user) {
        return res.status(401).json({
          success: false,
          message: 'Invalid email or password',
        });
      }

      // Check if user is active
      if (!user.isActive) {
        return res.status(401).json({
          success: false,
          message: 'Your account has been deactivated. Please contact support.',
        });
      }

      // Verify password
      const isPasswordMatch = await user.comparePassword(password);
      if (!isPasswordMatch) {
        return res.status(401).json({
          success: false,
          message: 'Invalid email or password',
        });
      }

      // Check role if provided
      if (role && user.role !== role) {
        return res.status(403).json({
          success: false,
          message: `Access denied. This account is registered as ${user.role}, not ${role}`,
        });
      }

      // Generate JWT token
      const token = generateToken(user._id);

      // Update last login
      await user.updateLastLogin();

      // Log activity for instructors
      if (user.role === 'instructor') {
        await logInstructorActivity(
          user._id,
          'Login',
          `Logged in successfully`
        );
      }

      // Prepare user data response
      const userData = {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        role: user.role,
        phoneCountryCode: user.phoneCountryCode,
        phoneNumber: user.phoneNumber,
        profilePicture: user.profilePicture,
        lastLogin: user.lastLogin,
      };

      // For admin users, include pharmacy subscription details from embedded pharmacyDetails
      if (user.role === 'admin' && user.pharmacyDetails) {
        userData.pharmacy = {
          organizationName: user.pharmacyDetails.organizationName,
          subscriptionPlan: user.pharmacyDetails.subscriptionPlan,
          subscriptionStatus: user.pharmacyDetails.subscriptionStatus,
        };
        // Also include full pharmacyDetails for consistency with /me endpoint
        userData.pharmacyDetails = user.pharmacyDetails;
      }

      res.status(200).json({
        success: true,
        message: 'Login successful',
        data: {
          token,
          user: userData,
        },
      });
    } catch (error) {
      console.error('Signin error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during authentication',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/auth/me
// @desc    Get current logged in user
// @access  Private
router.get('/me', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).lean();
    let instructorPermissions = null;
    
    // Count active courses for instructor
    let activeCoursesCount = 0;
    if (user.role === 'instructor') {
      const Course = require('../models/Course');
      const Pharmacy = require('../models/Pharmacy');
      instructorPermissions = await getInstructorPermissions(user._id);
      
      // Count regular courses where instructor matches
      const coursesCount = await Course.countDocuments({ 
        instructor: user._id, 
        status: 'Published' 
      });
      
      // Count pharmacy courses where primaryContact matches (1 pharmacy = 1 course)
      const pharmacyCount = await Pharmacy.countDocuments({ 
        primaryContact: user._id,
        subscriptionStatus: 'active'
      });
      
      activeCoursesCount = coursesCount + pharmacyCount;
    }

    res.status(200).json({
      success: true,
      data: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        role: user.role,
        phoneCountryCode: user.phoneCountryCode,
        phoneNumber: user.phoneNumber,
        profilePicture: user.profilePicture,
        address: user.address,
        employeeId: user.employeeId,
        biography: user.biography,
        department: user.department,
        pharmacy: user.pharmacy,
        pharmacyDetails: user.pharmacyDetails || null,
        designation: user.designation,
        status: user.isActive ? 'Active' : 'Inactive',
        createdAt: user.createdAt,
        lastLogin: user.lastLogin,
        isActive: user.isActive,
        qualifications: user.qualifications || [],
        experience: user.experience || null,
        achievements: user.achievements || [],
        activeCourses: activeCoursesCount,
        initialCourses: user.initialCourses || [],
        permissions: instructorPermissions,
      },
    });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// Helper function to count total items in a course
// Optimized: Count items using array lengths instead of nested loops
const countCourseItems = (course) => {
  if (!course || !course.modules || !Array.isArray(course.modules)) {
    return 0;
  }

  let totalItems = 0;

  course.modules.forEach((module) => {
    // Use array length directly - much faster than forEach
    if (Array.isArray(module.videos)) totalItems += module.videos.length;
    if (Array.isArray(module.pdfs)) totalItems += module.pdfs.length;
    if (Array.isArray(module.lessons)) totalItems += module.lessons.length;
    if (Array.isArray(module.quizzes)) totalItems += module.quizzes.length;
    if (Array.isArray(module.assignments)) totalItems += module.assignments.length;
    if (Array.isArray(module.externalUrls)) totalItems += module.externalUrls.length;
  });

  return totalItems;
};

// Helper function to check if a course is completed (all enrolled students have 100% completion)
const checkCourseCompletion = async (course) => {
  try {
    // Count total items in the course
    const totalItemsInCourse = countCourseItems(course);
    
    // If course has no items, it cannot be completed
    if (totalItemsInCourse === 0) {
      return false;
    }

    // Get all enrolled students for this course
    const courseEnrollments = await CourseEnrollment.find({
      course: course._id,
      status: 'active'
    }).select('user').lean();

    // If no students enrolled, course cannot be completed
    if (courseEnrollments.length === 0) {
      return false;
    }

    // Check progress for each enrolled student
    for (const enrollment of courseEnrollments) {
      const studentId = enrollment.user;
      if (!studentId) continue;

      // Count completed items for this student
      const completedItemsCount = await CourseCompletion.countDocuments({
        learnerId: studentId,
        courseId: course._id
      });

      // Calculate progress percentage
      const studentProgress = totalItemsInCourse > 0
        ? Math.round((completedItemsCount / totalItemsInCourse) * 100)
        : 0;

      // If any student has less than 100% progress, course is not completed
      if (studentProgress < 100) {
        return false;
      }
    }

    // All students have 100% progress
    return true;
  } catch (error) {
    console.error('Error checking course completion:', error);
    return false;
  }
};

// @route   GET /api/auth/instructor-profile-stats
// @desc    Get instructor profile statistics (total students, avg progress, course details)
// @access  Private (Instructor only)
router.get('/instructor-profile-stats', protect, async (req, res) => {
  try {
    // Check if user is an instructor
    if (req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. This endpoint is for instructors only.',
      });
    }

    const instructorId = req.user.id;
    const instructorObjectId = mongoose.Types.ObjectId.isValid(instructorId) 
      ? (instructorId instanceof mongoose.Types.ObjectId ? instructorId : new mongoose.Types.ObjectId(instructorId))
      : null;

    if (!instructorObjectId) {
      return res.status(400).json({
        success: false,
        message: 'Invalid instructor ID',
      });
    }

    // Build creator hierarchy scope:
    // 1) this instructor
    // 2) admin who created this instructor
    // 3) all instructors created by that admin
    const creatorUserIds = new Set([instructorObjectId.toString()]);
    const instructorUser = await User.findById(instructorObjectId).select('createdBy').lean();
    const adminId = instructorUser?.createdBy;

    if (adminId) {
      creatorUserIds.add(adminId.toString());

      const siblingInstructors = await User.find({
        role: 'instructor',
        createdBy: adminId
      }).select('_id').lean();

      siblingInstructors.forEach((inst) => {
        if (inst?._id) {
          creatorUserIds.add(inst._id.toString());
        }
      });
    }

    const creatorObjectIds = Array.from(creatorUserIds)
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    // OPTIMIZED: Use aggregation to get course metadata and item counts in one query
    const [courseDataWithCounts, scopedLearners] = await Promise.all([
      // Use aggregation to count items directly in database without loading full documents
      Course.aggregate([
        {
          $match: {
            instructor: instructorObjectId,
            status: 'Published'
          }
        },
        {
          $project: {
            _id: 1,
            name: 1,
            schedule: 1,
            status: 1,
            // Count items using $size operator - much faster than loading full arrays
            totalItems: {
              $sum: {
                $map: {
                  input: { $ifNull: ['$modules', []] },
                  as: 'module',
                  in: {
                    $add: [
                      { $size: { $ifNull: ['$$module.videos', []] } },
                      { $size: { $ifNull: ['$$module.pdfs', []] } },
                      { $size: { $ifNull: ['$$module.lessons', []] } },
                      { $size: { $ifNull: ['$$module.quizzes', []] } },
                      { $size: { $ifNull: ['$$module.assignments', []] } },
                      { $size: { $ifNull: ['$$module.externalUrls', []] } }
                    ]
                  }
                }
              }
            }
          }
        }
      ]),
      // Get learners from the creator hierarchy scope
      User.find({
        role: 'learner',
        createdBy: { $in: creatorObjectIds }
      }).select('_id').lean()
    ]);

    // Transform aggregation result to match expected format
    // Keep _id as ObjectId for efficient querying, convert to string only when needed
    const instructorCourses = courseDataWithCounts.map(course => ({
      _id: course._id,
      name: course.name,
      schedule: course.schedule,
      status: course.status,
      totalItems: course.totalItems || 0
    }));

    // Convert to ObjectIds once for efficient querying
    const courseIds = instructorCourses.map(course => course._id);
    const courseObjectIds = courseIds.map(id => 
      id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(id)
    );

    // Build student set from scoped learners only
    const studentIdSet = new Set();
    scopedLearners.forEach(student => {
      if (student._id) {
        studentIdSet.add(student._id.toString());
      }
    });

    // If no courses, still return data (may have created students)
    if (courseIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          totalStudents: studentIdSet.size,
          avgProgress: 0,
          completedCourses: 0,
          courses: [],
          averageRating: 0
        }
      });
    }

    // OPTIMIZED: Run all data fetching queries in parallel
    const [allEnrollments, completionsByCourseAndStudent, reviews] = await Promise.all([
      // Fetch all enrollments for all courses (indexed on course + status)
      CourseEnrollment.find({
        course: { $in: courseObjectIds },
        status: 'active'
      }).select('course user').lean(),
      // Fetch all completions using aggregation (indexed on courseId)
      CourseCompletion.aggregate([
        {
          $match: {
            courseId: { $in: courseObjectIds }
          }
        },
        {
          $group: {
            _id: {
              courseId: '$courseId',
              learnerId: '$learnerId'
            },
            completedItems: { $sum: 1 }
          }
        }
      ]),
      // Fetch reviews for rating calculation (indexed on pharmacyId + status)
      Review.find({
        pharmacyId: { $in: courseObjectIds },
        status: 'approved'
      }).select('instructorRating').lean()
    ]);

    // Group enrollments by course
    const enrollmentsByCourse = {};
    allEnrollments.forEach(enrollment => {
      const courseId = enrollment.course.toString();
      if (!enrollmentsByCourse[courseId]) {
        enrollmentsByCourse[courseId] = [];
      }
      enrollmentsByCourse[courseId].push(enrollment.user.toString());
    });

    const totalStudents = studentIdSet.size;

    // Organize completions by course and student
    const completionsMap = {};
    completionsByCourseAndStudent.forEach(item => {
      const courseId = item._id.courseId.toString();
      const learnerId = item._id.learnerId.toString();
      if (!completionsMap[courseId]) {
        completionsMap[courseId] = {};
      }
      completionsMap[courseId][learnerId] = item.completedItems;
    });

    // 4. Calculate Average Progress and Course Details
    let totalPossibleCompletions = 0;
    let totalActualCompletions = 0;
    const coursesData = [];
    const courseCompletionMap = {}; // Track which courses are completed

    for (const course of instructorCourses) {
      const courseId = course._id.toString();
      // Use pre-calculated totalItems from aggregation instead of counting
      const totalItemsInCourse = course.totalItems || 0;
      const enrolledStudents = enrollmentsByCourse[courseId] || [];
      const enrolledStudentsCount = enrolledStudents.length;

      // Calculate possible completions for this course
      const possibleCompletionsForCourse = enrolledStudentsCount * totalItemsInCourse;
      totalPossibleCompletions += possibleCompletionsForCourse;

      // Calculate actual completions for this course from aggregation result
      let actualCompletionsForCourse = 0;
      const courseCompletions = completionsMap[courseId] || {};
      
      enrolledStudents.forEach(studentId => {
        actualCompletionsForCourse += courseCompletions[studentId] || 0;
      });

      totalActualCompletions += actualCompletionsForCourse;

      // Calculate progress for this course
      const courseProgress = possibleCompletionsForCourse > 0
        ? Math.round((actualCompletionsForCourse / possibleCompletionsForCourse) * 100)
        : 0;

      // OPTIMIZED: Check if course is completed (all students have 100% completion)
      // A course is completed if all enrolled students have completed all items
      let isCourseCompleted = false;
      if (enrolledStudentsCount > 0 && totalItemsInCourse > 0) {
        isCourseCompleted = enrolledStudents.every(studentId => {
          const studentCompletions = courseCompletions[studentId] || 0;
          return studentCompletions >= totalItemsInCourse;
        });
      }
      
      if (isCourseCompleted) {
        courseCompletionMap[courseId] = true;
      }

      // Add course data
      coursesData.push({
        id: courseId,
        name: course.name,
        students: enrolledStudentsCount,
        progress: Math.min(100, Math.max(0, courseProgress)),
        schedule: course.schedule || null,
        status: course.status || 'Published'
      });
    }

    // Calculate average progress
    const avgProgress = totalPossibleCompletions > 0
      ? Math.round((totalActualCompletions / totalPossibleCompletions) * 100)
      : 0;

    // Count completed courses
    const completedCoursesCount = Object.keys(courseCompletionMap).length;

    // Calculate Average Instructor Rating from reviews (already fetched in parallel)
    let averageRating = 0;
    if (reviews.length > 0) {
      const totalRating = reviews.reduce((sum, review) => sum + (review.instructorRating || 0), 0);
      averageRating = Math.round((totalRating / reviews.length) * 10) / 10;
    }

    res.status(200).json({
      success: true,
      data: {
        totalStudents: totalStudents,
        avgProgress: Math.min(100, Math.max(0, avgProgress)),
        completedCourses: completedCoursesCount,
        courses: coursesData,
        averageRating: averageRating
      }
    });
  } catch (error) {
    console.error('Get instructor profile stats error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching instructor profile statistics',
      error: error.message,
    });
  }
});

// @route   GET /api/auth/instructors
// @desc    Get all instructors (filtered by pharmacy for admin users)
// @access  Private (Admin only)
router.get('/instructors', protect, async (req, res) => {
  try {
    // Only admins and superadmins can fetch instructors
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to access this resource',
      });
    }

    // Filter by department if provided
    const query = { role: 'instructor' };
    
    // For admin users, filter by pharmacy - only show instructors with same pharmacy
    if (req.user.role === 'admin') {
      if (req.user.pharmacyDetails && req.user.pharmacyDetails.organizationName) {
        query.pharmacy = req.user.pharmacyDetails.organizationName;
      } else {
        // If admin doesn't have a pharmacy, return empty list
        return res.status(200).json({
          success: true,
          count: 0,
          data: {
            instructors: [],
          },
        });
      }
    }
    
    // Filter by department if provided (applies to both admin and superadmin)
    if (req.query.department) {
      query.department = req.query.department;
    }

    const instructors = await User.find(query)
      .select('_id firstName lastName email phoneCountryCode phoneNumber employeeId address department pharmacy biography notes designation isActive createdAt lastLogin profilePicture')
      .sort({ createdAt: -1 });

    // Calculate student counts for all instructors using aggregation (Option B)
    const instructorIds = instructors.map(inst => inst._id);
    const studentCountsMap = {};

    if (instructorIds.length > 0) {
      try {
        const studentCounts = await CourseEnrollment.aggregate([
          {
            $match: {
              status: 'active'
            }
          },
          {
            $lookup: {
              from: 'courses',
              localField: 'course',
              foreignField: '_id',
              as: 'courseInfo'
            }
          },
          {
            $unwind: '$courseInfo'
          },
          {
            $match: {
              'courseInfo.instructor': { $in: instructorIds }
            }
          },
          {
            $group: {
              _id: '$courseInfo.instructor',
              uniqueStudents: { $addToSet: '$user' }
            }
          },
          {
            $project: {
              instructorId: '$_id',
              studentCount: { $size: '$uniqueStudents' }
            }
          }
        ]);

        // Create a map for quick lookup
        studentCounts.forEach(item => {
          studentCountsMap[item.instructorId.toString()] = item.studentCount;
        });
      } catch (aggregationError) {
        console.error('Error calculating student counts:', aggregationError);
        // If aggregation fails, all counts will default to 0
      }
    }

    const permissionsDocs = await InstructorPermission.find({
      instructorId: { $in: instructorIds },
    })
      .select(
        'instructorId canManageCourses canManageStudents canAccessReports canManageGroups canManageDiscussions'
      )
      .lean();
    const permissionsByInstructorId = {};
    permissionsDocs.forEach((doc) => {
      permissionsByInstructorId[doc.instructorId.toString()] = sanitizeInstructorPermissions(doc);
    });

    res.status(200).json({
      success: true,
      count: instructors.length,
      data: {
        instructors: instructors.map(instructor => ({
          id: instructor._id,
          firstName: instructor.firstName,
          lastName: instructor.lastName,
          name: `${instructor.firstName} ${instructor.lastName}`,
          email: instructor.email,
          phone: instructor.phoneCountryCode && instructor.phoneNumber 
            ? `${instructor.phoneCountryCode} ${instructor.phoneNumber}` 
            : null,
          phoneCountryCode: instructor.phoneCountryCode,
          phoneNumber: instructor.phoneNumber,
          employeeId: instructor.employeeId,
          address: instructor.address,
          department: instructor.department,
          // Include department in response
          pharmacy: instructor.pharmacy,
          bio: instructor.biography,
          notes: instructor.notes || '',
          designation: instructor.designation || 'Instructor',
          status: instructor.isActive ? 'Active' : 'Inactive',
          lastLogin: instructor.lastLogin ? instructor.lastLogin.toISOString() : 'Never',
          createdDate: instructor.createdAt ? instructor.createdAt.toISOString() : new Date().toISOString(),
          enrollmentStatus: 'Teaching',
          studentsCount: studentCountsMap[instructor._id.toString()] || 0,
          coursesCount: 0,
          groups: [],
          specialty: instructor.department,
          qualifications: [],
          courses: [],
          profilePicture: instructor.profilePicture || null,
          permissions:
            permissionsByInstructorId[instructor._id.toString()] || {
              ...DEFAULT_INSTRUCTOR_PERMISSIONS,
            },
          activityLog: [],
        })),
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

// @route   GET /api/auth/instructors/:id/permissions
// @desc    Get instructor permissions
// @access  Private (Admin, Superadmin)
router.get('/instructors/:id/permissions', protect, async (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view instructor permissions',
      });
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid instructor ID',
      });
    }

    const instructor = await User.findOne({ _id: id, role: 'instructor' })
      .select('_id pharmacy')
      .lean();
    if (!instructor) {
      return res.status(404).json({
        success: false,
        message: 'Instructor not found',
      });
    }

    if (req.user.role === 'admin') {
      const adminPharmacy = req.user.pharmacyDetails?.organizationName;
      if (!adminPharmacy || instructor.pharmacy !== adminPharmacy) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view this instructor permissions',
        });
      }
    }

    const permissions = await getInstructorPermissions(id);
    return res.status(200).json({
      success: true,
      data: {
        instructorId: id,
        permissions,
      },
    });
  } catch (error) {
    console.error('Get instructor permissions error:', error);
    return res.status(500).json({
      success: false,
      message: 'Server error while fetching instructor permissions',
      error: error.message,
    });
  }
});

// @route   PUT /api/auth/instructors/:id/permissions
// @desc    Update instructor permissions
// @access  Private (Admin, Superadmin)
router.put('/instructors/:id/permissions', protect, async (req, res) => {
  try {
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update instructor permissions',
      });
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid instructor ID',
      });
    }

    const instructor = await User.findOne({ _id: id, role: 'instructor' })
      .select('_id pharmacy')
      .lean();
    if (!instructor) {
      return res.status(404).json({
        success: false,
        message: 'Instructor not found',
      });
    }

    if (req.user.role === 'admin') {
      const adminPharmacy = req.user.pharmacyDetails?.organizationName;
      if (!adminPharmacy || instructor.pharmacy !== adminPharmacy) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update this instructor permissions',
        });
      }
    }

    const permissions = sanitizeInstructorPermissions(req.body?.permissions || {});
    const updated = await InstructorPermission.findOneAndUpdate(
      { instructorId: id },
      { $set: permissions },
      { upsert: true, new: true, runValidators: true }
    ).lean();

    return res.status(200).json({
      success: true,
      message: 'Instructor permissions updated successfully',
      data: {
        instructorId: id,
        permissions: sanitizeInstructorPermissions(updated),
      },
    });
  } catch (error) {
    console.error('Update instructor permissions error:', error);
    return res.status(500).json({
      success: false,
      message: 'Server error while updating instructor permissions',
      error: error.message,
    });
  }
});

// @route   GET /api/auth/instructors/:id/activity-log
// @desc    Get activity logs for a specific instructor (admin/superadmin)
// @access  Private (Admin, Superadmin)
router.get('/instructors/:id/activity-log', protect, async (req, res) => {
  try {
    // Only admins and superadmins can fetch instructor activity logs
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view instructor activity logs',
      });
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid instructor ID',
      });
    }

    // Ensure target user exists and is an instructor
    const instructor = await User.findOne({ _id: id, role: 'instructor' })
      .select('_id pharmacy')
      .lean();

    if (!instructor) {
      return res.status(404).json({
        success: false,
        message: 'Instructor not found',
      });
    }

    // Admins can only view instructors from the same pharmacy
    if (req.user.role === 'admin') {
      const adminPharmacy = req.user.pharmacyDetails?.organizationName;
      if (!adminPharmacy || instructor.pharmacy !== adminPharmacy) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view this instructor activity log',
        });
      }
    }

    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 50;
    const skip = (page - 1) * limit;

    const activityLogs = await InstructorActivityLog.find({ instructorId: id })
      .sort({ timestamp: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const total = await InstructorActivityLog.countDocuments({ instructorId: id });

    const formattedLogs = activityLogs.map((log) => ({
      id: log._id.toString(),
      action: log.action,
      details: log.details,
      metadata: log.metadata,
      timestamp: log.timestamp,
      date: new Date(log.timestamp).toISOString().split('T')[0],
      time: new Date(log.timestamp).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }),
      type: getActivityType(log.action),
    }));

    res.status(200).json({
      success: true,
      message: 'Instructor activity logs retrieved successfully',
      data: {
        logs: formattedLogs,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error('Get instructor activity logs error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching instructor activity logs',
      error: error.message,
    });
  }
});

// Helper function to generate unique employee ID in format INS001, INS002, etc.
const generateEmployeeId = async () => {
  let employeeId;
  let isUnique = false;
  let counter = 1;
  
  while (!isUnique) {
    // Generate ID in format: INS + 3-digit number (001, 002, etc.)
    const paddedNumber = String(counter).padStart(3, '0');
    employeeId = `INS${paddedNumber}`;
    
    // Check if ID already exists
    const existingUser = await User.findOne({ employeeId });
    if (!existingUser) {
      isUnique = true;
    } else {
      counter++;
      // Safety check to prevent infinite loop
      if (counter > 999) {
        // If we reach 999, fall back to timestamp-based ID
        const timestamp = Date.now().toString().slice(-6);
        employeeId = `INS${timestamp}`;
        isUnique = true;
      }
    }
  }
  
  return employeeId;
};

// Helper function to generate unique student ID in format STD001, STD002, etc.
const generateStudentId = async () => {
  let studentId;
  let isUnique = false;
  let counter = 1;
  
  while (!isUnique) {
    // Generate ID in format: STD + 3-digit number (001, 002, etc.)
    const paddedNumber = String(counter).padStart(3, '0');
    studentId = `STD${paddedNumber}`;
    
    // Check if ID already exists
    const existingUser = await User.findOne({ studentId });
    if (!existingUser) {
      isUnique = true;
    } else {
      counter++;
      // Safety check to prevent infinite loop
      if (counter > 999) {
        // If we reach 999, fall back to timestamp-based ID
        const timestamp = Date.now().toString().slice(-6);
        studentId = `STD${timestamp}`;
        isUnique = true;
      }
    }
  }
  
  return studentId;
};

// @route   POST /api/auth/instructors
// @desc    Create a new instructor (Admin only)
// @access  Private (Admin only)
router.post(
  '/instructors',
  protect,
  [
    body('firstName')
      .trim()
      .notEmpty()
      .withMessage('First name is required')
      .isLength({ min: 2 })
      .withMessage('First name must be at least 2 characters'),
    body('lastName')
      .trim()
      .notEmpty()
      .withMessage('Last name is required')
      .isLength({ min: 2 })
      .withMessage('Last name must be at least 2 characters'),
    body('email')
      .isEmail()
      .normalizeEmail()
      .withMessage('Please provide a valid email'),
    body('department')
      .trim()
      .notEmpty()
      .withMessage('Department is required')
      .isLength({ min: 2, max: 100 })
      .withMessage('Department must be between 2 and 100 characters'),
    body('pharmacy')
      .optional()
      .trim(),
    body('designation')
      .optional()
      .trim()
      .isLength({ min: 2, max: 100 })
      .withMessage('Designation must be between 2 and 100 characters'),
    body('employeeId')
      .optional()
      .trim()
      .matches(/^INS\d{3}$/)
      .withMessage('Employee ID must be in format INS001, INS002, etc.'),
    body('role')
      .optional()
      .isIn(['instructor', 'learner', 'admin', 'superadmin'])
      .withMessage('Please select a valid role'),
  ],
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to create instructors',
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
        firstName, 
        lastName, 
        email, 
        phoneCountryCode, 
        phoneNumber, 
        address, 
        department, 
        pharmacy, 
        biography,
        notes,
        designation,
        role = 'instructor',
        employeeId: providedEmployeeId,
        passwordOption, // 'auto' or 'invitation'
        sendWelcomeEmail: shouldSendWelcomeEmail,
      } = req.body;

      // Automatically set pharmacy from admin's pharmacy if user is admin
      let instructorPharmacy = pharmacy;
      if (req.user.role === 'admin') {
        // For admin users, automatically use their pharmacy's organization name
        if (req.user.pharmacyDetails && req.user.pharmacyDetails.organizationName) {
          instructorPharmacy = req.user.pharmacyDetails.organizationName.trim();
          // Ensure pharmacy is not empty
          if (!instructorPharmacy || instructorPharmacy === '') {
            return res.status(400).json({
              success: false,
              message: 'Admin user does not have a valid pharmacy assigned',
            });
          }
        } else {
          return res.status(400).json({
            success: false,
            message: 'Admin user does not have a pharmacy assigned',
          });
        }
      } else if (req.user.role === 'superadmin') {
        // For superadmin, pharmacy is optional but must be provided if not using admin's pharmacy
        if (!instructorPharmacy || instructorPharmacy.trim() === '') {
          return res.status(400).json({
            success: false,
            message: 'Pharmacy is required when creating instructor as superadmin',
          });
        }
        instructorPharmacy = instructorPharmacy.trim();
      }

      // Check if user already exists
      const existingUser = await User.findOne({ email });
      if (existingUser) {
        return res.status(400).json({
          success: false,
          message: 'User already exists with this email',
        });
      }

      // Handle employee ID: use provided one or generate new one
      let employeeId;
      if (providedEmployeeId && providedEmployeeId.trim() !== '') {
        // Check if provided employee ID already exists
        const existingEmployeeId = await User.findOne({ employeeId: providedEmployeeId.trim() });
        if (existingEmployeeId) {
          return res.status(400).json({
            success: false,
            message: 'Employee ID already exists',
          });
        }
        employeeId = providedEmployeeId.trim();
      } else {
        // Generate unique employee ID if not provided
        employeeId = await generateEmployeeId();
      }

      // Generate password based on option
      let password;
      let plainPassword;
      let tempPassword; // used only for invitation flow
      
      if (passwordOption === 'invitation') {
        // Generate temp password for invitation and set it as current password (hashed)
        tempPassword = generateRandomPassword();
        password = tempPassword;
        // Do NOT store plainPassword when sending invitation
        plainPassword = undefined;
      } else {
        // Auto-generate password
        password = generateRandomPassword();
        // Only store plainPassword when auto-generating (per requirement)
        plainPassword = password;
      }

      // Normalize phone fields: store only if non-empty, otherwise null
      const normalizedPhoneCountryCode =
        phoneCountryCode && phoneCountryCode.trim() !== '' ? phoneCountryCode.trim() : null;
      const normalizedPhoneNumber =
        phoneNumber && phoneNumber.trim() !== '' ? phoneNumber.trim() : null;

      // Create user
      const instructorData = {
        firstName,
        lastName,
        email,
        password,
        // Store plainPassword only when auto-generated (already guarded above)
        ...(plainPassword ? { plainPassword } : {}),
        role,
        address: address || null,
        employeeId,
        department,
        pharmacy: instructorPharmacy, // Store admin's pharmacy in database
        biography: biography || null,
        notes: notes || null,
        designation: designation || 'Instructor',
        createdBy: req.user._id, // Track which admin created this instructor
      };

      // Only set phone fields when provided (avoid empty strings triggering unique index)
      if (normalizedPhoneCountryCode) {
        instructorData.phoneCountryCode = normalizedPhoneCountryCode;
      }
      if (normalizedPhoneNumber) {
        instructorData.phoneNumber = normalizedPhoneNumber;
      }

      const user = await User.create(instructorData);
      await ensureInstructorPermissionRecord(user._id, DEFAULT_INSTRUCTOR_PERMISSIONS);

      // Create audit log entry
      try {
        await InstructorAuditLog.create({
          action: 'Instructor Created',
          targetInstructor: user._id,
          performedBy: req.user.id,
          performedByRole: req.user.role,
          adminId: req.user.id,
          details: `${user.firstName} ${user.lastName} (${user.employeeId || user.email}) created by ${req.user.firstName} ${req.user.lastName}`,
        });
      } catch (auditError) {
        console.error('Error creating audit log:', auditError);
        // Don't fail the request if audit log fails
      }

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
            { id: user._id, email, tempPassword, mode: 'invitation' },
            process.env.JWT_SECRET,
            { expiresIn: process.env.JWT_EXPIRE || '7d' }
          );
          const invitationLink = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/auth/accept-invitation?token=${invitationToken}&email=${encodeURIComponent(email)}`;
          
          await sendInvitationEmail({
            email,
            firstName,
            lastName,
            employeeId: employeeId, // Using employeeId for instructors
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
            employeeId: employeeId, // Using employeeId for instructors
            loginUrl,
          });
          emailResults.welcomeSent = true;
        }
      } catch (emailError) {
        console.error('Error sending emails:', emailError);
        // Don't fail the user creation if email fails
      }

      // Generate JWT token (optional, for immediate login)
      const token = generateToken(user._id);

      // Prepare response data
      const responseData = {
        token,
        user: {
          id: user._id,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          role: user.role,
          employeeId: user.employeeId,
          phoneCountryCode: user.phoneCountryCode,
          phoneNumber: user.phoneNumber,
          address: user.address,
          department: user.department,
          pharmacy: user.pharmacy,
          biography: user.biography,
          createdAt: user.createdAt,
        },
        emailResults,
      };

      // Include plainPassword in response only when auto-generated (for display to admin)
      if (plainPassword && passwordOption === 'auto') {
        responseData.plainPassword = plainPassword;
      }

      res.status(201).json({
        success: true,
        message: 'Instructor created successfully',
        data: responseData,
      });
    } catch (error) {
      console.error('Create instructor error:', error);
      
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
        message: 'Server error during instructor creation',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/auth/instructors/:id/status
// @desc    Update instructor status (Admin only)
// @access  Private (Admin only)
router.put(
  '/instructors/:id/status',
  protect,
  [
    body('status')
      .isIn(['Active', 'Inactive'])
      .withMessage('Status must be either Active or Inactive'),
  ],
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update instructor status',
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

      const { status } = req.body;
      const instructorId = req.params.id;

      console.log('Updating instructor status:', { instructorId, status, userId: req.user.id });

      // Find the instructor
      const instructor = await User.findById(instructorId);
      if (!instructor) {
        console.log('Instructor not found with ID:', instructorId);
        return res.status(404).json({
          success: false,
          message: 'Instructor not found',
        });
      }

      // Check if user is an instructor
      if (instructor.role !== 'instructor') {
        return res.status(400).json({
          success: false,
          message: 'User is not an instructor',
        });
      }

      // Store old status for audit log
      const oldStatus = instructor.isActive ? 'Active' : 'Inactive';

      // Update status
      instructor.isActive = status === 'Active';
      await instructor.save();

      // Create audit log entry
      try {
        await InstructorAuditLog.create({
          action: 'Status Changed',
          targetInstructor: instructor._id,
          performedBy: req.user.id,
          performedByRole: req.user.role,
          adminId: req.user.id,
          details: `${instructor.firstName} ${instructor.lastName} (${instructor.employeeId || instructor.email}) status changed from ${oldStatus} to ${status} by ${req.user.firstName} ${req.user.lastName}`,
          changes: {
            oldStatus,
            newStatus: status,
          },
        });
      } catch (auditError) {
        console.error('Error creating audit log:', auditError);
        // Don't fail the request if audit log fails
      }

      res.status(200).json({
        success: true,
        message: `Instructor ${status.toLowerCase()} successfully`,
        data: {
          instructor: {
            id: instructor._id,
            firstName: instructor.firstName,
            lastName: instructor.lastName,
            email: instructor.email,
            status: instructor.isActive ? 'Active' : 'Inactive',
            isActive: instructor.isActive,
          },
        },
      });
    } catch (error) {
      console.error('Update instructor status error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during status update',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/auth/instructors/:id
// @desc    Update instructor details (Admin only)
// @access  Private (Admin only)
router.put(
  '/instructors/:id',
  protect,
  [
    body('firstName')
      .optional()
      .trim()
      .isLength({ min: 2 })
      .withMessage('First name must be at least 2 characters'),
    body('lastName')
      .optional()
      .trim()
      .isLength({ min: 2 })
      .withMessage('Last name must be at least 2 characters'),
    body('email')
      .optional()
      .isEmail()
      .normalizeEmail()
      .withMessage('Please provide a valid email'),
    body('department')
      .optional()
      .trim()
      .isLength({ min: 2, max: 100 })
      .withMessage('Department must be between 2 and 100 characters'),
    body('designation')
      .optional()
      .trim()
      .isLength({ min: 2, max: 100 })
      .withMessage('Designation must be between 2 and 100 characters'),
  ],
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update instructors',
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

      const instructorId = req.params.id;
      const {
        firstName,
        lastName,
        email,
        phoneCountryCode,
        phoneNumber,
        address,
        department,
        designation,
        status,
        enrollmentStatus,
        bio,
        notes,
        employeeId,
      } = req.body;

      // Find the instructor
      const instructor = await User.findById(instructorId);
      if (!instructor) {
        return res.status(404).json({
          success: false,
          message: 'Instructor not found',
        });
      }

      // Check if user is an instructor
      if (instructor.role !== 'instructor') {
        return res.status(400).json({
          success: false,
          message: 'User is not an instructor',
        });
      }

      // Store old values for audit log
      const oldValues = {
        firstName: instructor.firstName,
        lastName: instructor.lastName,
        email: instructor.email,
        department: instructor.department,
        designation: instructor.designation,
        phoneCountryCode: instructor.phoneCountryCode,
        phoneNumber: instructor.phoneNumber,
        address: instructor.address,
        employeeId: instructor.employeeId,
        status: instructor.isActive ? 'Active' : 'Inactive',
        biography: instructor.biography,
        notes: instructor.notes,
      };

      // Track changes
      const changes = {};

      // Update fields if provided
      if (firstName && firstName !== oldValues.firstName) {
        changes.firstName = { old: oldValues.firstName, new: firstName };
        instructor.firstName = firstName;
      }
      if (lastName && lastName !== oldValues.lastName) {
        changes.lastName = { old: oldValues.lastName, new: lastName };
        instructor.lastName = lastName;
      }
      if (email && email !== oldValues.email) {
        changes.email = { old: oldValues.email, new: email };
        instructor.email = email;
      }
      if (department && department !== oldValues.department) {
        changes.department = { old: oldValues.department, new: department };
        instructor.department = department;
      }
      if (designation && designation !== oldValues.designation) {
        changes.designation = { old: oldValues.designation, new: designation };
        instructor.designation = designation;
      }
      if (bio !== undefined && bio !== oldValues.biography) {
        changes.biography = { old: oldValues.biography, new: bio || null };
        instructor.biography = bio || null;
      }
      if (notes !== undefined && notes !== oldValues.notes) {
        changes.notes = { old: oldValues.notes, new: notes || null };
        instructor.notes = notes || null;
      }
      if (employeeId !== undefined && employeeId.trim() !== '' && employeeId.trim() !== oldValues.employeeId) {
        changes.employeeId = { old: oldValues.employeeId, new: employeeId.trim() };
        instructor.employeeId = employeeId.trim();
      }

      // Handle phone fields - only update if provided
      if (phoneCountryCode !== undefined) {
        const newPhoneCountryCode = phoneCountryCode && phoneCountryCode.trim() !== '' ? phoneCountryCode.trim() : null;
        if (newPhoneCountryCode !== oldValues.phoneCountryCode) {
          changes.phoneCountryCode = { old: oldValues.phoneCountryCode, new: newPhoneCountryCode };
          instructor.phoneCountryCode = newPhoneCountryCode;
        }
      }
      if (phoneNumber !== undefined) {
        const newPhoneNumber = phoneNumber && phoneNumber.trim() !== '' ? phoneNumber.trim() : null;
        if (newPhoneNumber !== oldValues.phoneNumber) {
          changes.phoneNumber = { old: oldValues.phoneNumber, new: newPhoneNumber };
          instructor.phoneNumber = newPhoneNumber;
        }
      }

      // Handle address - only update if provided
      if (address !== undefined) {
        const newAddress = address && address.trim() !== '' ? address.trim() : null;
        if (newAddress !== oldValues.address) {
          changes.address = { old: oldValues.address, new: newAddress };
          instructor.address = newAddress;
        }
      }

      // Handle status
      if (status !== undefined) {
        const newStatus = status === 'Active';
        if (newStatus !== instructor.isActive) {
          changes.status = { old: oldValues.status, new: status };
          instructor.isActive = newStatus;
        }
      }

      await instructor.save();

      // Create audit log entry if there were changes
      if (Object.keys(changes).length > 0) {
        try {
          const changedFields = Object.keys(changes).join(', ');
          const detailsParts = Object.entries(changes).map(([field, change]) => {
            return `${field}: "${change.old || 'empty'}" → "${change.new || 'empty'}"`;
          });
          
          await InstructorAuditLog.create({
            action: 'Instructor Updated',
            targetInstructor: instructor._id,
            performedBy: req.user.id,
            performedByRole: req.user.role,
            adminId: req.user.id,
            details: `${instructor.firstName} ${instructor.lastName} (${instructor.employeeId || instructor.email}) updated by ${req.user.firstName} ${req.user.lastName}. Changed fields: ${changedFields}`,
            changes: changes,
          });
        } catch (auditError) {
          console.error('Error creating audit log:', auditError);
          // Don't fail the request if audit log fails
        }
      }

      res.status(200).json({
        success: true,
        message: 'Instructor updated successfully',
        data: {
          instructor: {
            id: instructor._id,
            firstName: instructor.firstName,
            lastName: instructor.lastName,
            email: instructor.email,
            phoneCountryCode: instructor.phoneCountryCode,
            phoneNumber: instructor.phoneNumber,
            address: instructor.address,
            department: instructor.department,
            designation: instructor.designation,
            employeeId: instructor.employeeId,
            status: instructor.isActive ? 'Active' : 'Inactive',
            biography: instructor.biography,
            notes: instructor.notes,
          },
        },
      });
    } catch (error) {
      console.error('Update instructor error:', error);
      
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
        message: 'Server error during instructor update',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/auth/instructors/:id
// @desc    Delete an instructor (Admin only)
// @access  Private (Admin only)
router.delete(
  '/instructors/:id',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to delete instructors',
        });
      }

      const instructorId = req.params.id;

      console.log('Deleting instructor:', { instructorId, userId: req.user.id });

      // Find the instructor
      const instructor = await User.findById(instructorId);
      if (!instructor) {
        console.log('Instructor not found with ID:', instructorId);
        return res.status(404).json({
          success: false,
          message: 'Instructor not found',
        });
      }

      // Check if user is an instructor
      if (instructor.role !== 'instructor') {
        return res.status(400).json({
          success: false,
          message: 'User is not an instructor',
        });
      }

      // Create audit log entry before deletion
      try {
        await InstructorAuditLog.create({
          action: 'Instructor Deleted',
          targetInstructor: instructor._id,
          performedBy: req.user.id,
          performedByRole: req.user.role,
          adminId: req.user.id,
          details: `${instructor.firstName} ${instructor.lastName} (${instructor.employeeId || instructor.email}) deleted by ${req.user.firstName} ${req.user.lastName}`,
        });
      } catch (auditError) {
        console.error('Error creating audit log:', auditError);
        // Don't fail the request if audit log fails
      }

      // Delete the instructor
      await User.findByIdAndDelete(instructorId);

      res.status(200).json({
        success: true,
        message: 'Instructor deleted successfully',
      });
    } catch (error) {
      console.error('Delete instructor error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during instructor deletion',
        error: error.message,
      });
    }
  }
);

// Helper function to generate random password
const generateRandomPassword = (length = 12) => {
  const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
  let password = '';
  for (let i = 0; i < length; i++) {
    password += charset.charAt(Math.floor(Math.random() * charset.length));
  }
  return password;
};

// @route   POST /api/auth/forgot-password
// @desc    Send password reset link to user's email
// @access  Public
router.post(
  '/forgot-password',
  [body('email').isEmail().withMessage('Please provide a valid email')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { email } = req.body;
      const user = await User.findOne({ email });

      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'No account found with this email address.',
        });
      }

      const jwt = require('jsonwebtoken');
      const resetToken = jwt.sign(
        { id: user._id, email: user.email, mode: 'password-reset' },
        process.env.JWT_SECRET,
        { expiresIn: '1h' }
      );

      const resetLink = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/reset-password?token=${resetToken}`;

      await sendPasswordResetEmail({
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        resetUrl: resetLink,
      });

      res.status(200).json({
        success: true,
        message: 'A reset link has been sent.',
      });
    } catch (error) {
      console.error('Forgot password error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error while sending reset link',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/auth/reset-password
// @desc    Reset password using token from email
// @access  Public
router.post(
  '/reset-password',
  [
    body('token').notEmpty().withMessage('Token is required'),
    body('password')
      .isLength({ min: 6 })
      .withMessage('Password must be at least 6 characters long'),
    body('confirmPassword').custom((value, { req }) => {
      if (value !== req.body.password) {
        throw new Error('Password confirmation does not match password');
      }
      return true;
    }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { token, password } = req.body;
      const jwt = require('jsonwebtoken');
      let decoded;

      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
      } catch (err) {
        return res.status(400).json({
          success: false,
          message: 'Invalid or expired reset token',
        });
      }

      const user = await User.findById(decoded.id).select('+password');
      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      user.password = password;
      await user.save();

      // Log activity for instructors
      if (user.role === 'instructor') {
        await logInstructorActivity(
          user._id,
          'Password Reset',
          `Password reset successfully`
        );
      }

      res.status(200).json({
        success: true,
        message: 'Password updated successfully',
      });
    } catch (error) {
      console.error('Reset password error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error while resetting password',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/auth/admin-reset-password/:userId
// @desc    Admin resets user password and sends temporary password via email
// @access  Private (Admin only)
router.post(
  '/admin-reset-password/:userId',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to reset passwords',
        });
      }

      const { userId } = req.params;

      // Find the user
      const user = await User.findById(userId);
      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      // Generate temporary password
      const temporaryPassword = generateRandomPassword(12);

      // Update user's password
      user.password = temporaryPassword;
      await user.save();

      // Create audit log entry (for learners/students)
      if (user.role === 'learner') {
        try {
          await LearnerAuditLog.create({
            action: 'Password Reset',
            targetStudent: user._id,
            performedBy: req.user.id,
            performedByRole: req.user.role,
            adminId: req.user.id,
            details: `Password reset for ${user.firstName} ${user.lastName} (${user.studentId || user.email}). Temporary password sent via email`,
          });
        } catch (auditError) {
          console.error('Error creating audit log:', auditError);
          // Don't fail the request if audit log fails
        }
      }

      // Create audit log entry (for instructors)
      if (user.role === 'instructor') {
        try {
          await InstructorAuditLog.create({
            action: 'Password Reset',
            targetInstructor: user._id,
            performedBy: req.user.id,
            performedByRole: req.user.role,
            adminId: req.user.id,
            details: `Password reset for ${user.firstName} ${user.lastName} (${user.employeeId || user.email}). Temporary password sent via email`,
          });
        } catch (auditError) {
          console.error('Error creating audit log:', auditError);
          // Don't fail the request if audit log fails
        }
      }

      // Send email with temporary password
      const loginUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/signin`;

      try {
        await sendTemporaryPasswordEmail({
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          temporaryPassword: temporaryPassword,
          loginUrl: loginUrl,
        });

        res.status(200).json({
          success: true,
          message: `Password reset successful. Temporary password has been sent to ${user.email}`,
        });
      } catch (emailError) {
        console.error('Error sending temporary password email:', emailError);

        // Password was reset but email failed
        res.status(200).json({
          success: true,
          message: 'Password reset successful, but failed to send email. Please contact the user directly.',
          warning: 'Email delivery failed',
          temporaryPassword: temporaryPassword, // Send password in response if email fails
        });
      }
    } catch (error) {
      console.error('Admin password reset error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error while resetting password',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/auth/students
// @desc    Create a new student (Admin only)
// @access  Private (Admin only)
router.post(
  '/students',
  protect,
  requireInstructorPermission('canManageStudents', 'You do not have permission to manage students'),
  [
    body('firstName')
      .trim()
      .notEmpty()
      .withMessage('First name is required')
      .isLength({ min: 2 })
      .withMessage('First name must be at least 2 characters'),
    body('lastName')
      .trim()
      .notEmpty()
      .withMessage('Last name is required')
      .isLength({ min: 2 })
      .withMessage('Last name must be at least 2 characters'),
    body('email')
      .isEmail()
      .normalizeEmail()
      .withMessage('Please provide a valid email'),
    body('department')
      .optional({ checkFalsy: true }) // Optional - will be auto-set for instructors, required for admin/superadmin (checked in route handler)
      .trim()
      .notEmpty()
      .withMessage('Department cannot be empty if provided'),
    body('studentId')
      .optional({ checkFalsy: true })
      .trim()
      .custom((value) => {
        if (value && value.trim() !== '') {
          if (!/^STD\d{3}$/.test(value.trim())) {
            throw new Error('Student ID must be in format STD001, STD002, etc.');
          }
        }
        return true;
      }),
  ],
  async (req, res) => {
    try {
      // Check if user is admin, superadmin, or instructor
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to create students',
        });
      }

      // Check for validation errors
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        console.error('Validation errors for student creation:', errors.array());
        console.error('Request body:', req.body);
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { 
        firstName, 
        lastName, 
        email, 
        phoneCountryCode, 
        phoneNumber, 
        address, 
        department, 
        studentId: providedStudentId,
        status,
        enrollmentStatus,
        notes,
        passwordOption, // 'auto' or 'invitation'
        sendWelcomeEmail: shouldSendWelcomeEmail,
        initialCourses, // Array of Course IDs for initial enrollment
        groups, // Array of Group IDs for initial group assignment
      } = req.body;
      
      console.log('Creating student with data:', { firstName, lastName, email, department, providedStudentId, initialCourses, userRole: req.user.role });

      // If user is instructor, auto-set department from instructor's profile
      let studentDepartment = department;
      if (req.user.role === 'instructor') {
        // Get instructor's department from their profile
        const instructor = await User.findById(req.user.id).select('department');
        console.log('Instructor profile:', { instructorId: req.user.id, department: instructor?.department });
        if (!instructor || !instructor.department) {
          console.error('Instructor department not found for instructor:', req.user.id);
          return res.status(400).json({
            success: false,
            message: 'Instructor department not found. Please update your profile.',
          });
        }
        studentDepartment = instructor.department;
      } else if (!department) {
        // For admin/superadmin, department is required
        return res.status(400).json({
          success: false,
          message: 'Department is required',
        });
      }

      // Check if user already exists
      const existingUser = await User.findOne({ email });
      if (existingUser) {
        return res.status(400).json({
          success: false,
          message: 'User already exists with this email',
        });
      }

      // Handle student ID: use provided one or generate new one
      let studentId;
      if (providedStudentId && providedStudentId.trim() !== '') {
        // Check if provided student ID already exists
        const existingStudentId = await User.findOne({ studentId: providedStudentId.trim() });
        if (existingStudentId) {
          return res.status(400).json({
            success: false,
            message: 'Student ID already exists',
          });
        }
        studentId = providedStudentId.trim();
      } else {
        // Generate unique student ID if not provided
        studentId = await generateStudentId();
      }

      // Generate password based on option
      let password;
      let plainPassword;
      let tempPassword; // used only for invitation flow
      
      if (passwordOption === 'invitation') {
        // Generate temp password for invitation and set it as current password (hashed)
        tempPassword = generateRandomPassword();
        password = tempPassword;
        // Do NOT store plainPassword when sending invitation
        plainPassword = undefined;
      } else {
        // Auto-generate password
        password = generateRandomPassword();
        // Only store plainPassword when auto-generating (per requirement)
        plainPassword = password;
      }

      // Create user
      // Process initialCourses - ensure they are valid ObjectIds
      let processedInitialCourses = [];
      if (initialCourses) {
        if (Array.isArray(initialCourses) && initialCourses.length > 0) {
          processedInitialCourses = initialCourses.filter(courseId => {
            const isValid = mongoose.Types.ObjectId.isValid(courseId);
            if (!isValid) {
              console.log('Invalid course ID:', courseId);
            }
            return isValid;
          });
        } else if (typeof initialCourses === 'string') {
          // Handle case where single course ID is sent as string
          if (mongoose.Types.ObjectId.isValid(initialCourses)) {
            processedInitialCourses = [initialCourses];
          }
        }
      }
      
      console.log('Initial courses received:', initialCourses);
      console.log('Processed initial courses:', processedInitialCourses);

      // Build user data object, only including fields that are provided
      // Normalize phone fields: store only if non-empty, otherwise null
      const normalizedPhoneCountryCode =
        phoneCountryCode && phoneCountryCode.trim() !== '' ? phoneCountryCode.trim() : null;
      const normalizedPhoneNumber =
        phoneNumber && phoneNumber.trim() !== '' ? phoneNumber.trim() : null;

      const userData = {
        firstName,
        lastName,
        email,
        password,
        role: 'learner',
        studentId,
        department: studentDepartment, // Use auto-set department for instructor
        isActive: status === 'Active' ? true : (status === 'Inactive' ? false : true),
        createdAt: new Date(),
        initialCourses: processedInitialCourses, // Store initial course IDs (can be empty array)
        createdBy: req.user.id, // Track who created this student
        // designation is only for instructors, not for learners
        designation: undefined,
      };

      // Only set phone fields when provided (avoid empty strings triggering unique index)
      if (normalizedPhoneCountryCode) {
        userData.phoneCountryCode = normalizedPhoneCountryCode;
      }
      if (normalizedPhoneNumber) {
        userData.phoneNumber = normalizedPhoneNumber;
      }

      // Store plainPassword only when auto-generating (not for invitation)
      if (plainPassword) {
        userData.plainPassword = plainPassword;
      }
      
      // Only add phone fields if they are provided and not empty
      if (phoneCountryCode !== undefined && phoneCountryCode !== null && phoneCountryCode.trim() !== '') {
        userData.phoneCountryCode = phoneCountryCode.trim();
      }
      if (phoneNumber !== undefined && phoneNumber !== null && phoneNumber.trim() !== '') {
        userData.phoneNumber = phoneNumber.trim();
      }
      
      // Only add address if provided
      if (address !== undefined && address !== null && address.trim() !== '') {
        userData.address = address.trim();
      }
      
      // Only add notes if provided
      if (notes !== undefined && notes !== null && notes.trim() !== '') {
        userData.notes = notes.trim();
      }
      
      const user = await User.create(userData);
      
      console.log('User created with initialCourses:', user.initialCourses);
      console.log('User document after save:', JSON.stringify(user.toObject(), null, 2));

      // Process initialCourses if provided - create CourseEnrollment documents
      if (processedInitialCourses && Array.isArray(processedInitialCourses) && processedInitialCourses.length > 0) {
        const fullCourses = [];
        const failedCourses = [];
        
        for (const courseId of processedInitialCourses) {
          try {
            // Validate and get course
            const course = await Course.findById(courseId);
            if (!course) {
              continue; // Skip if course doesn't exist
            }
            
            // Check if user already has active enrollment for this course
            const existingEnrollment = await CourseEnrollment.findOne({
              user: user._id,
              course: courseId,
              status: 'active',
            });
            
            if (existingEnrollment) {
              continue; // Skip if already enrolled
            }
            
            // Check if course has reached maximum enrollment capacity
            if (course.maxEnrollment !== null && course.maxEnrollment !== undefined) {
              const currentEnrollmentCount = await CourseEnrollment.countDocuments({
                course: courseId,
                status: 'active',
              });
              
              if (currentEnrollmentCount >= course.maxEnrollment) {
                fullCourses.push(course.name);
                continue; // Skip full courses
              }
            }
            
            // Create course enrollment
            await CourseEnrollment.create({
              user: user._id,
              course: courseId,
              status: 'active',
              enrolledDate: new Date(),
              expiryDate: null, // Lifetime access
              progress: 0,
            });
            
            // Increment course enrollment count
            course.enrollmentCount = (course.enrollmentCount || 0) + 1;
            await course.save();

            // Create overview notification for admin (non-blocking)
            setImmediate(async () => {
              try {
                const { createCourseEnrollmentNotification } = require('../utils/overviewNotificationService');
                await createCourseEnrollmentNotification(user._id, courseId);
              } catch (error) {
                console.error('Error creating course enrollment notification:', error);
              }
            });
          } catch (courseError) {
            console.error(`Error enrolling student in course ${courseId}:`, courseError);
            failedCourses.push(courseId);
            // Continue with other courses even if one fails
          }
        }
        
        // Log warnings if any courses were full or failed
        if (fullCourses.length > 0) {
          console.warn(`Some courses were full and student was not enrolled: ${fullCourses.join(', ')}`);
        }
        if (failedCourses.length > 0) {
          console.warn(`Failed to enroll student in some courses: ${failedCourses.join(', ')}`);
        }
      }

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
            { id: user._id, email, tempPassword, mode: 'invitation' },
            process.env.JWT_SECRET,
            { expiresIn: process.env.JWT_EXPIRE || '7d' }
          );
          const invitationLink = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/auth/accept-invitation?token=${invitationToken}&email=${encodeURIComponent(email)}`;
          
          await sendInvitationEmail({
            email,
            firstName,
            lastName,
            studentId,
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
            studentId,
            loginUrl,
          });
          emailResults.welcomeSent = true;
        }
      } catch (emailError) {
        console.error('Error sending emails:', emailError);
        // Don't fail the user creation if email fails
      }

      // Process groups if provided
      if (groups && Array.isArray(groups) && groups.length > 0) {
        const Group = require('../models/Group');
        const fullGroups = [];
        
        for (const groupId of groups) {
          // Validate group ID
          if (!mongoose.Types.ObjectId.isValid(groupId)) {
            continue; // Skip invalid IDs
          }
          
          try {
            const group = await Group.findById(groupId);
            if (!group) {
              continue; // Skip if group doesn't exist
            }
            
            // Check if user has permission to add students to this group
            let hasPermission = false;
            if (req.user.role === 'superadmin') {
              hasPermission = true;
            } else if (req.user.role === 'admin') {
              // Admin can add to groups created by them or by their instructors
              const instructorsAddedByAdmin = await User.find({
                role: 'instructor',
                createdBy: req.user._id
              }).select('_id');
              const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
              hasPermission = group.createdBy.toString() === req.user._id.toString() || 
                             instructorIds.some(id => id.toString() === group.createdBy.toString());
            } else if (req.user.role === 'instructor') {
              // Instructor can only add to groups where they are the instructor
              hasPermission = group.instructor.toString() === req.user._id.toString();
            }
            
            if (!hasPermission) {
              continue; // Skip if no permission
            }
            
            // Check if group has space
            const currentMemberCount = group.members ? group.members.length : 0;
            if (currentMemberCount >= group.maxMembers) {
              fullGroups.push(group.name);
              continue; // Skip full groups
            }
            
            // Add student to group if not already a member
            if (!group.members.includes(user._id)) {
              group.members.push(user._id);
              await group.save();
            }
          } catch (groupError) {
            console.error(`Error adding student to group ${groupId}:`, groupError);
            // Continue with other groups even if one fails
          }
        }
        
        // If any groups were full, include warning in response (but don't fail)
        if (fullGroups.length > 0) {
          console.warn(`Some groups were full and student was not added: ${fullGroups.join(', ')}`);
        }
      }

      const responseData = {
        user: {
          id: user._id,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          role: user.role,
          studentId: user.studentId,
          phoneCountryCode: user.phoneCountryCode,
          phoneNumber: user.phoneNumber,
          address: user.address,
          department: user.department,
          isActive: user.isActive,
          createdAt: user.createdAt,
          initialCourses: user.initialCourses || [],
        },
        emailResults,
      };

      // Include plainPassword in response only when auto-generated (for display to admin)
      if (plainPassword && passwordOption === 'auto') {
        responseData.plainPassword = plainPassword;
      }

      // Create audit log entry
      try {
        let adminIdForLog;
        if (req.user.role === 'admin' || req.user.role === 'superadmin') {
          adminIdForLog = req.user.id;
        } else if (req.user.role === 'instructor') {
          adminIdForLog = req.user.createdBy;
        }

        if (adminIdForLog) {
          await LearnerAuditLog.create({
            action: 'Student Created',
            targetStudent: user._id,
            performedBy: req.user.id,
            performedByRole: req.user.role,
            adminId: adminIdForLog,
            details: `New student account created: ${user.firstName} ${user.lastName} (${user.studentId})`,
          });
        }
      } catch (auditError) {
        console.error('Error creating audit log:', auditError);
        // Don't fail the request if audit log fails
      }

      res.status(201).json({
        success: true,
        message: 'Student created successfully',
        data: responseData,
      });
    } catch (error) {
      console.error('Create student error:', error);
      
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
        message: 'Server error during student creation',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/auth/students/bulk-import
// @desc    Bulk import students from CSV/Excel file
// @access  Private (Admin only)
router.post(
  '/students/bulk-import',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to bulk import students',
        });
      }

      const { students } = req.body;

      if (!students || !Array.isArray(students) || students.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Students array is required and must not be empty',
        });
      }

      const results = [];
      let successful = 0;
      let failed = 0;

      // Process each student
      for (let i = 0; i < students.length; i++) {
        const studentData = students[i];
        const rowNum = i + 1; // 1-indexed for display

        try {
          // Validate required fields
          if (!studentData.firstName || !studentData.email || !studentData.department) {
            results.push({
              row: rowNum,
              email: studentData.email || 'N/A',
              status: 'failed',
              error: 'Missing required fields (firstName, email, or department)',
            });
            failed++;
            continue;
          }

          // Validate email format
          const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
          if (!emailRegex.test(studentData.email)) {
            results.push({
              row: rowNum,
              email: studentData.email,
              status: 'failed',
              error: 'Invalid email format',
            });
            failed++;
            continue;
          }

          // Check if email already exists
          const existingUserByEmail = await User.findOne({ 
            email: studentData.email.toLowerCase().trim() 
          });
          if (existingUserByEmail) {
            results.push({
              row: rowNum,
              email: studentData.email,
              status: 'failed',
              error: 'Email already exists in database',
            });
            failed++;
            continue;
          }

          // Check if phone number already exists (only if provided)
          if (studentData.phoneNumber && studentData.phoneNumber.trim() !== '') {
            const existingUserByPhone = await User.findOne({ 
              phoneNumber: studentData.phoneNumber.trim() 
            });
            if (existingUserByPhone) {
              results.push({
                row: rowNum,
                email: studentData.email,
                status: 'failed',
                error: 'Phone number already exists in database',
              });
              failed++;
              continue;
            }
          }

          // Generate unique student ID
          const studentId = await generateStudentId();

          // Generate temporary password for invitation
          const tempPassword = generateRandomPassword();
          const password = tempPassword; // Will be hashed by pre-save hook

          // Prepare user data
          const userData = {
            firstName: studentData.firstName.trim(),
            lastName: studentData.lastName ? studentData.lastName.trim() : '',
            email: studentData.email.toLowerCase().trim(),
            password: password,
            role: 'learner',
            studentId: studentId,
            department: studentData.department.trim(),
            isActive: studentData.status === 'Active' ? true : (studentData.status === 'Inactive' ? false : true),
            createdAt: new Date(),
            createdBy: req.user.id,
            designation: undefined, // Not for learners
          };

          // Only set phone fields when provided
          if (studentData.phoneCountryCode && studentData.phoneCountryCode.trim() !== '') {
            userData.phoneCountryCode = studentData.phoneCountryCode.trim();
          }
          if (studentData.phoneNumber && studentData.phoneNumber.trim() !== '') {
            userData.phoneNumber = studentData.phoneNumber.trim();
          }

          // Only add address if provided
          if (studentData.address && studentData.address.trim() !== '') {
            userData.address = studentData.address.trim();
          }

          // Create user
          const user = await User.create(userData);

          // Send invitation email
          let emailSent = false;
          try {
            const jwt = require('jsonwebtoken');
            const invitationToken = jwt.sign(
              { id: user._id, email: user.email, tempPassword: tempPassword, mode: 'invitation' },
              process.env.JWT_SECRET,
              { expiresIn: process.env.JWT_EXPIRE || '7d' }
            );
            const invitationLink = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/auth/accept-invitation?token=${invitationToken}&email=${encodeURIComponent(user.email)}`;
            
            await sendInvitationEmail({
              email: user.email,
              firstName: user.firstName,
              lastName: user.lastName,
              studentId: user.studentId,
              invitationLink,
            });
            emailSent = true;
          } catch (emailError) {
            console.error(`Error sending invitation email for ${user.email}:`, emailError);
            // Don't fail user creation if email fails
          }

          results.push({
            row: rowNum,
            email: user.email,
            status: 'success',
            studentId: user.studentId,
            emailSent: emailSent,
          });
          successful++;

        } catch (error) {
          console.error(`Error creating student at row ${rowNum}:`, error);
          
          let errorMessage = 'Failed to create student';
          if (error.code === 11000) {
            // Duplicate key error
            if (error.keyPattern && error.keyPattern.email) {
              errorMessage = 'Email already exists in database';
            } else if (error.keyPattern && error.keyPattern.phoneNumber) {
              errorMessage = 'Phone number already exists in database';
            } else if (error.keyPattern && error.keyPattern.studentId) {
              errorMessage = 'Student ID conflict (this should not happen)';
            } else {
              errorMessage = 'Duplicate entry detected';
            }
          } else if (error.message) {
            errorMessage = error.message;
          }

          results.push({
            row: rowNum,
            email: studentData.email || 'N/A',
            status: 'failed',
            error: errorMessage,
          });
          failed++;
        }
      }

      res.status(200).json({
        success: true,
        message: `Bulk import completed: ${successful} successful, ${failed} failed`,
        data: {
          total: students.length,
          successful: successful,
          failed: failed,
          results: results,
        },
      });
    } catch (error) {
      console.error('Bulk import error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during bulk import',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/auth/accept-invitation
// @desc    Accept invitation and auto-login user
// @access  Public
router.get('/accept-invitation', async (req, res) => {
  try {
    const { token, email } = req.query;

    if (!token || !email) {
      return res.status(400).json({
        success: false,
        message: 'Token and email are required',
      });
    }

    // Verify token
    const jwt = require('jsonwebtoken');
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired invitation token',
      });
    }

    // Find user
    const user = await User.findById(decoded.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    // Verify email matches
    if (user.email.toLowerCase() !== email.toLowerCase()) {
      return res.status(403).json({
        success: false,
        message: 'Email does not match invitation',
      });
    }

    // Check if user is active
    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Your account has been deactivated. Please contact support.',
      });
    }

    // Generate new JWT token for login
    const loginToken = generateToken(user._id);

    // Update last login
    await user.updateLastLogin();

    // Redirect to frontend with token and tempPassword (from invitation token) so the UI can prefill reset-old-password
    const tempPassword = decoded.tempPassword || '';
    const frontendUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/auth/accept-invitation?token=${loginToken}&success=true&tempPwd=${encodeURIComponent(tempPassword)}`;
    res.redirect(frontendUrl);
  } catch (error) {
    console.error('Accept invitation error:', error);
    const frontendUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/auth/accept-invitation?error=${encodeURIComponent('Failed to process invitation')}`;
    res.redirect(frontendUrl);
  }
});

// @route   GET /api/auth/auto-login
// @desc    Auto-login user with token
// @access  Public
router.get('/auto-login', async (req, res) => {
  try {
    const { token, email } = req.query;

    if (!token || !email) {
      return res.status(400).json({
        success: false,
        message: 'Token and email are required',
      });
    }

    // Verify token
    const jwt = require('jsonwebtoken');
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired token',
      });
    }

    // Find user
    const user = await User.findById(decoded.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    // Verify email matches
    if (user.email.toLowerCase() !== email.toLowerCase()) {
      return res.status(403).json({
        success: false,
        message: 'Email does not match',
      });
    }

    // Check if user is active
    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Your account has been deactivated. Please contact support.',
      });
    }

    // Generate new JWT token for login
    const loginToken = generateToken(user._id);

    // Update last login
    await user.updateLastLogin();

    // Log activity for instructors
    if (user.role === 'instructor') {
      await logInstructorActivity(
        user._id,
        'Login',
        `Auto-logged in successfully`
      );
    }

    // Redirect to frontend with token
    const frontendUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/auth/auto-login?token=${loginToken}&success=true`;
    res.redirect(frontendUrl);
  } catch (error) {
    console.error('Auto-login error:', error);
    const frontendUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/auth/auto-login?error=${encodeURIComponent('Failed to process auto-login')}`;
    res.redirect(frontendUrl);
  }
});

// @route   GET /api/auth/instructors/activity-log
// @desc    Get activity logs for the current instructor
// @access  Private (Instructor only)
router.get('/instructors/activity-log', protect, async (req, res) => {
  try {
    // Check if user is an instructor
    if (req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to view activity logs',
      });
    }

    // Get pagination parameters
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const skip = (page - 1) * limit;

    // Fetch activity logs for this instructor
    const activityLogs = await InstructorActivityLog.find({ instructorId: req.user.id })
      .sort({ timestamp: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    // Get total count for pagination
    const total = await InstructorActivityLog.countDocuments({ instructorId: req.user.id });

    // Format the response
    const formattedLogs = activityLogs.map((log) => ({
      id: log._id.toString(),
      action: log.action,
      details: log.details,
      metadata: log.metadata,
      timestamp: log.timestamp,
      date: new Date(log.timestamp).toISOString().split('T')[0],
      time: new Date(log.timestamp).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }),
      type: getActivityType(log.action),
    }));

    res.status(200).json({
      success: true,
      message: 'Activity logs retrieved successfully',
      data: {
        logs: formattedLogs,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error('Get activity logs error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching activity logs',
      error: error.message,
    });
  }
});

// Helper function to determine activity type for frontend icon mapping
function getActivityType(action) {
  const typeMap = {
    'Login': 'login',
    'Password Reset': 'password',
    'Course Created': 'course',
    'Course Updated': 'course',
    'Course Deleted': 'course',
    'Assignment Graded': 'grading',
    'Quiz Graded': 'grading',
    'Course Item Added': 'resource',
    'Group Created': 'group',
    'Group Updated': 'group',
    'Discussion Created': 'discussion',
  };
  return typeMap[action] || 'default';
}

// @route   GET /api/auth/students
// @desc    Get all students (Admin, Superadmin, Instructor)
// @access  Private (Admin, Superadmin, Instructor)
router.get(
  '/students',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin, superadmin, or instructor
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view students',
        });
      }

      // Build query filter based on user role
      let queryFilter = { role: 'learner' };

      if (req.user.role === 'admin') {
        // For admins: show students created by this admin OR created by instructors added by this admin
        // Find all instructors that were created by this admin
        // Use lean() for faster query without Mongoose document overhead
        const instructorsAddedByAdmin = await User.find({
          role: 'instructor',
          createdBy: req.user.id
        }).select('_id').lean();

        const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);

        // Filter: students created by admin OR students created by admin's instructors
        queryFilter = {
          role: 'learner',
          $or: [
            { createdBy: req.user.id }, // Students created by this admin
            { createdBy: { $in: instructorIds } } // Students created by instructors added by this admin
          ]
        };
      } else if (req.user.role === 'instructor') {
        // For instructors, show:
        // 1) learners created by this instructor
        // 2) learners created by the admin who created this instructor
        // 3) learners created by any instructor created by that same admin
        const orConditions = [{ createdBy: req.user.id }];

        const instructorUser = await User.findById(req.user.id).select('createdBy').lean();
        const adminId = instructorUser?.createdBy;

        if (adminId) {
          // Learners created by the admin who added this instructor
          orConditions.push({ createdBy: adminId });

          // Learners created by instructors added by that same admin
          const instructorsAddedByAdmin = await User.find({
            role: 'instructor',
            createdBy: adminId
          }).select('_id').lean();

          const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
          if (instructorIds.length > 0) {
            orConditions.push({ createdBy: { $in: instructorIds } });
          }
        }

        queryFilter = {
          role: 'learner',
          $or: orConditions
        };
      }
      // For superadmin: no additional filter (show all students)

      // Get students based on filter
      // Optimize: Use lean() for faster queries without Mongoose document overhead
      const students = await User.find(queryFilter)
        .select('_id firstName lastName email phoneCountryCode phoneNumber studentId address department isActive createdAt lastLogin notes initialCourses createdBy profilePicture')
        .populate('createdBy', 'firstName lastName role')
        .lean() // Use lean() for faster queries
        .sort({ createdAt: -1 });

      // Map database fields to frontend-friendly format
      const formattedStudents = students.map((student) => ({
        id: student._id.toString(),
        firstName: student.firstName,
        lastName: student.lastName,
        name: `${student.firstName} ${student.lastName}`,
        email: student.email,
        phoneCountryCode: student.phoneCountryCode,
        phoneNumber: student.phoneNumber,
        phone: student.phoneCountryCode && student.phoneNumber 
          ? `${student.phoneCountryCode} ${student.phoneNumber}` 
          : student.phoneNumber || '',
        address: student.address,
        department: student.department,
        studentId: student.studentId,
        employeeId: student.studentId, // For backward compatibility
        status: student.isActive ? 'Active' : 'Inactive',
        enrollmentStatus: 'Enrolled', // Default, can be enhanced later
        lastLogin: student.lastLogin ? student.lastLogin.toISOString() : 'Never',
        createdDate: student.createdAt.toISOString(),
        groups: [], // Can be populated from enrollment model later
        courses: [], // Can be populated from enrollment model later
        initialCourses: student.initialCourses || [], // Include initial courses
        createdBy: student.createdBy ? (
          // Check if createdBy is populated (has firstName) or just an ObjectId
          student.createdBy.firstName ? {
            id: student.createdBy._id?.toString() || student.createdBy.toString(),
            firstName: student.createdBy.firstName,
            lastName: student.createdBy.lastName,
            role: student.createdBy.role,
          } : {
            // If it's just an ObjectId, return minimal info
            id: student.createdBy.toString(),
            firstName: null,
            lastName: null,
            role: null,
          }
        ) : null,
        isCreatedByInstructor: student.createdBy && typeof student.createdBy === 'object' && student.createdBy.role === 'instructor',
        profileImage: student.profilePicture || null,
        profilePicture: student.profilePicture || null,
        avatar: student.profilePicture || null,
        notes: student.notes || '',
      }));

      res.status(200).json({
        success: true,
        data: {
          students: formattedStudents,
        },
      });
    } catch (error) {
      console.error('Get students error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error while fetching students',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/auth/audit-logs/students
// @desc    Get audit logs for students (Admin only - shows actions by admin and their instructors)
// @access  Private (Admin only)
router.get(
  '/audit-logs/students',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view audit logs',
        });
      }

      const { page = 1, limit = 50 } = req.query;
      const skip = (parseInt(page) - 1) * parseInt(limit);

      // Get audit logs where adminId matches the current admin
      const auditLogs = await LearnerAuditLog.find({ adminId: req.user.id })
        .populate('targetStudent', 'firstName lastName email studentId')
        .populate('performedBy', 'firstName lastName email role')
        .sort({ timestamp: -1 })
        .limit(parseInt(limit))
        .skip(skip);

      const total = await LearnerAuditLog.countDocuments({ adminId: req.user.id });

      // Format response
      const formattedLogs = auditLogs.map((log) => ({
        id: log._id.toString(),
        action: log.action,
        user: log.targetStudent 
          ? `${log.targetStudent.firstName} ${log.targetStudent.lastName}` 
          : 'Unknown',
        performedBy: log.performedBy 
          ? `${log.performedBy.firstName} ${log.performedBy.lastName} (${log.performedBy.role})` 
          : 'Unknown',
        timestamp: log.timestamp,
        details: log.details,
        changes: log.changes,
      }));

      res.status(200).json({
        success: true,
        data: {
          auditLogs: formattedLogs,
          pagination: {
            page: parseInt(page),
            limit: parseInt(limit),
            total,
            pages: Math.ceil(total / parseInt(limit)),
          },
        },
      });
    } catch (error) {
      console.error('Get audit logs error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error while fetching audit logs',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/auth/audit-logs/instructors
// @desc    Get audit logs for instructors (Admin only - shows actions by admin)
// @access  Private (Admin only)
router.get(
  '/audit-logs/instructors',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view audit logs',
        });
      }

      const { page = 1, limit = 50 } = req.query;
      const skip = (parseInt(page) - 1) * parseInt(limit);

      // Get audit logs where adminId matches the current admin
      const auditLogs = await InstructorAuditLog.find({ adminId: req.user.id })
        .populate('targetInstructor', 'firstName lastName email employeeId')
        .populate('performedBy', 'firstName lastName email role')
        .sort({ timestamp: -1 })
        .limit(parseInt(limit))
        .skip(skip);

      const total = await InstructorAuditLog.countDocuments({ adminId: req.user.id });

      // Format response
      const formattedLogs = auditLogs.map((log) => ({
        id: log._id.toString(),
        action: log.action,
        instructor: log.targetInstructor 
          ? `${log.targetInstructor.firstName} ${log.targetInstructor.lastName}` 
          : 'Unknown',
        performedBy: log.performedBy 
          ? `${log.performedBy.firstName} ${log.performedBy.lastName} (${log.performedBy.role})` 
          : 'Unknown',
        timestamp: log.timestamp,
        details: log.details,
        changes: log.changes,
      }));

      res.status(200).json({
        success: true,
        data: {
          auditLogs: formattedLogs,
          pagination: {
            page: parseInt(page),
            limit: parseInt(limit),
            total,
            pages: Math.ceil(total / parseInt(limit)),
          },
        },
      });
    } catch (error) {
      console.error('Get instructor audit logs error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error while fetching audit logs',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/auth/students/:id/status
// @desc    Update student status (Admin, Superadmin, Instructor)
// @access  Private (Admin, Superadmin, Instructor)
router.put(
  '/students/:id/status',
  protect,
  requireInstructorPermission('canManageStudents', 'You do not have permission to manage students'),
  [
    body('status')
      .isIn(['Active', 'Inactive'])
      .withMessage('Status must be either Active or Inactive'),
  ],
  async (req, res) => {
    try {
      // Check if user is admin, superadmin, or instructor
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update student status',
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

      const { status } = req.body;
      const studentId = req.params.id;

      console.log('Updating student status:', { studentId, status, userId: req.user.id });

      // Find the student
      const student = await User.findById(studentId);
      if (!student) {
        console.log('Student not found with ID:', studentId);
        return res.status(404).json({
          success: false,
          message: 'Student not found',
        });
      }

      // Check if user is a learner/student
      if (student.role !== 'learner') {
        return res.status(400).json({
          success: false,
          message: 'User is not a student',
        });
      }

      // Store old status for audit log
      const oldStatus = student.isActive ? 'Active' : 'Inactive';

      // Update status
      student.isActive = status === 'Active';
      await student.save();

      // Create audit log entry
      try {
        let adminIdForLog;
        if (req.user.role === 'admin' || req.user.role === 'superadmin') {
          adminIdForLog = req.user.id;
        } else if (req.user.role === 'instructor') {
          adminIdForLog = req.user.createdBy;
        }

        if (adminIdForLog && oldStatus !== status) {
          await LearnerAuditLog.create({
            action: 'Status Changed',
            targetStudent: student._id,
            performedBy: req.user.id,
            performedByRole: req.user.role,
            adminId: adminIdForLog,
            details: `Status changed from ${oldStatus} to ${status}`,
          });
        }
      } catch (auditError) {
        console.error('Error creating audit log:', auditError);
        // Don't fail the request if audit log fails
      }

      res.status(200).json({
        success: true,
        message: `Student ${status.toLowerCase()} successfully`,
        data: {
          student: {
            id: student._id,
            firstName: student.firstName,
            lastName: student.lastName,
            email: student.email,
            status: student.isActive ? 'Active' : 'Inactive',
            isActive: student.isActive,
          },
        },
      });
    } catch (error) {
      console.error('Update student status error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during status update',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/auth/students/:id
// @desc    Delete a student (Admin only)
// @access  Private (Admin only)
router.delete(
  '/students/:id',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to delete students',
        });
      }

      const studentId = req.params.id;

      console.log('Deleting student:', { studentId, userId: req.user.id });

      // Find the student
      const student = await User.findById(studentId);
      if (!student) {
        console.log('Student not found with ID:', studentId);
        return res.status(404).json({
          success: false,
          message: 'Student not found',
        });
      }

      // Check if user is a learner/student
      if (student.role !== 'learner') {
        return res.status(400).json({
          success: false,
          message: 'User is not a student',
        });
      }

      // Create audit log entry before deletion
      try {
        await LearnerAuditLog.create({
          action: 'Student Deleted',
          targetStudent: student._id,
          performedBy: req.user.id,
          performedByRole: req.user.role,
          adminId: req.user.id,
          details: `Student ${student.firstName} ${student.lastName} (${student.studentId || student.email}) deleted`,
        });
      } catch (auditError) {
        console.error('Error creating audit log:', auditError);
        // Don't fail the request if audit log fails
      }

      // Delete the student
      await User.findByIdAndDelete(studentId);

      res.status(200).json({
        success: true,
        message: 'Student deleted successfully',
      });
    } catch (error) {
      console.error('Delete student error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during student deletion',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/auth/students/:id
// @desc    Update a student (Admin, Superadmin, Instructor)
// @access  Private (Admin, Superadmin, Instructor)
router.put(
  '/students/:id',
  protect,
  requireInstructorPermission('canManageStudents', 'You do not have permission to manage students'),
  [
    body('firstName')
      .optional()
      .trim()
      .isLength({ min: 2 })
      .withMessage('First name must be at least 2 characters'),
    body('lastName')
      .optional()
      .trim()
      .isLength({ min: 2 })
      .withMessage('Last name must be at least 2 characters'),
    body('email')
      .optional()
      .isEmail()
      .normalizeEmail()
      .withMessage('Please provide a valid email'),
    body('department')
      .optional()
      .trim()
      .notEmpty()
      .withMessage('Department cannot be empty if provided'),
  ],
  async (req, res) => {
    try {
      // Check if user is admin, superadmin, or instructor
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update students',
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

      const studentId = req.params.id;
      const {
        firstName,
        lastName,
        email,
        phoneCountryCode,
        phoneNumber,
        address,
        department,
        status,
        notes,
        initialCourses,
        groups,
      } = req.body;

      // Find the student and populate createdBy
      const student = await User.findById(studentId).populate('createdBy', 'role');
      if (!student) {
        return res.status(404).json({
          success: false,
          message: 'Student not found',
        });
      }

      // Check if user is a learner/student
      if (student.role !== 'learner') {
        return res.status(400).json({
          success: false,
          message: 'User is not a student',
        });
      }

      // Store old values for audit log
      const oldValues = {
        firstName: student.firstName,
        lastName: student.lastName,
        email: student.email,
        phoneCountryCode: student.phoneCountryCode,
        phoneNumber: student.phoneNumber,
        department: student.department,
      };

      // Check if student was created by an instructor and admin is trying to edit
      let createdByUser = null;
      if (student.createdBy) {
        // If createdBy is already populated (object), use it directly
        if (typeof student.createdBy === 'object' && student.createdBy.role) {
          createdByUser = student.createdBy;
        } else {
          // If it's just an ID, fetch the user
          const createdById = student.createdBy._id || student.createdBy;
          createdByUser = await User.findById(createdById).select('role');
        }
      }
      
      const isCreatedByInstructor = createdByUser && createdByUser.role === 'instructor';
      const isAdminEditing = req.user.role === 'admin' || req.user.role === 'superadmin';

      // Update fields if provided
      if (firstName) student.firstName = firstName;
      if (lastName) student.lastName = lastName;
      if (email) student.email = email;
      
      // Handle phone fields - only update if provided and not empty
      if (phoneCountryCode !== undefined) {
        if (phoneCountryCode && phoneCountryCode.trim() !== '') {
          student.phoneCountryCode = phoneCountryCode.trim();
        } else {
          // If explicitly set to empty/null, remove the field (set to null)
          student.phoneCountryCode = null;
        }
      }
      if (phoneNumber !== undefined) {
        if (phoneNumber && phoneNumber.trim() !== '') {
          student.phoneNumber = phoneNumber.trim();
        } else {
          // If explicitly set to empty/null, remove the field (set to null)
          student.phoneNumber = null;
        }
      }
      
      // Handle address - only update if provided
      if (address !== undefined) {
        if (address && address.trim() !== '') {
          student.address = address.trim();
        } else {
          student.address = null;
        }
      }
      
      // Update department if provided
      if (department) {
        student.department = department;
      }
      
      if (status !== undefined) student.isActive = status === 'Active';
      
      // Handle notes - only update if provided
      if (notes !== undefined) {
        if (notes && notes.trim() !== '') {
          student.notes = notes.trim();
        } else {
          student.notes = null;
        }
      }
      
      // Set createdBy if not already set, or if instructor is editing (instructor should be the creator)
      if (!student.createdBy || req.user.role === 'instructor') {
        student.createdBy = req.user.id;
      }
      
      // Handle initialCourses - create CourseEnrollment documents for new courses only
      if (initialCourses !== undefined) {
        console.log('Edit - Initial courses received:', initialCourses);
        
        // Get student's current active enrollments
        const currentEnrollments = await CourseEnrollment.find({
          user: studentId,
          status: 'active',
        }).select('course');
        const currentEnrolledCourseIds = currentEnrollments.map(enrollment => enrollment.course.toString());
        
        // Filter submitted courses to only valid ObjectIds
        const submittedCourseIds = Array.isArray(initialCourses) && initialCourses.length > 0
          ? initialCourses.filter(courseId => {
              const isValid = mongoose.Types.ObjectId.isValid(courseId);
              if (!isValid) {
                console.log('Edit - Invalid course ID:', courseId);
              }
              return isValid;
            })
          : [];
        
        // Find new courses (in submitted list but not in current enrollments)
        const newCourseIds = submittedCourseIds.filter(courseId => 
          !currentEnrolledCourseIds.includes(courseId.toString())
        );
        
        // Create CourseEnrollment documents for new courses only
        if (newCourseIds.length > 0) {
          const fullCourses = [];
          const failedCourses = [];
          
          for (const courseId of newCourseIds) {
            try {
              // Validate and get course
              const course = await Course.findById(courseId);
              if (!course) {
                continue; // Skip if course doesn't exist
              }
              
              // Check if user already has active enrollment for this course (safety check)
              const existingEnrollment = await CourseEnrollment.findOne({
                user: studentId,
                course: courseId,
                status: 'active',
              });
              
              if (existingEnrollment) {
                continue; // Skip if already enrolled
              }
              
              // Check if course has reached maximum enrollment capacity
              if (course.maxEnrollment !== null && course.maxEnrollment !== undefined) {
                const currentEnrollmentCount = await CourseEnrollment.countDocuments({
                  course: courseId,
                  status: 'active',
                });
                
                if (currentEnrollmentCount >= course.maxEnrollment) {
                  fullCourses.push(course.name);
                  continue; // Skip full courses
                }
              }
              
              // Create course enrollment
              await CourseEnrollment.create({
                user: studentId,
                course: courseId,
                status: 'active',
                enrolledDate: new Date(),
                expiryDate: null, // Lifetime access
                progress: 0,
              });
              
              // Increment course enrollment count
              course.enrollmentCount = (course.enrollmentCount || 0) + 1;
              await course.save();

              // Create overview notification for admin (non-blocking)
              setImmediate(async () => {
                try {
                  const { createCourseEnrollmentNotification } = require('../utils/overviewNotificationService');
                  await createCourseEnrollmentNotification(studentId, courseId);
                } catch (error) {
                  console.error('Error creating course enrollment notification:', error);
                }
              });
            } catch (courseError) {
              console.error(`Error enrolling student in course ${courseId}:`, courseError);
              failedCourses.push(courseId);
              // Continue with other courses even if one fails
            }
          }
          
          // Log warnings if any courses were full or failed
          if (fullCourses.length > 0) {
            console.warn(`Some courses were full and student was not enrolled: ${fullCourses.join(', ')}`);
          }
          if (failedCourses.length > 0) {
            console.warn(`Failed to enroll student in some courses: ${failedCourses.join(', ')}`);
          }
        }
        
        // Note: Do NOT update student.initialCourses array - enrollments are preserved
        console.log('Edit - Created enrollments for new courses, preserved existing enrollments');
      }

      // Handle groups - add to new groups only, don't remove from existing groups
      if (groups !== undefined && Array.isArray(groups) && groups.length > 0) {
        const Group = require('../models/Group');
        
        // Get student's current groups (where they are already a member)
        const currentGroups = await Group.find({ members: studentId }).select('_id');
        const currentGroupIds = currentGroups.map(g => g._id.toString());
        
        // Find new groups (groups in submitted list but not in current groups)
        const submittedGroupIds = groups.filter(groupId => {
          return mongoose.Types.ObjectId.isValid(groupId);
        });
        const newGroupIds = submittedGroupIds.filter(groupId => !currentGroupIds.includes(groupId));
        
        // Add student to new groups (checking space and permissions)
        for (const groupId of newGroupIds) {
          try {
            const group = await Group.findById(groupId);
            if (!group) {
              continue; // Skip if group doesn't exist
            }
            
            // Check if user has permission to add students to this group
            let hasPermission = false;
            if (req.user.role === 'superadmin') {
              hasPermission = true;
            } else if (req.user.role === 'admin') {
              // Admin can add to groups created by them or by their instructors
              const instructorsAddedByAdmin = await User.find({
                role: 'instructor',
                createdBy: req.user._id
              }).select('_id');
              const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
              hasPermission = group.createdBy.toString() === req.user._id.toString() || 
                             instructorIds.some(id => id.toString() === group.createdBy.toString());
            } else if (req.user.role === 'instructor') {
              // Instructor can only add to groups where they are the instructor
              hasPermission = group.instructor.toString() === req.user._id.toString();
            }
            
            if (!hasPermission) {
              continue; // Skip if no permission
            }
            
            // Check if group has space
            const currentMemberCount = group.members ? group.members.length : 0;
            if (currentMemberCount >= group.maxMembers) {
              continue; // Skip full groups
            }
            
            // Add student to group if not already a member
            if (!group.members.includes(studentId)) {
              group.members.push(studentId);
              await group.save();
            }
          } catch (groupError) {
            console.error(`Error adding student to group ${groupId}:`, groupError);
            // Continue with other groups even if one fails
          }
        }
      }

      await student.save();

      // Create audit log entry for student update
      try {
        let adminIdForLog;
        if (req.user.role === 'admin' || req.user.role === 'superadmin') {
          adminIdForLog = req.user.id;
        } else if (req.user.role === 'instructor') {
          adminIdForLog = req.user.createdBy;
        }

        if (adminIdForLog) {
          // Track changes
          const changes = [];
          if (firstName && firstName !== oldValues.firstName) {
            changes.push(`Name changed from '${oldValues.firstName} ${oldValues.lastName}' to '${student.firstName} ${student.lastName}'`);
          } else if (lastName && lastName !== oldValues.lastName) {
            changes.push(`Name changed from '${oldValues.firstName} ${oldValues.lastName}' to '${student.firstName} ${student.lastName}'`);
          }
          if (email && email !== oldValues.email) {
            changes.push(`Email changed from '${oldValues.email}' to '${student.email}'`);
          }
          if (phoneCountryCode !== undefined || phoneNumber !== undefined) {
            const oldPhone = oldValues.phoneCountryCode && oldValues.phoneNumber 
              ? `${oldValues.phoneCountryCode} ${oldValues.phoneNumber}` 
              : oldValues.phoneNumber || 'N/A';
            const newPhone = student.phoneCountryCode && student.phoneNumber 
              ? `${student.phoneCountryCode} ${student.phoneNumber}` 
              : student.phoneNumber || 'N/A';
            if (oldPhone !== newPhone) {
              changes.push(`Phone number changed from '${oldPhone}' to '${newPhone}'`);
            }
          }
          if (department && department !== oldValues.department) {
            changes.push(`Department changed from '${oldValues.department}' to '${student.department}'`);
          }

          if (changes.length > 0) {
            await LearnerAuditLog.create({
              action: 'Student Updated',
              targetStudent: student._id,
              performedBy: req.user.id,
              performedByRole: req.user.role,
              adminId: adminIdForLog,
              details: changes.join(', '),
              changes: {
                old: oldValues,
                new: {
                  firstName: student.firstName,
                  lastName: student.lastName,
                  email: student.email,
                  phoneCountryCode: student.phoneCountryCode,
                  phoneNumber: student.phoneNumber,
                  department: student.department,
                },
              },
            });
          }
        }
      } catch (auditError) {
        console.error('Error creating audit log:', auditError);
        // Don't fail the request if audit log fails
      }

      res.status(200).json({
        success: true,
        message: 'Student updated successfully',
        data: {
          student: {
            id: student._id,
            firstName: student.firstName,
            lastName: student.lastName,
            email: student.email,
            phoneCountryCode: student.phoneCountryCode,
            phoneNumber: student.phoneNumber,
            address: student.address,
            department: student.department,
            studentId: student.studentId,
            status: student.isActive ? 'Active' : 'Inactive',
            notes: student.notes,
            initialCourses: student.initialCourses || [],
          },
        },
      });
    } catch (error) {
      console.error('Update student error:', error);
      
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
        message: 'Server error during student update',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/auth/students/:id/groups
// @desc    Get student groups (Admin, Superadmin, Instructor)
// @access  Private (Admin, Superadmin, Instructor)
router.get(
  '/students/:id/groups',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin, superadmin, or instructor
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view student groups',
        });
      }

      const studentId = req.params.id;
      const Group = require('../models/Group');

      // Find the student
      const student = await User.findById(studentId);
      if (!student) {
        return res.status(404).json({
          success: false,
          message: 'Student not found',
        });
      }

      // Check if user is a learner/student
      if (student.role !== 'learner') {
        return res.status(400).json({
          success: false,
          message: 'User is not a student',
        });
      }

      // Build query to find groups where student is a member
      let query = { members: studentId };
      
      // Apply role-based filtering
      if (req.user.role === 'admin') {
        // Admin: show groups created by this admin OR by instructors added by this admin, AND student is a member
        const instructorsAddedByAdmin = await User.find({
          role: 'instructor',
          createdBy: req.user._id
        }).select('_id');
        
        const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
        
        query = {
          members: studentId,
          $or: [
            { createdBy: req.user._id }, // Groups created by this admin
            { createdBy: { $in: instructorIds } } // Groups created by instructors added by this admin
          ]
        };
      } else if (req.user.role === 'instructor') {
        // Instructor: show only groups where they are the instructor AND student is a member
        query = {
          instructor: req.user._id,
          members: studentId
        };
      }
      // For superadmin, query remains { members: studentId } (show all groups where student is a member)

      // Fetch groups where student is a member
      const groups = await Group.find(query)
        .select('_id')
        .sort({ createdAt: -1 });

      // Format response with only group IDs
      const formattedGroups = groups.map((group) => ({
        id: group._id.toString(),
      }));

      res.status(200).json({
        success: true,
        data: {
          groups: formattedGroups,
        },
      });
    } catch (error) {
      console.error('Get student groups error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error while fetching student groups',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/auth/students/:id/courses
// @desc    Get student courses (Admin, Instructor, Superadmin)
// @access  Private (Admin, Instructor, Superadmin)
router.get(
  '/students/:id/courses',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin, superadmin, or instructor
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin' && req.user.role !== 'instructor') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view student courses',
        });
      }

      const studentId = req.params.id;

      // Find the student
      const student = await User.findById(studentId);
      if (!student) {
        return res.status(404).json({
          success: false,
          message: 'Student not found',
        });
      }

      // Check if user is a learner/student
      if (student.role !== 'learner') {
        return res.status(400).json({
          success: false,
          message: 'User is not a student',
        });
      }

      // If user is instructor, verify they have permission (student created by them or enrolled in their courses)
      if (req.user.role === 'instructor') {
        const hasPermission = student.createdBy && student.createdBy.toString() === req.user.id.toString();
        
        if (!hasPermission) {
          // Check if student is enrolled in any of instructor's courses
          const instructorCourses = await Course.find({
            instructor: req.user.id
          }).select('_id');
          
          const courseIds = instructorCourses.map(course => course._id);
          
          if (courseIds.length > 0) {
            const enrollment = await CourseEnrollment.findOne({
              user: studentId,
              course: { $in: courseIds },
              status: 'active'
            });
            
            if (!enrollment) {
              return res.status(403).json({
                success: false,
                message: 'Not authorized to view this student\'s courses',
              });
            }
          } else {
            return res.status(403).json({
              success: false,
              message: 'Not authorized to view this student\'s courses',
            });
          }
        }
      }

      // Fetch active enrollments from CourseEnrollments collection
      const enrollments = await CourseEnrollment.find({
        user: studentId,
        status: 'active',
      }).select('course');

      // Extract course IDs from enrollments
      const courseIds = enrollments.map(enrollment => enrollment.course.toString());

      res.status(200).json({
        success: true,
        data: {
          courses: courseIds,
        },
      });
    } catch (error) {
      console.error('Get student courses error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error while fetching student courses',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/auth/profile
// @desc    Update user profile
// @access  Private
router.put(
  '/profile',
  protect,
  upload.single('profilePicture'),
  [
    body('firstName')
      .optional()
      .trim()
      .isLength({ min: 2 })
      .withMessage('First name must be at least 2 characters'),
    body('lastName')
      .optional()
      .trim()
      .isLength({ min: 2 })
      .withMessage('Last name must be at least 2 characters'),
    body('phoneCountryCode')
      .optional()
      .trim(),
    body('phoneNumber')
      .optional()
      .trim(),
    body('address')
      .optional()
      .trim(),
    body('biography')
      .optional()
      .trim()
      .isLength({ max: 1000 })
      .withMessage('Biography cannot exceed 1000 characters'),
    body('department')
      .optional()
      .isIn(['Computer Science', 'Mathematics', 'Physics', 'Chemistry', 'Biology', 'Engineering', 'Business', 'Administration'])
      .withMessage('Please select a valid department'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      let { firstName, lastName, phoneCountryCode, phoneNumber, experience, address, biography, profilePicture, qualifications, achievements } = req.body;

      // Store normalized values for error handling (accessible in catch block)
      let normalizedPhoneCountryCode = phoneCountryCode;
      let normalizedPhoneNumber = phoneNumber;

      // Normalize phone country code: convert empty strings to null
      if (phoneCountryCode !== undefined) {
        if (typeof phoneCountryCode === 'string') {
          normalizedPhoneCountryCode = phoneCountryCode.trim();
          if (normalizedPhoneCountryCode === '') {
            normalizedPhoneCountryCode = null;
          }
        } else if (phoneCountryCode === null || phoneCountryCode === '') {
          normalizedPhoneCountryCode = null;
        }
        phoneCountryCode = normalizedPhoneCountryCode;
      }

      // Normalize phone number: convert empty strings to undefined (to unset the field)
      // Using undefined instead of null to avoid sparse index issues with multiple nulls
      if (phoneNumber !== undefined) {
        if (typeof phoneNumber === 'string') {
          normalizedPhoneNumber = phoneNumber.trim();
          if (normalizedPhoneNumber === '') {
            normalizedPhoneNumber = undefined; // Use undefined to unset the field
          }
        } else if (phoneNumber === null || phoneNumber === '') {
          normalizedPhoneNumber = undefined; // Use undefined to unset the field
        }
        phoneNumber = normalizedPhoneNumber;
      }

      // Parse achievements if it's a JSON string (from FormData)
      if (typeof achievements === 'string') {
        try {
          achievements = JSON.parse(achievements);
        } catch (e) {
          achievements = [];
        }
      }
      
      // Parse qualifications if it's a JSON string (from FormData)
      if (typeof qualifications === 'string') {
        try {
          qualifications = JSON.parse(qualifications);
        } catch (e) {
          qualifications = [];
        }
      }

      const user = await User.findById(req.user.id);

      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      // Handle profile picture upload if file is provided
      let profilePictureUrl = profilePicture; // Use existing URL if provided in body
      
      if (req.file) {
        try {
          // Upload to Cloudinary
          const folder = `lms-users/${user._id}/profile`;
          const result = await uploadFileToCloudinary(req.file.buffer, folder, 'image');
          profilePictureUrl = result.secure_url;
        } catch (uploadError) {
          console.error('Profile picture upload error:', uploadError);
          return res.status(500).json({
            success: false,
            message: 'Error uploading profile picture',
            error: uploadError.message,
          });
        }
      } else if (profilePicture === '' || profilePicture === null) {
        // Explicitly handle empty string or null as removal
        profilePictureUrl = null;
      }

      // Check if phone number is being updated and if it's unique
      // Only check uniqueness if phone number is provided and not empty/null
      if (phoneNumber !== undefined && phoneNumber !== null && phoneNumber !== '') {
        const trimmedPhoneNumber = typeof phoneNumber === 'string' ? phoneNumber.trim() : String(phoneNumber);
        if (trimmedPhoneNumber !== '') {
          const existingUser = await User.findOne({
            phoneNumber: trimmedPhoneNumber,
            _id: { $ne: req.user.id }, // Exclude current user
          });

          if (existingUser) {
            return res.status(400).json({
              success: false,
              message: 'Phone number is already in use by another user',
            });
          }
        }
      }

      // Update fields
      if (firstName !== undefined && firstName !== null) {
        user.firstName = firstName.trim();
      }
      if (lastName !== undefined && lastName !== null) {
        user.lastName = lastName.trim();
      }
      if (phoneCountryCode !== undefined) {
        // phoneCountryCode is already normalized above, just set it
        user.phoneCountryCode = phoneCountryCode;
      }
      // Handle phoneNumber: if undefined (empty), we'll unset it before save
      // Otherwise, set the normalized value
      // Note: phoneNumber is already normalized to undefined if empty
      if (phoneNumber !== undefined && phoneNumber !== null) {
        user.phoneNumber = phoneNumber;
      }
      // If phoneNumber is undefined, we'll handle it before save with $unset
      if (experience !== undefined) {
        user.experience = experience && experience.trim() !== '' ? experience.trim() : null;
      }
      if (address !== undefined) {
        user.address = address && address.trim() !== '' ? address.trim() : null;
      }
      if (biography !== undefined) {
        user.biography = biography && biography.trim() !== '' ? biography.trim() : null;
      }
      if (qualifications !== undefined) {
        // Handle qualifications array - filter out empty strings and trim
        if (Array.isArray(qualifications)) {
          user.qualifications = qualifications
            .map(q => q.trim())
            .filter(q => q !== '');
        } else {
          user.qualifications = [];
        }
      }
      if (achievements !== undefined) {
        // Handle achievements array
        if (Array.isArray(achievements)) {
          // Filter out empty achievements and validate structure
          user.achievements = achievements
            .filter(ach => ach && ach.title && ach.title.trim() !== '' && ach.year && ach.year.trim() !== '')
            .map(ach => ({
              title: ach.title.trim(),
              year: ach.year.trim(),
              description: ach.description ? ach.description.trim() : '',
            }));
        } else {
          user.achievements = [];
        }
      }
      
      // Allow learners to update their department
      if (req.body.department !== undefined && req.user.role === 'learner') {
        const { department } = req.body;
        if (department && department.trim() !== '') {
          user.department = department.trim();
        } else {
          user.department = null;
        }
      }
      if (profilePictureUrl !== undefined) {
        // Handle profile picture removal (empty string or null)
        if (profilePictureUrl === '' || profilePictureUrl === null) {
          user.profilePicture = null;
        } else {
          user.profilePicture = profilePictureUrl;
        }
      }

      // If phoneNumber was undefined (empty), unset it BEFORE saving to avoid sparse index conflicts
      if (phoneNumber === undefined) {
        // Unset the phoneNumber field first to avoid duplicate key errors
        await User.updateOne(
          { _id: req.user.id },
          { $unset: { phoneNumber: "" } }
        );
        // Remove phoneNumber from the user object so it doesn't get set during save
        delete user.phoneNumber;
      }

      // Save the user
      await user.save();

      res.status(200).json({
        success: true,
        message: 'Profile updated successfully',
        data: {
          user: {
            id: user._id,
            firstName: user.firstName,
            lastName: user.lastName,
            email: user.email,
            role: user.role,
            phoneCountryCode: user.phoneCountryCode,
            phoneNumber: user.phoneNumber,
            profilePicture: user.profilePicture,
            address: user.address,
            biography: user.biography,
          qualifications: user.qualifications || [],
          experience: user.experience || null,
          achievements: user.achievements || [],
        },
        },
      });
    } catch (error) {
      console.error('Profile update error:', error);
      
      // Handle duplicate key error - check if it's related to phone number
      if (error.code === 11000) {
        // Check if the error is specifically about phone number
        const errorMessage = error.message || '';
        const errorKeyPattern = error.keyPattern || {};
        const errorKeyValue = error.keyValue || {};
        
        // Only return phone number error if:
        // 1. The error message mentions phoneNumber AND
        // 2. The keyPattern includes phoneNumber AND
        // 3. The keyValue is NOT null (null/undefined values should not cause conflicts with sparse index)
        if ((errorMessage.includes('phoneNumber') || errorMessage.includes('phone')) && 
            errorKeyPattern.phoneNumber) {
          // Check if the error is about a null value (which shouldn't happen with sparse index)
          if (errorKeyValue.phoneNumber === null || errorKeyValue.phoneNumber === undefined) {
            // This is a MongoDB sparse index issue - try to handle it gracefully
            // by unsetting the field instead
            console.warn('MongoDB sparse index conflict with null phoneNumber, attempting to unset field');
            try {
              const user = await User.findById(req.user.id);
              if (user) {
                user.phoneNumber = undefined;
                await user.save();
                // Retry the original update without phoneNumber
                return res.status(200).json({
                  success: true,
                  message: 'Profile updated successfully (phone number removed)',
                  data: { user },
                });
              }
            } catch (retryError) {
              console.error('Error retrying update:', retryError);
            }
          }
          
          // If it's a non-null duplicate, return the phone number error
          if (errorKeyValue.phoneNumber !== null && errorKeyValue.phoneNumber !== undefined) {
            return res.status(400).json({
              success: false,
              message: 'Phone number is already in use by another user',
            });
          }
        }
        // For other unique field conflicts, return generic message
        return res.status(400).json({
          success: false,
          message: 'A field with this value already exists',
        });
      }

      res.status(500).json({
        success: false,
        message: 'Server error during profile update',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/auth/change-password
// @desc    Change user password
// @access  Private
router.put(
  '/change-password',
  protect,
  [
    body('oldPassword')
      .notEmpty()
      .withMessage('Old password is required'),
    body('newPassword')
      .isLength({ min: 6 })
      .withMessage('New password must be at least 6 characters long'),
    body('confirmPassword').custom((value, { req }) => {
      if (value !== req.body.newPassword) {
        throw new Error('Password confirmation does not match new password');
      }
      return true;
    }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { oldPassword, newPassword } = req.body;
      const userId = req.user.id;

      // Find user and include password field
      const user = await User.findById(userId).select('+password');
      
      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      // Trim passwords to handle any whitespace issues from URL encoding
      const trimmedOldPassword = oldPassword ? oldPassword.trim() : '';
      const trimmedNewPassword = newPassword ? newPassword.trim() : '';

      // Validate trimmed passwords are not empty
      if (!trimmedOldPassword) {
        return res.status(400).json({
          success: false,
          message: 'Old password is required',
        });
      }

      if (!trimmedNewPassword || trimmedNewPassword.length < 6) {
        return res.status(400).json({
          success: false,
          message: 'New password must be at least 6 characters long',
        });
      }

      // Verify old password
      const isOldPasswordValid = await user.comparePassword(trimmedOldPassword);
      if (!isOldPasswordValid) {
        return res.status(400).json({
          success: false,
          message: 'Old password is incorrect',
        });
      }

      // Check if new password is same as old password
      const isSamePassword = await user.comparePassword(trimmedNewPassword);
      if (isSamePassword) {
        return res.status(400).json({
          success: false,
          message: 'New password must be different from old password',
        });
      }

      // Update password (will be hashed by pre-save hook)
      user.password = trimmedNewPassword;
      await user.save();

      // Log activity for instructors
      if (user.role === 'instructor') {
        await logInstructorActivity(
          user._id,
          'Password Reset',
          `Password changed successfully`
        );
      }

      res.json({
        success: true,
        message: 'Password changed successfully',
      });
    } catch (error) {
      console.error('Error changing password:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to change password',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/auth/impersonate/:userId
// @desc    Start impersonating a student (Admin/Superadmin only)
// @access  Private (Admin, Superadmin)
router.post(
  '/impersonate/:userId',
  protect,
  async (req, res) => {
    try {
      const { userId } = req.params;
      const { reason } = req.body;

      // Check if admin has permission (admin or superadmin)
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Only admins and superadmins can impersonate users',
        });
      }

      // Find the student to impersonate
      const student = await User.findById(userId).select('-password');

      if (!student) {
        return res.status(404).json({
          success: false,
          message: 'Student not found',
        });
      }

      // Check if student is active
      if (!student.isActive) {
        return res.status(400).json({
          success: false,
          message: 'Cannot impersonate deactivated user',
        });
      }

      // Check if student is actually a learner
      if (student.role !== 'learner') {
        return res.status(400).json({
          success: false,
          message: 'Can only impersonate students',
        });
      }

      // Generate impersonation token
      const impersonationToken = generateToken(userId, {
        adminId: req.user._id.toString(),
        impersonatedUserId: userId,
      });

      // Get IP address from request
      const ipAddress = req.ip || req.connection.remoteAddress || req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || 'Unknown';

      // Create impersonation log entry
      const impersonationLog = await ImpersonationLog.create({
        adminId: req.user._id,
        studentId: userId,
        reason: reason || null,
        startTime: new Date(),
        ipAddress: ipAddress,
        status: 'active',
      });

      // Log to console as well
      console.log(`Impersonation started: Admin ${req.user._id} (${req.user.email}) impersonating Student ${userId} (${student.email}) - Reason: ${reason || 'No reason provided'} - Log ID: ${impersonationLog._id}`);

      res.json({
        success: true,
        data: {
          token: impersonationToken,
          student: {
            id: student._id.toString(),
            name: `${student.firstName} ${student.lastName}`,
            email: student.email,
            role: student.role,
            firstName: student.firstName,
            lastName: student.lastName,
          },
          logId: impersonationLog._id.toString(),
        },
      });
    } catch (error) {
      console.error('Impersonation error:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to start impersonation',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/auth/end-impersonation
// @desc    End impersonation and return to admin account
// @access  Private (Admin, Superadmin - must be impersonating)
router.post(
  '/end-impersonation',
  protect,
  async (req, res) => {
    try {
      // Check if currently impersonating
      if (!req.isImpersonating || !req.admin) {
        return res.status(400).json({
          success: false,
          message: 'Not currently impersonating',
        });
      }

      // Find the active impersonation log for this admin and student
      const impersonationLog = await ImpersonationLog.findOne({
        adminId: req.admin._id,
        studentId: req.user._id,
        status: 'active',
      }).sort({ startTime: -1 }); // Get the most recent active session

      // Update the log if found
      if (impersonationLog) {
        await impersonationLog.endImpersonation();
        console.log(`Impersonation ended: Admin ${req.admin._id} (${req.admin.email}) finished impersonating Student ${req.user._id} (${req.user.email}) - Duration: ${impersonationLog.duration}ms - Log ID: ${impersonationLog._id}`);
      } else {
        console.warn(`No active impersonation log found for Admin ${req.admin._id} and Student ${req.user._id}`);
      }

      // Generate new admin token
      const adminToken = generateToken(req.admin._id.toString());

      res.json({
        success: true,
        data: {
          token: adminToken,
        },
      });
    } catch (error) {
      console.error('End impersonation error:', error);
      res.status(500).json({
        success: false,
        message: 'Failed to end impersonation',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/auth/students/bulk-email
// @desc    Send bulk email to selected students
// @access  Private (Admin, Superadmin)
router.post(
  '/students/bulk-email',
  protect,
  async (req, res) => {
    try {
      // Check if user is admin or superadmin
      if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to send bulk emails',
        });
      }

      const { userIds, subject, message } = req.body;

      // Validation
      if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'User IDs array is required and must not be empty',
        });
      }

      if (!subject || !subject.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Email subject is required',
        });
      }

      if (!message || !message.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Email message is required',
        });
      }

      const results = [];
      let sent = 0;
      let failed = 0;

      // Process each user
      for (const userId of userIds) {
        try {
          // Find the user
          const user = await User.findById(userId);
          if (!user) {
            results.push({
              userId: userId,
              email: 'N/A',
              status: 'failed',
              error: 'User not found',
            });
            failed++;
            continue;
          }

          // Check if user is a learner/student
          if (user.role !== 'learner') {
            results.push({
              userId: userId,
              email: user.email,
              status: 'failed',
              error: 'User is not a student',
            });
            failed++;
            continue;
          }

          // Send email
          const recipientName = user.firstName && user.lastName 
            ? `${user.firstName} ${user.lastName}` 
            : user.firstName || user.email;

          await sendCustomEmail({
            email: user.email,
            subject: subject.trim(),
            message: message.trim(),
            recipientName: recipientName,
          });

          results.push({
            userId: userId,
            email: user.email,
            status: 'sent',
          });
          sent++;

        } catch (error) {
          console.error(`Error sending email to user ${userId}:`, error);
          const user = await User.findById(userId).catch(() => null);
          results.push({
            userId: userId,
            email: user ? user.email : 'N/A',
            status: 'failed',
            error: error.message || 'Failed to send email',
          });
          failed++;
        }
      }

      res.status(200).json({
        success: true,
        message: `Bulk email completed: ${sent} sent, ${failed} failed`,
        data: {
          total: userIds.length,
          sent: sent,
          failed: failed,
          results: results,
        },
      });
    } catch (error) {
      console.error('Bulk email error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during bulk email',
        error: error.message,
      });
    }
  }
);

module.exports = router;

