const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const { protect, authorize } = require('../middleware/auth');
const CourseSubmission = require('../models/CourseSubmission');
const CourseGrade = require('../models/CourseGrade');
const Course = require('../models/Course');
const { uploadFileToCloudinary, generateSignedUrl, generatePrivateDownloadUrl } = require('../utils/uploadFileToCloudinary');
const https = require('https');
const http = require('http');

const router = express.Router();

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB limit
  },
  fileFilter: (req, file, cb) => {
    const allowedMimes = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain',
      'image/jpeg',
      'image/jpg',
      'image/png',
    ];
    
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type'), false);
    }
  },
});

// @route   POST /api/course-submissions
// @desc    Create or update a course submission (quiz or assignment)
// @access  Private (Learner)
router.post(
  '/',
  protect,
  authorize('learner'),
  upload.any(),
  [
    body('courseId')
      .notEmpty()
      .withMessage('Course ID is required')
      .custom(async (value) => {
        if (!mongoose.Types.ObjectId.isValid(value)) {
          throw new Error('Invalid course ID format');
        }
        const course = await Course.findById(value);
        if (!course) {
          throw new Error('Course not found');
        }
        return true;
      }),
    body('moduleId')
      .notEmpty()
      .withMessage('Module ID is required')
      .custom(async (value, { req }) => {
        if (!mongoose.Types.ObjectId.isValid(value)) {
          throw new Error('Invalid module ID format');
        }
        // Verify module exists in course
        const course = await Course.findById(req.body.courseId);
        if (!course) {
          throw new Error('Course not found');
        }
        const module = course.modules.find(m => m._id.toString() === value);
        if (!module) {
          throw new Error('Module not found in course');
        }
        return true;
      }),
    body('itemId')
      .notEmpty()
      .withMessage('Item ID is required')
      .custom(async (value) => {
        if (!mongoose.Types.ObjectId.isValid(value)) {
          throw new Error('Invalid item ID format');
        }
        return true;
      }),
    body('itemType')
      .notEmpty()
      .withMessage('Item type is required')
      .isIn(['quiz', 'assignment'])
      .withMessage('Item type must be either "quiz" or "assignment"'),
    body('maxAttempts')
      .optional({ nullable: true })
      .customSanitizer(value => {
        // Convert to integer, but allow null/undefined for unlimited attempts
        if (value === null || value === undefined || value === '') {
          return null;
        }
        return parseInt(value);
      })
      .custom(value => {
        // Allow null for unlimited, or positive integers
        if (value === null || value === undefined) return true;
        return Number.isInteger(value) && value > 0;
      })
      .withMessage('Max attempts must be a positive integer or null for unlimited'),
    body('answers')
      .optional({ nullable: true, checkFalsy: true })
      .customSanitizer(value => {
        // Handle empty/null values
        if (!value || value === '' || value === null || value === undefined) {
          return [];
        }
        // Parse JSON string from FormData
        if (typeof value === 'string') {
          try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed : [];
          } catch (e) {
            console.error('Error parsing answers JSON:', e);
            return [];
          }
        }
        return Array.isArray(value) ? value : [];
      })
      .custom((value) => {
        // Validate it's an array after parsing
        if (!Array.isArray(value)) {
          throw new Error('Answers must be an array');
        }
        return true;
      }),
    body('timeSpent')
      .optional()
      .toFloat(),
    body('isDraft')
      .optional()
      .customSanitizer(value => {
        // Convert FormData string 'true'/'false' to boolean
        if (value === 'true' || value === true) return true;
        if (value === 'false' || value === false) return false;
        return value === true || value === 'true';
      }),
  ],
  async (req, res) => {
    try {
      // Log the request body for debugging
      console.log('=== COURSE SUBMISSION REQUEST ===');
      console.log('Request body:', req.body);
      console.log('Request files:', req.files);
      console.log('=================================');

      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        console.error('Validation errors:', errors.array());
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { courseId, moduleId, itemId, itemType, answers, maxAttempts, timeSpent, isDraft } = req.body;
      const userId = req.user._id;

      // Verify course exists and user has access
      const course = await Course.findById(courseId);
      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }

      // Verify module exists in course
      const module = course.modules.find(m => m._id.toString() === moduleId);
      if (!module) {
        return res.status(404).json({
          success: false,
          message: 'Module not found in course',
        });
      }

      // Verify item (quiz or assignment) exists in module
      let item = null;
      const itemIdStr = String(itemId); // Ensure itemId is a string for comparison
      
      if (itemType === 'quiz') {
        // Try multiple ways to match the quiz
        item = module.quizzes.find(q => {
          if (!q) return false;
          // Try _id (MongoDB ObjectId)
          if (q._id) {
            if (String(q._id) === itemIdStr) return true;
          }
          // Try id field
          if (q.id) {
            if (String(q.id) === itemIdStr) return true;
          }
          // Try direct comparison (in case they're the same object reference)
          if (q._id === itemId || q.id === itemId) return true;
          return false;
        });
      } else if (itemType === 'assignment') {
        // Try multiple ways to match the assignment
        item = module.assignments.find(a => {
          if (!a) return false;
          // Try _id (MongoDB ObjectId)
          if (a._id) {
            if (String(a._id) === itemIdStr) return true;
          }
          // Try id field
          if (a.id) {
            if (String(a.id) === itemIdStr) return true;
          }
          // Try direct comparison
          if (a._id === itemId || a.id === itemId) return true;
          return false;
        });
      }

      if (!item) {
        console.error(`Item not found - itemType: ${itemType}, itemId: ${itemId}`);
        console.error(`Module ${itemType}s count:`, itemType === 'quiz' ? module.quizzes?.length : module.assignments?.length);
        if (itemType === 'quiz' && module.quizzes) {
          console.error('Quiz IDs in module:', module.quizzes.map(q => ({ _id: q._id, id: q.id })));
        }
        if (itemType === 'assignment' && module.assignments) {
          console.error('Assignment IDs in module:', module.assignments.map(a => ({ _id: a._id, id: a.id })));
        }
        return res.status(404).json({
          success: false,
          message: `${itemType === 'quiz' ? 'Quiz' : 'Assignment'} not found in module. itemId: ${itemId}`,
        });
      }

      // Validate maxAttempts matches item's maxAttempts (if it exists)
      const itemMaxAttempts = item.maxAttempts;
      // Determine final maxAttempts value to use (prioritize item's setting)
      let finalMaxAttempts = maxAttempts;

      // If item has unlimited attempts (null/undefined), use null regardless of what frontend sent
      if (!itemMaxAttempts || itemMaxAttempts === null || itemMaxAttempts === undefined) {
        finalMaxAttempts = null;
      } else if (maxAttempts && parseInt(maxAttempts) !== itemMaxAttempts) {
        // Only validate if both values are set (not null/undefined)
        return res.status(400).json({
          success: false,
          message: `Max attempts (${maxAttempts}) does not match the ${itemType}'s max attempts (${itemMaxAttempts})`,
        });
      }

      // Check for existing submission
      let submission = await CourseSubmission.findOne({
        userId,
        courseId,
        moduleId,
        itemId,
      });

      // If submission exists, check if max attempts would be exceeded
      // Only enforce max attempts if it's actually set (not null, undefined, or 0 which means unlimited)
      if (submission && !isDraft) {
        if (submission.maxAttempts && submission.maxAttempts > 0 && submission.attemptNumber >= submission.maxAttempts) {
          return res.status(400).json({
            success: false,
            message: `Maximum attempts (${submission.maxAttempts}) reached for this ${itemType}`,
          });
        }
      }

      // Handle file uploads for assignments
      let processedAnswers = answers || [];
      if (itemType === 'assignment' && req.files && req.files.length > 0) {
        try {
          for (let i = 0; i < req.files.length; i++) {
            const file = req.files[i];
            // Extract question index from filename (format: answer_0, answer_1, etc.)
            const match = file.fieldname.match(/answer_(\d+)/);
            if (match) {
              const questionIndex = parseInt(match[1]);
              
              // Upload file to Cloudinary
              const uploadResult = await uploadFileToCloudinary(file.buffer, file.originalname);
              
              // Update or add answer
              const answerIndex = processedAnswers.findIndex(a => a.questionId === questionIndex);
              if (answerIndex >= 0) {
                // Update existing answer - remove 'answer' field for file uploads
                delete processedAnswers[answerIndex].answer;
                processedAnswers[answerIndex].fileUrl = uploadResult.secure_url;
                processedAnswers[answerIndex].fileName = file.originalname;
                processedAnswers[answerIndex].fileType = file.mimetype.split('/')[1];
                processedAnswers[answerIndex].publicId = uploadResult.public_id;
              } else {
                // Add new answer - don't include 'answer' field for file uploads
                processedAnswers.push({
                  questionId: questionIndex,
                  fileUrl: uploadResult.secure_url,
                  fileName: file.originalname,
                  fileType: file.mimetype.split('/')[1],
                  publicId: uploadResult.public_id,
                });
              }
            }
          }
        } catch (fileError) {
          console.error('File upload error:', fileError);
          return res.status(500).json({
            success: false,
            message: 'Error uploading files',
            error: fileError.message,
          });
        }
      }

      // Check if submission is late and enforce due date rules (only for final submissions, not drafts)
      let isLate = false;
      if (!isDraft && item.dueDate) {
        const dueDate = new Date(item.dueDate);
        const now = new Date();
        if (now > dueDate) {
          // Check if late submissions are allowed
          if (item.allowLateSubmission === false || (item.allowLateSubmission === undefined && item.allowLateSubmission !== true)) {
            return res.status(400).json({
              success: false,
              message: 'Due date has passed and late submissions are not allowed',
            });
          }
          // Late submissions are allowed
          isLate = true;
        }
      } else if (item.dueDate) {
        // For drafts, still check if late (for status tracking) but don't block
        const dueDate = new Date(item.dueDate);
        const now = new Date();
        if (now > dueDate) {
          isLate = true;
        }
      }

      // Update existing submission or create new one
      if (submission) {
        // Update existing submission
        // Increment attempt number only if this is a NEW attempt (not an update to current attempt)
        // A new attempt is when:
        // 1. Previous submission was not a draft AND
        // 2. Previous submission was submitted more than 5 seconds ago (to avoid incrementing during auto-submit)
        const fiveSecondsAgo = new Date(Date.now() - 5000);
        const isNewAttempt =
          !submission.isDraft &&
          (submission.status === 'Submitted' || submission.status === 'Late') &&
          submission.submittedAt &&
          submission.submittedAt < fiveSecondsAgo &&
          !isDraft;

        // Update submission using findOneAndUpdate to ensure score/grade are removed
        const updateData = {
          answers: processedAnswers,
          attemptNumber: isNewAttempt ? submission.attemptNumber + 1 : submission.attemptNumber,
          submittedAt: new Date(),
          status: isLate ? 'Late' : 'Submitted',
          timeSpent: timeSpent || 0,
          isDraft: isDraft || false,
        };

        // Use findOneAndUpdate with $unset to remove score and grade
        submission = await CourseSubmission.findOneAndUpdate(
          { _id: submission._id },
          {
            $set: updateData,
            $unset: { score: 1, grade: 1 }
          },
          { new: true }
        );
      } else {
        // Create new submission
        submission = await CourseSubmission.create({
          userId,
          courseId,
          moduleId,
          itemId,
          itemType,
          answers: processedAnswers,
          status: isLate ? 'Late' : 'Submitted',
          maxAttempts: finalMaxAttempts ? parseInt(finalMaxAttempts) : null,
          attemptNumber: 1,
          timeSpent: timeSpent || 0,
          isDraft: isDraft || false,
        });
      }

      // Populate user and course references
      await submission.populate('userId', 'firstName lastName email studentId profilePicture');
      await submission.populate('courseId', 'name code');

      res.status(200).json({
        success: true,
        message: isDraft ? 'Draft saved successfully' : `${itemType === 'quiz' ? 'Quiz' : 'Assignment'} submitted successfully`,
        data: submission,
      });
    } catch (error) {
      console.error('Submit error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/course-submissions
// @desc    Get course submissions with optional filters
// @access  Private
router.get(
  '/',
  protect,
  async (req, res) => {
    try {
      const { courseId, moduleId, itemId, itemType, userId } = req.query;
      const query = {};

      // Build query based on filters
      if (courseId) {
        if (!mongoose.Types.ObjectId.isValid(courseId)) {
          return res.status(400).json({
            success: false,
            message: 'Invalid course ID format',
          });
        }
        query.courseId = courseId;
      }

      if (moduleId) {
        if (!mongoose.Types.ObjectId.isValid(moduleId)) {
          return res.status(400).json({
            success: false,
            message: 'Invalid module ID format',
          });
        }
        query.moduleId = moduleId;
      }

      if (itemId) {
        query.itemId = itemId;
      }

      if (itemType) {
        if (!['quiz', 'assignment'].includes(itemType)) {
          return res.status(400).json({
            success: false,
            message: 'Invalid item type. Must be "quiz" or "assignment"',
          });
        }
        query.itemType = itemType;
      }

      // Learners can only see their own submissions, instructors/admins can see all
      if (req.user.role === 'learner') {
        query.userId = req.user._id;
      } else if (userId) {
        if (!mongoose.Types.ObjectId.isValid(userId)) {
          return res.status(400).json({
            success: false,
            message: 'Invalid user ID format',
          });
        }
        query.userId = userId;
      }

      const submissions = await CourseSubmission.find(query)
        .populate('userId', 'firstName lastName email studentId profilePicture')
        .populate('courseId', 'name code')
        .sort({ submittedAt: -1 });

      // Fetch grades for all submissions
      const submissionIds = submissions.map(s => s._id);
      const grades = await CourseGrade.find({ courseSubmissionId: { $in: submissionIds } });
      
      // Create a map of submissionId -> grade for quick lookup
      const gradeMap = {};
      grades.forEach(grade => {
        gradeMap[grade.courseSubmissionId.toString()] = {
          score: grade.score,
          grade: grade.grade,
          feedback: grade.feedback,
          totalPoints: grade.totalPoints,
          pointsEarned: grade.pointsEarned,
        };
      });

      // Attach grade data to each submission
      const submissionsWithGrades = submissions.map(submission => {
        const gradeData = gradeMap[submission._id.toString()];
        return {
          ...submission.toObject(),
          score: gradeData?.score,
          grade: gradeData?.grade,
          feedback: gradeData?.feedback,
          totalPoints: gradeData?.totalPoints,
          pointsEarned: gradeData?.pointsEarned,
        };
      });

      res.status(200).json({
        success: true,
        count: submissionsWithGrades.length,
        data: submissionsWithGrades,
      });
    } catch (error) {
      console.error('Get submissions error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/course-submissions/signed-url
// @desc    Generate signed URL for private Cloudinary files
// @access  Private
// IMPORTANT: This route MUST come BEFORE the /:id route
router.get('/signed-url', protect, async (req, res) => {
  try {
    const { url } = req.query;

    console.log('📥 Signed URL request received');
    console.log('  Original URL:', url);

    if (!url) {
      return res.status(400).json({
        success: false,
        message: 'File URL is required',
      });
    }

    // Validate that URL is from Cloudinary
    if (!url.includes('cloudinary.com') && !url.includes('res.cloudinary.com')) {
      return res.status(400).json({
        success: false,
        message: 'Invalid file URL - must be from Cloudinary',
      });
    }

    // Generate signed URL (expires in 1 hour)
    const signedUrl = generateSignedUrl(url, 3600);

    console.log('✅ Signed URL generated successfully');

    res.json({
      success: true,
      signedUrl: signedUrl,
    });
  } catch (error) {
    console.error('❌ Error generating signed URL:', error);
    res.status(500).json({
      success: false,
      message: 'Error generating signed URL',
      error: error.message,
    });
  }
});

// @route   GET /api/course-submissions/proxy-file
// @desc    Proxy file from Cloudinary with authentication
// @access  Private
// IMPORTANT: This route MUST come BEFORE the /:id route to avoid matching "proxy-file" as an ID
router.get('/proxy-file', protect, async (req, res) => {
  try {
    // Express automatically decodes query parameters, but we need to handle it properly
    let url = req.query.url;

    console.log('📥 Submission file proxy request received');
    console.log('  Raw query params:', JSON.stringify(req.query, null, 2));
    console.log('  URL param:', url);

    if (!url) {
      console.error('❌ No URL provided in request');
      return res.status(400).json({
        success: false,
        message: 'File URL is required',
      });
    }

    // Trim whitespace and newlines
    url = url.trim();

    // Express decodes once, but if it's double-encoded, decode again
    if (url.includes('%')) {
      try {
        const decodedUrl = decodeURIComponent(url);
        console.log('  Decoded URL:', decodedUrl);
        url = decodedUrl;
      } catch (e) {
        console.log('  URL decode note:', e.message);
      }
    }

    console.log('  Final URL to fetch:', url);

    // Validate that URL is from Cloudinary (security check)
    if (!url || (typeof url !== 'string')) {
      console.error('❌ Invalid URL - missing or wrong type');
      return res.status(400).json({
        success: false,
        message: 'File URL is required and must be a string',
      });
    }

    if (!url.includes('cloudinary.com') && !url.includes('res.cloudinary.com')) {
      console.error('❌ Invalid URL - not from Cloudinary:', url.substring(0, 200));
      return res.status(400).json({
        success: false,
        message: 'Invalid file URL - must be from Cloudinary',
        receivedUrl: url.substring(0, 200),
      });
    }

    console.log('✅ URL validation passed, generating authenticated URL for Cloudinary file...');

    // Use private_download_url (api.cloudinary.com) - works for restricted assets when signed res.cloudinary.com returns 401
    let fetchUrl = url;
    try {
      // Try type 'upload' first (default for submission files), fall back to 'private' if needed
      fetchUrl = generatePrivateDownloadUrl(url, 3600, 'upload');
      console.log('✅ Private download URL generated, fetching from Cloudinary API...');
    } catch (urlError) {
      console.warn('Private download URL failed, falling back to signed URL:', urlError.message);
      try {
        fetchUrl = generateSignedUrl(url, 3600);
        console.log('✅ Signed URL fallback generated');
      } catch (signError) {
        console.error('❌ Error generating Cloudinary URL:', signError);
        return res.status(500).json({
          success: false,
          message: 'Error generating authenticated URL for Cloudinary file',
          error: signError.message,
        });
      }
    }

    const urlObj = new URL(fetchUrl);
    const protocol = urlObj.protocol === 'https:' ? https : http;

    const doFetch = (targetUrl, isRetry = false) => {
    const fileRequest = protocol.get(targetUrl, (fileResponse) => {
      console.log('📡 Cloudinary response status:', fileResponse.statusCode);

      // On 401 with private_download_url, retry with type 'private' (asset may be private)
      if (fileResponse.statusCode === 401 && !isRetry && targetUrl.includes('api.cloudinary.com')) {
        try {
          const privateUrl = generatePrivateDownloadUrl(url, 3600, 'private');
          console.log('🔄 Retrying with type=private...');
          doFetch(privateUrl, true);
          return;
        } catch (e) {
          console.warn('Retry with type=private failed:', e.message);
        }
      }

      // Check if Cloudinary returned an error
      if (fileResponse.statusCode >= 400) {
        console.error('❌ Cloudinary returned error status:', fileResponse.statusCode);
        if (!res.headersSent) {
          return res.status(fileResponse.statusCode).json({
            success: false,
            message: `Error fetching file from Cloudinary: ${fileResponse.statusCode}`,
          });
        }
      }

      // Set appropriate headers - use request origin (not *) when credentials are included
      res.setHeader('Content-Type', fileResponse.headers['content-type'] || 'application/pdf');
      res.setHeader('Content-Disposition', fileResponse.headers['content-disposition'] || 'inline');
      const allowedOrigin = req.headers.origin || process.env.FRONTEND_URL || 'http://localhost:5173';
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Cache-Control', 'public, max-age=3600');

      console.log('✅ Streaming submission file from Cloudinary to client...');

      // Handle errors
      fileResponse.on('error', (error) => {
        console.error('❌ Error fetching file from Cloudinary:', error);
        if (!res.headersSent) {
          res.status(500).json({
            success: false,
            message: 'Error fetching file',
            error: error.message,
          });
        }
      });

      // Stream the file
      fileResponse.pipe(res);
    });

    fileRequest.on('error', (error) => {
      console.error('❌ Error making request to Cloudinary:', error);
      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          message: 'Error fetching file',
          error: error.message,
        });
      }
    });

    // Set timeout
    fileRequest.setTimeout(30000, () => {
      fileRequest.destroy();
      if (!res.headersSent) {
        res.status(504).json({
          success: false,
          message: 'Request timeout',
        });
      }
    });
    };

    doFetch(fetchUrl, false);
  } catch (error) {
    console.error('❌ Submission proxy file error:', error);
    res.status(500).json({
      success: false,
      message: 'Error proxying file',
      error: error.message,
    });
  }
});

// @route   GET /api/course-submissions/:id
// @desc    Get a specific course submission
// @access  Private
router.get(
  '/:id',
  protect,
  async (req, res) => {
    try {
      const { id } = req.params;

      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid submission ID format',
        });
      }

      const submission = await CourseSubmission.findById(id)
        .populate('userId', 'firstName lastName email studentId profilePicture')
        .populate('courseId', 'name code');

      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found',
        });
      }

      // Learners can only see their own submissions
      if (req.user.role === 'learner' && submission.userId._id.toString() !== req.user._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to view this submission',
        });
      }

      res.status(200).json({
        success: true,
        data: submission,
      });
    } catch (error) {
      console.error('Get submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/course-submissions/:id/grade
// @desc    Get grade for a course submission
// @access  Private
router.get(
  '/:id/grade',
  protect,
  async (req, res) => {
    try {
      const { id } = req.params;

      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid submission ID format',
        });
      }

      // Find grade in coursegrades collection
      const grade = await CourseGrade.findOne({ courseSubmissionId: id });

      if (!grade) {
        return res.status(404).json({
          success: false,
          message: 'Grade not found for this submission',
        });
      }

      res.status(200).json({
        success: true,
        data: {
          score: grade.score,
          grade: grade.grade,
          feedback: grade.feedback,
          totalPoints: grade.totalPoints,
          pointsEarned: grade.pointsEarned,
        },
      });
    } catch (error) {
      console.error('Get grade error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   PUT /api/course-submissions/:id/grade
// @desc    Grade a course submission (Instructor/Admin only)
// @access  Private (Instructor/Admin)
router.put(
  '/:id/grade',
  protect,
  authorize('instructor', 'admin'),
  [
    body('score')
      .optional()
      .isNumeric()
      .withMessage('Score must be a number'),
    body('grade')
      .optional()
      .isString()
      .withMessage('Grade must be a string'),
    body('feedback')
      .optional()
      .isString()
      .withMessage('Feedback must be a string'),
    body('totalPoints')
      .optional()
      .isNumeric()
      .withMessage('Total points must be a number'),
    body('pointsEarned')
      .optional()
      .isNumeric()
      .withMessage('Points earned must be a number'),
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

      const { id } = req.params;
      const { score, grade, feedback, totalPoints, pointsEarned } = req.body;

      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid submission ID format',
        });
      }

      const submission = await CourseSubmission.findById(id);

      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found',
        });
      }

      // Save to coursegrades collection only
      const gradeData = {
        courseSubmissionId: submission._id,
        instructorId: req.user._id,
        learnerId: submission.userId,
        courseId: submission.courseId,
        moduleId: submission.moduleId,
        itemId: submission.itemId,
        itemType: submission.itemType,
        score: score !== undefined ? score : null,
        grade: grade !== undefined ? grade : null,
        feedback: feedback !== undefined ? feedback : null,
        totalPoints: totalPoints !== undefined ? totalPoints : null,
        pointsEarned: pointsEarned !== undefined ? pointsEarned : null,
      };

      // Check if grade already exists, update or create
      let courseGrade = await CourseGrade.findOne({ courseSubmissionId: submission._id });
      
      if (courseGrade) {
        // Update existing grade
        courseGrade.score = gradeData.score;
        courseGrade.grade = gradeData.grade;
        courseGrade.feedback = gradeData.feedback;
        courseGrade.totalPoints = gradeData.totalPoints;
        courseGrade.pointsEarned = gradeData.pointsEarned;
        courseGrade.instructorId = gradeData.instructorId;
        courseGrade.updatedAt = new Date();
        await courseGrade.save();
      } else {
        // Create new grade
        courseGrade = await CourseGrade.create(gradeData);
      }

      // Update submission status to 'Graded'
      submission.status = 'Graded';
      await submission.save();

      await submission.populate('userId', 'firstName lastName email studentId profilePicture');
      await submission.populate('courseId', 'name code');

      res.status(200).json({
        success: true,
        message: 'Submission graded successfully',
        data: submission,
      });
    } catch (error) {
      console.error('Grade submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/course-submissions/assignment/:courseId/:itemId/grade
// @desc    Get grade information for an assignment (including passing score from course)
// @access  Private
router.get(
  '/assignment/:courseId/:itemId/grade',
  protect,
  async (req, res) => {
    try {
      const { courseId, itemId } = req.params;
      const userId = req.user._id;

      if (!mongoose.Types.ObjectId.isValid(courseId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid course ID format',
        });
      }

      if (!mongoose.Types.ObjectId.isValid(itemId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid item ID format',
        });
      }

      // Find the submission for this assignment
      const submission = await CourseSubmission.findOne({
        userId: userId,
        courseId: courseId,
        itemId: itemId,
        itemType: 'assignment',
      }).sort({ submittedAt: -1 }); // Get the latest submission

      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found for this assignment',
        });
      }

      // Find grade in coursegrades collection
      const courseGrade = await CourseGrade.findOne({
        courseSubmissionId: submission._id,
        learnerId: userId,
      });

      if (!courseGrade) {
        return res.status(404).json({
          success: false,
          message: 'Grade not found for this submission',
        });
      }

      // Fetch passing score from course collection
      const course = await Course.findById(courseId);
      let passingScore = null;

      if (course && course.modules && course.modules.length > 0) {
        for (const module of course.modules) {
          if (module.assignments && module.assignments.length > 0) {
            const assignment = module.assignments.find(
              (a) => a._id && a._id.toString() === itemId.toString()
            );
            if (assignment && assignment.passingScore !== undefined) {
              passingScore = assignment.passingScore;
              break;
            }
          }
        }
      }

      res.status(200).json({
        success: true,
        data: {
          totalPoints: courseGrade.totalPoints,
          pointsEarned: courseGrade.pointsEarned,
          passingScore: passingScore,
          score: courseGrade.score,
          grade: courseGrade.grade,
          feedback: courseGrade.feedback,
        },
      });
    } catch (error) {
      console.error('Get assignment grade error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/course-submissions/quiz/:courseId/:itemId/grade
// @desc    Get grade information for a quiz (including passing score from course)
// @access  Private
router.get(
  '/quiz/:courseId/:itemId/grade',
  protect,
  async (req, res) => {
    try {
      const { courseId, itemId } = req.params;
      const userId = req.user._id;

      if (!mongoose.Types.ObjectId.isValid(courseId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid course ID format',
        });
      }

      if (!mongoose.Types.ObjectId.isValid(itemId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid item ID format',
        });
      }

      // Find the submission for this quiz
      const submission = await CourseSubmission.findOne({
        userId: userId,
        courseId: courseId,
        itemId: itemId,
        itemType: 'quiz',
      }).sort({ submittedAt: -1 }); // Get the latest submission

      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found for this quiz',
        });
      }

      // Find grade in coursegrades collection
      const courseGrade = await CourseGrade.findOne({
        courseSubmissionId: submission._id,
        learnerId: userId,
      });

      if (!courseGrade) {
        return res.status(404).json({
          success: false,
          message: 'Grade not found for this submission',
        });
      }

      // Fetch passing score from course collection
      const course = await Course.findById(courseId);
      let passingScore = null;

      if (course && course.modules && course.modules.length > 0) {
        for (const module of course.modules) {
          if (module.quizzes && module.quizzes.length > 0) {
            const quiz = module.quizzes.find(
              (q) => q._id && q._id.toString() === itemId.toString()
            );
            if (quiz && quiz.passingScore !== undefined) {
              passingScore = quiz.passingScore;
              break;
            }
          }
        }
      }

      res.status(200).json({
        success: true,
        data: {
          totalPoints: courseGrade.totalPoints,
          pointsEarned: courseGrade.pointsEarned,
          passingScore: passingScore,
          score: courseGrade.score,
          grade: courseGrade.grade,
          feedback: courseGrade.feedback,
        },
      });
    } catch (error) {
      console.error('Get quiz grade error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error',
        error: error.message,
      });
    }
  }
);

module.exports = router;

