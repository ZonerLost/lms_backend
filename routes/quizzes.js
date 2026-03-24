const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const { protect, authorize } = require('../middleware/auth');
const Quiz = require('../models/Quiz');
const Course = require('../models/Course');
const User = require('../models/User');
const SuperAdminQuiz = require('../models/SuperAdminQuiz');
const CourseSubmission = require('../models/CourseSubmission');
const { uploadFileToCloudinary, getResourceType, deleteFileFromCloudinary } = require('../utils/uploadFileToCloudinary');

const router = express.Router();

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB limit
  },
  fileFilter: (req, file, cb) => {
    // Allow PDFs, Word documents for documentation
    const allowedMimes = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ];
    
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF and Word documents are allowed for documentation'), false);
    }
  },
});

// @route   GET /api/quizzes/courses
// @desc    Get all courses for dropdown (filtered by instructor if instructor)
// @access  Private (Admin, Instructor, Superadmin)
router.get('/courses', protect, authorize('admin', 'instructor', 'superadmin'), async (req, res) => {
  try {
    const query = { status: 'Published' };
    const { instructor } = req.query;
    
    // If user is an instructor, only show courses assigned to them
    if (req.user.role === 'instructor') {
      query.$or = [
        { instructor: req.user.id },
        { coInstructors: req.user.id },
      ];
    } else if (instructor) {
      // Admins/superadmins can filter by instructor if provided
      query.instructor = instructor;
    }

    const courses = await Course.find(query)
      .select('name code _id instructor')
      .populate('instructor', 'firstName lastName email _id')
      .sort({ name: 1 });

    res.status(200).json({
      success: true,
      data: courses,
    });
  } catch (error) {
    console.error('Get courses error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching courses',
      error: error.message,
    });
  }
});

// @route   GET /api/quizzes/instructors
// @desc    Get all instructors for dropdown (filtered by createdBy for admin users)
// @access  Private (Admin, Superadmin)
router.get('/instructors', protect, authorize('admin', 'superadmin'), async (req, res) => {
  try {
    const query = { 
      role: 'instructor',
      isActive: true 
    };

    // For admin users, only show instructors created by this admin
    if (req.user.role === 'admin') {
      query.createdBy = req.user.id;
    }
    // For superadmin, show all instructors (no filter)

    const instructors = await User.find(query)
      .select('firstName lastName email _id')
      .sort({ firstName: 1, lastName: 1 });

    res.status(200).json({
      success: true,
      data: instructors.map(instructor => ({
        _id: instructor._id,
        name: `${instructor.firstName} ${instructor.lastName}`,
        email: instructor.email,
      })),
    });
  } catch (error) {
    console.error('Get instructors error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching instructors',
      error: error.message,
    });
  }
});

// @route   POST /api/quizzes
// @desc    Create a new quiz
// @access  Private (Admin, Instructor, Superadmin)
router.post(
  '/',
  protect,
  authorize('admin', 'instructor', 'superadmin'),
  upload.fields([
    { name: 'documentationFile', maxCount: 1 },
  ]),
  [
    body('title')
      .trim()
      .notEmpty()
      .withMessage('Quiz title is required'),
    body('description')
      .trim()
      .notEmpty()
      .withMessage('Quiz description is required'),
    body('course')
      .notEmpty()
      .withMessage('Course is required')
      .custom(async (value) => {
        const course = await Course.findById(value);
        if (!course) {
          throw new Error('Course not found');
        }
        return true;
      }),
    body('instructor')
      .optional({ checkFalsy: false })
      .custom(async (value, { req }) => {
        // If user is an instructor, skip validation (they'll be auto-assigned)
        if (req.user.role === 'instructor') {
          return true;
        }
        // For admins/superadmins, instructor is required
        if (!value) {
          throw new Error('Instructor is required');
        }
        const instructor = await User.findById(value);
        if (!instructor || instructor.role !== 'instructor') {
          throw new Error('Instructor not found or invalid');
        }
        return true;
      }),
    body('dueDate')
      .notEmpty()
      .withMessage('Due date is required')
      .isISO8601()
      .withMessage('Invalid date format'),
    body('totalPoints')
      .notEmpty()
      .withMessage('Total points is required')
      .isInt({ min: 1 })
      .withMessage('Total points must be a positive integer'),
    body('timeLimit')
      .notEmpty()
      .withMessage('Time limit is required')
      .isInt({ min: 1 })
      .withMessage('Time limit must be at least 1 minute'),
    body('gradingType')
      .notEmpty()
      .withMessage('Grading type is required')
      .isIn(['points', 'percentage', 'letter'])
      .withMessage('Invalid grading type'),
    body('passingGrade')
      .notEmpty()
      .withMessage('Passing grade is required')
      .isFloat({ min: 0, max: 100 })
      .withMessage('Passing grade must be between 0 and 100'),
  ],
  async (req, res) => {
    try {
      // Parse FormData fields that come as strings
      let parsedQuestions = [];
      if (req.body.questions) {
        if (typeof req.body.questions === 'string') {
          try {
            parsedQuestions = JSON.parse(req.body.questions);
          } catch (parseError) {
            return res.status(400).json({
              success: false,
              message: 'Invalid questions format',
              error: parseError.message,
            });
          }
        } else if (Array.isArray(req.body.questions)) {
          parsedQuestions = req.body.questions;
        }
      }

      const allowLateSubmissions = req.body.allowLateSubmissions === 'true' || req.body.allowLateSubmissions === true;
      const maxAttempts = req.body.maxAttempts ? parseInt(req.body.maxAttempts) : 1;
      const timeLimit = req.body.timeLimit ? parseInt(req.body.timeLimit) : 60;
      const autoGrade = req.body.autoGrade === 'true' || req.body.autoGrade === true;

      // Manual validation for questions
      if (!parsedQuestions || parsedQuestions.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: [
            {
              type: 'field',
              value: req.body.questions,
              msg: 'Quiz must have at least one question',
              path: 'questions',
              location: 'body',
            },
          ],
        });
      }

      const validTypes = ['multiple-choice', 'true-false'];
      for (const q of parsedQuestions) {
        if (!q.type || !validTypes.includes(q.type)) {
          return res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: [
              {
                type: 'field',
                value: q.type,
                msg: `Invalid question type: ${q.type}. Must be one of: ${validTypes.join(', ')}`,
                path: 'questions',
                location: 'body',
              },
            ],
          });
        }
        if (!q.question || q.question.trim().length === 0) {
          return res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: [
              {
                type: 'field',
                value: q.question,
                msg: 'Question text is required for all questions',
                path: 'questions',
                location: 'body',
              },
            ],
          });
        }
        if (!q.options || !Array.isArray(q.options) || q.options.length < 2) {
          return res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: [
              {
                type: 'field',
                value: q.options,
                msg: 'Each question must have at least 2 options',
                path: 'questions',
                location: 'body',
              },
            ],
          });
        }
        if (q.type === 'true-false' && q.options.length !== 2) {
          return res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: [
              {
                type: 'field',
                value: q.options,
                msg: 'True-false questions must have exactly 2 options',
                path: 'questions',
                location: 'body',
              },
            ],
          });
        }
        if (q.correctAnswer === undefined || q.correctAnswer === null) {
          return res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: [
              {
                type: 'field',
                value: q.correctAnswer,
                msg: 'Correct answer index is required for all questions',
                path: 'questions',
                location: 'body',
              },
            ],
          });
        }
        if (q.correctAnswer < 0 || q.correctAnswer >= q.options.length) {
          return res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: [
              {
                type: 'field',
                value: q.correctAnswer,
                msg: 'Correct answer index must be within options array bounds',
                path: 'questions',
                location: 'body',
              },
            ],
          });
        }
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
        title,
        description,
        course,
        instructor,
        dueDate,
        totalPoints,
        gradingType,
        passingGrade,
        status,
      } = req.body;

      // Determine instructor ID
      // If user is an instructor, use their own ID
      // If user is admin/superadmin, use the provided instructor ID
      let instructorId = instructor;
      if (req.user.role === 'instructor') {
        instructorId = req.user.id;
      }

      // Verify instructor exists and is valid
      const instructorUser = await User.findById(instructorId);
      if (!instructorUser || instructorUser.role !== 'instructor') {
        return res.status(400).json({
          success: false,
          message: 'Instructor not found or invalid',
        });
      }

      // Prepare quiz data
      const quizData = {
        title: title.trim(),
        description: description.trim(),
        course,
        instructor: instructorId,
        createdBy: req.user._id,
        dueDate: new Date(dueDate),
        totalPoints: parseInt(totalPoints),
        submissionSettings: {
          allowLateSubmissions,
          maxAttempts,
          timeLimit,
        },
        questions: parsedQuestions.map((q, index) => ({
          type: q.type,
          question: q.question.trim(),
          options: q.options.map(opt => opt.trim()),
          correctAnswer: parseInt(q.correctAnswer),
          order: index + 1,
        })),
        documentation: {}, // Initialize documentation object
        gradingSettings: {
          gradingType,
          passingGrade: parseFloat(passingGrade),
          autoGrade: autoGrade,
        },
        status: status || 'Draft',
      };

      // Handle documentation file upload if provided
      if (req.files && req.files.documentationFile && req.files.documentationFile[0]) {
        const docFile = req.files.documentationFile[0];
        console.log('Documentation file received:', docFile.originalname);
        
        const resourceType = getResourceType(docFile.mimetype);
        const folder = `lms-quizzes/${req.user._id}/documentation`;

        const result = await uploadFileToCloudinary(docFile.buffer, folder, resourceType);
        console.log('Cloudinary upload result:', result);

        let fileType = 'pdf';
        if (docFile.mimetype.includes('word')) {
          fileType = 'docx';
        } else if (docFile.mimetype === 'application/pdf') {
          fileType = 'pdf';
        }

        quizData.documentation = {
          fileUrl: result.secure_url,
          fileType: fileType,
          fileName: docFile.originalname,
          publicId: result.public_id,
        };
      } else {
        console.log('No documentation file provided');
      }

      // Create quiz
      const quiz = await Quiz.create(quizData);

      // Populate references
      await quiz.populate([
        { path: 'course', select: 'name code' },
        { path: 'instructor', select: 'firstName lastName email' },
        { path: 'createdBy', select: 'firstName lastName email' },
      ]);

      res.status(201).json({
        success: true,
        message: 'Quiz created successfully',
        data: quiz,
      });
    } catch (error) {
      console.error('Create quiz error:', error);
      
      // Handle multer errors
      if (error.message.includes('File type')) {
        return res.status(400).json({
          success: false,
          message: error.message,
        });
      }

      res.status(500).json({
        success: false,
        message: 'Error creating quiz',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/quizzes
// @desc    Get all quizzes (filtered by instructor if instructor)
// @access  Private (Admin, Instructor, Superadmin, Learner)
router.get('/', protect, authorize('admin', 'instructor', 'superadmin', 'learner'), async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      status,
      course,
      instructor,
      search,
    } = req.query;

    // Build query
    const query = {};

    // If user is an instructor, fetch quizzes from courses where user is
    // primary instructor or co-instructor
    if (req.user.role === 'instructor') {
      // Build course query: courses where user is primary or co-instructor
      const courseQuery = {
        $or: [
          { instructor: req.user.id },
          { coInstructors: req.user.id }
        ]
      };

      // If course filter is provided, add it
      if (course) {
        courseQuery._id = course;
      }

      // Fetch courses
      const courses = await Course.find(courseQuery)
        .populate('instructor', 'firstName lastName email')
        .populate('createdBy', 'firstName lastName email');

      // Extract quizzes from course modules
      const allQuizzes = [];
      courses.forEach(courseDoc => {
        if (courseDoc.modules && Array.isArray(courseDoc.modules)) {
          courseDoc.modules.forEach((module, moduleIndex) => {
            if (module.quizzes && Array.isArray(module.quizzes)) {
              module.quizzes.forEach((quiz, quizIndex) => {
                // Create unique ID for embedded quiz
                const quizId = `${courseDoc._id}_${moduleIndex}_${quizIndex}`;
                
                // Transform quiz to match expected format
                const transformedQuiz = {
                  _id: quizId,
                  title: quiz.title || '',
                  description: quiz.description || '',
                  course: {
                    _id: courseDoc._id,
                    name: courseDoc.name,
                    code: courseDoc.code,
                    maxEnrollment: courseDoc.maxEnrollment || 0
                  },
                  instructor: courseDoc.instructor || null,
                  createdBy: courseDoc.createdBy || null,
                  dueDate: quiz.dueDate || null,
                  totalPoints: quiz.totalPoints || 0,
                  status: 'Published', // Default status for course quizzes
                  questions: quiz.questions || [],
                  submissionSettings: {
                    allowLateSubmissions: quiz.allowLateSubmission || false,
                    maxAttempts: quiz.maxAttempts || 1,
                    fileTypes: ['file']
                  },
                  gradingSettings: {
                    gradingType: quiz.gradingType || 'points',
                    passingGrade: quiz.passingScore || 70,
                    rubric: []
                  },
                  createdAt: quiz.createdAt || courseDoc.createdAt,
                  // Additional context
                  courseId: courseDoc._id.toString(),
                  moduleTitle: module.title || '',
                  moduleOrder: module.order || 0,
                  // Map fileUrl to documentation if exists
                  documentation: quiz.fileUrl ? {
                    fileUrl: quiz.fileUrl,
                    fileType: quiz.fileType || 'pdf',
                    fileName: quiz.title || 'document'
                  } : null,
                  // Quiz-specific fields
                  duration: quiz.duration || quiz.timeLimit || null,
                  timeLimit: quiz.timeLimit || null,
                  maxAttempts: quiz.maxAttempts || 1,
                  passingScore: quiz.passingScore || 70
                };

                // Apply search filter if provided
                if (search) {
                  const searchLower = search.toLowerCase();
                  const matchesTitle = quiz.title && quiz.title.toLowerCase().includes(searchLower);
                  const matchesDescription = quiz.description && quiz.description.toLowerCase().includes(searchLower);
                  if (matchesTitle || matchesDescription) {
                    allQuizzes.push(transformedQuiz);
                  }
                } else {
                  allQuizzes.push(transformedQuiz);
                }
              });
            }
          });
        }
      });

      // Sort by createdAt (newest first)
      allQuizzes.sort((a, b) => {
        const dateA = new Date(a.createdAt || 0);
        const dateB = new Date(b.createdAt || 0);
        return dateB - dateA;
      });

      // Pagination
      const pageNum = parseInt(page) || 1;
      const limitNum = parseInt(limit) || 10;
      const skip = (pageNum - 1) * limitNum;
      const total = allQuizzes.length;
      const paginatedQuizzes = allQuizzes.slice(skip, skip + limitNum);

      // Count submissions from CourseSubmission collection
      const quizzesWithCounts = await Promise.all(
        paginatedQuizzes.map(async (quiz) => {
          // Parse composite ID to get courseId, moduleIndex, quizIndex
          const compositeIdPattern = /^([a-f\d]{24})_(\d+)_(\d+)$/i;
          const match = quiz._id.match(compositeIdPattern);
          
          if (match) {
            const courseId = match[1];
            const moduleIndex = parseInt(match[2], 10);
            const quizIndex = parseInt(match[3], 10);

            try {
              // Find the course
              const course = await Course.findById(courseId);
              if (course && course.modules && course.modules[moduleIndex]) {
                const module = course.modules[moduleIndex];
                const moduleId = module._id;
                
                if (module.quizzes && module.quizzes[quizIndex]) {
                  const quizItem = module.quizzes[quizIndex];
                  const itemId = quizItem._id;

                  // Count submissions from CourseSubmission
                  const submissionCount = await CourseSubmission.countDocuments({
                    courseId: courseId,
                    moduleId: moduleId,
                    itemId: itemId,
                    itemType: 'quiz',
                    isDraft: false
                  });

                  return {
                    ...quiz,
                    submissionCount: submissionCount
                  };
                }
              }
            } catch (error) {
              console.error('Error counting submissions for quiz:', quiz._id, error);
            }
          }
          
          // Default to 0 if parsing fails or item not found
          return {
            ...quiz,
            submissionCount: 0
          };
        })
      );

      return res.status(200).json({
        success: true,
        data: quizzesWithCounts,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total,
          pages: Math.ceil(total / limitNum),
        },
      });
    } else if (req.user.role === 'learner') {
      // For learners, only show published quizzes for courses they are enrolled in
      query.status = 'Published';
      
      // Get learner's enrolled courses
      const CourseEnrollment = require('../models/CourseEnrollment');
      const enrollments = await CourseEnrollment.find({
        user: req.user.id,
        status: 'active'
      }).select('course');
      
      const enrolledCourseIds = enrollments.map(enrollment => enrollment.course);
      
      // Filter quizzes by enrolled courses only
      if (enrolledCourseIds.length > 0) {
        query.course = { $in: enrolledCourseIds };
      } else {
        // If learner has no enrollments, return empty result
        query.course = { $in: [] };
      }
    } else if (req.user.role === 'admin') {
      // For admin users, fetch quizzes from courses created by admin or instructors created by admin
      const User = require('../models/User');
      const adminInstructors = await User.find({
        role: 'instructor',
        isActive: true,
        createdBy: req.user.id
      }).select('_id');

      const instructorIds = adminInstructors.map(inst => inst._id);

      // Build course query: courses created by admin OR courses created by instructors created by admin
      const courseQuery = {
        $or: [
          { createdBy: req.user.id },
          { createdBy: { $in: instructorIds } }
        ]
      };

      // If course filter is provided, add it
      if (course) {
        courseQuery._id = course;
      }

      // If instructor filter is provided, filter courses by instructor
      if (instructor) {
        // Only allow filtering by instructors that belong to this admin
        if (instructorIds.some(id => id.toString() === instructor)) {
          courseQuery.instructor = instructor;
        } else {
          // If trying to filter by an instructor not added by this admin, return empty
          return res.status(200).json({
            success: true,
            data: [],
            pagination: {
              page: parseInt(page) || 1,
              limit: parseInt(limit) || 10,
              total: 0,
              pages: 0,
            },
          });
        }
      }

      // Fetch courses
      const courses = await Course.find(courseQuery)
        .populate('instructor', 'firstName lastName email')
        .populate('createdBy', 'firstName lastName email');

      // Extract quizzes from course modules
      const allQuizzes = [];
      courses.forEach(courseDoc => {
        if (courseDoc.modules && Array.isArray(courseDoc.modules)) {
          courseDoc.modules.forEach((module, moduleIndex) => {
            if (module.quizzes && Array.isArray(module.quizzes)) {
              module.quizzes.forEach((quiz, quizIndex) => {
                // Create unique ID for embedded quiz
                const quizId = `${courseDoc._id}_${moduleIndex}_${quizIndex}`;
                
                // Transform quiz to match expected format
                const transformedQuiz = {
                  _id: quizId,
                  title: quiz.title || '',
                  description: quiz.description || '',
                  course: {
                    _id: courseDoc._id,
                    name: courseDoc.name,
                    code: courseDoc.code,
                    maxEnrollment: courseDoc.maxEnrollment || 0
                  },
                  instructor: courseDoc.instructor || null,
                  createdBy: courseDoc.createdBy || null,
                  dueDate: quiz.dueDate || null,
                  totalPoints: quiz.totalPoints || 0,
                  status: 'Published', // Default status for course quizzes
                  questions: quiz.questions || [],
                  submissionSettings: {
                    allowLateSubmissions: quiz.allowLateSubmission || false,
                    maxAttempts: quiz.maxAttempts || 1,
                    fileTypes: ['file']
                  },
                  gradingSettings: {
                    gradingType: quiz.gradingType || 'points',
                    passingGrade: quiz.passingScore || 70,
                    rubric: []
                  },
                  createdAt: quiz.createdAt || courseDoc.createdAt,
                  // Additional context
                  courseId: courseDoc._id.toString(),
                  moduleTitle: module.title || '',
                  moduleOrder: module.order || 0,
                  // Map fileUrl to documentation if exists
                  documentation: quiz.fileUrl ? {
                    fileUrl: quiz.fileUrl,
                    fileType: quiz.fileType || 'pdf',
                    fileName: quiz.title || 'document'
                  } : null,
                  // Quiz-specific fields
                  duration: quiz.duration || quiz.timeLimit || null,
                  timeLimit: quiz.timeLimit || null,
                  maxAttempts: quiz.maxAttempts || 1,
                  passingScore: quiz.passingScore || 70
                };

                // Apply search filter if provided
                if (search) {
                  const searchLower = search.toLowerCase();
                  const matchesTitle = quiz.title && quiz.title.toLowerCase().includes(searchLower);
                  const matchesDescription = quiz.description && quiz.description.toLowerCase().includes(searchLower);
                  if (matchesTitle || matchesDescription) {
                    allQuizzes.push(transformedQuiz);
                  }
                } else {
                  allQuizzes.push(transformedQuiz);
                }
              });
            }
          });
        }
      });

      // Sort by createdAt (newest first)
      allQuizzes.sort((a, b) => {
        const dateA = new Date(a.createdAt || 0);
        const dateB = new Date(b.createdAt || 0);
        return dateB - dateA;
      });

      // Pagination
      const pageNum = parseInt(page) || 1;
      const limitNum = parseInt(limit) || 10;
      const skip = (pageNum - 1) * limitNum;
      const total = allQuizzes.length;
      const paginatedQuizzes = allQuizzes.slice(skip, skip + limitNum);

      // Count submissions from CourseSubmission collection
      const quizzesWithCounts = await Promise.all(
        paginatedQuizzes.map(async (quiz) => {
          // Parse composite ID to get courseId, moduleIndex, quizIndex
          const compositeIdPattern = /^([a-f\d]{24})_(\d+)_(\d+)$/i;
          const match = quiz._id.match(compositeIdPattern);
          
          if (match) {
            const courseId = match[1];
            const moduleIndex = parseInt(match[2], 10);
            const quizIndex = parseInt(match[3], 10);

            try {
              // Find the course
              const course = await Course.findById(courseId);
              if (course && course.modules && course.modules[moduleIndex]) {
                const module = course.modules[moduleIndex];
                const moduleId = module._id;
                
                if (module.quizzes && module.quizzes[quizIndex]) {
                  const quizItem = module.quizzes[quizIndex];
                  const itemId = quizItem._id;

                  // Count submissions from CourseSubmission
                  const submissionCount = await CourseSubmission.countDocuments({
                    courseId: courseId,
                    moduleId: moduleId,
                    itemId: itemId,
                    itemType: 'quiz',
                    isDraft: false
                  });

                  return {
                    ...quiz,
                    submissionCount: submissionCount
                  };
                }
              }
            } catch (error) {
              console.error('Error counting submissions for quiz:', quiz._id, error);
            }
          }
          
          // Default to 0 if parsing fails or item not found
          return {
            ...quiz,
            submissionCount: 0
          };
        })
      );

      return res.status(200).json({
        success: true,
        data: quizzesWithCounts,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total,
          pages: Math.ceil(total / limitNum),
        },
      });
    } else if (instructor) {
      // Superadmins can filter by instructor
      query.instructor = instructor;
    }

    if (status) {
      query.status = status;
    }

    if (course) {
      query.course = course;
    }

    if (search) {
      query.$or = [
        { title: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
      ];
    }

    // Pagination
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    // Get quizzes
    let quizzes = await Quiz.find(query)
      .populate('course', 'name code maxEnrollment')
      .populate('instructor', 'firstName lastName email')
      .populate('createdBy', 'firstName lastName email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    // For learners, attach submission data
    if (req.user.role === 'learner') {
      const Submission = require('../models/Submission');
      const quizIds = quizzes.map(q => q._id);
      const submissions = await Submission.find({
        quiz: { $in: quizIds },
        learner: req.user.id,
      }).sort({ attemptNumber: -1 });

      // Group submissions by quiz ID (get latest attempt)
      const submissionMap = {};
      submissions.forEach(sub => {
        const quizId = sub.quiz.toString();
        if (!submissionMap[quizId] || sub.attemptNumber > submissionMap[quizId].attemptNumber) {
          submissionMap[quizId] = sub;
        }
      });

      // Attach submission data to quizzes
      quizzes = quizzes.map(quiz => {
        const submission = submissionMap[quiz._id.toString()];
        if (submission) {
          quiz = quiz.toObject();
          quiz.submission = {
            status: submission.status,
            score: submission.score,
            grade: submission.grade,
            feedback: submission.feedback,
            submittedAt: submission.submittedAt,
            attemptNumber: submission.attemptNumber,
          };
        }
        return quiz;
      });
    } else if (req.user.role === 'instructor' || req.user.role === 'admin' || req.user.role === 'superadmin') {
      // For instructors/admins, attach submission count
      const Submission = require('../models/Submission');
      const quizIds = quizzes.map(q => q._id);
      const submissionCounts = await Submission.aggregate([
        {
          $match: {
            quiz: { $in: quizIds },
          },
        },
        {
          $group: {
            _id: '$quiz',
            count: { $sum: 1 },
          },
        },
      ]);

      const countMap = {};
      submissionCounts.forEach(item => {
        countMap[item._id.toString()] = item.count;
      });

      quizzes = quizzes.map(quiz => {
        quiz = quiz.toObject();
        quiz.submissionCount = countMap[quiz._id.toString()] || 0;
        return quiz;
      });
    }

    // Get total count
    const total = await Quiz.countDocuments(query);

    res.status(200).json({
      success: true,
      data: quizzes,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    });
  } catch (error) {
    console.error('Get quizzes error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching quizzes',
      error: error.message,
    });
  }
});

// @route   GET /api/quizzes/:id
// @desc    Get single quiz by ID
// @access  Private (Admin, Instructor, Superadmin, Learner)
router.get('/:id', protect, authorize('admin', 'instructor', 'superadmin', 'learner'), async (req, res) => {
  try {
    const quiz = await Quiz.findById(req.params.id)
      .populate('course', 'name code')
      .populate('instructor', 'firstName lastName email')
      .populate('createdBy', 'firstName lastName email');

    if (!quiz) {
      return res.status(404).json({
        success: false,
        message: 'Quiz not found',
      });
    }

    res.status(200).json({
      success: true,
      data: quiz,
    });
  } catch (error) {
    console.error('Get quiz error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching quiz',
      error: error.message,
    });
  }
});

// @route   PUT /api/quizzes/:id
// @desc    Update quiz (supports status-only or full update with file handling)
// @access  Private (Admin, Instructor, Superadmin)
router.put('/:id', protect, authorize('admin', 'instructor', 'superadmin'), upload.single('documentationFile'), async (req, res) => {
  try {
    const quiz = await Quiz.findById(req.params.id);

    if (!quiz) {
      return res.status(404).json({
        success: false,
        message: 'Quiz not found',
      });
    }

    // Check permissions
    if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
      if (quiz.instructor.toString() !== req.user.id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to update this quiz',
        });
      }
    }

    // If only status is being updated (simple update)
    if (req.body.status && Object.keys(req.body).length === 1 && !req.file) {
      const { status } = req.body;
      if (!['Draft', 'Published', 'Completed', 'Archived'].includes(status)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid status. Must be one of: Draft, Published, Completed, Archived',
        });
      }
      quiz.status = status;
      await quiz.save();
      await quiz.populate([
        { path: 'course', select: 'name code' },
        { path: 'instructor', select: 'firstName lastName email' },
        { path: 'createdBy', select: 'firstName lastName email' },
      ]);
      return res.status(200).json({
        success: true,
        message: 'Quiz updated successfully',
        data: quiz,
      });
    }

    // Full update with file handling
    // Handle documentation file delete
    if (req.body.deleteDocumentation === 'true') {
      if (quiz.documentation && quiz.documentation.publicId) {
        try {
          await deleteFileFromCloudinary(quiz.documentation.publicId);
        } catch (deleteError) {
          console.error('Error deleting file from Cloudinary:', deleteError);
        }
      }
      quiz.documentation = undefined;
    } else if (req.file) {
      // New file uploaded - delete old one if exists
      if (quiz.documentation && quiz.documentation.publicId) {
        try {
          await deleteFileFromCloudinary(quiz.documentation.publicId);
        } catch (deleteError) {
          console.error('Error deleting old file from Cloudinary:', deleteError);
        }
      }

      // Upload new file
      const resourceType = getResourceType(req.file.mimetype);
      const folder = `lms-quizzes/${req.user._id}/documentation`;
      const result = await uploadFileToCloudinary(req.file.buffer, folder, resourceType);

      let fileType = 'pdf';
      if (req.file.mimetype.includes('word')) {
        fileType = 'docx';
      } else if (req.file.mimetype === 'application/pdf') {
        fileType = 'pdf';
      }

      quiz.documentation = {
        fileUrl: result.secure_url,
        fileType: fileType,
        fileName: req.file.originalname,
        publicId: result.public_id,
      };
    }

    // Update other fields if provided
    if (req.body.title) quiz.title = req.body.title;
    if (req.body.description) quiz.description = req.body.description;
    if (req.body.course) quiz.course = req.body.course;
    if (req.body.instructor) quiz.instructor = req.body.instructor;
    if (req.body.dueDate) quiz.dueDate = new Date(req.body.dueDate);
    if (req.body.totalPoints) quiz.totalPoints = parseInt(req.body.totalPoints);
    if (req.body.status) quiz.status = req.body.status;

    // Update submission settings
    if (req.body.allowLateSubmissions !== undefined) {
      if (!quiz.submissionSettings) quiz.submissionSettings = {};
      quiz.submissionSettings.allowLateSubmissions = req.body.allowLateSubmissions === 'true';
    }
    if (req.body.maxAttempts) {
      if (!quiz.submissionSettings) quiz.submissionSettings = {};
      quiz.submissionSettings.maxAttempts = parseInt(req.body.maxAttempts);
    }
    if (req.body.timeLimit) {
      if (!quiz.submissionSettings) quiz.submissionSettings = {};
      quiz.submissionSettings.timeLimit = parseInt(req.body.timeLimit);
    }

    // Update grading settings
    if (req.body.gradingType) {
      if (!quiz.gradingSettings) quiz.gradingSettings = {};
      quiz.gradingSettings.gradingType = req.body.gradingType;
    }
    if (req.body.passingGrade) {
      if (!quiz.gradingSettings) quiz.gradingSettings = {};
      quiz.gradingSettings.passingGrade = parseFloat(req.body.passingGrade);
    }
    if (req.body.autoGrade !== undefined) {
      if (!quiz.gradingSettings) quiz.gradingSettings = {};
      quiz.gradingSettings.autoGrade = req.body.autoGrade === 'true';
    }

    // Update questions if provided
    if (req.body.questions) {
      const parsedQuestions = JSON.parse(req.body.questions);
      quiz.questions = parsedQuestions.map((q, index) => ({
        type: q.type,
        question: q.question.trim(),
        options: q.options.map(opt => opt.trim()),
        correctAnswer: parseInt(q.correctAnswer),
        order: index + 1,
      }));
    }

    await quiz.save();

    // Populate references
    await quiz.populate([
      { path: 'course', select: 'name code' },
      { path: 'instructor', select: 'firstName lastName email' },
      { path: 'createdBy', select: 'firstName lastName email' },
    ]);

    res.status(200).json({
      success: true,
      message: 'Quiz updated successfully',
      data: quiz,
    });
  } catch (error) {
    console.error('Update quiz error:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating quiz',
      error: error.message,
    });
  }
});

// @route   DELETE /api/quizzes/:id
// @desc    Delete a quiz
// @access  Private (Admin, Instructor, Superadmin)
router.delete('/:id', protect, authorize('admin', 'instructor', 'superadmin'), async (req, res) => {
  try {
    const id = req.params.id;

    // Check if ID is composite (format: courseId_moduleIndex_quizIndex)
    const compositeIdPattern = /^([a-f\d]{24})_(\d+)_(\d+)$/i;
    const match = id.match(compositeIdPattern);

    if (match) {
      // Handle composite ID - delete from course module
      const courseId = match[1];
      const moduleIndex = parseInt(match[2], 10);
      const quizIndex = parseInt(match[3], 10);

      // Validate courseId is a valid ObjectId
      if (!mongoose.Types.ObjectId.isValid(courseId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid quiz ID format',
        });
      }

      // Find the course
      const course = await Course.findById(courseId);

      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }

      // Check permissions
      // Instructors can only delete from their own courses
      // Admins can delete from courses they created or courses of instructors they created
      // Superadmins can delete from any course
      if (req.user.role === 'instructor') {
        if (!course.instructor || course.instructor.toString() !== req.user.id.toString()) {
          return res.status(403).json({
            success: false,
            message: 'You do not have permission to delete this quiz',
          });
        }
      } else if (req.user.role === 'admin') {
        // Admin can delete if they created the course or the instructor was created by them
        const isCourseCreator = course.createdBy && course.createdBy.toString() === req.user.id.toString();
        let isInstructorCreatedByAdmin = false;
        
        if (course.instructor) {
          const instructor = await User.findById(course.instructor);
          if (instructor && instructor.createdBy && instructor.createdBy.toString() === req.user.id.toString()) {
            isInstructorCreatedByAdmin = true;
          }
        }

        if (!isCourseCreator && !isInstructorCreatedByAdmin) {
          return res.status(403).json({
            success: false,
            message: 'You do not have permission to delete this quiz',
          });
        }
      }
      // Superadmin can delete any - no check needed

      // Validate module index
      if (moduleIndex < 0 || moduleIndex >= course.modules.length) {
        return res.status(404).json({
          success: false,
          message: 'Module not found',
        });
      }

      const module = course.modules[moduleIndex];

      // Validate quiz index
      if (quizIndex < 0 || quizIndex >= module.quizzes.length) {
        return res.status(404).json({
          success: false,
          message: 'Quiz not found',
        });
      }

      const quiz = module.quizzes[quizIndex];

      // Delete file from Cloudinary if exists
      if (quiz.fileUrl && quiz.fileUrl.includes('cloudinary')) {
        try {
          // Extract publicId from Cloudinary URL
          // Format: https://res.cloudinary.com/{cloud_name}/{resource_type}/upload/{version}/{public_id}.{format}
          const urlParts = quiz.fileUrl.split('/');
          const uploadIndex = urlParts.findIndex(part => part === 'upload');
          if (uploadIndex !== -1 && uploadIndex < urlParts.length - 1) {
            // Get everything after 'upload' and before the file extension
            const publicIdWithVersion = urlParts.slice(uploadIndex + 2).join('/');
            const publicId = publicIdWithVersion.split('.')[0]; // Remove file extension
            await deleteFileFromCloudinary(publicId);
          }
        } catch (deleteError) {
          console.error('Error deleting file from Cloudinary:', deleteError);
          // Continue with deletion even if file deletion fails
        }
      }

      // Remove quiz from module
      module.quizzes.splice(quizIndex, 1);

      // Save the course
      await course.save();

      return res.status(200).json({
        success: true,
        message: 'Quiz deleted successfully',
      });
    }

    // If not composite ID, quiz collection is not in use
    return res.status(404).json({
      success: false,
      message: 'Quiz not found',
    });
  } catch (error) {
    console.error('Delete quiz error:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting quiz',
      error: error.message,
    });
  }
});

// @route   POST /api/quizzes/import-from-superadmin/:superAdminQuizId
// @desc    Import a quiz from SuperAdminQuiz (creates independent copy)
// @access  Private (Admin only)
router.post(
  '/import-from-superadmin/:superAdminQuizId',
  protect,
  authorize('admin', 'superadmin'),
  async (req, res) => {
    try {
      // Fetch the SuperAdminQuiz
      const superAdminQuiz = await SuperAdminQuiz.findById(req.params.superAdminQuizId)
        .populate('course', 'name code');

      if (!superAdminQuiz) {
        return res.status(404).json({
          success: false,
          message: 'Super Admin quiz not found',
        });
      }

      // Safely get the course ID - handle both populated (object) and non-populated (ObjectId) cases
      let superAdminCourseId;
      if (!superAdminQuiz.course) {
        return res.status(400).json({
          success: false,
          message: 'Super Admin quiz has no associated course',
        });
      }
      
      // Check if course is populated (has populated fields like 'name' or 'code') or just an ObjectId
      // When populated, course will be an object with _id and populated fields
      // When not populated, course will be an ObjectId or null
      if (superAdminQuiz.course._id) {
        // Course is populated (has _id property and populated fields)
        superAdminCourseId = superAdminQuiz.course._id;
      } else if (superAdminQuiz.course.toString) {
        // Course is not populated, it's an ObjectId
        superAdminCourseId = superAdminQuiz.course;
      } else {
        // Fallback: try to use the course directly
        superAdminCourseId = superAdminQuiz.course;
      }

      // Ensure superAdminCourseId is properly formatted for query
      // Normalize to ObjectId for proper query comparison
      if (mongoose.Types.ObjectId.isValid(superAdminCourseId)) {
        superAdminCourseId = new mongoose.Types.ObjectId(superAdminCourseId);
      }

      // Find the imported course for this admin that corresponds to the super admin course
      console.log('Looking for imported course:', {
        superAdminCourseId: superAdminCourseId,
        superAdminCourseIdType: typeof superAdminCourseId,
        importedBy: req.user._id,
        importedByType: typeof req.user._id,
      });

      const importedCourse = await Course.findOne({
        superAdminCourseId: superAdminCourseId,
        importedBy: req.user._id,
      });

      console.log('Found imported course:', importedCourse ? { _id: importedCourse._id, name: importedCourse.name } : 'null');

      if (!importedCourse) {
        // Check if course exists but with different admin
        const courseExists = await Course.findOne({ superAdminCourseId: superAdminCourseId });
        if (courseExists) {
          console.log('Course exists but imported by different admin:', {
            courseId: courseExists._id,
            importedBy: courseExists.importedBy,
            currentUser: req.user._id,
          });
        }
        
        return res.status(400).json({
          success: false,
          message: 'You must import the associated course first before importing this quiz',
        });
      }

      // Check if this admin has already imported this quiz
      const existingImport = await Quiz.findOne({
        superAdminQuizId: superAdminQuiz._id,
        createdBy: req.user._id,
      });

      if (existingImport) {
        return res.status(400).json({
          success: false,
          message: 'You have already imported this quiz',
        });
      }

      // Get the instructor from the imported course, or find the first available instructor for this admin
      let instructorId = importedCourse.instructor || null;
      
      // If course has no instructor, find the first active instructor added by this admin
      if (!instructorId) {
        const instructor = await User.findOne({
          role: 'instructor',
          createdBy: req.user._id,
          isActive: true,
        }).select('_id');
        
        if (instructor) {
          instructorId = instructor._id;
        } else {
          return res.status(400).json({
            success: false,
            message: 'No instructor found. Please assign an instructor to the course first or add an instructor to your system.',
          });
        }
      }

      // Verify the instructor exists and is valid
      const instructorUser = await User.findById(instructorId);
      if (!instructorUser || instructorUser.role !== 'instructor') {
        return res.status(400).json({
          success: false,
          message: 'Instructor not found or invalid',
        });
      }

      // Create a default question since quizzes require at least one question
      const defaultQuestion = {
        type: 'multiple-choice',
        question: 'Please review the quiz description and answer the questions.',
        options: ['Option 1', 'Option 2', 'Option 3', 'Option 4'],
        correctAnswer: 0,
        order: 1,
        points: 10,
      };

      // Prepare quiz data
      const quizData = {
        title: superAdminQuiz.title,
        description: superAdminQuiz.description,
        course: importedCourse._id,
        instructor: instructorId,
        createdBy: req.user._id,
        dueDate: superAdminQuiz.dueDate,
        totalPoints: 100, // Default points, admin can edit later
        submissionSettings: {
          allowLateSubmissions: false,
          maxAttempts: 1,
          timeLimit: 60, // Default 60 minutes
        },
        questions: [defaultQuestion],
        gradingSettings: {
          gradingType: 'points',
          passingGrade: 60,
          autoGrade: true,
        },
        status: 'Draft',
        superAdminQuizId: superAdminQuiz._id,
      };

      // Handle documentation file if super admin quiz has a file
      if (superAdminQuiz.fileUrl) {
        // Convert MIME type to enum value (pdf, doc, docx)
        let fileType = 'pdf'; // default
        if (superAdminQuiz.fileType) {
          const mimeType = superAdminQuiz.fileType.toLowerCase();
          if (mimeType.includes('pdf') || mimeType === 'application/pdf') {
            fileType = 'pdf';
          } else if (mimeType.includes('word') || mimeType.includes('msword') || mimeType.includes('openxmlformats-officedocument.wordprocessingml')) {
            fileType = 'docx';
          } else if (mimeType.includes('doc') && !mimeType.includes('docx')) {
            fileType = 'doc';
          } else {
            // If unknown MIME type, default to pdf
            fileType = 'pdf';
          }
        }

        quizData.documentation = {
          fileUrl: superAdminQuiz.fileUrl,
          fileType: fileType,
          fileName: superAdminQuiz.fileName || 'document.pdf',
          publicId: null, // We don't copy the Cloudinary public ID to avoid deletion conflicts
        };
      }

      // Create quiz
      const quiz = await Quiz.create(quizData);

      // Populate references
      await quiz.populate([
        { path: 'course', select: 'name code' },
        { path: 'instructor', select: 'firstName lastName email' },
        { path: 'createdBy', select: 'firstName lastName email' },
      ]);

      res.status(201).json({
        success: true,
        message: 'Quiz imported successfully',
        data: quiz,
      });
    } catch (error) {
      console.error('Import quiz from super admin error:', error);
      console.error('Error stack:', error.stack);
      console.error('Error details:', {
        message: error.message,
        name: error.name,
        code: error.code,
      });
      res.status(500).json({
        success: false,
        message: 'Server error during quiz import',
        error: error.message,
        ...(process.env.NODE_ENV === 'development' && { stack: error.stack }),
      });
    }
  }
);

module.exports = router;

