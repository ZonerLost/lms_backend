const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const { protect, authorize } = require('../middleware/auth');
const { requireInstructorPermission } = require('../middleware/instructorPermission');
const Course = require('../models/Course');
const User = require('../models/User');
const { uploadFileToCloudinary, getResourceType } = require('../utils/uploadFileToCloudinary');
const { logInstructorActivity } = require('../utils/instructorActivityLogger');
const https = require('https');
const http = require('http');

const router = express.Router();

const canInstructorManageCourse = (course, userId) => {
  const userIdString = userId?.toString();
  if (!userIdString || !course) return false;

  const isPrimaryInstructor = course.instructor && course.instructor.toString() === userIdString;
  const isCoInstructor = Array.isArray(course.coInstructors)
    && course.coInstructors.some((id) => id && id.toString() === userIdString);

  return isPrimaryInstructor || isCoInstructor;
};

const parseCoInstructors = async (coInstructors, primaryInstructorId) => {
  if (coInstructors === undefined) {
    return { ids: undefined };
  }

  let parsed = coInstructors;
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim();
    if (!trimmed) {
      return { ids: [] };
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      return { error: 'Invalid coInstructors format. Expected array.' };
    }
  }

  if (!Array.isArray(parsed)) {
    return { error: 'coInstructors must be an array.' };
  }

  const normalizedIds = [...new Set(
    parsed
      .filter(Boolean)
      .map((id) => id.toString())
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
  )];

  if (normalizedIds.length !== parsed.filter(Boolean).length) {
    return { error: 'One or more co-instructor IDs are invalid.' };
  }

  const primaryId = primaryInstructorId ? primaryInstructorId.toString() : null;
  const filteredIds = primaryId
    ? normalizedIds.filter((id) => id !== primaryId)
    : normalizedIds;

  if (filteredIds.length === 0) {
    return { ids: [] };
  }

  const found = await User.find({
    _id: { $in: filteredIds },
    role: 'instructor',
  }).select('_id').lean();

  if (found.length !== filteredIds.length) {
    return { error: 'One or more co-instructors are not valid instructors.' };
  }

  return { ids: filteredIds };
};

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: Infinity, // No file size limit
  },
  fileFilter: (req, file, cb) => {
    // Allow images, PDFs, Word documents, videos
    const allowedMimes = [
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/gif',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'video/mp4',
      'video/mpeg',
      'video/quicktime',
    ];

    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`File type ${file.mimetype} is not allowed. Allowed types: images, PDF, Word documents, videos.`), false);
    }
  },
});

// @route   POST /api/courses
// @desc    Create a new course
// @access  Private (Instructor only)
router.post(
  '/',
  protect,
  authorize('instructor', 'admin', 'superadmin'),
  requireInstructorPermission('canManageCourses', 'You do not have permission to manage courses'),
  upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'certificateTemplate', maxCount: 1 }
  ]), // Multer must run first to parse FormData
  [
    body('name')
      .trim()
      .notEmpty()
      .withMessage('Course name is required'),
    body('code')
      .trim()
      .notEmpty()
      .withMessage('Course code is required'),
    body('description')
      .trim()
      .notEmpty()
      .withMessage('Description is required'),
    body('category')
      .trim()
      .notEmpty()
      .withMessage('Category is required'),
    body('level')
      .trim()
      .notEmpty()
      .withMessage('Level is required')
      .isIn(['Beginner', 'Intermediate', 'Advanced'])
      .withMessage('Level must be Beginner, Intermediate, or Advanced'),
    body('duration')
      .trim()
      .notEmpty()
      .withMessage('Duration is required'),
    body('maxEnrollment')
      .optional({ checkFalsy: true })
      .trim()
      .custom((value) => {
        if (value === '' || value === null || value === undefined) {
          return true; // Allow empty (unlimited enrollment)
        }
        const intValue = parseInt(value);
        if (isNaN(intValue) || intValue < 1) {
          throw new Error('Max enrollment must be at least 1');
        }
        return true;
      }),
    body('enrollmentType')
      .trim()
      .notEmpty()
      .withMessage('Enrollment type is required')
      .isIn(['Open', 'Restricted', 'Closed'])
      .withMessage('Enrollment type must be Open, Restricted, or Closed'),
    body('status')
      .trim()
      .notEmpty()
      .withMessage('Initial status is required')
      .isIn(['Draft', 'Published', 'Under Review', 'Archived'])
      .withMessage('Initial status must be Draft, Published, Under Review, or Archived'),
  ],
  async (req, res) => {
    try {
      // Debug: Log received data
      console.log('=== Course Creation Request ===');
      console.log('User role:', req.user?.role);
      console.log('User ID:', req.user?.id);
      console.log('Received body:', req.body);
      console.log('Received files:', req.files ? Object.keys(req.files) : 'No files');
      if (req.files) {
        Object.keys(req.files).forEach(key => {
          console.log(`File ${key}:`, req.files[key]?.[0]?.originalname || 'No file');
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
        name,
        code,
        description,
        category,
        level,
        duration,
        department,
        maxEnrollment,
        enrollmentType,
        status,
        certificate,
        autoEnroll,
        prerequisites,
        tags,
        modules,
        instructor, // For admin-created courses
        coInstructors,
      } = req.body;

      // Log extracted values for debugging
      console.log('Extracted values:', {
        name,
        code,
        category,
        level,
        duration,
        department,
        maxEnrollment,
        enrollmentType,
        status,
        certificate,
        instructor,
        coInstructors,
        hasAutoEnroll: !!autoEnroll,
        hasPrerequisites: !!prerequisites,
        hasTags: !!tags,
        hasModules: !!modules,
      });

      // Handle optional maxEnrollment: empty string or undefined means unlimited (null or very large number)
      // Using null to represent unlimited, or we can use a very large number
      const courseMaxEnrollment = (maxEnrollment === '' || maxEnrollment === null || maxEnrollment === undefined)
        ? null // or Number.MAX_SAFE_INTEGER for unlimited
        : parseInt(maxEnrollment);

      // Check if course code already exists
      const existingCourse = await Course.findOne({ code });
      if (existingCourse) {
        return res.status(400).json({
          success: false,
          message: 'Course code already exists',
        });
      }

      // Upload thumbnail if provided
      let thumbnailUrl = null;
      if (req.files && req.files.thumbnail && req.files.thumbnail[0]) {
        try {
          const result = await uploadFileToCloudinary(
            req.files.thumbnail[0].buffer,
            'lms-courses/thumbnails',
            'image'
          );
          thumbnailUrl = result.secure_url;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading thumbnail',
            error: uploadError.message,
          });
        }
      }

      // Upload certificate template if provided
      let certificateTemplateUrl = null;
      if (req.files && req.files.certificateTemplate && req.files.certificateTemplate[0]) {
        try {
          const file = req.files.certificateTemplate[0];
          const resourceType = file.mimetype === 'application/pdf' ? 'raw' : 'image';
          const result = await uploadFileToCloudinary(
            file.buffer,
            'lms-courses/certificates',
            resourceType
          );
          certificateTemplateUrl = result.secure_url;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading certificate template',
            error: uploadError.message,
          });
        }
      }

      // Parse modules if provided as JSON string
      let parsedModules = [];
      if (modules) {
        try {
          parsedModules = typeof modules === 'string' ? JSON.parse(modules) : modules;
          
          // Debug: Log raw video data before cleaning
          console.log('=== Raw Modules Data ===');
          parsedModules.forEach((mod, modIdx) => {
            if (mod.videos && mod.videos.length > 0) {
              mod.videos.forEach((vid, vidIdx) => {
                console.log(`Module ${modIdx}, Video ${vidIdx}:`, {
                  title: vid.title,
                  videoUrl: vid.videoUrl,
                  thumbnailUrl: vid.thumbnailUrl,
                  thumbnailType: vid.thumbnailType,
                  allFields: Object.keys(vid)
                });
              });
            }
          });
          
          // Clean up modules - remove empty fileType fields and ensure proper structure
          parsedModules = parsedModules.map((module) => ({
            ...module,
            lessons: (module.lessons || []).map((lesson) => {
              const cleaned = { ...lesson };
              if (!cleaned.fileType || cleaned.fileType === '') {
                delete cleaned.fileType;
              }
              if (!cleaned.fileUrl || cleaned.fileUrl === '') {
                delete cleaned.fileUrl;
              }
              return cleaned;
            }),
            quizzes: (module.quizzes || []).map((quiz) => {
              const cleaned = {
                title: quiz.title || '',
                description: quiz.description || '',
                order: quiz.order || 0,
              };
              
              // Preserve instructions if provided
              if (quiz.instructions !== undefined && quiz.instructions !== null && String(quiz.instructions).trim() !== '') {
                cleaned.instructions = String(quiz.instructions).trim();
              }
              
              // Preserve duration if provided
              if (quiz.duration !== undefined && quiz.duration !== null) {
                cleaned.duration = typeof quiz.duration === 'number' ? quiz.duration : parseInt(quiz.duration, 10);
              }
              
              // Preserve timeLimit if provided
              if (quiz.timeLimit !== undefined && quiz.timeLimit !== null) {
                cleaned.timeLimit = typeof quiz.timeLimit === 'number' ? quiz.timeLimit : parseInt(quiz.timeLimit, 10);
              }
              
              // Preserve maxAttempts - null means unlimited attempts
              if (quiz.maxAttempts !== undefined) {
                if (quiz.maxAttempts === null || quiz.maxAttempts === '') {
                  cleaned.maxAttempts = null; // null means unlimited
                } else {
                  cleaned.maxAttempts = typeof quiz.maxAttempts === 'number' ? quiz.maxAttempts : parseInt(quiz.maxAttempts, 10);
                }
              }
              
              // Preserve totalPoints if provided
              if (quiz.totalPoints !== undefined && quiz.totalPoints !== null) {
                cleaned.totalPoints = typeof quiz.totalPoints === 'number' ? quiz.totalPoints : parseInt(quiz.totalPoints, 10);
              }
              
              // Preserve dueDate if provided
              if (quiz.dueDate !== undefined && quiz.dueDate !== null && quiz.dueDate !== '') {
                cleaned.dueDate = new Date(quiz.dueDate);
              }
              
              // Preserve gradingType if provided
              if (quiz.gradingType !== undefined && quiz.gradingType !== null && String(quiz.gradingType).trim() !== '') {
                cleaned.gradingType = String(quiz.gradingType).trim();
              }
              
              // Preserve passingScore if provided
              if (quiz.passingScore !== undefined && quiz.passingScore !== null) {
                cleaned.passingScore = typeof quiz.passingScore === 'number' ? quiz.passingScore : parseInt(quiz.passingScore, 10);
              }
              
              // Preserve allowLateSubmission if provided
              if (quiz.allowLateSubmission !== undefined) {
                cleaned.allowLateSubmission = Boolean(quiz.allowLateSubmission);
              }
              
              // Preserve fileUrl and fileType if provided
              if (quiz.fileUrl && quiz.fileUrl.trim() !== '') {
                cleaned.fileUrl = quiz.fileUrl;
              }
              if (quiz.fileType && quiz.fileType.trim() !== '') {
                cleaned.fileType = quiz.fileType;
              }

              // Transform questions array to match schema
              if (quiz.questions && Array.isArray(quiz.questions)) {
                cleaned.questions = quiz.questions.map((q) => {
                  const transformedQuestion = {
                    question: q.question || q.text || '', // Support both 'question' and 'text' field
                    options: q.options || [],
                  };

                  // Transform question type from frontend format (multiple_choice, true_false) to backend format (multiple-choice, true-false)
                  if (q.type) {
                    if (q.type === 'multiple_choice') {
                      transformedQuestion.type = 'multiple-choice';
                    } else if (q.type === 'true_false') {
                      transformedQuestion.type = 'true-false';
                    } else if (q.type === 'multiple-choice' || q.type === 'true-false') {
                      // Already in correct format
                      transformedQuestion.type = q.type;
                    } else {
                      // Default to multiple-choice if invalid type
                      transformedQuestion.type = 'multiple-choice';
                    }
                  } else {
                    // Default to multiple-choice if type is not provided
                    transformedQuestion.type = 'multiple-choice';
                  }

                  // Transform correctAnswer to number (index)
                  if (q.correctAnswer !== undefined && q.correctAnswer !== null) {
                    if (typeof q.correctAnswer === 'number') {
                      transformedQuestion.correctAnswer = q.correctAnswer;
                    } else if (typeof q.correctAnswer === 'string') {
                      // For true/false questions, convert "True"/"False" to index
                      if (q.options && Array.isArray(q.options)) {
                        const index = q.options.findIndex(opt =>
                          opt.toString().toLowerCase() === q.correctAnswer.toString().toLowerCase()
                        );
                        transformedQuestion.correctAnswer = index >= 0 ? index : 0;
                      } else {
                        // Try to parse as number
                        const parsed = parseInt(q.correctAnswer, 10);
                        transformedQuestion.correctAnswer = isNaN(parsed) ? 0 : parsed;
                      }
                    } else {
                      transformedQuestion.correctAnswer = 0;
                    }
                  } else {
                    transformedQuestion.correctAnswer = 0;
                  }

                  // Preserve points if provided
                  if (q.points !== undefined && q.points !== null) {
                    transformedQuestion.points = typeof q.points === 'number' ? q.points : parseInt(q.points, 10);
                  } else {
                    transformedQuestion.points = 1; // Default to 1 point
                  }

                  return transformedQuestion;
                });
              }

              return cleaned;
            }),
            assignments: (module.assignments || []).map((assignment) => {
              const cleaned = {
                title: assignment.title || '',
                description: assignment.description || '',
                instructions: assignment.instructions || '',
                order: assignment.order || 0,
              };
              
              // Preserve dueDate if provided
              if (assignment.dueDate !== undefined && assignment.dueDate !== null && assignment.dueDate !== '') {
                cleaned.dueDate = new Date(assignment.dueDate);
              }
              
              // Preserve allowLateSubmission if provided
              if (assignment.allowLateSubmission !== undefined) {
                cleaned.allowLateSubmission = Boolean(assignment.allowLateSubmission);
              }
              
              // Preserve maxPoints if provided (preferred over maxScore)
              if (assignment.maxPoints !== undefined && assignment.maxPoints !== null) {
                cleaned.maxPoints = typeof assignment.maxPoints === 'number' ? assignment.maxPoints : parseInt(assignment.maxPoints, 10);
              }
              
              // Preserve submissionType if provided
              if (assignment.submissionType && Array.isArray(assignment.submissionType) && assignment.submissionType.length > 0) {
                cleaned.submissionType = assignment.submissionType.filter(type => 
                  ['text', 'file', 'file_upload', 'url'].includes(type)
                );
              }
              
              // Preserve gradingRubric if provided
              if (assignment.gradingRubric && Array.isArray(assignment.gradingRubric) && assignment.gradingRubric.length > 0) {
                cleaned.gradingRubric = assignment.gradingRubric.map((rubric) => ({
                  criteria: rubric.criteria || '',
                  points: typeof rubric.points === 'number' ? rubric.points : (rubric.points ? parseInt(rubric.points, 10) : 0),
                  order: rubric.order || 0,
                }));
              }
              
              // Preserve maxScore for backward compatibility (only if maxPoints is not provided)
              if (assignment.maxScore !== undefined && assignment.maxScore !== null && !cleaned.maxPoints) {
                cleaned.maxScore = typeof assignment.maxScore === 'number' ? assignment.maxScore : parseInt(assignment.maxScore, 10);
              }
              
              // Preserve fileUrl and fileType if provided
              if (assignment.fileUrl && assignment.fileUrl.trim() !== '') {
                cleaned.fileUrl = assignment.fileUrl;
              }
              if (assignment.fileType && assignment.fileType.trim() !== '') {
                cleaned.fileType = assignment.fileType;
              }
              
              return cleaned;
            }),
            pdfs: (module.pdfs || []).map((pdf) => {
              const cleaned = { ...pdf };
              if (!cleaned.fileType || cleaned.fileType === '') {
                cleaned.fileType = 'pdf'; // Default to pdf
              }
              if (!cleaned.fileUrl || cleaned.fileUrl === '') {
                delete cleaned.fileUrl;
              }
              return cleaned;
            }),
            videos: (module.videos || []).map((video) => {
              // Debug: Log raw video data
              console.log('Processing video in POST route:', {
                title: video.title,
                videoUrl: video.videoUrl,
                thumbnailUrl: video.thumbnailUrl,
                thumbnailType: video.thumbnailType,
                allVideoKeys: Object.keys(video)
              });
              
              const cleaned = {
                title: video.title || '',
                description: video.description || '',
                order: video.order || 0,
              };
              if (video.videoUrl && video.videoUrl.trim() !== '') {
                cleaned.videoUrl = video.videoUrl;
              }
              if (video.videoType && video.videoType.trim() !== '') {
                cleaned.videoType = video.videoType;
              }
              // Handle thumbnailUrl - check if it exists and is not empty
              if (video.thumbnailUrl !== undefined && video.thumbnailUrl !== null && String(video.thumbnailUrl).trim() !== '') {
                cleaned.thumbnailUrl = String(video.thumbnailUrl).trim();
                console.log('✓ Added thumbnailUrl:', cleaned.thumbnailUrl);
              } else {
                console.log('✗ thumbnailUrl is missing or empty:', video.thumbnailUrl, 'type:', typeof video.thumbnailUrl);
              }
              // Handle thumbnailType - check if it exists and is not empty
              if (video.thumbnailType !== undefined && video.thumbnailType !== null && String(video.thumbnailType).trim() !== '') {
                cleaned.thumbnailType = String(video.thumbnailType).trim();
                console.log('✓ Added thumbnailType:', cleaned.thumbnailType);
              } else {
                console.log('✗ thumbnailType is missing or empty:', video.thumbnailType, 'type:', typeof video.thumbnailType);
              }
              console.log('Final cleaned video:', cleaned);
              return cleaned;
            }),
            externalUrls: (module.externalUrls || []).map((extUrl) => {
              const cleaned = { ...extUrl };
              return cleaned;
            }),
          }));
          
          // Debug: Log cleaned modules with thumbnails
          console.log('=== Cleaned Modules Data (POST) ===');
          parsedModules.forEach((mod, modIdx) => {
            if (mod.videos && mod.videos.length > 0) {
              mod.videos.forEach((vid, vidIdx) => {
                console.log(`Module ${modIdx}, Video ${vidIdx} (cleaned):`, {
                  title: vid.title,
                  videoUrl: vid.videoUrl,
                  thumbnailUrl: vid.thumbnailUrl,
                  thumbnailType: vid.thumbnailType
                });
              });
            }
          });
        } catch (parseError) {
          return res.status(400).json({
            success: false,
            message: 'Invalid modules format',
            error: parseError.message,
          });
        }
      }

      // Parse other array fields - handle both string and array formats (same as tags, no validation)
      let parsedAutoEnroll = [];
      if (autoEnroll) {
        try {
          parsedAutoEnroll = typeof autoEnroll === 'string' ? JSON.parse(autoEnroll) : autoEnroll;
          if (!Array.isArray(parsedAutoEnroll)) {
            parsedAutoEnroll = [];
          }
        } catch (error) {
          parsedAutoEnroll = [];
        }
      }

      let parsedPrerequisites = [];
      if (prerequisites) {
        try {
          parsedPrerequisites = typeof prerequisites === 'string' ? JSON.parse(prerequisites) : prerequisites;
          if (!Array.isArray(parsedPrerequisites)) {
            parsedPrerequisites = [];
          }
        } catch (error) {
          parsedPrerequisites = [];
        }
      }

      let parsedTags = [];
      if (tags) {
        try {
          parsedTags = typeof tags === 'string' ? JSON.parse(tags) : tags;
          if (!Array.isArray(parsedTags)) {
            parsedTags = [];
          }
        } catch (error) {
          parsedTags = [];
        }
      }

      // Determine instructor ID and createdBy
      let instructorId = req.user.id; // Default: logged-in user
      let createdById = req.user.id; // Default: logged-in user
      let courseDepartment = department; // Default: from form (optional)

      // Valid department enum values from Course model
      const validDepartments = ['Computer Science', 'Mathematics', 'Physics', 'Chemistry', 'Biology', 'Engineering', 'Business', 'Administration'];

      // If admin/superadmin is creating the course, use the selected instructor
      if ((req.user.role === 'admin' || req.user.role === 'superadmin') && instructor) {
        // Validate that the instructor ID is a valid ObjectId
        if (mongoose.Types.ObjectId.isValid(instructor)) {
          instructorId = instructor;
          createdById = req.user.id; // Admin who created the course
          // Department is optional for admin-created courses
        } else {
          return res.status(400).json({
            success: false,
            message: 'Invalid instructor ID',
          });
        }
      } else if (req.user.role === 'instructor') {
        // For instructors, both instructor and createdBy are the same
        instructorId = req.user.id;
        createdById = req.user.id;
        // Get department from instructor's profile
        const User = require('../models/User');
        const instructorUser = await User.findById(req.user.id);
        if (!instructorUser || !instructorUser.department) {
          return res.status(400).json({
            success: false,
            message: 'Instructor department not found. Please update your profile.',
          });
        }
        courseDepartment = instructorUser.department;
        // Validate department matches enum
        if (!validDepartments.includes(courseDepartment)) {
          return res.status(400).json({
            success: false,
            message: `Invalid department in instructor profile. Must be one of: ${validDepartments.join(', ')}`,
          });
        }
      }

      // Parse and validate optional co-instructors after instructor is finalized
      const parsedCoInstructors = await parseCoInstructors(coInstructors, instructorId);
      if (parsedCoInstructors.error) {
        return res.status(400).json({
          success: false,
          message: parsedCoInstructors.error,
        });
      }

      // Final validation: ensure department is valid if provided
      if (courseDepartment && !validDepartments.includes(courseDepartment)) {
        console.warn(`Invalid department value: ${courseDepartment}. Valid values: ${validDepartments.join(', ')}`);
        // For backward compatibility, we'll allow it but log a warning
        // You can uncomment the return statement below to enforce strict validation
        // return res.status(400).json({
        //   success: false,
        //   message: `Invalid department. Must be one of: ${validDepartments.join(', ')}`,
        // });
      }

      // Create course with all fields
      const courseData = {
        name,
        code,
        description,
        category,
        level,
        duration,
        instructor: instructorId,
        coInstructors: parsedCoInstructors.ids || [],
        createdBy: createdById, // Track who created the course
        thumbnail: thumbnailUrl,
        certificateTemplate: certificateTemplateUrl,
        maxEnrollment: courseMaxEnrollment,
        enrollmentType,
        status,
        certificate: certificate === 'true' || certificate === true,
        autoEnroll: parsedAutoEnroll,
        prerequisites: parsedPrerequisites,
        tags: parsedTags,
        modules: parsedModules,
      };

      // Only include department if it's provided (for instructor-created courses)
      if (courseDepartment) {
        courseData.department = courseDepartment;
      }

      // Log course data being saved (excluding sensitive data)
      console.log('Creating course with data:', {
        name: courseData.name,
        code: courseData.code,
        category: courseData.category,
        level: courseData.level,
        duration: courseData.duration,
        department: courseData.department,
        instructor: courseData.instructor,
        maxEnrollment: courseData.maxEnrollment,
        enrollmentType: courseData.enrollmentType,
        status: courseData.status,
        certificate: courseData.certificate,
        hasThumbnail: !!courseData.thumbnail,
        hasCertificateTemplate: !!courseData.certificateTemplate,
        autoEnrollCount: courseData.autoEnroll?.length || 0,
        prerequisitesCount: courseData.prerequisites?.length || 0,
        tagsCount: courseData.tags?.length || 0,
        modulesCount: courseData.modules?.length || 0,
      });

      // Debug: Log course data before saving
      console.log('=== Course Data Before Save ===');
      if (courseData.modules && courseData.modules.length > 0) {
        courseData.modules.forEach((mod, modIdx) => {
          if (mod.videos && mod.videos.length > 0) {
            mod.videos.forEach((vid, vidIdx) => {
              console.log(`Module ${modIdx}, Video ${vidIdx} (final):`, {
                title: vid.title,
                videoUrl: vid.videoUrl,
                thumbnailUrl: vid.thumbnailUrl,
                thumbnailType: vid.thumbnailType
              });
            });
          }
        });
      }
      
      const course = await Course.create(courseData);
      
      // Debug: Log saved course to verify thumbnails
      console.log('=== Saved Course Data ===');
      if (course.modules && course.modules.length > 0) {
        course.modules.forEach((mod, modIdx) => {
          if (mod.videos && mod.videos.length > 0) {
            mod.videos.forEach((vid, vidIdx) => {
              console.log(`Module ${modIdx}, Video ${vidIdx} (saved):`, {
                title: vid.title,
                videoUrl: vid.videoUrl,
                thumbnailUrl: vid.thumbnailUrl,
                thumbnailType: vid.thumbnailType
              });
            });
          }
        });
      }

      // Populate instructor and createdBy for response (with error handling)
      try {
        await course.populate('instructor', 'firstName lastName email');
      } catch (populateError) {
        console.warn('Error populating instructor:', populateError.message);
      }

      try {
        await course.populate('coInstructors', 'firstName lastName email');
      } catch (populateError) {
        console.warn('Error populating coInstructors:', populateError.message);
      }
      
      try {
        if (course.createdBy) {
          await course.populate('createdBy', 'firstName lastName email');
        }
      } catch (populateError) {
        console.warn('Error populating createdBy:', populateError.message);
      }
      
      // Prerequisites is now stored as strings (like tags), no need to populate

      // Log activity for instructors
      // For instructors, instructorId is always set to req.user.id (line 577), so we can check directly
      if (req.user.role === 'instructor') {
        await logInstructorActivity(
          req.user.id,
          'Course Created',
          `Created course "${course.name}"`,
          { courseId: course._id, courseName: course.name }
        );
      }

      // Verify all fields were saved
      const savedCourseData = {
        _id: course._id,
        name: course.name,
        code: course.code,
        description: course.description,
        category: course.category,
        level: course.level,
        duration: course.duration,
        department: course.department,
        instructor: course.instructor,
        coInstructors: course.coInstructors,
        createdBy: course.createdBy,
        thumbnail: course.thumbnail,
        certificateTemplate: course.certificateTemplate,
        price: course.price,
        maxEnrollment: course.maxEnrollment,
        enrollmentType: course.enrollmentType,
        status: course.status,
        certificate: course.certificate,
        autoEnroll: course.autoEnroll,
        prerequisites: course.prerequisites,
        tags: course.tags,
        modules: course.modules,
        enrollmentCount: course.enrollmentCount,
        createdAt: course.createdAt,
        updatedAt: course.updatedAt,
      };

      console.log('Course created successfully with all fields saved');

      res.status(201).json({
        success: true,
        message: 'Course created successfully',
        data: {
          course: savedCourseData,
        },
      });
    } catch (error) {
      console.error('Create course error:', error);
      console.error('Error stack:', error.stack);
      
      // Handle duplicate key error
      if (error.code === 11000) {
        return res.status(400).json({
          success: false,
          message: 'Course code already exists',
        });
      }

      // Handle validation errors
      if (error.name === 'ValidationError') {
        const validationErrors = Object.values(error.errors).map(err => err.message);
        return res.status(400).json({
          success: false,
          message: 'Validation error',
          errors: validationErrors,
        });
      }

      res.status(500).json({
        success: false,
        message: 'Server error during course creation',
        error: error.message,
        ...(process.env.NODE_ENV === 'development' && { stack: error.stack }),
      });
    }
  }
);

// @route   POST /api/courses/import-from-superadmin/:superAdminCourseId
// @desc    Import a course from SuperAdminCourse (creates independent copy)
// @access  Private (Admin only)
router.post(
  '/import-from-superadmin/:superAdminCourseId',
  protect,
  authorize('admin', 'superadmin'),
  upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'certificateTemplate', maxCount: 1 }
  ]),
  async (req, res) => {
    try {
      const SuperAdminCourse = require('../models/SuperAdminCourse');
      const Module = require('../models/Module');
      const User = require('../models/User');

      // Fetch the SuperAdminCourse with fully populated modules
      // First, get the course with module references
      const superAdminCourse = await SuperAdminCourse.findById(req.params.superAdminCourseId)
        .populate('createdBy', 'name email');

      if (!superAdminCourse) {
        return res.status(404).json({
          success: false,
          message: 'Super Admin course not found',
        });
      }

      // Now fetch all modules with their children fully populated
      const Video = require('../models/Video');
      const Document = require('../models/Document');
      
      console.log('=== Fetching Modules ===');
      console.log('SuperAdminCourse modules array:', superAdminCourse.modules);
      console.log('Modules type:', typeof superAdminCourse.modules);
      console.log('Is array:', Array.isArray(superAdminCourse.modules));
      
      const populatedModules = [];
      if (superAdminCourse.modules && superAdminCourse.modules.length > 0) {
        for (let idx = 0; idx < superAdminCourse.modules.length; idx++) {
          const moduleId = superAdminCourse.modules[idx];
          console.log(`\nFetching module ${idx + 1}:`, moduleId);
          console.log('Module ID type:', typeof moduleId);
          console.log('Is ObjectId:', mongoose.Types.ObjectId.isValid(moduleId));
          
          // Handle both ObjectId and string formats
          const moduleIdToFind = mongoose.Types.ObjectId.isValid(moduleId) 
            ? (typeof moduleId === 'string' ? new mongoose.Types.ObjectId(moduleId) : moduleId)
            : moduleId;
          
          const module = await Module.findById(moduleIdToFind);
          if (!module) {
            console.log(`  Module ${idx + 1} not found in database`);
            continue;
          }
          
          console.log(`  Module found: ${module.title || 'no title'}`);
          console.log(`  Module children count: ${module.children?.length || 0}`);
          console.log(`  Module children:`, module.children ? JSON.stringify(module.children.slice(0, 2), null, 2) : 'none');
          
          // Populate videoId and documentId for each child
          const populatedChildren = [];
          if (module.children && Array.isArray(module.children) && module.children.length > 0) {
            console.log(`  Processing ${module.children.length} children...`);
            for (let childIdx = 0; childIdx < module.children.length; childIdx++) {
              const child = module.children[childIdx];
              console.log(`    Child ${childIdx + 1}: type=${child.type}, title=${child.title}`);
              
              const childObj = child.toObject ? child.toObject() : (typeof child === 'object' ? child : {});
              const populatedChild = { ...childObj };
              
              // Populate videoId if it exists
              if (child.videoId) {
                console.log(`      Has videoId: ${child.videoId}`);
                // Check if it's already a populated object (has videoUrl property)
                if (typeof child.videoId === 'object' && child.videoId.videoUrl) {
                  populatedChild.videoId = child.videoId.toObject ? child.videoId.toObject() : child.videoId;
                  console.log(`      Video already populated: ${populatedChild.videoId.videoUrl}`);
                } else if (mongoose.Types.ObjectId.isValid(child.videoId)) {
                  // It's an ObjectId, fetch the video
                  const video = await Video.findById(child.videoId);
                  if (video) {
                    populatedChild.videoId = video.toObject ? video.toObject() : video;
                    console.log(`      Video fetched: ${populatedChild.videoId.videoUrl}`);
                  } else {
                    console.log(`      Video not found for ID: ${child.videoId}`);
                  }
                }
              }
              
              // Populate documentId if it exists
              if (child.documentId) {
                console.log(`      Has documentId: ${child.documentId}`);
                // Check if it's already a populated object (has fileUrl property)
                if (typeof child.documentId === 'object' && child.documentId.fileUrl) {
                  populatedChild.documentId = child.documentId.toObject ? child.documentId.toObject() : child.documentId;
                  console.log(`      Document already populated: ${populatedChild.documentId.fileUrl}`);
                } else if (mongoose.Types.ObjectId.isValid(child.documentId)) {
                  // It's an ObjectId, fetch the document
                  const document = await Document.findById(child.documentId);
                  if (document) {
                    populatedChild.documentId = document.toObject ? document.toObject() : document;
                    console.log(`      Document fetched: ${populatedChild.documentId.fileUrl}`);
                  } else {
                    console.log(`      Document not found for ID: ${child.documentId}`);
                  }
                }
              }
              
              populatedChildren.push(populatedChild);
            }
          } else {
            console.log(`  Module has no children or empty children array`);
          }
          
          // Create module object with populated children - ensure it's a plain object
          const moduleObj = module.toObject ? module.toObject() : (typeof module === 'object' ? JSON.parse(JSON.stringify(module)) : module);
          
          // Create a plain JavaScript object to avoid Mongoose document issues
          const plainModule = {
            _id: moduleObj._id,
            id: moduleObj.id,
            title: moduleObj.title || '',
            description: moduleObj.description || '',
            order: moduleObj.order !== undefined ? moduleObj.order : idx,
            children: populatedChildren, // Use the populated children we just created
            createdBy: moduleObj.createdBy,
            updatedBy: moduleObj.updatedBy,
            status: moduleObj.status,
            createdAt: moduleObj.createdAt,
            updatedAt: moduleObj.updatedAt,
          };
          
          console.log(`  Final module object - title: ${plainModule.title}, children: ${plainModule.children.length}`);
          populatedModules.push(plainModule);
        }
      } else {
        console.log('No modules found in SuperAdminCourse');
      }
      
      // Don't assign back to superAdminCourse - work with populatedModules directly
      // superAdminCourse is a Mongoose document and might not preserve the structure
      console.log('\n=== After Module Population ===');
      console.log('Populated modules count:', populatedModules.length);
      if (populatedModules.length > 0) {
        console.log('First module title:', populatedModules[0]?.title);
        console.log('First module children count:', populatedModules[0]?.children?.length || 0);
        if (populatedModules[0]?.children?.length > 0) {
          console.log('First child type:', populatedModules[0].children[0]?.type);
        }
      }

      // Get instructor ID (from request body) - optional for imported courses
      const instructor = req.body.instructor;
      let instructorId = null;

      // Debug log
      console.log('=== Import Course Debug ===');
      console.log('Instructor from body:', instructor);
      console.log('User role:', req.user.role);
      console.log('User ID:', req.user.id);
      console.log('SuperAdminCourse ID:', req.params.superAdminCourseId);

      // Instructor is optional - admin can set it later when editing
      if (instructor && instructor.trim() !== '') {
        if (!mongoose.Types.ObjectId.isValid(instructor)) {
          return res.status(400).json({
            success: false,
            message: `Invalid instructor ID format: ${instructor}`,
          });
        }

        const instructorUser = await User.findById(instructor);
        if (!instructorUser) {
          return res.status(400).json({
            success: false,
            message: `Instructor with ID ${instructor} not found`,
          });
        }
        
        if (instructorUser.role !== 'instructor' && instructorUser.role !== 'admin') {
          return res.status(400).json({
            success: false,
            message: `User with ID ${instructor} has role '${instructorUser.role}'. Must be 'instructor' or 'admin'.`,
          });
        }
        
        instructorId = instructor;
      } else {
        // No instructor provided - set to null (admin will select later when editing)
        instructorId = null;
        console.log('No instructor provided - will be set to null (admin can select later)');
      }

      console.log('Final instructor ID:', instructorId);

      // Check if this admin has already imported this course
      const existingImport = await Course.findOne({
        superAdminCourseId: superAdminCourse._id,
        importedBy: req.user.id,
      });

      if (existingImport) {
        return res.status(400).json({
          success: false,
          message: 'You have already imported this course',
        });
      }

      // Generate unique course code (append admin ID to avoid conflicts)
      let courseCode = superAdminCourse.code;
      const adminIdShort = req.user.id.toString().substring(0, 6);
      let codeSuffix = `_${adminIdShort}`;
      let counter = 1;

      // Check if code already exists, if so append counter
      while (await Course.findOne({ code: courseCode })) {
        courseCode = `${superAdminCourse.code}_${adminIdShort}_${counter}`;
        counter++;
      }

      // Convert Module references to embedded module format
      // Use populatedModules directly instead of superAdminCourse.modules
      const embeddedModules = [];

      console.log('=== Converting Modules to Embedded Format ===');
      console.log('Number of modules:', populatedModules.length);

      if (populatedModules && populatedModules.length > 0) {
        for (let i = 0; i < populatedModules.length; i++) {
          const moduleRef = populatedModules[i];
          
          console.log(`\nProcessing Module ${i + 1}:`);
          console.log('Module title:', moduleRef.title);
          console.log('Module children count:', moduleRef.children?.length || 0);
          
          // Ensure title is not empty - use a default if missing
          const moduleTitle = moduleRef.title && moduleRef.title.trim() !== '' 
            ? moduleRef.title.trim() 
            : `Module ${embeddedModules.length + 1}`;
          
          const embeddedModule = {
            title: moduleTitle,
            description: moduleRef.description || '',
            order: moduleRef.order !== undefined && moduleRef.order !== null ? moduleRef.order : embeddedModules.length,
            lessons: [],
            pdfs: [],
            videos: [],
            quizzes: [],
            assignments: [],
            externalUrls: [],
          };

          // Convert children to embedded format
          if (moduleRef.children && Array.isArray(moduleRef.children) && moduleRef.children.length > 0) {
            console.log(`  Processing ${moduleRef.children.length} children...`);
            for (let j = 0; j < moduleRef.children.length; j++) {
              const child = moduleRef.children[j];
              console.log(`    Child ${j + 1}: type=${child.type}, title=${child.title}`);
              if (child.type === 'text' || child.type === 'lesson') {
                embeddedModule.lessons.push({
                  title: child.title || '',
                  description: child.description || '',
                  content: child.content || '',
                  fileUrl: child.documentId?.fileUrl || '',
                  fileType: child.documentId?.fileType || 'text',
                  duration: '',
                  order: child.order || 0,
                });
              } else if (child.type === 'document') {
                // Documents can have fileUrl embedded directly OR in documentId reference
                let fileUrl = '';
                let fileType = 'pdf';
                let docTitle = child.title || '';
                let docDescription = child.description || '';
                
                if (child.documentId) {
                  // Referenced document
                  const document = child.documentId;
                  fileUrl = document.fileUrl || '';
                  fileType = document.fileType || 'pdf';
                  docTitle = child.title || document.title || '';
                  docDescription = child.description || document.description || '';
                  console.log(`      Document (referenced) found: ${fileUrl || 'no URL'}`);
                } else if (child.fileUrl) {
                  // Embedded document - fileUrl is directly in child
                  fileUrl = child.fileUrl;
                  fileType = child.fileType || 'pdf';
                  console.log(`      Document (embedded) found: ${fileUrl}`);
                } else {
                  console.log(`      Document type but no documentId or fileUrl`);
                  continue; // Skip this child if no file data
                }
                
                if (fileUrl) {
                  embeddedModule.pdfs.push({
                    title: docTitle,
                    description: docDescription,
                    fileUrl: fileUrl,
                    fileType: fileType,
                    order: child.order || 0,
                  });
                }
              } else if (child.type === 'video') {
                // Videos can have videoUrl embedded directly OR in videoId reference
                let videoUrl = '';
                let thumbnailUrl = '';
                let videoTitle = child.title || '';
                let videoDescription = child.description || '';
                
                if (child.videoId) {
                  // Referenced video
                  const video = child.videoId;
                  videoUrl = video.videoUrl || '';
                  thumbnailUrl = video.thumbnail || '';
                  videoTitle = child.title || video.title || '';
                  videoDescription = child.description || video.description || '';
                  console.log(`      Video (referenced) found: ${videoUrl || 'no URL'}`);
                } else if (child.videoUrl) {
                  // Embedded video - videoUrl is directly in child
                  videoUrl = child.videoUrl;
                  thumbnailUrl = child.thumbnail || child.thumbnailUrl || '';
                  console.log(`      Video (embedded) found: ${videoUrl}`);
                } else {
                  console.log(`      Video type but no videoId or videoUrl`);
                  continue; // Skip this child if no video data
                }
                
                if (videoUrl) {
                  embeddedModule.videos.push({
                    title: videoTitle,
                    description: videoDescription,
                    videoUrl: videoUrl,
                    videoType: child.videoType || '',
                    thumbnailUrl: thumbnailUrl,
                    thumbnailType: child.thumbnailType || '',
                    order: child.order || 0,
                  });
                }
              } else if (child.type === 'quiz') {
                // Convert quizData to quiz schema format
                // Quiz data can be in child.quizData OR embedded directly in child
                const quizData = child.quizData || {};
                console.log(`      Quiz found - checking for data...`);
                console.log(`        Has quizData object: ${!!child.quizData}`);
                console.log(`        Child keys: ${Object.keys(child).join(', ')}`);
                
                // Create quiz even if quizData is null - use child properties directly
                const quizFileUrl = quizData.fileUrl || child.fileUrl || '';
                const quizFileType = quizData.fileType || child.fileType || '';
                
                const quizObj = {
                  title: child.title || '',
                  description: child.description || '',
                  questions: quizData.questions || child.questions || [],
                  instructions: quizData.instructions || child.instructions || '',
                  duration: quizData.duration || child.duration || null,
                  timeLimit: quizData.timeLimit || child.timeLimit || null,
                  maxAttempts: quizData.maxAttempts || child.maxAttempts || null,
                  totalPoints: quizData.totalPoints || child.totalPoints || null,
                  dueDate: (quizData.dueDate || child.dueDate) ? new Date(quizData.dueDate || child.dueDate) : null,
                  gradingType: quizData.gradingType || child.gradingType || '',
                  passingScore: quizData.passingScore || child.passingScore || 70,
                  order: child.order || 0,
                };
                
                // Only add fileUrl and fileType if they have valid values
                if (quizFileUrl && quizFileUrl.trim() !== '') {
                  quizObj.fileUrl = quizFileUrl;
                }
                if (quizFileType && quizFileType.trim() !== '') {
                  quizObj.fileType = quizFileType;
                }
                
                embeddedModule.quizzes.push(quizObj);
                console.log(`      Quiz added with ${(quizData.questions || child.questions || []).length} questions`);
              } else if (child.type === 'assignment') {
                // Convert assignmentData to assignment schema format
                // Assignment data can be in child.assignmentData OR embedded directly in child
                const assignmentData = child.assignmentData || {};
                console.log(`      Assignment found - checking for data...`);
                console.log(`        Has assignmentData object: ${!!child.assignmentData}`);
                console.log(`        Child keys: ${Object.keys(child).join(', ')}`);
                
                // Create assignment even if assignmentData is null - use child properties directly
                const assignmentFileUrl = assignmentData.fileUrl || child.fileUrl || '';
                const assignmentFileType = assignmentData.fileType || child.fileType || '';
                
                const assignmentObj = {
                  title: child.title || '',
                  description: child.description || '',
                  instructions: assignmentData.instructions || child.instructions || '',
                  dueDate: (assignmentData.dueDate || child.dueDate) ? new Date(assignmentData.dueDate || child.dueDate) : null,
                  maxPoints: assignmentData.maxPoints || child.maxPoints || null,
                  submissionType: assignmentData.submissionType || child.submissionType || ['text', 'file'],
                  gradingRubric: assignmentData.gradingRubric || child.gradingRubric || [],
                  maxScore: assignmentData.maxScore || child.maxScore || null,
                  order: child.order || 0,
                };
                
                // Only add fileUrl and fileType if they have valid values
                if (assignmentFileUrl && assignmentFileUrl.trim() !== '') {
                  assignmentObj.fileUrl = assignmentFileUrl;
                }
                if (assignmentFileType && assignmentFileType.trim() !== '') {
                  assignmentObj.fileType = assignmentFileType;
                }
                
                embeddedModule.assignments.push(assignmentObj);
                console.log(`      Assignment added`);
              } else if (child.type === 'link') {
                if (child.url) {
                  console.log(`      Link found: ${child.url}`);
                  embeddedModule.externalUrls.push({
                    title: child.title || '',
                    description: child.description || '',
                    url: child.url || '',
                    order: child.order || 0,
                  });
                } else {
                  console.log(`      Link type but no URL`);
                }
              } else {
                console.log(`    Child ${j + 1}: Unknown or unhandled type: ${child.type}`);
              }
            }
            console.log(`  Module ${i + 1} conversion complete:`);
            console.log(`    Lessons: ${embeddedModule.lessons.length}`);
            console.log(`    PDFs: ${embeddedModule.pdfs.length}`);
            console.log(`    Videos: ${embeddedModule.videos.length}`);
            console.log(`    Quizzes: ${embeddedModule.quizzes.length}`);
            console.log(`    Assignments: ${embeddedModule.assignments.length}`);
            console.log(`    External URLs: ${embeddedModule.externalUrls.length}`);
          } else {
            console.log(`  Module ${i + 1} has no children or empty children array`);
          }

          embeddedModules.push(embeddedModule);
        }
      }
      
      console.log(`\nTotal embedded modules created: ${embeddedModules.length}`);

      // Get duration from request or use default
      const duration = req.body.duration || '4 weeks';

      // Handle price
      const price = req.body.price !== undefined && req.body.price !== null && req.body.price !== ''
        ? parseFloat(req.body.price)
        : null;

      // Handle maxEnrollment
      const maxEnrollment = req.body.maxEnrollment !== undefined && req.body.maxEnrollment !== null && req.body.maxEnrollment !== ''
        ? parseInt(req.body.maxEnrollment)
        : null;

      // Upload thumbnail if provided, otherwise use SuperAdminCourse thumbnail
      let thumbnailUrl = superAdminCourse.thumbnail;
      if (req.files && req.files.thumbnail && req.files.thumbnail[0]) {
        try {
          const result = await uploadFileToCloudinary(
            req.files.thumbnail[0].buffer,
            'lms-courses/thumbnails',
            'image'
          );
          thumbnailUrl = result.secure_url;
        } catch (uploadError) {
          console.error('Error uploading thumbnail:', uploadError);
          // Keep using SuperAdminCourse thumbnail if upload fails
        }
      }

      // Upload certificate template if provided, otherwise use SuperAdminCourse template
      let certificateTemplateUrl = superAdminCourse.certificateTemplate;
      if (req.files && req.files.certificateTemplate && req.files.certificateTemplate[0]) {
        try {
          const file = req.files.certificateTemplate[0];
          const resourceType = file.mimetype === 'application/pdf' ? 'raw' : 'image';
          const result = await uploadFileToCloudinary(
            file.buffer,
            'lms-courses/certificates',
            resourceType
          );
          certificateTemplateUrl = result.secure_url;
        } catch (uploadError) {
          console.error('Error uploading certificate template:', uploadError);
          // Keep using SuperAdminCourse template if upload fails
        }
      }

      // Create the course as an independent copy
      const courseData = {
        name: superAdminCourse.name,
        code: courseCode,
        description: superAdminCourse.description,
        category: superAdminCourse.category,
        level: superAdminCourse.level,
        duration: duration,
        instructor: instructorId || null, // Allow null for imported courses
        createdBy: req.user.id,
        thumbnail: thumbnailUrl,
        certificateTemplate: certificateTemplateUrl,
        price: price,
        maxEnrollment: maxEnrollment,
        enrollmentType: req.body.enrollmentType || 'Open',
        status: req.body.status || 'Draft',
        certificate: superAdminCourse.certificate || false,
        modules: embeddedModules,
        // Import tracking fields
        importedFromSuperAdmin: true,
        superAdminCourseId: superAdminCourse._id,
        importedBy: req.user.id,
        importedAt: new Date(),
      };

      const course = await Course.create(courseData);

      // Populate for response
      await course.populate('instructor', 'firstName lastName email');
      await course.populate('createdBy', 'firstName lastName email');
      await course.populate('superAdminCourseId', 'name code');

      // Create notification for super admin
      try {
        const ImportCourseNotification = require('../models/ImportCourseNotification');
        const User = require('../models/User');
        
        // Get admin name
        const adminUser = await User.findById(req.user.id).select('firstName lastName email');
        const adminName = adminUser ? `${adminUser.firstName || ''} ${adminUser.lastName || ''}`.trim() || adminUser.email : 'Admin';

        // Create notification
        const notification = await ImportCourseNotification.create({
          title: 'Course Imported',
          description: `Course "${course.name}" (${course.code}) has been imported by ${adminName}`,
          courseId: course._id,
          courseName: course.name,
          courseCode: course.code,
          importedBy: req.user.id,
          importedByName: adminName,
          superAdminCourseId: superAdminCourse._id,
          isRead: false,
        });

        // Emit notification via Socket.IO to super admin
        const { getIO } = require('../socket/socketInstance');
        const io = getIO();
        if (io) {
          // Find all super admin users
          const superAdmins = await User.find({ role: 'superadmin' }).select('_id');
          
          const notificationData = {
            id: notification._id.toString(),
            title: notification.title,
            description: notification.description,
            courseId: course._id.toString(),
            courseName: course.name,
            courseCode: course.code,
            importedBy: req.user.id.toString(),
            importedByName: adminName,
            isRead: false,
            createdAt: notification.createdAt,
          };

          // Emit to all super admin users
          superAdmins.forEach((superAdmin) => {
            try {
              const superAdminIdStr = superAdmin._id.toString();
              io.to(`user:${superAdminIdStr}`).emit('import_course_notification', notificationData);
            } catch (err) {
              console.error(`Error emitting notification to super admin ${superAdmin._id}:`, err);
            }
          });
        }
      } catch (notificationError) {
        // Log error but don't fail the import
        console.error('Error creating import course notification:', notificationError);
      }

      res.status(201).json({
        success: true,
        message: 'Course imported successfully',
        data: {
          course,
        },
      });
    } catch (error) {
      console.error('Import course from super admin error:', error);
      console.error('Error stack:', error.stack);

      // Handle duplicate key error
      if (error.code === 11000) {
        return res.status(400).json({
          success: false,
          message: 'Course code already exists. Please try again.',
        });
      }

      // Handle validation errors
      if (error.name === 'ValidationError') {
        const validationErrors = Object.values(error.errors).map(err => err.message);
        return res.status(400).json({
          success: false,
          message: 'Validation error',
          errors: validationErrors,
        });
      }

      res.status(500).json({
        success: false,
        message: 'Server error during course import',
        error: error.message,
        ...(process.env.NODE_ENV === 'development' && { stack: error.stack }),
      });
    }
  }
);

// @route   POST /api/courses/bulk-import
// @desc    Bulk import courses from JSON file
// @access  Private (Admin only)
router.post(
  '/bulk-import',
  protect,
  authorize('admin', 'superadmin'),
  async (req, res) => {
    try {
      const { courses } = req.body;

      if (!courses || !Array.isArray(courses) || courses.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Courses array is required and must not be empty',
        });
      }

      const results = [];
      let successful = 0;
      let failed = 0;

      // Process each course
      for (let i = 0; i < courses.length; i++) {
        const courseData = courses[i];
        const rowNum = i + 1; // 1-indexed for display

        try {
          // Validate required fields
          if (!courseData.name || !courseData.code || !courseData.description || 
              !courseData.category || !courseData.level || !courseData.duration || 
              !courseData.enrollmentType || !courseData.status) {
            results.push({
              row: rowNum,
              code: courseData.code || 'N/A',
              status: 'failed',
              error: 'Missing required fields (name, code, description, category, level, duration, enrollmentType, or status)',
            });
            failed++;
            continue;
          }

          // Validate enum values
          const validLevels = ['Beginner', 'Intermediate', 'Advanced'];
          if (!validLevels.includes(courseData.level)) {
            results.push({
              row: rowNum,
              code: courseData.code,
              status: 'failed',
              error: 'Invalid level value. Must be: Beginner, Intermediate, or Advanced',
            });
            failed++;
            continue;
          }

          const validEnrollmentTypes = ['Open', 'Restricted', 'Closed'];
          if (!validEnrollmentTypes.includes(courseData.enrollmentType)) {
            results.push({
              row: rowNum,
              code: courseData.code,
              status: 'failed',
              error: 'Invalid enrollmentType value. Must be: Open, Restricted, or Closed',
            });
            failed++;
            continue;
          }

          const validStatuses = ['Draft', 'Published', 'Under Review', 'Archived'];
          if (!validStatuses.includes(courseData.status)) {
            results.push({
              row: rowNum,
              code: courseData.code,
              status: 'failed',
              error: 'Invalid status value. Must be: Draft, Published, Under Review, or Archived',
            });
            failed++;
            continue;
          }

          // Check if course code already exists
          const existingCourse = await Course.findOne({ code: courseData.code.trim() });
          if (existingCourse) {
            results.push({
              row: rowNum,
              code: courseData.code,
              status: 'failed',
              error: 'Course code already exists in database',
            });
            failed++;
            continue;
          }

          // Prepare course data
          const courseDataToCreate = {
            name: courseData.name.trim(),
            code: courseData.code.trim(),
            description: courseData.description.trim(),
            category: courseData.category.trim(),
            level: courseData.level,
            duration: courseData.duration.trim(),
            enrollmentType: courseData.enrollmentType,
            status: courseData.status,
            instructor: null, // Set to null for imported courses
            createdBy: req.user.id,
            importedBy: req.user.id,
            importedAt: new Date(),
            enrollmentCount: 0,
          };

          // Handle optional fields
          if (courseData.maxEnrollment !== undefined && courseData.maxEnrollment !== null && courseData.maxEnrollment !== '') {
            const maxEnrollment = parseInt(courseData.maxEnrollment);
            if (!isNaN(maxEnrollment) && maxEnrollment >= 1) {
              courseDataToCreate.maxEnrollment = maxEnrollment;
            }
          }

          if (courseData.department && courseData.department.trim() !== '') {
            const validDepartments = ['Computer Science', 'Mathematics', 'Physics', 'Chemistry', 'Biology', 'Engineering', 'Business', 'Administration'];
            if (validDepartments.includes(courseData.department.trim())) {
              courseDataToCreate.department = courseData.department.trim();
            }
          }

          if (courseData.certificate !== undefined) {
            courseDataToCreate.certificate = courseData.certificate === true || courseData.certificate === 'true';
          }

          if (courseData.autoEnroll && Array.isArray(courseData.autoEnroll)) {
            courseDataToCreate.autoEnroll = courseData.autoEnroll;
          }

          if (courseData.prerequisites && Array.isArray(courseData.prerequisites)) {
            courseDataToCreate.prerequisites = courseData.prerequisites;
          }

          if (courseData.tags && Array.isArray(courseData.tags)) {
            courseDataToCreate.tags = courseData.tags;
          }

          if (courseData.modules && Array.isArray(courseData.modules)) {
            courseDataToCreate.modules = courseData.modules;
          }

          // Create course
          const course = await Course.create(courseDataToCreate);

          results.push({
            row: rowNum,
            code: course.code,
            status: 'success',
          });
          successful++;

        } catch (error) {
          console.error(`Error creating course at row ${rowNum}:`, error);
          
          let errorMessage = 'Failed to create course';
          if (error.code === 11000) {
            // Duplicate key error
            if (error.keyPattern && error.keyPattern.code) {
              errorMessage = 'Course code already exists in database';
            } else {
              errorMessage = 'Duplicate entry detected';
            }
          } else if (error.message) {
            errorMessage = error.message;
          }

          results.push({
            row: rowNum,
            code: courseData.code || 'N/A',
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
          total: courses.length,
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

// @route   PUT /api/courses/:id/content
// @desc    Update course content (modules, lessons, quizzes, assignments)
// @access  Private (Instructor only)
router.put(
  '/:id/content',
  protect,
  authorize('instructor', 'admin', 'superadmin'),
  requireInstructorPermission('canManageCourses', 'You do not have permission to manage courses'),
  async (req, res) => {
    try {
      const course = await Course.findById(req.params.id);

      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }

      // Check if user is the instructor or admin
      // Allow admin to edit courses with null instructor (imported courses)
      if (req.user.role === 'instructor' && !canInstructorManageCourse(course, req.user.id)) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update this course',
        });
      }
      // Allow admin to edit courses without instructor (imported courses)
      if (req.user.role === 'instructor' && !canInstructorManageCourse(course, req.user.id)) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update this course',
        });
      }

      const { modules } = req.body;

      if (modules) {
        let parsedModules = [];
        try {
          parsedModules = typeof modules === 'string' ? JSON.parse(modules) : modules;
          
          console.log('Received modules for update:', JSON.stringify(parsedModules, null, 2));
          
          // Clean up modules - remove empty fileType fields but KEEP valid fileUrls
          parsedModules = parsedModules.map((module) => {
            const cleanedModule = {
              title: module.title || '',
              description: module.description || '',
              learningObjectives: module.learningObjectives || [],
              order: module.order || 0,
            };
            // Preserve module _id if it exists (check both _id and id)
            if (module._id) {
              cleanedModule._id = typeof module._id === 'string' ? new mongoose.Types.ObjectId(module._id) : module._id;
            } else if (module.id && mongoose.Types.ObjectId.isValid(module.id)) {
              cleanedModule._id = new mongoose.Types.ObjectId(module.id);
            }
            
            cleanedModule.lessons = (module.lessons || []).map((lesson) => {
              const cleaned = {
                title: lesson.title || '',
                description: lesson.description || '',
                content: lesson.content || '',
                duration: lesson.duration || '',
                order: lesson.order || 0,
              };
              // Preserve lesson _id if it exists
              if (lesson._id) {
                cleaned._id = typeof lesson._id === 'string' ? new mongoose.Types.ObjectId(lesson._id) : lesson._id;
              } else if (lesson.id && mongoose.Types.ObjectId.isValid(lesson.id)) {
                cleaned._id = new mongoose.Types.ObjectId(lesson.id);
              }
              // Keep fileUrl and fileType if they exist and are not empty
              if (lesson.fileUrl && lesson.fileUrl.trim() !== '') {
                cleaned.fileUrl = lesson.fileUrl;
              }
              if (lesson.fileType && lesson.fileType.trim() !== '') {
                cleaned.fileType = lesson.fileType;
              }
              return cleaned;
            });
            
            cleanedModule.quizzes = (module.quizzes || []).map((quiz) => {
              const cleaned = {
                title: quiz.title || '',
                description: quiz.description || '',
                order: quiz.order || 0,
              };
              // Preserve quiz _id if it exists
              if (quiz._id) {
                cleaned._id = typeof quiz._id === 'string' ? new mongoose.Types.ObjectId(quiz._id) : quiz._id;
              } else if (quiz.id && mongoose.Types.ObjectId.isValid(quiz.id)) {
                cleaned._id = new mongoose.Types.ObjectId(quiz.id);
              }
              
              // Preserve instructions if provided
              if (quiz.instructions !== undefined && quiz.instructions !== null && String(quiz.instructions).trim() !== '') {
                cleaned.instructions = String(quiz.instructions).trim();
              }
              
              // Preserve duration if provided
              if (quiz.duration !== undefined && quiz.duration !== null) {
                cleaned.duration = typeof quiz.duration === 'number' ? quiz.duration : parseInt(quiz.duration, 10);
              }
              
              // Preserve timeLimit if provided
              if (quiz.timeLimit !== undefined && quiz.timeLimit !== null) {
                cleaned.timeLimit = typeof quiz.timeLimit === 'number' ? quiz.timeLimit : parseInt(quiz.timeLimit, 10);
              }
              
              // Preserve maxAttempts - null means unlimited attempts
              if (quiz.maxAttempts !== undefined) {
                if (quiz.maxAttempts === null || quiz.maxAttempts === '') {
                  cleaned.maxAttempts = null; // null means unlimited
                } else {
                  cleaned.maxAttempts = typeof quiz.maxAttempts === 'number' ? quiz.maxAttempts : parseInt(quiz.maxAttempts, 10);
                }
              }
              
              // Preserve totalPoints if provided
              if (quiz.totalPoints !== undefined && quiz.totalPoints !== null) {
                cleaned.totalPoints = typeof quiz.totalPoints === 'number' ? quiz.totalPoints : parseInt(quiz.totalPoints, 10);
              }
              
              // Preserve dueDate if provided
              if (quiz.dueDate !== undefined && quiz.dueDate !== null && quiz.dueDate !== '') {
                cleaned.dueDate = new Date(quiz.dueDate);
              }
              
              // Preserve gradingType if provided
              if (quiz.gradingType !== undefined && quiz.gradingType !== null && String(quiz.gradingType).trim() !== '') {
                cleaned.gradingType = String(quiz.gradingType).trim();
              }
              
              // Preserve passingScore if provided
              if (quiz.passingScore !== undefined && quiz.passingScore !== null) {
                cleaned.passingScore = typeof quiz.passingScore === 'number' ? quiz.passingScore : parseInt(quiz.passingScore, 10);
              }
              
              // Preserve allowLateSubmission if provided
              if (quiz.allowLateSubmission !== undefined) {
                cleaned.allowLateSubmission = Boolean(quiz.allowLateSubmission);
              }
              
              // Preserve fileUrl and fileType if provided
              if (quiz.fileUrl && quiz.fileUrl.trim() !== '') {
                cleaned.fileUrl = quiz.fileUrl;
              }
              if (quiz.fileType && quiz.fileType.trim() !== '') {
                cleaned.fileType = quiz.fileType;
              }
              
              // Transform questions array to match schema
              if (quiz.questions && Array.isArray(quiz.questions)) {
                cleaned.questions = quiz.questions.map((q) => {
                  const transformedQuestion = {
                    question: q.question || q.text || '', // Support both 'question' and 'text' field
                    options: q.options || [],
                  };
                  // Preserve question _id if it exists
                  if (q._id) {
                    transformedQuestion._id = typeof q._id === 'string' ? new mongoose.Types.ObjectId(q._id) : q._id;
                  } else if (q.id && mongoose.Types.ObjectId.isValid(q.id)) {
                    transformedQuestion._id = new mongoose.Types.ObjectId(q.id);
                  }

                  // Transform question type from frontend format (multiple_choice, true_false) to backend format (multiple-choice, true-false)
                  if (q.type) {
                    if (q.type === 'multiple_choice') {
                      transformedQuestion.type = 'multiple-choice';
                    } else if (q.type === 'true_false') {
                      transformedQuestion.type = 'true-false';
                    } else if (q.type === 'multiple-choice' || q.type === 'true-false') {
                      // Already in correct format
                      transformedQuestion.type = q.type;
                    } else {
                      // Default to multiple-choice if invalid type
                      transformedQuestion.type = 'multiple-choice';
                    }
                  } else {
                    // Default to multiple-choice if type is not provided
                    transformedQuestion.type = 'multiple-choice';
                  }

                  // Transform correctAnswer to number (index)
                  if (q.correctAnswer !== undefined && q.correctAnswer !== null) {
                    if (typeof q.correctAnswer === 'number') {
                      transformedQuestion.correctAnswer = q.correctAnswer;
                    } else if (typeof q.correctAnswer === 'string') {
                      // For true/false questions, convert "True"/"False" to index
                      if (q.options && Array.isArray(q.options)) {
                        const index = q.options.findIndex(opt =>
                          opt.toString().toLowerCase() === q.correctAnswer.toString().toLowerCase()
                        );
                        transformedQuestion.correctAnswer = index >= 0 ? index : 0;
                      } else {
                        // Try to parse as number
                        const parsed = parseInt(q.correctAnswer, 10);
                        transformedQuestion.correctAnswer = isNaN(parsed) ? 0 : parsed;
                      }
                    } else {
                      transformedQuestion.correctAnswer = 0;
                    }
                  } else {
                    transformedQuestion.correctAnswer = 0;
                  }

                  // Preserve points if provided
                  if (q.points !== undefined && q.points !== null) {
                    transformedQuestion.points = typeof q.points === 'number' ? q.points : parseInt(q.points, 10);
                  } else {
                    transformedQuestion.points = 1; // Default to 1 point
                  }

                  return transformedQuestion;
                });
              }
              
              return cleaned;
            });
            
            cleanedModule.assignments = (module.assignments || []).map((assignment) => {
              const cleaned = {
                title: assignment.title || '',
                description: assignment.description || '',
                instructions: assignment.instructions || '',
                order: assignment.order || 0,
              };
              // Preserve assignment _id if it exists
              if (assignment._id) {
                cleaned._id = typeof assignment._id === 'string' ? new mongoose.Types.ObjectId(assignment._id) : assignment._id;
              } else if (assignment.id && mongoose.Types.ObjectId.isValid(assignment.id)) {
                cleaned._id = new mongoose.Types.ObjectId(assignment.id);
              }
              
              // Preserve dueDate if provided
              if (assignment.dueDate !== undefined && assignment.dueDate !== null && assignment.dueDate !== '') {
                cleaned.dueDate = new Date(assignment.dueDate);
              }
              
              // Preserve allowLateSubmission if provided
              if (assignment.allowLateSubmission !== undefined) {
                cleaned.allowLateSubmission = Boolean(assignment.allowLateSubmission);
              }
              
              // Preserve maxPoints if provided (preferred over maxScore)
              if (assignment.maxPoints !== undefined && assignment.maxPoints !== null) {
                cleaned.maxPoints = typeof assignment.maxPoints === 'number' ? assignment.maxPoints : parseInt(assignment.maxPoints, 10);
              }
              
              // Preserve passingScore if provided
              if (assignment.passingScore !== undefined && assignment.passingScore !== null) {
                cleaned.passingScore = typeof assignment.passingScore === 'number' ? assignment.passingScore : parseInt(assignment.passingScore, 10);
              }
              
              // Preserve submissionType if provided
              if (assignment.submissionType && Array.isArray(assignment.submissionType) && assignment.submissionType.length > 0) {
                cleaned.submissionType = assignment.submissionType.filter(type => 
                  ['text', 'file', 'file_upload', 'url'].includes(type)
                );
              }
              
              // Preserve gradingRubric if provided
              if (assignment.gradingRubric && Array.isArray(assignment.gradingRubric) && assignment.gradingRubric.length > 0) {
                cleaned.gradingRubric = assignment.gradingRubric.map((rubric) => {
                  const cleanedRubric = {
                    criteria: rubric.criteria || '',
                    points: typeof rubric.points === 'number' ? rubric.points : (rubric.points ? parseInt(rubric.points, 10) : 0),
                    order: rubric.order || 0,
                  };
                  // Preserve rubric _id if it exists
                  if (rubric._id) {
                    cleanedRubric._id = typeof rubric._id === 'string' ? new mongoose.Types.ObjectId(rubric._id) : rubric._id;
                  } else if (rubric.id && mongoose.Types.ObjectId.isValid(rubric.id)) {
                    cleanedRubric._id = new mongoose.Types.ObjectId(rubric.id);
                  }
                  return cleanedRubric;
                });
              }
              
              // Preserve maxScore for backward compatibility (only if maxPoints is not provided)
              if (assignment.maxScore !== undefined && assignment.maxScore !== null && !cleaned.maxPoints) {
                cleaned.maxScore = typeof assignment.maxScore === 'number' ? assignment.maxScore : parseInt(assignment.maxScore, 10);
              }
              
              // Preserve fileUrl and fileType if provided
              if (assignment.fileUrl && assignment.fileUrl.trim() !== '') {
                cleaned.fileUrl = assignment.fileUrl;
              }
              if (assignment.fileType && assignment.fileType.trim() !== '') {
                cleaned.fileType = assignment.fileType;
              }
              
              return cleaned;
            });
            
            cleanedModule.pdfs = (module.pdfs || []).map((pdf) => {
              const cleaned = {
                title: pdf.title || '',
                description: pdf.description || '',
                fileType: pdf.fileType || 'pdf',
                order: pdf.order || 0,
              };
              // Preserve pdf _id if it exists
              if (pdf._id) {
                cleaned._id = typeof pdf._id === 'string' ? new mongoose.Types.ObjectId(pdf._id) : pdf._id;
              } else if (pdf.id && mongoose.Types.ObjectId.isValid(pdf.id)) {
                cleaned._id = new mongoose.Types.ObjectId(pdf.id);
              }
              if (pdf.fileUrl && pdf.fileUrl.trim() !== '') {
                cleaned.fileUrl = pdf.fileUrl;
              }
              return cleaned;
            });
            
            cleanedModule.videos = (module.videos || []).map((video) => {
              const cleaned = {
                title: video.title || '',
                description: video.description || '',
                order: video.order || 0,
              };
              // Preserve video _id if it exists
              if (video._id) {
                cleaned._id = typeof video._id === 'string' ? new mongoose.Types.ObjectId(video._id) : video._id;
              } else if (video.id && mongoose.Types.ObjectId.isValid(video.id)) {
                cleaned._id = new mongoose.Types.ObjectId(video.id);
              }
              if (video.videoUrl && video.videoUrl.trim() !== '') {
                cleaned.videoUrl = video.videoUrl;
              }
              if (video.videoType && video.videoType.trim() !== '') {
                cleaned.videoType = video.videoType;
              }
              if (video.thumbnailUrl && video.thumbnailUrl.trim() !== '') {
                cleaned.thumbnailUrl = video.thumbnailUrl;
              }
              if (video.thumbnailType && video.thumbnailType.trim() !== '') {
                cleaned.thumbnailType = video.thumbnailType;
              }
              return cleaned;
            });
            
            cleanedModule.externalUrls = (module.externalUrls || []).map((extUrl) => {
              const cleaned = {
                title: extUrl.title || '',
                description: extUrl.description || '',
                url: extUrl.url || '',
                order: extUrl.order || 0,
              };
              // Preserve externalUrl _id if it exists
              if (extUrl._id) {
                cleaned._id = typeof extUrl._id === 'string' ? new mongoose.Types.ObjectId(extUrl._id) : extUrl._id;
              } else if (extUrl.id && mongoose.Types.ObjectId.isValid(extUrl.id)) {
                cleaned._id = new mongoose.Types.ObjectId(extUrl.id);
              }
              return cleaned;
            });
            
            return cleanedModule;
          });
          
          console.log('Cleaned modules with file URLs:', JSON.stringify(parsedModules, null, 2));
        } catch (parseError) {
          return res.status(400).json({
            success: false,
            message: 'Invalid modules format',
            error: parseError.message,
          });
        }

        // Save old modules for comparison (deep clone)
        const oldModules = JSON.parse(JSON.stringify(course.modules || []));
        
        // Update course modules
        course.modules = parsedModules;
        course.updatedAt = Date.now();
        
        // Mark modules as modified to ensure Mongoose saves nested array changes
        course.markModified('modules');
        
        const savedCourse = await course.save();
        
        // Log activity for instructors
        if (req.user.role === 'instructor' && course.instructor && course.instructor.toString() === req.user.id.toString()) {
          await logInstructorActivity(
            req.user.id,
            'Course Updated',
            `Updated course content: ${course.name}`,
            { courseId: course._id, courseName: course.name }
          );
        }
        
        // Reload course to ensure all embedded document _id are available
        const courseWithIds = await Course.findById(course._id);
        
        // Detect new items and create notifications (non-blocking)
        try {
          const {
            detectNewItems,
            createBulkNewMaterialNotification,
            emitBulkNewMaterialNotification,
          } = require('../utils/notificationService');
          const CourseEnrollment = require('../models/CourseEnrollment');

          // Detect new items (not edited or reordered)
          console.log('[Course Update] Detecting new items...');
          const newItems = detectNewItems(oldModules, courseWithIds.modules);
          console.log(`[Course Update] Detected ${newItems.length} new items`);

          // Log activity for new items added by instructors
          if (req.user.role === 'instructor' && course.instructor && course.instructor.toString() === req.user.id.toString() && newItems.length > 0) {
            for (const newItem of newItems) {
              await logInstructorActivity(
                req.user.id,
                'Course Item Added',
                `Added ${newItem.itemType} "${newItem.itemTitle}" to course "${course.name}"`,
                { courseId: course._id, courseName: course.name, itemType: newItem.itemType, itemTitle: newItem.itemTitle }
              );
            }
          }

          if (newItems.length > 0) {
            // Get all enrolled learners for this course
            const enrollments = await CourseEnrollment.find({
              course: course._id,
              status: 'active',
            }).select('user').lean();

            const enrolledLearnerIds = enrollments
              .map((enrollment) => enrollment.user?.toString())
              .filter(Boolean);

            if (enrolledLearnerIds.length > 0) {
              // Create notification for each new item
              for (const newItem of newItems) {
                try {
                  const notification = await createBulkNewMaterialNotification(
                    course._id,
                    newItem.moduleId,
                    newItem.moduleNo,
                    newItem.moduleName,
                    newItem.itemType,
                    newItem.itemId,
                    newItem.itemTitle,
                    enrolledLearnerIds
                  );

                  if (notification) {
                    // Emit notification to all enrolled learners via Socket.IO
                    emitBulkNewMaterialNotification(notification);
                  }
                } catch (itemError) {
                  console.error(`Error creating notification for item ${newItem.itemId} (${newItem.itemType}):`, itemError);
                  // Continue with next item
                }
              }
            }
          }
        } catch (notificationError) {
          console.error('Error creating new material notifications:', notificationError);
          // Don't block course update if notification fails
        }
        
        console.log('Course saved with modules. File URLs preserved:', 
          savedCourse.modules.some(m => 
            m.lessons?.some(l => l.fileUrl) || 
            m.quizzes?.some(q => q.fileUrl) || 
            m.assignments?.some(a => a.fileUrl)
          )
        );
        
        // Log a sample module to verify file URLs are saved
        if (savedCourse.modules.length > 0) {
          const firstModule = savedCourse.modules[0];
          console.log('Sample module after save:', {
            title: firstModule.title,
            lessonsWithFiles: firstModule.lessons?.filter(l => l.fileUrl).length || 0,
            quizzesWithFiles: firstModule.quizzes?.filter(q => q.fileUrl).length || 0,
            assignmentsWithFiles: firstModule.assignments?.filter(a => a.fileUrl).length || 0,
          });
        }
        
        // Return the saved course, not the original
        return res.status(200).json({
          success: true,
          message: 'Course content updated successfully',
          data: {
            course: savedCourse,
          },
        });
      }

      res.status(200).json({
        success: true,
        message: 'Course content updated successfully',
        data: {
          course,
        },
      });
    } catch (error) {
      console.error('Update course content error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during course content update',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/courses/upload-content-file-temp
// @desc    Upload file for course content during course creation (temporary, no course ID required)
// @access  Private (Instructor only)
router.post(
  '/upload-content-file-temp',
  protect,
  authorize('instructor', 'admin', 'superadmin'),
  requireInstructorPermission('canManageCourses', 'You do not have permission to manage courses'),
  upload.single('file'),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: 'Please upload a file',
        });
      }

      // Determine resource type
      const resourceType = getResourceType(req.file.mimetype);
      // Use temporary folder for course creation
      const folder = `lms-courses/temp/${req.user.id}/content`;

      // Upload to Cloudinary
      const result = await uploadFileToCloudinary(
        req.file.buffer,
        folder,
        resourceType
      );

      // Determine file type for storage
      let fileType = 'text';
      if (req.file.mimetype === 'application/pdf') {
        fileType = 'pdf';
      } else if (req.file.mimetype.includes('word')) {
        fileType = 'docx';
      } else if (req.file.mimetype.startsWith('image/')) {
        fileType = req.file.mimetype.split('/')[1];
      } else if (req.file.mimetype.startsWith('video/')) {
        fileType = 'video';
      }

      res.status(200).json({
        success: true,
        message: 'File uploaded successfully',
        data: {
          url: result.secure_url,
          publicId: result.public_id,
          fileType: fileType,
          mimetype: req.file.mimetype,
          originalName: req.file.originalname,
        },
      });
    } catch (error) {
      console.error('Upload temp content file error:', error);
      res.status(500).json({
        success: false,
        message: 'Error uploading file',
        error: error.message,
      });
    }
  }
);

// @route   POST /api/courses/:id/upload-content-file
// @desc    Upload file for course content (lesson, quiz, assignment)
// @access  Private (Instructor only)
router.post(
  '/:id/upload-content-file',
  protect,
  authorize('instructor', 'admin', 'superadmin'),
  requireInstructorPermission('canManageCourses', 'You do not have permission to manage courses'),
  upload.single('file'),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: 'Please upload a file',
        });
      }

      const course = await Course.findById(req.params.id);

      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }

      // Check if user is the instructor or admin
      // Allow admin to upload files for courses with null instructor (imported courses)
      if (req.user.role === 'instructor' && !canInstructorManageCourse(course, req.user.id)) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to upload files for this course',
        });
      }
      // Allow admin to upload files for courses without instructor (imported courses)
      if (req.user.role === 'instructor' && !canInstructorManageCourse(course, req.user.id)) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to upload files for this course',
        });
      }

      // Determine resource type
      const resourceType = getResourceType(req.file.mimetype);
      const folder = `lms-courses/${course._id}/content`;

      // Upload to Cloudinary
      const result = await uploadFileToCloudinary(
        req.file.buffer,
        folder,
        resourceType
      );

      // Determine file type for storage
      let fileType = 'text';
      if (req.file.mimetype === 'application/pdf') {
        fileType = 'pdf';
      } else if (req.file.mimetype.includes('word')) {
        fileType = 'docx';
      } else if (req.file.mimetype.startsWith('image/')) {
        fileType = req.file.mimetype.split('/')[1];
      } else if (req.file.mimetype.startsWith('video/')) {
        fileType = 'video';
      }

      res.status(200).json({
        success: true,
        message: 'File uploaded successfully',
        data: {
          url: result.secure_url,
          publicId: result.public_id,
          fileType: fileType,
          mimetype: req.file.mimetype,
          originalName: req.file.originalname,
        },
      });
    } catch (error) {
      console.error('Upload content file error:', error);
      res.status(500).json({
        success: false,
        message: 'Error uploading file',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/courses
// @desc    Get all courses (with filters)
// @access  Private
router.get('/', protect, async (req, res) => {
  try {
    const { instructor, status, category, search, department } = req.query;
    const query = {};
    let adminFilterCondition = null; // Store admin filtering condition separately

    // If user is an instructor (not admin/superadmin), only show their own courses
    if (req.user.role === 'instructor') {
      query.$and = [
        {
          $or: [
            { instructor: req.user.id },
            { coInstructors: req.user.id },
          ]
        }
      ];
    } else if (req.user.role === 'admin') {
      // Admin users: only show courses created by this admin OR courses from instructors added by this admin
      const User = require('../models/User');
      
      // Find all instructors that were created by this admin
      // Use lean() for faster query without Mongoose document overhead
      const instructorsAddedByAdmin = await User.find({
        role: 'instructor',
        createdBy: req.user.id
      }).select('_id').lean();
      
      const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);
      
      // Build admin filter condition: courses created by admin OR courses where instructor is one of the admin's instructors
      adminFilterCondition = {
        $or: [
          { createdBy: req.user.id }, // Courses created by this admin
          { instructor: { $in: instructorIds } } // Courses from instructors added by this admin
        ]
      };
      
      // If instructor filter is explicitly provided, apply it (but still respect the admin filter)
      if (instructor) {
        // Only allow filtering by instructors that belong to this admin
        if (instructorIds.some(id => id.toString() === instructor)) {
          // When filtering by specific instructor: show courses created by admin with this instructor OR courses created by this instructor
          adminFilterCondition = {
            $or: [
              { createdBy: req.user.id, instructor: instructor }, // Courses created by admin with this instructor
              { instructor: instructor } // Courses created by this instructor (who was added by admin)
            ]
          };
        } else {
          // If trying to filter by an instructor not added by this admin, return empty
          return res.status(200).json({
            success: true,
            count: 0,
            data: {
              courses: [],
            },
          });
        }
      }
    } else if (instructor) {
      // Superadmins can filter by instructor if provided
      query.instructor = instructor;
    }

    // If user is a learner, show only published courses from their admin and their admin's instructors
    if (req.user.role === 'learner') {
      query.status = 'Published'; // Only show published courses to learners

      // Find the admin who created this learner
      const User = require('../models/User');
      const learner = await User.findById(req.user.id).select('createdBy').populate('createdBy', 'role createdBy');

      if (learner && learner.createdBy) {
        let adminId;

        // Check if learner was created by an instructor
        if (learner.createdBy.role === 'instructor') {
          // If created by instructor, find the admin who created that instructor
          adminId = learner.createdBy.createdBy;
        } else if (learner.createdBy.role === 'admin') {
          // If created directly by admin, use that admin's ID
          adminId = learner.createdBy._id;
        }

        if (adminId) {
          // Find all instructors that were created by this admin
          // Use lean() for faster query without Mongoose document overhead
          const instructorsAddedByAdmin = await User.find({
            role: 'instructor',
            createdBy: adminId
          }).select('_id').lean();

          const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);

          // Build learner filter condition: courses created by admin OR courses from instructors added by this admin
          const learnerFilterCondition = {
            $or: [
              { createdBy: adminId }, // Courses created by the admin
              { instructor: { $in: instructorIds } } // Courses from instructors added by this admin
            ]
          };

          // Merge the learner filter with existing query
          if (query.$and) {
            // If $and already exists, add to it
            query.$and.push(learnerFilterCondition);
          } else {
            // Otherwise, merge directly
            Object.assign(query, learnerFilterCondition);
          }
        }
      }
    }

    // Filter by department (for admin/superadmin if explicitly provided)
    if (department && (req.user.role === 'admin' || req.user.role === 'superadmin')) {
      query.department = department;
    }

    // Filter by status
    if (status) {
      query.status = status;
    }

    // Filter by category
    if (category) {
      query.category = category;
    }

    // Handle search and admin filter combination
    if (search && adminFilterCondition) {
      // Both search and admin filter exist - combine them with $and
      query.$and = [
        adminFilterCondition,
        {
          $or: [
            { name: { $regex: search, $options: 'i' } },
            { code: { $regex: search, $options: 'i' } },
          ]
        }
      ];
    } else if (search) {
      // Only search filter
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { code: { $regex: search, $options: 'i' } },
      ];
    } else if (adminFilterCondition) {
      // Only admin filter - merge it into query
      Object.assign(query, adminFilterCondition);
    }

    // Optimize: Select only needed fields and use lean() for faster queries
    // Exclude modules array as it can be huge and is not needed for list view
    const courses = await Course.find(query)
      .select('_id name code category instructor coInstructors status maxEnrollment enrollmentType createdAt updatedAt description duration level price thumbnail importedFromSuperAdmin superAdminCourseId')
      .populate('instructor', 'firstName lastName email')
      .populate('coInstructors', 'firstName lastName email')
      .lean() // Use lean() for faster queries without Mongoose document overhead
      .sort({ createdAt: -1 });

    // Optimize: Get all enrollment counts in a single aggregation query instead of N+1 queries
    const CourseEnrollment = require('../models/CourseEnrollment');
    const courseIds = courses.map(course => course._id);
    
    // Single aggregation query to get enrollment counts for all courses at once
    // Only run if there are courses to avoid unnecessary query
    let enrollmentMap = new Map();
    if (courseIds.length > 0) {
      const enrollmentCounts = await CourseEnrollment.aggregate([
        {
          $match: {
            course: { $in: courseIds },
            status: 'active' // Only count active subscriptions
          }
        },
        {
          $group: {
            _id: '$course',
            count: { $sum: 1 }
          }
        }
      ]);

      // Create a map for fast lookup: courseId -> enrollmentCount
      enrollmentCounts.forEach(item => {
        enrollmentMap.set(item._id.toString(), item.count);
      });
    }

    // Merge enrollment counts with courses data
    // Since we're using lean(), courses are already plain objects
    const coursesWithEnrollment = courses.map(course => {
      course.enrolledStudents = enrollmentMap.get(course._id.toString()) || 0;
      // Add empty modules array for frontend compatibility
      course.modules = [];
      return course;
    });

    res.status(200).json({
      success: true,
      count: coursesWithEnrollment.length,
      data: {
        courses: coursesWithEnrollment,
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

// @route   GET /api/courses/proxy-file
// @desc    Proxy file from Cloudinary for course PDFs/files with authentication
// @access  Private
// IMPORTANT: This route MUST come BEFORE the /:id route to avoid matching "proxy-file" as an ID
router.get('/proxy-file', protect, async (req, res) => {
  try {
    let url = req.query.url;

    console.log('📥 Course file proxy request received');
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

    console.log('✅ URL validation passed, fetching from Cloudinary...');

    // Validate and parse URL
    let urlObj;
    try {
      urlObj = new URL(url);
    } catch (error) {
      console.error('Invalid URL format:', error.message);
      return res.status(400).json({
        success: false,
        message: 'Invalid URL format',
        error: error.message,
      });
    }

    const protocol = urlObj.protocol === 'https:' ? https : http;

    const fileRequest = protocol.get(url, (fileResponse) => {
      console.log('📡 Cloudinary response status:', fileResponse.statusCode);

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

      // Set appropriate headers
      res.setHeader('Content-Type', fileResponse.headers['content-type'] || 'application/pdf');
      res.setHeader('Content-Disposition', fileResponse.headers['content-disposition'] || 'inline');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=3600');

      console.log('✅ Streaming file from Cloudinary to client...');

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
  } catch (error) {
    console.error('❌ Proxy file error:', error);
    res.status(500).json({
      success: false,
      message: 'Error proxying file',
      error: error.message,
    });
  }
});

// @route   GET /api/courses/my-certificates
// @desc    Get certificates for enrolled courses with certificate enabled
// @access  Private (Learner)
router.get('/my-certificates', protect, async (req, res) => {
  try {
    const CourseEnrollment = require('../models/CourseEnrollment');
    const CertificateTemplate = require('../models/CertificateTemplate');

    // Use req.user.id to be consistent with other routes
    const userId = req.user.id || req.user._id;

    // Step 1: Get user's active enrollments
    const enrollments = await CourseEnrollment.find({
      user: userId,
      status: 'active',
    }).select('course progress enrolledDate createdAt');

    // Debug logging
    console.log('=== Certificates API Debug ===');
    console.log('User ID:', userId);
    console.log('Enrollments found:', enrollments.length);
    if (enrollments.length > 0) {
      console.log('Enrollment course IDs:', enrollments.map(e => e.course));
    }

    // Step 2: Extract course IDs from enrollments
    const courseIds = enrollments.map(enrollment => enrollment.course);

    // If no enrollments, return empty array
    if (courseIds.length === 0) {
      return res.status(200).json({
        success: true,
        count: 0,
        data: [],
      });
    }

    // Step 3: Query courses with certificate enabled (include modules for progress calculation)
    const courses = await Course.find({
      _id: { $in: courseIds },
      certificate: true,
    }).select('name code description thumbnail category level certificate modules');

    console.log('Courses with certificate=true:', courses.length);
    if (courses.length > 0) {
      console.log('Course names:', courses.map(c => c.name));
    }

    // Step 4: Create a map of course ID to course data for quick lookup
    const courseMap = new Map();
    courses.forEach(course => {
      courseMap.set(course._id.toString(), course);
    });

    // Step 5: Join enrollment data with course data
    const validEnrollments = enrollments
      .filter(enrollment => {
        const courseId = enrollment.course.toString();
        return courseMap.has(courseId);
      })
      .map(enrollment => {
        const courseId = enrollment.course.toString();
        const course = courseMap.get(courseId);
        return {
          enrollment,
          course,
        };
      });

    console.log('Valid enrollments after filtering:', validEnrollments.length);
    console.log('=== End Debug ===');

    // Get global certificate template
    const globalTemplate = await CertificateTemplate.findOne().sort({ uploadedAt: -1 });

    // Get CourseCompletion model for progress calculation
    const CourseCompletion = require('../models/CourseCompletion');

    // Format response with real-time progress calculation
    const certificates = await Promise.all(
      validEnrollments.map(async ({ enrollment, course }) => {
        // Calculate real-time progress from CourseCompletion
        let progress = 0;
        let totalItems = 0;
        let completedItems = 0;

        if (course.modules && course.modules.length > 0) {
          // Count total items across all modules
          const itemIds = [];
          course.modules.forEach((module) => {
            if (module.videos && module.videos.length > 0) {
              module.videos.forEach((video) => {
                if (video._id) {
                  totalItems++;
                  itemIds.push(video._id.toString());
                }
              });
            }
            if (module.pdfs && module.pdfs.length > 0) {
              module.pdfs.forEach((pdf) => {
                if (pdf._id) {
                  totalItems++;
                  itemIds.push(pdf._id.toString());
                }
              });
            }
            if (module.lessons && module.lessons.length > 0) {
              module.lessons.forEach((lesson) => {
                if (lesson._id) {
                  totalItems++;
                  itemIds.push(lesson._id.toString());
                }
              });
            }
            if (module.quizzes && module.quizzes.length > 0) {
              module.quizzes.forEach((quiz) => {
                if (quiz._id) {
                  totalItems++;
                  itemIds.push(quiz._id.toString());
                }
              });
            }
            if (module.assignments && module.assignments.length > 0) {
              module.assignments.forEach((assignment) => {
                if (assignment._id) {
                  totalItems++;
                  itemIds.push(assignment._id.toString());
                }
              });
            }
            if (module.externalUrls && module.externalUrls.length > 0) {
              module.externalUrls.forEach((externalUrl) => {
                if (externalUrl._id) {
                  totalItems++;
                  itemIds.push(externalUrl._id.toString());
                }
              });
            }
          });

          // Query completed items for this user and course
          if (totalItems > 0) {
            const completedItemsData = await CourseCompletion.find({
              learnerId: userId,
              courseId: course._id,
            }).select('itemId').lean();

            const completedItemIds = new Set(
              completedItemsData.map((completion) => {
                if (completion.itemId) {
                  return completion.itemId.toString();
                }
                return null;
              }).filter(Boolean)
            );

            // Count how many of the course items are completed
            itemIds.forEach((itemId) => {
              if (completedItemIds.has(itemId)) {
                completedItems++;
              }
            });

            // Calculate percentage
            progress = totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;
            progress = Math.min(100, Math.max(0, progress));
          }
        }

        return {
          id: course._id.toString(),
          courseId: course._id.toString(),
          title: course.name,
          code: course.code,
          description: course.description || '',
          thumbnail: course.thumbnail || null,
          category: course.category || '',
          level: course.level || '',
          progress: progress,
          enrolledDate: enrollment.enrolledDate || enrollment.createdAt,
          certificate: {
            available: true,
            templateUrl: globalTemplate ? globalTemplate.templateUrl : null,
            canDownload: progress === 100,
          },
        };
      })
    );

    res.status(200).json({
      success: true,
      count: certificates.length,
      data: certificates,
    });
  } catch (error) {
    console.error('Get certificates error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching certificates',
      error: error.message,
    });
  }
});

// @route   GET /api/courses/:id
// @desc    Get single course by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    // Populate instructor and createdBy
    // Note: autoEnroll and prerequisites are now stored as strings (like tags), no need to populate
    const course = await Course.findById(req.params.id)
      .populate('instructor', 'firstName lastName email role')
      .populate('coInstructors', 'firstName lastName email role')
      .populate('createdBy', 'firstName lastName email role');

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Debug logging
    console.log('=== COURSE API DEBUG ===');
    console.log('Course ID:', course._id);
    console.log('Course Name:', course.name);
    console.log('Modules count:', course.modules?.length);

    if (course.modules && course.modules.length > 0) {
      course.modules.forEach((module, idx) => {
        console.log(`Module ${idx} - "${module.title}":`, {
          videos: module.videos?.length || 0,
          pdfs: module.pdfs?.length || 0,
          lessons: module.lessons?.length || 0,
          quizzes: module.quizzes?.length || 0,
          assignments: module.assignments?.length || 0,
          externalUrls: module.externalUrls?.length || 0,
        });
      });
    }
    console.log('=== END DEBUG ===');

    // Count enrolled learners for this course based on actual subscriptions
    const CourseEnrollment = require('../models/CourseEnrollment');
    const enrolledCount = await CourseEnrollment.countDocuments({
      course: course._id,
      status: 'active', // Only count active subscriptions
    });

    // Convert course to object and add enrolledStudents field
    const courseObj = course.toObject();
    courseObj.enrolledStudents = enrolledCount;

    res.status(200).json({
      success: true,
      data: {
        course: courseObj,
      },
    });
  } catch (error) {
    console.error('Get course error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/courses/:courseId/modules/:moduleId/videos/:videoId/duration
// @desc    Update video duration
// @access  Private
router.put('/:courseId/modules/:moduleId/videos/:videoId/duration', protect, async (req, res) => {
  try {
    const { courseId, moduleId, videoId } = req.params;
    const { duration, durationInSeconds } = req.body;

    if (!duration || durationInSeconds === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Duration and durationInSeconds are required',
      });
    }

    const course = await Course.findById(courseId);

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Find the module
    const module = course.modules.id(moduleId);
    if (!module) {
      return res.status(404).json({
        success: false,
        message: 'Module not found',
      });
    }

    // Find the video
    const video = module.videos.id(videoId);
    if (!video) {
      return res.status(404).json({
        success: false,
        message: 'Video not found',
      });
    }

    // Update duration
    video.duration = duration;
    video.durationInSeconds = durationInSeconds;

    await course.save();

    res.status(200).json({
      success: true,
      message: 'Video duration updated successfully',
      data: {
        videoId,
        duration,
        durationInSeconds,
      },
    });
  } catch (error) {
    console.error('Update video duration error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/courses/:id
// @desc    Update course
// @access  Private (Instructor only)
router.put(
  '/:id',
  protect,
  authorize('instructor', 'admin', 'superadmin'),
  requireInstructorPermission('canManageCourses', 'You do not have permission to manage courses'),
  upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'certificateTemplate', maxCount: 1 }
  ]),
  async (req, res) => {
    try {
      const course = await Course.findById(req.params.id);

      if (!course) {
        return res.status(404).json({
          success: false,
          message: 'Course not found',
        });
      }

      // Check if user is the instructor or admin
      // Allow admin to edit courses with null instructor (imported courses)
      if (req.user.role === 'instructor' && !canInstructorManageCourse(course, req.user.id)) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update this course',
        });
      }
      // Allow admin to edit courses without instructor (imported courses)
      if (req.user.role === 'instructor' && !canInstructorManageCourse(course, req.user.id)) {
        return res.status(403).json({
          success: false,
          message: 'Not authorized to update this course',
        });
      }

      const {
        name,
        code,
        description,
        category,
        level,
        duration,
        department,
        instructor,
        coInstructors,
        maxEnrollment,
        enrollmentType,
        status,
        certificate,
        autoEnroll,
        prerequisites,
        tags,
        removeThumbnail,
      } = req.body;

      // Update fields
      if (name) course.name = name;
      if (code) course.code = code;
      if (description) course.description = description;
      if (category) course.category = category;
      if (level) course.level = level;
      if (duration) course.duration = duration;
      // Handle department and instructor updates
      // IMPORTANT: If course was created by an instructor, admin cannot change department or instructor
      const User = require('../models/User');
      
      // Check if course was created by an instructor
      let createdByUser = null;
      if (course.createdBy) {
        const createdById = course.createdBy._id || course.createdBy;
        createdByUser = await User.findById(createdById).select('role');
      }
      
      const isCreatedByInstructor = createdByUser && createdByUser.role === 'instructor';
      const isAdminEditing = req.user.role === 'admin' || req.user.role === 'superadmin';
      
      if (isCreatedByInstructor && isAdminEditing) {
        // Course was created by instructor and admin is editing - don't allow changing department/instructor
        // Skip department and instructor updates
      } else {
        // Normal update flow
        if (department) {
          course.department = department;
        }
        if ((req.user.role === 'admin' || req.user.role === 'superadmin') && instructor) {
          if (mongoose.Types.ObjectId.isValid(instructor)) {
            course.instructor = instructor;
          }
        } else if ((req.user.role === 'admin' || req.user.role === 'superadmin') && !course.instructor && instructor) {
          // Allow admin to set instructor for courses without instructor (imported courses)
          if (mongoose.Types.ObjectId.isValid(instructor)) {
            course.instructor = instructor;
          }
        } else if (req.user.role === 'instructor' && !course.department) {
          // If instructor is updating and course doesn't have department, get it from instructor's profile
          const instructorUser = await User.findById(req.user.id);
          if (instructorUser && instructorUser.department) {
            course.department = instructorUser.department;
          }
        }

        if (req.user.role === 'admin' || req.user.role === 'superadmin') {
          const parsedCoInstructors = await parseCoInstructors(coInstructors, course.instructor);
          if (parsedCoInstructors.error) {
            return res.status(400).json({
              success: false,
              message: parsedCoInstructors.error,
            });
          }
          if (parsedCoInstructors.ids !== undefined) {
            course.coInstructors = parsedCoInstructors.ids;
          }
        }
      }
      // Handle optional maxEnrollment: empty string or undefined means unlimited (null)
      if (maxEnrollment !== undefined) {
        course.maxEnrollment = (maxEnrollment === '' || maxEnrollment === null) ? null : parseInt(maxEnrollment);
      }
      if (enrollmentType) course.enrollmentType = enrollmentType;
      if (status) course.status = status;
      if (certificate !== undefined) course.certificate = certificate === 'true' || certificate === true;

      // Handle autoEnroll, prerequisites, and tags (same as tags, no validation)
      if (autoEnroll !== undefined) {
        try {
          const parsedAutoEnroll = typeof autoEnroll === 'string' ? JSON.parse(autoEnroll) : autoEnroll;
          course.autoEnroll = Array.isArray(parsedAutoEnroll) ? parsedAutoEnroll : [];
        } catch (error) {
          course.autoEnroll = [];
        }
      }
      if (prerequisites !== undefined) {
        try {
          const parsedPrerequisites = typeof prerequisites === 'string' ? JSON.parse(prerequisites) : prerequisites;
          course.prerequisites = Array.isArray(parsedPrerequisites) ? parsedPrerequisites : [];
        } catch (error) {
          course.prerequisites = [];
        }
      }
      if (tags !== undefined) {
        try {
          const parsedTags = typeof tags === 'string' ? JSON.parse(tags) : tags;
          course.tags = Array.isArray(parsedTags) ? parsedTags : [];
        } catch (error) {
          course.tags = [];
        }
      }

      // Upload new thumbnail if provided
      if (req.files && req.files.thumbnail && req.files.thumbnail[0]) {
        try {
          const result = await uploadFileToCloudinary(
            req.files.thumbnail[0].buffer,
            'lms-courses/thumbnails',
            'image'
          );
          course.thumbnail = result.secure_url;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading thumbnail',
            error: uploadError.message,
          });
        }
      } else if (removeThumbnail === 'true' || removeThumbnail === true) {
        // Explicit clear request from edit form
        course.set('thumbnail', undefined);
      }

      // Upload new certificate template if provided
      if (req.files && req.files.certificateTemplate && req.files.certificateTemplate[0]) {
        try {
          const file = req.files.certificateTemplate[0];
          const resourceType = file.mimetype === 'application/pdf' ? 'raw' : 'image';
          const result = await uploadFileToCloudinary(
            file.buffer,
            'lms-courses/certificates',
            resourceType
          );
          course.certificateTemplate = result.secure_url;
        } catch (uploadError) {
          return res.status(500).json({
            success: false,
            message: 'Error uploading certificate template',
            error: uploadError.message,
          });
        }
      }

      // Handle modules update if provided
      const { modules } = req.body;
      let oldModulesForNotification = null;
      if (modules !== undefined) {
        // Save old modules for comparison (deep clone)
        oldModulesForNotification = JSON.parse(JSON.stringify(course.modules || []));
        
        let parsedModules = [];
        try {
          parsedModules = typeof modules === 'string' ? JSON.parse(modules) : modules;
          
          // Clean up modules - remove empty fileType fields but KEEP valid fileUrls
          parsedModules = parsedModules.map((module) => {
            const cleanedModule = {
              title: module.title || '',
              description: module.description || '',
              learningObjectives: module.learningObjectives || [],
              order: module.order || 0,
            };
            // Preserve module _id if it exists (check both _id and id)
            if (module._id) {
              cleanedModule._id = typeof module._id === 'string' ? new mongoose.Types.ObjectId(module._id) : module._id;
            } else if (module.id && mongoose.Types.ObjectId.isValid(module.id)) {
              cleanedModule._id = new mongoose.Types.ObjectId(module.id);
            }
            
            cleanedModule.lessons = (module.lessons || []).map((lesson) => {
              const cleaned = {
                title: lesson.title || '',
                description: lesson.description || '',
                content: lesson.content || '',
                duration: lesson.duration || '',
                order: lesson.order || 0,
              };
              // Preserve lesson _id if it exists
              if (lesson._id) {
                cleaned._id = typeof lesson._id === 'string' ? new mongoose.Types.ObjectId(lesson._id) : lesson._id;
              } else if (lesson.id && mongoose.Types.ObjectId.isValid(lesson.id)) {
                cleaned._id = new mongoose.Types.ObjectId(lesson.id);
              }
              // Keep fileUrl and fileType if they exist and are not empty
              if (lesson.fileUrl && lesson.fileUrl.trim() !== '') {
                cleaned.fileUrl = lesson.fileUrl;
              }
              if (lesson.fileType && lesson.fileType.trim() !== '') {
                cleaned.fileType = lesson.fileType;
              }
              return cleaned;
            });
            
            cleanedModule.quizzes = (module.quizzes || []).map((quiz) => {
              const cleaned = {
                title: quiz.title || '',
                description: quiz.description || '',
                order: quiz.order || 0,
              };
              // Preserve quiz _id if it exists
              if (quiz._id) {
                cleaned._id = typeof quiz._id === 'string' ? new mongoose.Types.ObjectId(quiz._id) : quiz._id;
              } else if (quiz.id && mongoose.Types.ObjectId.isValid(quiz.id)) {
                cleaned._id = new mongoose.Types.ObjectId(quiz.id);
              }
              
              // Preserve instructions if provided
              if (quiz.instructions !== undefined && quiz.instructions !== null && String(quiz.instructions).trim() !== '') {
                cleaned.instructions = String(quiz.instructions).trim();
              }
              
              // Preserve duration if provided
              if (quiz.duration !== undefined && quiz.duration !== null) {
                cleaned.duration = typeof quiz.duration === 'number' ? quiz.duration : parseInt(quiz.duration, 10);
              }
              
              // Preserve timeLimit if provided
              if (quiz.timeLimit !== undefined && quiz.timeLimit !== null) {
                cleaned.timeLimit = typeof quiz.timeLimit === 'number' ? quiz.timeLimit : parseInt(quiz.timeLimit, 10);
              }
              
              // Preserve maxAttempts - null means unlimited attempts
              if (quiz.maxAttempts !== undefined) {
                if (quiz.maxAttempts === null || quiz.maxAttempts === '') {
                  cleaned.maxAttempts = null; // null means unlimited
                } else {
                  cleaned.maxAttempts = typeof quiz.maxAttempts === 'number' ? quiz.maxAttempts : parseInt(quiz.maxAttempts, 10);
                }
              }
              
              // Preserve totalPoints if provided
              if (quiz.totalPoints !== undefined && quiz.totalPoints !== null) {
                cleaned.totalPoints = typeof quiz.totalPoints === 'number' ? quiz.totalPoints : parseInt(quiz.totalPoints, 10);
              }
              
              // Preserve dueDate if provided
              if (quiz.dueDate !== undefined && quiz.dueDate !== null && quiz.dueDate !== '') {
                cleaned.dueDate = new Date(quiz.dueDate);
              }
              
              // Preserve gradingType if provided
              if (quiz.gradingType !== undefined && quiz.gradingType !== null && String(quiz.gradingType).trim() !== '') {
                cleaned.gradingType = String(quiz.gradingType).trim();
              }
              
              // Preserve passingScore if provided
              if (quiz.passingScore !== undefined && quiz.passingScore !== null) {
                cleaned.passingScore = typeof quiz.passingScore === 'number' ? quiz.passingScore : parseInt(quiz.passingScore, 10);
              }
              
              // Preserve allowLateSubmission if provided
              if (quiz.allowLateSubmission !== undefined) {
                cleaned.allowLateSubmission = Boolean(quiz.allowLateSubmission);
              }
              
              // Preserve fileUrl and fileType if provided
              if (quiz.fileUrl && quiz.fileUrl.trim() !== '') {
                cleaned.fileUrl = quiz.fileUrl;
              }
              if (quiz.fileType && quiz.fileType.trim() !== '') {
                cleaned.fileType = quiz.fileType;
              }
              
              // Transform questions array to match schema
              if (quiz.questions && Array.isArray(quiz.questions)) {
                cleaned.questions = quiz.questions.map((q) => {
                  const transformedQuestion = {
                    question: q.question || q.text || '',
                    options: q.options || [],
                  };
                  // Preserve question _id if it exists
                  if (q._id) {
                    transformedQuestion._id = typeof q._id === 'string' ? new mongoose.Types.ObjectId(q._id) : q._id;
                  } else if (q.id && mongoose.Types.ObjectId.isValid(q.id)) {
                    transformedQuestion._id = new mongoose.Types.ObjectId(q.id);
                  }

                  // Transform question type from frontend format (multiple_choice, true_false) to backend format (multiple-choice, true-false)
                  if (q.type) {
                    if (q.type === 'multiple_choice') {
                      transformedQuestion.type = 'multiple-choice';
                    } else if (q.type === 'true_false') {
                      transformedQuestion.type = 'true-false';
                    } else if (q.type === 'multiple-choice' || q.type === 'true-false') {
                      // Already in correct format
                      transformedQuestion.type = q.type;
                    } else {
                      // Default to multiple-choice if invalid type
                      transformedQuestion.type = 'multiple-choice';
                    }
                  } else {
                    // Default to multiple-choice if type is not provided
                    transformedQuestion.type = 'multiple-choice';
                  }

                  // Transform correctAnswer to number (index)
                  if (q.correctAnswer !== undefined && q.correctAnswer !== null) {
                    if (typeof q.correctAnswer === 'number') {
                      transformedQuestion.correctAnswer = q.correctAnswer;
                    } else if (typeof q.correctAnswer === 'string') {
                      if (q.options && Array.isArray(q.options)) {
                        const index = q.options.findIndex(opt =>
                          opt.toString().toLowerCase() === q.correctAnswer.toString().toLowerCase()
                        );
                        transformedQuestion.correctAnswer = index >= 0 ? index : 0;
                      } else {
                        const parsed = parseInt(q.correctAnswer, 10);
                        transformedQuestion.correctAnswer = isNaN(parsed) ? 0 : parsed;
                      }
                    } else {
                      transformedQuestion.correctAnswer = 0;
                    }
                  } else {
                    transformedQuestion.correctAnswer = 0;
                  }

                  // Preserve points if provided
                  if (q.points !== undefined && q.points !== null) {
                    transformedQuestion.points = typeof q.points === 'number' ? q.points : parseInt(q.points, 10);
                  } else {
                    transformedQuestion.points = 1; // Default to 1 point
                  }

                  return transformedQuestion;
                });
              }
              
              return cleaned;
            });
            
            cleanedModule.assignments = (module.assignments || []).map((assignment) => {
              const cleaned = {
                title: assignment.title || '',
                description: assignment.description || '',
                instructions: assignment.instructions || '',
                order: assignment.order || 0,
              };
              // Preserve assignment _id if it exists
              if (assignment._id) {
                cleaned._id = typeof assignment._id === 'string' ? new mongoose.Types.ObjectId(assignment._id) : assignment._id;
              } else if (assignment.id && mongoose.Types.ObjectId.isValid(assignment.id)) {
                cleaned._id = new mongoose.Types.ObjectId(assignment.id);
              }
              
              // Preserve dueDate if provided
              if (assignment.dueDate !== undefined && assignment.dueDate !== null && assignment.dueDate !== '') {
                cleaned.dueDate = new Date(assignment.dueDate);
              }
              
              // Preserve allowLateSubmission if provided
              if (assignment.allowLateSubmission !== undefined) {
                cleaned.allowLateSubmission = Boolean(assignment.allowLateSubmission);
              }
              
              // Preserve maxPoints if provided (preferred over maxScore)
              if (assignment.maxPoints !== undefined && assignment.maxPoints !== null) {
                cleaned.maxPoints = typeof assignment.maxPoints === 'number' ? assignment.maxPoints : parseInt(assignment.maxPoints, 10);
              }
              
              // Preserve passingScore if provided
              if (assignment.passingScore !== undefined && assignment.passingScore !== null) {
                cleaned.passingScore = typeof assignment.passingScore === 'number' ? assignment.passingScore : parseInt(assignment.passingScore, 10);
              }
              
              // Preserve submissionType if provided
              if (assignment.submissionType && Array.isArray(assignment.submissionType) && assignment.submissionType.length > 0) {
                cleaned.submissionType = assignment.submissionType.filter(type => 
                  ['text', 'file', 'file_upload', 'url'].includes(type)
                );
              }
              
              // Preserve gradingRubric if provided
              if (assignment.gradingRubric && Array.isArray(assignment.gradingRubric) && assignment.gradingRubric.length > 0) {
                cleaned.gradingRubric = assignment.gradingRubric.map((rubric) => {
                  const cleanedRubric = {
                    criteria: rubric.criteria || '',
                    points: typeof rubric.points === 'number' ? rubric.points : (rubric.points ? parseInt(rubric.points, 10) : 0),
                    order: rubric.order || 0,
                  };
                  // Preserve rubric _id if it exists
                  if (rubric._id) {
                    cleanedRubric._id = typeof rubric._id === 'string' ? new mongoose.Types.ObjectId(rubric._id) : rubric._id;
                  } else if (rubric.id && mongoose.Types.ObjectId.isValid(rubric.id)) {
                    cleanedRubric._id = new mongoose.Types.ObjectId(rubric.id);
                  }
                  return cleanedRubric;
                });
              }
              
              // Preserve maxScore for backward compatibility (only if maxPoints is not provided)
              if (assignment.maxScore !== undefined && assignment.maxScore !== null && !cleaned.maxPoints) {
                cleaned.maxScore = typeof assignment.maxScore === 'number' ? assignment.maxScore : parseInt(assignment.maxScore, 10);
              }
              
              // Preserve fileUrl and fileType if provided
              if (assignment.fileUrl && assignment.fileUrl.trim() !== '') {
                cleaned.fileUrl = assignment.fileUrl;
              }
              if (assignment.fileType && assignment.fileType.trim() !== '') {
                cleaned.fileType = assignment.fileType;
              }
              
              return cleaned;
            });
            
            cleanedModule.pdfs = (module.pdfs || []).map((pdf) => {
              const cleaned = {
                title: pdf.title || '',
                description: pdf.description || '',
                fileType: pdf.fileType || 'pdf',
                order: pdf.order || 0,
              };
              // Preserve pdf _id if it exists
              if (pdf._id) {
                cleaned._id = typeof pdf._id === 'string' ? new mongoose.Types.ObjectId(pdf._id) : pdf._id;
              } else if (pdf.id && mongoose.Types.ObjectId.isValid(pdf.id)) {
                cleaned._id = new mongoose.Types.ObjectId(pdf.id);
              }
              if (pdf.fileUrl && pdf.fileUrl.trim() !== '') {
                cleaned.fileUrl = pdf.fileUrl;
              }
              return cleaned;
            });
            
            cleanedModule.videos = (module.videos || []).map((video) => {
              const cleaned = {
                title: video.title || '',
                description: video.description || '',
                order: video.order || 0,
              };
              // Preserve video _id if it exists
              if (video._id) {
                cleaned._id = typeof video._id === 'string' ? new mongoose.Types.ObjectId(video._id) : video._id;
              } else if (video.id && mongoose.Types.ObjectId.isValid(video.id)) {
                cleaned._id = new mongoose.Types.ObjectId(video.id);
              }
              if (video.videoUrl && video.videoUrl.trim() !== '') {
                cleaned.videoUrl = video.videoUrl;
              }
              if (video.videoType && video.videoType.trim() !== '') {
                cleaned.videoType = video.videoType;
              }
              if (video.thumbnailUrl && video.thumbnailUrl.trim() !== '') {
                cleaned.thumbnailUrl = video.thumbnailUrl;
              }
              if (video.thumbnailType && video.thumbnailType.trim() !== '') {
                cleaned.thumbnailType = video.thumbnailType;
              }
              return cleaned;
            });
            
            cleanedModule.externalUrls = (module.externalUrls || []).map((extUrl) => {
              const cleaned = {
                title: extUrl.title || '',
                description: extUrl.description || '',
                url: extUrl.url || '',
                order: extUrl.order || 0,
              };
              // Preserve externalUrl _id if it exists
              if (extUrl._id) {
                cleaned._id = typeof extUrl._id === 'string' ? new mongoose.Types.ObjectId(extUrl._id) : extUrl._id;
              } else if (extUrl.id && mongoose.Types.ObjectId.isValid(extUrl.id)) {
                cleaned._id = new mongoose.Types.ObjectId(extUrl.id);
              }
              return cleaned;
            });
            
            return cleanedModule;
          });
          
          // Update course modules
          course.modules = parsedModules;
          
          // Mark modules as modified to ensure Mongoose saves nested array changes
          course.markModified('modules');
        } catch (parseError) {
          return res.status(400).json({
            success: false,
            message: 'Invalid modules format',
            error: parseError.message,
          });
        }
      }

      course.updatedAt = Date.now();
      const savedCourse = await course.save();
      
      // Log activity for instructors
      if (req.user.role === 'instructor' && course.instructor && course.instructor.toString() === req.user.id.toString()) {
        await logInstructorActivity(
          req.user.id,
          'Course Updated',
          `Updated course: ${course.name}`,
          { courseId: course._id, courseName: course.name }
        );
      }
      
      // Reload course to ensure all embedded document _id are available
      const courseWithIds = await Course.findById(course._id);

      // Detect new items and create notifications if modules were updated (non-blocking)
      if (oldModulesForNotification !== null) {
        try {
          const {
            detectNewItems,
            createBulkNewMaterialNotification,
            emitBulkNewMaterialNotification,
          } = require('../utils/notificationService');
          const CourseEnrollment = require('../models/CourseEnrollment');

          // Detect new items (not edited or reordered)
          console.log('[Course Update] Detecting new items...');
          const newItems = detectNewItems(oldModulesForNotification, courseWithIds.modules);
          console.log(`[Course Update] Detected ${newItems.length} new items`);

          // Log activity for new items added by instructors
          if (req.user.role === 'instructor' && course.instructor && course.instructor.toString() === req.user.id.toString() && newItems.length > 0) {
            for (const newItem of newItems) {
              await logInstructorActivity(
                req.user.id,
                'Course Item Added',
                `Added ${newItem.itemType} "${newItem.itemTitle}" to course "${course.name}"`,
                { courseId: course._id, courseName: course.name, itemType: newItem.itemType, itemTitle: newItem.itemTitle }
              );
            }
          }

          if (newItems.length > 0) {
            // Get all enrolled learners for this course
            const enrollments = await CourseEnrollment.find({
              course: course._id,
              status: 'active',
            }).select('user').lean();

            const enrolledLearnerIds = enrollments
              .map((enrollment) => enrollment.user?.toString())
              .filter(Boolean);

            if (enrolledLearnerIds.length > 0) {
              console.log(`[Course Update] Creating notifications for ${newItems.length} items, ${enrolledLearnerIds.length} enrolled learners`);
              // Create notification for each new item
              for (let i = 0; i < newItems.length; i++) {
                const newItem = newItems[i];
                try {
                  console.log(`[Course Update] Processing item ${i + 1}/${newItems.length}: ${newItem.itemType} - ${newItem.itemTitle} (ID: ${newItem.itemId})`);
                  const notification = await createBulkNewMaterialNotification(
                    course._id,
                    newItem.moduleId,
                    newItem.moduleNo,
                    newItem.moduleName,
                    newItem.itemType,
                    newItem.itemId,
                    newItem.itemTitle,
                    enrolledLearnerIds
                  );

                  if (notification) {
                    console.log(`[Course Update] Notification created for item ${i + 1}: ${notification._id}`);
                    // Emit notification to all enrolled learners via Socket.IO
                    emitBulkNewMaterialNotification(notification);
                  } else {
                    console.warn(`[Course Update] Notification creation returned null for item ${i + 1}`);
                  }
                } catch (itemError) {
                  console.error(`[Course Update] Error creating notification for item ${i + 1} (${newItem.itemType} - ${newItem.itemId}):`, itemError);
                  // Continue with next item
                }
              }
            }
          }
        } catch (notificationError) {
          console.error('Error creating new material notifications:', notificationError);
          // Don't block course update if notification fails
        }
      }

      res.status(200).json({
        success: true,
        message: 'Course updated successfully',
        data: {
          course: savedCourse,
        },
      });
    } catch (error) {
      console.error('Update course error:', error);
      res.status(500).json({
        success: false,
        message: 'Server error during course update',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/courses/:id
// @desc    Delete course
// @access  Private (Instructor or Admin only)
router.delete(
  '/:id',
  protect,
  authorize('instructor', 'admin', 'superadmin'),
  requireInstructorPermission('canManageCourses', 'You do not have permission to manage courses'),
  async (req, res) => {
  try {
    const course = await Course.findById(req.params.id);

    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if user is the instructor or admin
    // Allow admin to delete courses with null instructor (imported courses)
    if (req.user.role === 'instructor' && !canInstructorManageCourse(course, req.user.id)) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this course',
      });
    }
    // Allow admin to delete courses without instructor (imported courses)
    if (req.user.role === 'instructor' && !canInstructorManageCourse(course, req.user.id)) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this course',
      });
    }

    // Log activity for instructors before deletion
    if (req.user.role === 'instructor' && course.instructor && course.instructor.toString() === req.user.id.toString()) {
      await logInstructorActivity(
        req.user.id,
        'Course Deleted',
        `Deleted course "${course.name}"`,
        { courseId: course._id, courseName: course.name }
      );
    }

    await course.deleteOne();

    res.status(200).json({
      success: true,
      message: 'Course deleted successfully',
    });
  } catch (error) {
    console.error('Delete course error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error during course deletion',
      error: error.message,
    });
  }
  }
);

// @route   GET /api/courses/instructor/content-items
// @desc    Get all quizzes and assignments from course modules for the logged-in instructor
// @access  Private (Instructor only)
router.get('/instructor/content-items', protect, authorize('instructor'), async (req, res) => {
  try {
    // Find all published courses for this instructor
    const courses = await Course.find({
      $or: [{ instructor: req.user.id }, { coInstructors: req.user.id }],
      status: 'Published'
    }).select('_id name code modules');

    const quizzes = [];
    const assignments = [];

    // Extract quizzes and assignments from all modules
    courses.forEach(course => {
      if (course.modules && Array.isArray(course.modules)) {
        course.modules.forEach(module => {
          // Extract quizzes
          if (module.quizzes && Array.isArray(module.quizzes)) {
            module.quizzes.forEach(quiz => {
              if (quiz.title) {
                quizzes.push({
                  id: quiz._id ? quiz._id.toString() : null,
                  title: quiz.title,
                  courseId: course._id.toString(),
                  courseCode: course.code,
                  courseName: course.name,
                  displayName: `${quiz.title} (${course.code})`
                });
              }
            });
          }

          // Extract assignments
          if (module.assignments && Array.isArray(module.assignments)) {
            module.assignments.forEach(assignment => {
              if (assignment.title) {
                assignments.push({
                  id: assignment._id ? assignment._id.toString() : null,
                  title: assignment.title,
                  courseId: course._id.toString(),
                  courseCode: course.code,
                  courseName: course.name,
                  displayName: `${assignment.title} (${course.code})`
                });
              }
            });
          }
        });
      }
    });

    res.status(200).json({
      success: true,
      data: {
        quizzes,
        assignments
      }
    });
  } catch (error) {
    console.error('Get instructor content items error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching content items',
      error: error.message,
    });
  }
});

// @route   GET /api/courses/instructor/calendar-items
// @desc    Get assignments and quizzes for instructor calendar (from courses where instructor is the logged-in instructor)
// @access  Private (Instructor only)
router.get('/instructor/calendar-items', protect, authorize('instructor'), async (req, res) => {
  try {
    // Find all courses where this instructor is the instructor
    const courses = await Course.find({
      $or: [{ instructor: req.user.id }, { coInstructors: req.user.id }]
    })
      .select('_id name code modules instructor')
      .populate('instructor', 'firstName lastName email');

    const assignments = [];
    const quizzes = [];

    // Extract assignments and quizzes from course modules
    courses.forEach(courseDoc => {
      if (courseDoc.modules && Array.isArray(courseDoc.modules)) {
        courseDoc.modules.forEach((module, moduleIndex) => {
          // Extract assignments
          if (module.assignments && Array.isArray(module.assignments)) {
            module.assignments.forEach((assignment, assignmentIndex) => {
              // Only include assignments with dueDate
              if (assignment.dueDate) {
                assignments.push({
                  id: `${courseDoc._id}_assignment_${moduleIndex}_${assignmentIndex}`,
                  title: assignment.title || '',
                  description: assignment.description || '',
                  dueDate: assignment.dueDate,
                  courseId: courseDoc._id.toString(),
                  courseName: courseDoc.name || '',
                  courseCode: courseDoc.code || '',
                  moduleTitle: module.title || '',
                  maxPoints: assignment.maxPoints || assignment.maxScore || 0,
                  type: 'assignment',
                  instructor: courseDoc.instructor ? {
                    firstName: courseDoc.instructor.firstName || '',
                    lastName: courseDoc.instructor.lastName || '',
                    email: courseDoc.instructor.email || ''
                  } : null
                });
              }
            });
          }

          // Extract quizzes
          if (module.quizzes && Array.isArray(module.quizzes)) {
            module.quizzes.forEach((quiz, quizIndex) => {
              // Only include quizzes with dueDate
              if (quiz.dueDate) {
                quizzes.push({
                  id: `${courseDoc._id}_quiz_${moduleIndex}_${quizIndex}`,
                  title: quiz.title || '',
                  description: quiz.description || '',
                  dueDate: quiz.dueDate,
                  courseId: courseDoc._id.toString(),
                  courseName: courseDoc.name || '',
                  courseCode: courseDoc.code || '',
                  moduleTitle: module.title || '',
                  totalPoints: quiz.totalPoints || 0,
                  type: 'quiz',
                  instructor: courseDoc.instructor ? {
                    firstName: courseDoc.instructor.firstName || '',
                    lastName: courseDoc.instructor.lastName || '',
                    email: courseDoc.instructor.email || ''
                  } : null
                });
              }
            });
          }
        });
      }
    });

    res.status(200).json({
      success: true,
      data: {
        assignments,
        quizzes
      }
    });
  } catch (error) {
    console.error('Get instructor calendar items error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching calendar items',
      error: error.message,
    });
  }
});

// @route   GET /api/courses/admin/calendar-items
// @desc    Get assignments and quizzes for admin calendar (from courses created by admin or instructors created by admin)
// @access  Private (Admin only)
router.get('/admin/calendar-items', protect, authorize('admin'), async (req, res) => {
  try {
    const User = require('../models/User');
    
    // Find all instructors that were created by this admin
    const instructorsAddedByAdmin = await User.find({
      role: 'instructor',
      createdBy: req.user.id
    }).select('_id');

    const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);

    // Build course query: courses created by admin OR courses from instructors added by admin
    const courseQuery = {
      $or: [
        { createdBy: req.user.id }, // Courses created by this admin
        { instructor: { $in: instructorIds } } // Courses from instructors added by this admin
      ]
    };

    // Fetch courses with modules populated
    const courses = await Course.find(courseQuery)
      .select('_id name code modules instructor createdBy')
      .populate('instructor', 'firstName lastName email')
      .populate('createdBy', 'firstName lastName email');

    const assignments = [];
    const quizzes = [];

    // Extract assignments and quizzes from course modules
    courses.forEach(courseDoc => {
      if (courseDoc.modules && Array.isArray(courseDoc.modules)) {
        courseDoc.modules.forEach((module, moduleIndex) => {
          // Extract assignments
          if (module.assignments && Array.isArray(module.assignments)) {
            module.assignments.forEach((assignment, assignmentIndex) => {
              // Only include assignments with dueDate
              if (assignment.dueDate) {
                assignments.push({
                  id: `${courseDoc._id}_assignment_${moduleIndex}_${assignmentIndex}`,
                  title: assignment.title || '',
                  description: assignment.description || '',
                  dueDate: assignment.dueDate,
                  courseId: courseDoc._id.toString(),
                  courseName: courseDoc.name || '',
                  courseCode: courseDoc.code || '',
                  moduleTitle: module.title || '',
                  maxPoints: assignment.maxPoints || assignment.maxScore || 0,
                  type: 'assignment',
                  instructor: courseDoc.instructor ? {
                    firstName: courseDoc.instructor.firstName || '',
                    lastName: courseDoc.instructor.lastName || '',
                    email: courseDoc.instructor.email || ''
                  } : null
                });
              }
            });
          }

          // Extract quizzes
          if (module.quizzes && Array.isArray(module.quizzes)) {
            module.quizzes.forEach((quiz, quizIndex) => {
              // Only include quizzes with dueDate
              if (quiz.dueDate) {
                quizzes.push({
                  id: `${courseDoc._id}_quiz_${moduleIndex}_${quizIndex}`,
                  title: quiz.title || '',
                  description: quiz.description || '',
                  dueDate: quiz.dueDate,
                  courseId: courseDoc._id.toString(),
                  courseName: courseDoc.name || '',
                  courseCode: courseDoc.code || '',
                  moduleTitle: module.title || '',
                  totalPoints: quiz.totalPoints || 0,
                  type: 'quiz',
                  instructor: courseDoc.instructor ? {
                    firstName: courseDoc.instructor.firstName || '',
                    lastName: courseDoc.instructor.lastName || '',
                    email: courseDoc.instructor.email || ''
                  } : null
                });
              }
            });
          }
        });
      }
    });

    res.status(200).json({
      success: true,
      data: {
        assignments,
        quizzes
      }
    });
  } catch (error) {
    console.error('Get admin calendar items error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching calendar items',
      error: error.message,
    });
  }
});

// @route   GET /api/courses/learner/calendar-items
// @desc    Get assignments and quizzes for learner calendar (from courses learner is enrolled in)
// @access  Private (Learner only)
router.get('/learner/calendar-items', protect, authorize('learner'), async (req, res) => {
  try {
    const CourseEnrollment = require('../models/CourseEnrollment');

    const enrollments = await CourseEnrollment.find({
      user: req.user.id,
      status: 'active'
    }).select('course');

    const enrolledCourseIds = enrollments.map(e => e.course).filter(Boolean);
    if (enrolledCourseIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: { assignments: [], quizzes: [] }
      });
    }

    // Use MongoDB aggregation pipeline to extract only assignments and quizzes with dueDate
    // This is MUCH more efficient than loading entire course documents
    // Get assignments using aggregation pipeline
    const assignmentItems = await Course.aggregate([
      { $match: { _id: { $in: enrolledCourseIds } } },
      {
        $lookup: {
          from: 'users',
          localField: 'instructor',
          foreignField: '_id',
          as: 'instructorInfo'
        }
      },
      {
        $unwind: {
          path: '$instructorInfo',
          preserveNullAndEmptyArrays: true
        }
      },
      { $unwind: { path: '$modules', includeArrayIndex: 'moduleIndex' } },
      {
        $unwind: {
          path: '$modules.assignments',
          includeArrayIndex: 'assignmentIndex',
          preserveNullAndEmptyArrays: true
        }
      },
      {
        $match: {
          'modules.assignments.dueDate': { $exists: true, $ne: null }
        }
      },
      {
        $project: {
          id: { $concat: [{ $toString: '$_id' }, '_assignment_', { $toString: '$moduleIndex' }, '_', { $toString: '$assignmentIndex' }] },
          title: '$modules.assignments.title',
          description: '$modules.assignments.description',
          dueDate: '$modules.assignments.dueDate',
          courseId: { $toString: '$_id' },
          courseName: '$name',
          courseCode: '$code',
          moduleTitle: '$modules.title',
          maxPoints: { $ifNull: ['$modules.assignments.maxPoints', '$modules.assignments.maxScore'] },
          type: 'assignment',
          instructor: {
            $cond: [
              { $ifNull: ['$instructorInfo', false] },
              {
                firstName: '$instructorInfo.firstName',
                lastName: '$instructorInfo.lastName',
                email: '$instructorInfo.email'
              },
              null
            ]
          }
        }
      }
    ]);

    // Get quizzes using aggregation pipeline
    const quizItems = await Course.aggregate([
      { $match: { _id: { $in: enrolledCourseIds } } },
      {
        $lookup: {
          from: 'users',
          localField: 'instructor',
          foreignField: '_id',
          as: 'instructorInfo'
        }
      },
      {
        $unwind: {
          path: '$instructorInfo',
          preserveNullAndEmptyArrays: true
        }
      },
      { $unwind: { path: '$modules', includeArrayIndex: 'moduleIndex' } },
      {
        $unwind: {
          path: '$modules.quizzes',
          includeArrayIndex: 'quizIndex',
          preserveNullAndEmptyArrays: true
        }
      },
      {
        $match: {
          'modules.quizzes.dueDate': { $exists: true, $ne: null }
        }
      },
      {
        $project: {
          id: { $concat: [{ $toString: '$_id' }, '_quiz_', { $toString: '$moduleIndex' }, '_', { $toString: '$quizIndex' }] },
          title: '$modules.quizzes.title',
          description: '$modules.quizzes.description',
          dueDate: '$modules.quizzes.dueDate',
          courseId: { $toString: '$_id' },
          courseName: '$name',
          courseCode: '$code',
          moduleTitle: '$modules.title',
          totalPoints: { $ifNull: ['$modules.quizzes.totalPoints', 0] },
          type: 'quiz',
          instructor: {
            $cond: [
              { $ifNull: ['$instructorInfo', false] },
              {
                firstName: '$instructorInfo.firstName',
                lastName: '$instructorInfo.lastName',
                email: '$instructorInfo.email'
              },
              null
            ]
          }
        }
      }
    ]);

    res.status(200).json({
      success: true,
      data: { assignments: assignmentItems, quizzes: quizItems }
    });
  } catch (error) {
    console.error('Get learner calendar items error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching calendar items',
      error: error.message,
    });
  }
});

// @route   GET /api/courses/:courseId/enrolled-learners
// @desc    Get all active enrolled learners for a specific course (Instructor only)
// @access  Private (Instructor only)
router.get('/:courseId/enrolled-learners', protect, authorize('instructor'), async (req, res) => {
  try {
    const { courseId } = req.params;

    // Validate course ID
    if (!courseId || !mongoose.Types.ObjectId.isValid(courseId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid course ID',
      });
    }

    // Get course to verify it exists and check instructor ownership
    const course = await Course.findById(courseId).select('_id instructor name code');
    
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Verify instructor owns this course
    if (!canInstructorManageCourse(course, req.user.id)) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to access enrollments for this course',
      });
    }

    // Get CourseEnrollment model
    const CourseEnrollment = require('../models/CourseEnrollment');
    const User = require('../models/User');

    // Find all active enrollments for this course
    const enrollments = await CourseEnrollment.find({
      course: courseId,
      status: 'active',
    })
      .populate('user', 'firstName lastName email avatar role studentId')
      .sort({ enrolledDate: -1 });

    // Filter to only learners and format the response
    const learners = enrollments
      .filter(enrollment => enrollment.user && enrollment.user.role === 'learner')
      .map(enrollment => ({
        id: enrollment.user._id.toString(),
        firstName: enrollment.user.firstName || '',
        lastName: enrollment.user.lastName || '',
        email: enrollment.user.email || '',
        avatar: enrollment.user.avatar || null,
        studentId: enrollment.user.studentId || null,
        displayName: `${enrollment.user.firstName || ''} ${enrollment.user.lastName || ''}`.trim() || enrollment.user.email || 'Unknown',
      }));

    res.status(200).json({
      success: true,
      data: {
        learners,
      },
    });
  } catch (error) {
    console.error('Get enrolled learners error:', error);
    res.status(500).json({
      success: false,
      message: 'Server error while fetching enrolled learners',
      error: error.message,
    });
  }
});

module.exports = router;

