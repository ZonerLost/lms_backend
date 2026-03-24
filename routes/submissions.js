const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const { protect, authorize } = require('../middleware/auth');
const Submission = require('../models/Submission');
const PharmacySubmission = require('../models/PharmacySubmission');
const CourseSubmission = require('../models/CourseSubmission');
const Assignment = require('../models/Assignment');
const Quiz = require('../models/Quiz');
const PharmacyQuiz = require('../models/PharmacyQuiz');
const PharmacyAssignment = require('../models/PharmacyAssignment');
const Course = require('../models/Course');
const Module = require('../models/Module');
const Grade = require('../models/Grade');
const PharmacyGrade = require('../models/PharmacyGrade');
const { uploadFileToCloudinary, getResourceType } = require('../utils/uploadFileToCloudinary');
const { logInstructorActivity } = require('../utils/instructorActivityLogger');

const router = express.Router();

// Build a canonical key for pharmacy submissions so each quiz/assignment gets its own submission record.
// This prevents collisions when a pharmacy has multiple quizzes (module quizzes + additional content quizzes),
// and supports "latest attempt replaces answers" behavior.
function buildPharmacyItemKey({ assignment, quiz, moduleItemId, moduleId, course }) {
  if (assignment) return `assignment:${assignment}`;
  if (moduleItemId) {
    // Prefer moduleId to avoid collisions across modules; fall back to course-scoped key if moduleId is absent.
    if (moduleId && mongoose.Types.ObjectId.isValid(moduleId)) {
      return `embedded:${moduleId}:${moduleItemId}`;
    }
    return `embedded:${course}:${moduleItemId}`;
  }
  if (quiz) return `quiz:${quiz}`;
  return null;
}

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB limit
  },
  fileFilter: (req, file, cb) => {
    // Allow various file types for assignment submissions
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

// @route   POST /api/submissions
// @desc    Create a new submission (assignment or quiz)
// @access  Private (Learner)
router.post(
  '/',
  protect,
  authorize('learner'),
  upload.any(), // Accept multiple files
  [
    body('assignment')
      .optional()
      .custom(async (value, { req }) => {
        if (value) {
          let assignment = null;
          // For pharmacy submissions, check PharmacyAssignment collection first
          if (req.body.isPharmacySubmission) {
            assignment = await PharmacyAssignment.findById(value);
            // If not found in PharmacyAssignment, try regular Assignment collection
            if (!assignment) {
              assignment = await Assignment.findById(value);
            }
          } else {
            // For regular submissions, check Assignment collection
            assignment = await Assignment.findById(value);
          }
          
          if (!assignment) {
            throw new Error('Assignment not found');
          }
          
          // Check status - PharmacyAssignment uses 'published', Assignment uses 'Published'
          const status = assignment.status;
          const isPublished = status === 'Published' || status === 'published';
          if (!isPublished) {
            throw new Error('Assignment is not published');
          }
        }
        return true;
      }),
    body('quiz')
      .optional()
      .custom(async (value, { req }) => {
        // For pharmacy submissions from modules, quiz might be null or a string ID (embedded in module)
        if (req.body.isPharmacySubmission) {
          // For pharmacy submissions, allow null or string IDs (moduleItemId)
          // These quizzes are embedded in modules and don't exist in the Quiz collection
          if (!value || typeof value === 'string') {
            return true; // Allow null or string IDs for pharmacy submissions
          }
        }
        if (value) {
          // Only validate if it's a valid MongoDB ObjectId
          if (mongoose.Types.ObjectId.isValid(value)) {
            let quiz = null;
            // For pharmacy submissions, check PharmacyQuiz collection first
            if (req.body.isPharmacySubmission) {
              quiz = await PharmacyQuiz.findById(value);
              // If not found in PharmacyQuiz, try regular Quiz collection
              if (!quiz) {
                quiz = await Quiz.findById(value);
              }
            } else {
              // For regular submissions, check Quiz collection
              quiz = await Quiz.findById(value);
            }
            
            if (!quiz) {
              throw new Error('Quiz not found');
            }
            
            // Check status - PharmacyQuiz uses 'published', Quiz uses 'Published'
            const status = quiz.status;
            const isPublished = status === 'Published' || status === 'published';
            if (!isPublished) {
              throw new Error('Quiz is not published');
            }
          } else {
            // If it's not a valid ObjectId and not a pharmacy submission, it's invalid
            if (!req.body.isPharmacySubmission) {
              throw new Error('Invalid quiz ID format');
            }
            // For pharmacy submissions, allow string IDs (moduleItemId)
            return true;
          }
        }
        return true;
      }),
    body('course')
      .notEmpty()
      .withMessage('Course is required'),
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

      const { assignment, quiz, course, answers, timeSpent, isPharmacySubmission, pharmacy, moduleItemId, moduleId, itemType, isDraft } = req.body;
      const isAssignmentSubmission = !!assignment || itemType === 'assignment';
      const isDraftSubmission = isDraft === true || isDraft === 'true';
      
      // Log the incoming request data for debugging
      console.log('=== SUBMISSION REQUEST ===');
      console.log('Quiz ID from request:', quiz);
      console.log('Quiz ID type:', typeof quiz);
      console.log('Is valid ObjectId:', quiz ? mongoose.Types.ObjectId.isValid(quiz) : 'N/A');
      console.log('Assignment ID from request:', assignment);
      console.log('ItemType:', itemType);
      console.log('ModuleItemId:', moduleItemId);
      console.log('ModuleId:', moduleId);
      console.log('Course ID:', course);
      console.log('Is Pharmacy Submission:', isPharmacySubmission);
      console.log('========================');

      // Validate that either assignment or quiz is provided
      // Exception: For pharmacy submissions from modules, both can be null (embedded content)
      if (!assignment && !quiz && !isPharmacySubmission) {
        return res.status(400).json({
          success: false,
          message: 'Either assignment or quiz must be provided',
        });
      }

      if (assignment && quiz) {
        return res.status(400).json({
          success: false,
          message: 'Cannot submit both assignment and quiz',
        });
      }

      // Get the assignment or quiz to check due date and settings
      // For pharmacy submissions from modules, item might be null (embedded content)
      // For pharmacy submissions, check PharmacyQuiz/PharmacyAssignment collections first
      let assignmentDoc = null;
      let quizDoc = null;
      
      if (assignment) {
        if (isPharmacySubmission && mongoose.Types.ObjectId.isValid(assignment)) {
          // For pharmacy submissions, check PharmacyAssignment collection first
          assignmentDoc = await PharmacyAssignment.findById(assignment);
          // If not found in PharmacyAssignment, try regular Assignment collection
          if (!assignmentDoc) {
            assignmentDoc = await Assignment.findById(assignment);
          }
        } else if (!isPharmacySubmission) {
          assignmentDoc = await Assignment.findById(assignment);
        }
      }
      
      if (quiz) {
        if (mongoose.Types.ObjectId.isValid(quiz)) {
          if (isPharmacySubmission) {
            // For pharmacy submissions, check PharmacyQuiz collection first
            quizDoc = await PharmacyQuiz.findById(quiz);
            // If not found in PharmacyQuiz, try regular Quiz collection
            if (!quizDoc) {
              quizDoc = await Quiz.findById(quiz);
            }
          } else {
            // For regular submissions, check Quiz collection
            quizDoc = await Quiz.findById(quiz);
          }
        } else {
          // It's a string ID (moduleItemId) for embedded quiz, skip database lookup
          console.log('Quiz ID is a string (moduleItemId), skipping database lookup');
        }
      }
      
      const item = assignmentDoc || quizDoc;

      // For pharmacy submissions from modules, we allow null item (embedded content)
      if (!item && !isPharmacySubmission) {
        return res.status(404).json({
          success: false,
          message: assignment ? 'Assignment not found' : 'Quiz not found',
        });
      }
      
      // For pharmacy submissions with null item, set default values
      if (!item && isPharmacySubmission) {
        // Use default settings for embedded quizzes/assignments
        // These will be validated from the module content on the frontend
      }

      // Check if due date has passed (only if item exists)
      const now = new Date();
      let status = isDraftSubmission ? 'Draft' : 'Submitted';
      if (!isDraftSubmission && item && item.dueDate) {
        const dueDate = new Date(item.dueDate);
        if (now > dueDate && !item.submissionSettings?.allowLateSubmissions) {
          return res.status(400).json({
            success: false,
            message: 'Due date has passed and late submissions are not allowed',
          });
        } else if (now > dueDate && item.submissionSettings?.allowLateSubmissions) {
          status = 'Late';
        }
      }

      // Determine which model to use based on isPharmacySubmission flag
      const SubmissionModel = isPharmacySubmission ? PharmacySubmission : Submission;

      // Canonical key for pharmacy submissions (one document per item per learner per course)
      const pharmacyItemKey = isPharmacySubmission
        ? buildPharmacyItemKey({ assignment, quiz, moduleItemId, moduleId, course })
        : null;

      if (isPharmacySubmission && !pharmacyItemKey) {
        return res.status(400).json({
          success: false,
          message: 'Missing quiz/assignment identifier for pharmacy submission (quiz, assignment, or moduleItemId is required)',
        });
      }

      // Pharmacy ASSIGNMENTS:
      // - allow saving/updating a DRAFT
      // - allow submitting once (Draft -> Submitted)
      // - block any changes once Submitted/Graded/Late exist
      if (isPharmacySubmission && isAssignmentSubmission) {
        const existingOne = await SubmissionModel.findOne({
          learner: req.user.id,
          course: course,
          itemKey: pharmacyItemKey,
        }).sort({ createdAt: -1 });

        // Legacy fallback (pre-itemKey)
        let legacyExisting = null;
        if (!existingOne) {
          const legacyQuery = { learner: req.user.id, course: course };
          if (assignment && mongoose.Types.ObjectId.isValid(assignment)) {
            legacyQuery.assignment = assignment;
          } else if (moduleItemId) {
            legacyQuery.moduleItemId = moduleItemId;
          }
          legacyExisting = await SubmissionModel.findOne(legacyQuery).sort({ createdAt: -1 });
        }

        const existing = existingOne || legacyExisting;
        if (existing && existing.status && existing.status !== 'Draft') {
          return res.status(400).json({
            success: false,
            message: 'You have already submitted this assignment.',
          });
        }
      }
      
      // Check attempt number - query for existing submissions of the correct type
      // IMPORTANT: Always include course to match submissions from the same course
      // IMPORTANT: We need to check for submissions that might conflict with BOTH indexes
      // For quiz submissions, we need to check both:
      // 1. Submissions with quiz: <quizId> (quiz index)
      // 2. Submissions with assignment: null (assignment index might still check null values)
      let query;
      if (assignment || (isPharmacySubmission && isAssignmentSubmission)) {
        // For pharmacy submissions, key by itemKey to avoid collisions
        query = isPharmacySubmission
          ? { learner: req.user.id, course: course, itemKey: pharmacyItemKey }
          : { assignment: assignment, learner: req.user.id, course: course };
      } else {
        if (isPharmacySubmission) {
          // Pharmacy quiz submissions are keyed by itemKey to ensure each quiz is independent.
          query = { learner: req.user.id, course: course, itemKey: pharmacyItemKey };
        } else {
          // For non-pharmacy quiz submissions, distinguish between embedded quizzes and additional content quizzes
          // For additional content quizzes (has valid quiz ObjectId) or regular quizzes
          if (quiz && mongoose.Types.ObjectId.isValid(quiz)) {
            // Match by quiz ID - this is for additional content quizzes or regular quizzes
            query = {
              learner: req.user.id,
              course: course, // Include course to match submissions from the same course
              quiz: quiz, // Match by specific quiz ID
            };
          } else {
            // Fallback: if quiz is not a valid ObjectId, this shouldn't happen for additional content
            // But handle it gracefully
            query = {
              learner: req.user.id,
              course: course,
              $or: [
                { quiz: quiz },
                { 
                  quiz: { $exists: false },
                  assignment: null 
                }
              ]
            };
          }
        }
      }
      
      console.log('Checking for existing submissions with query:', JSON.stringify(query));
      const existingSubmissions = await SubmissionModel.find(query).sort({ attemptNumber: -1 });
      console.log(`Found ${existingSubmissions.length} existing submission(s)`);
      
      // Also check specifically for the quiz to get the correct attempt number
      // For pharmacy submissions with moduleItemId, also check by moduleItemId
      // IMPORTANT: Include course in query to avoid conflicts between different courses
      // IMPORTANT: For additional content quizzes, match by quiz ID. For embedded quizzes, match by moduleItemId
      let quizQuery = {
        learner: req.user.id,
        course: course, // Include course to match submissions from the same course
      };
      
      if (isPharmacySubmission) {
        quizQuery.itemKey = pharmacyItemKey;
        console.log('Pharmacy submission - using itemKey for quiz query:', pharmacyItemKey);
      } else if (quiz) {
        // For regular (non-pharmacy) quizzes, match by quiz ID
        quizQuery.quiz = quiz;
        console.log('Using quiz ID for regular quiz query:', quiz);
      }
      
      const quizSubmissions = await SubmissionModel.find(quizQuery).sort({ attemptNumber: -1 });

      // For pharmacy submissions, support legacy documents that were keyed by quiz/moduleItemId instead of itemKey.
      // This avoids resetting attempts to 1 after deploying itemKey.
      let effectiveQuizSubmissions = quizSubmissions;
      if (isPharmacySubmission && effectiveQuizSubmissions.length === 0) {
        const legacyQuizQuery = { learner: req.user.id, course: course };
        if (moduleItemId) {
          legacyQuizQuery.moduleItemId = moduleItemId;
        } else if (assignment) {
          legacyQuizQuery.assignment = assignment;
        } else if (quiz && mongoose.Types.ObjectId.isValid(quiz)) {
          legacyQuizQuery.quiz = quiz;
        }
        const legacy = await SubmissionModel.find(legacyQuizQuery).sort({ attemptNumber: -1 });
        if (legacy.length > 0) {
          effectiveQuizSubmissions = legacy;
          console.log(`Using legacy pharmacy submissions for attempt calc (count=${legacy.length})`);
        }
      }

      console.log(`Found ${effectiveQuizSubmissions.length} quiz-specific submission(s) for this specific quiz`);
      if (effectiveQuizSubmissions.length > 0) {
        console.log('Quiz-specific submissions:', effectiveQuizSubmissions.map(s => ({
          id: s._id,
          quiz: s.quiz ? s.quiz.toString() : 'null',
          moduleItemId: s.moduleItemId || 'null',
          itemKey: s.itemKey || 'null',
          attemptNumber: s.attemptNumber,
        })));
      }

      // Calculate attempt number:
      // - Pharmacy quizzes: increment attemptNumber (latest attempt replaces answers)
      // - Pharmacy assignments: always attemptNumber = 1 (single-submit)
      // - Non-pharmacy: keep existing behavior
      let nextAttemptNumber = 1;
      if (isPharmacySubmission && isAssignmentSubmission) {
        nextAttemptNumber = 1;
      } else {
        nextAttemptNumber = effectiveQuizSubmissions[0] ? (effectiveQuizSubmissions[0].attemptNumber || 0) + 1 : 1;
      }
      console.log(`Calculated next attempt number for THIS quiz: ${nextAttemptNumber}`);
      console.log(`This is attempt #${nextAttemptNumber} for quiz: ${quiz || 'moduleItemId: ' + req.body.moduleItemId || 'unknown'}`);
      
      // For non-pharmacy submissions, continue with normal logic
      if (!isPharmacySubmission) {
        
        // CRITICAL: Check for conflicts with the assignment index BEFORE creating
        // The sparse index on assignment checks null values, so we need to handle this
        if (!assignment) {
          // Check if there's already a submission with null assignment that would conflict
          const nullAssignmentConflict = await SubmissionModel.findOne({
            assignment: null,
            learner: req.user.id,
            attemptNumber: nextAttemptNumber,
          });
          
          if (nullAssignmentConflict) {
            console.log('Found potential conflict with null assignment submission');
            console.log('Conflict submission:', {
              id: nullAssignmentConflict._id,
              quiz: nullAssignmentConflict.quiz ? nullAssignmentConflict.quiz.toString() : 'none',
              assignment: nullAssignmentConflict.assignment,
              attemptNumber: nullAssignmentConflict.attemptNumber,
            });
            
            // Check if this is the same quiz submission
            if (nullAssignmentConflict.quiz && nullAssignmentConflict.quiz.toString() === quiz) {
              console.log('This IS the same quiz - submission already exists!');
              return res.status(400).json({
                success: false,
                message: `You have already submitted this quiz. Your latest attempt was #${nullAssignmentConflict.attemptNumber}.`,
              });
            }
            
            // It's a different submission, find the max attempt for null assignments and increment
            console.log('Different submission with null assignment, finding max attempt...');
            const allNullAssignmentSubs = await SubmissionModel.find({
              assignment: null,
              learner: req.user.id,
            }).sort({ attemptNumber: -1 });
            
            if (allNullAssignmentSubs.length > 0) {
              const maxNullAttempt = allNullAssignmentSubs[0].attemptNumber;
              nextAttemptNumber = maxNullAttempt + 1;
              console.log(`Adjusted attempt number to ${nextAttemptNumber} to avoid null assignment conflict`);
            }
          }
        }

        // Check max attempts (only if item exists)
        if (item) {
          const maxAttempts = item.submissionSettings?.maxAttempts || 1;
          if (nextAttemptNumber > maxAttempts) {
            return res.status(400).json({
              success: false,
              message: `Maximum attempts (${maxAttempts}) exceeded`,
            });
          }
        }
      } else {
        // For pharmacy submissions, check max attempts if quiz/assignment data is available
        // Try to get max attempts from the quiz/assignment if available
        let maxAttemptsForPharmacy = null;
        if (item) {
          maxAttemptsForPharmacy = item.submissionSettings?.maxAttempts || item.maxAttempts || null;
        } else if (isPharmacySubmission && req.body.moduleItemId) {
          // For embedded quizzes, maxAttempts might be in the request body or need to be checked differently
          // For now, we'll allow it and let the frontend handle the check
        }
        
        if (maxAttemptsForPharmacy !== null && nextAttemptNumber > maxAttemptsForPharmacy) {
          return res.status(400).json({
            success: false,
            message: `Maximum attempts (${maxAttemptsForPharmacy}) exceeded. You have already completed ${maxAttemptsForPharmacy} attempt(s).`,
          });
        }
        
        console.log(`Pharmacy submission: Calculated attempt number ${nextAttemptNumber}, max allowed: ${maxAttemptsForPharmacy || 'unlimited'}`);
      }

      // Parse answers from JSON string if needed
      let parsedAnswers = [];
      if (answers) {
        if (typeof answers === 'string') {
          try {
            parsedAnswers = JSON.parse(answers);
          } catch (parseError) {
            console.error('Error parsing answers JSON:', parseError);
            return res.status(400).json({
              success: false,
              message: 'Invalid answers format',
              error: parseError.message,
            });
          }
        } else if (Array.isArray(answers)) {
          parsedAnswers = answers;
        } else {
          console.error('Answers must be a string or array, received:', typeof answers);
          return res.status(400).json({
            success: false,
            message: 'Answers must be a JSON string or array',
          });
        }
      } else if (!isDraftSubmission) {
        console.error('No answers provided in request body');
        return res.status(400).json({
          success: false,
          message: 'Answers are required',
        });
      }

      // Handle file uploads for assignment answers
      const fileMap = {}; // Map questionId to file info
      if (req.files && req.files.length > 0) {
        for (const file of req.files) {
          const questionId = parseInt(file.fieldname.replace('answer_', ''));
          if (!isNaN(questionId)) {
            const resourceType = getResourceType(file.mimetype);
            const safeSuffix = String(assignment || quiz || moduleItemId || pharmacyItemKey || 'submission')
              .replace(/[^a-zA-Z0-9-_]/g, '_');
            const folder = `lms-submissions/${req.user._id}/${safeSuffix}`;

            const result = await uploadFileToCloudinary(file.buffer, folder, resourceType);

            let fileType = 'pdf';
            if (file.mimetype.includes('word')) {
              fileType = 'docx';
            } else if (file.mimetype === 'application/pdf') {
              fileType = 'pdf';
            } else if (file.mimetype.startsWith('image/')) {
              fileType = file.mimetype.split('/')[1];
            } else if (file.mimetype === 'text/plain') {
              fileType = 'txt';
            }

            fileMap[questionId] = {
              fileUrl: result.secure_url,
              fileType: fileType,
              fileName: file.originalname,
              publicId: result.public_id,
            };
          }
        }
      }

      // Process answers and merge file info
      const processedAnswers = parsedAnswers.map((answer) => {
        const answerObj = {
          questionId: parseInt(answer.questionId),
          answer: answer.answer,
        };

        // Preserve existing file info if provided (e.g., draft saved earlier)
        if (answer.fileUrl) answerObj.fileUrl = answer.fileUrl;
        if (answer.fileType) answerObj.fileType = answer.fileType;
        if (answer.fileName) answerObj.fileName = answer.fileName;
        if (answer.publicId) answerObj.publicId = answer.publicId;

        // If there's a newly uploaded file for this question, add/override file info
        if (fileMap[answer.questionId]) {
          answerObj.fileUrl = fileMap[answer.questionId].fileUrl;
          answerObj.fileType = fileMap[answer.questionId].fileType;
          answerObj.fileName = fileMap[answer.questionId].fileName;
          answerObj.publicId = fileMap[answer.questionId].publicId;
        }

        return answerObj;
      });

      // For quizzes, calculate score automatically only for NON-pharmacy quizzes.
      // Pharmacy quizzes (additional content) should NOT be auto-graded; instructors will grade them manually.
      let score = isPharmacySubmission ? null : 0;
      let grade = null;
      if (!isPharmacySubmission && quiz && quizDoc && quizDoc.gradingSettings?.autoGrade) {
        const totalQuestions = quizDoc.questions.length;
        let correctAnswers = 0;

        processedAnswers.forEach((answer) => {
          const question = quizDoc.questions[answer.questionId];
          if (question && answer.answer === question.correctAnswer) {
            correctAnswers++;
          }
        });

        if (quizDoc.gradingSettings.gradingType === 'percentage') {
          score = Math.round((correctAnswers / totalQuestions) * 100);
        } else {
          // Points: calculate based on total points
          const pointsPerQuestion = quizDoc.totalPoints / totalQuestions;
          score = Math.round(correctAnswers * pointsPerQuestion);
        }

        // Determine grade based on passing grade
        const passingGrade = quizDoc.gradingSettings.passingGrade;
        if (score >= passingGrade) {
          status = 'Graded';
          // Calculate letter grade
          if (score >= 90) grade = 'A';
          else if (score >= 80) grade = 'B';
          else if (score >= 70) grade = 'C';
          else if (score >= 60) grade = 'D';
          else grade = 'F';
        } else {
          status = 'Graded';
          grade = 'F';
        }
      }

      // Create submission - only set the relevant field (assignment or quiz)
      // For embedded quizzes (string IDs), set quiz to null and use moduleItemId instead
      const submissionData = {
        learner: req.user.id,
        course: course,
        answers: processedAnswers,
        status,
        score,
        grade,
        attemptNumber: nextAttemptNumber,
        timeSpent: timeSpent ? parseInt(timeSpent) : 0,
      };

      // Pharmacy submissions are keyed by itemKey (one document per item per learner per course)
      if (isPharmacySubmission) {
        submissionData.itemKey = pharmacyItemKey;
        if (moduleId && mongoose.Types.ObjectId.isValid(moduleId)) {
          submissionData.moduleId = moduleId;
        }
      }
      
      if (assignment) {
        submissionData.assignment = assignment;
        // Don't set quiz field - let it be undefined
        console.log('Setting assignment field to:', assignment);
      } else if (quiz) {
        // For pharmacy submissions, check if this is an embedded quiz (moduleItemId) or additional content quiz
        if (isPharmacySubmission) {
          if (moduleItemId) {
            // Embedded quiz - don't set quiz field, use moduleItemId instead
            console.log('Embedded quiz detected - skipping quiz field, using moduleItemId:', moduleItemId);
            // Don't set quiz field - leave it undefined
          } else if (mongoose.Types.ObjectId.isValid(quiz)) {
            // Additional content quiz - set quiz field with MongoDB ObjectId
            submissionData.quiz = quiz;
            console.log('Additional content quiz - setting quiz field to:', quiz);
          } else {
            console.warn('WARNING: Pharmacy submission has quiz but it\'s not a valid ObjectId:', quiz);
            console.warn('This should not happen for additional content quizzes.');
          }
        } else {
          // Regular (non-pharmacy) quiz submission
          if (mongoose.Types.ObjectId.isValid(quiz)) {
            submissionData.quiz = quiz;
            console.log('Regular quiz - setting quiz field to:', quiz);
          } else {
            console.warn('Invalid quiz ID format for regular submission:', quiz);
          }
        }
        // Don't set assignment field - let it be undefined
      } else {
        console.log('No quiz or assignment provided in submission data');
      }
      
      // Add pharmacy field if it's a pharmacy submission
      if (isPharmacySubmission && pharmacy) {
        submissionData.pharmacy = pharmacy;
      }
      
      // Add moduleItemId for embedded quizzes/assignments (from modules)
      if (isPharmacySubmission && req.body.moduleItemId) {
        submissionData.moduleItemId = req.body.moduleItemId;
      }
      
      // Debug: Log the final submission data to ensure quiz is not set for embedded quizzes
      console.log('Final submission data before save:', JSON.stringify(submissionData, null, 2));
      console.log('Quiz field value:', submissionData.quiz);
      console.log('ModuleItemId:', submissionData.moduleItemId);
      
      console.log('Attempting to create submission with:', {
        [assignment ? 'assignment' : 'quiz']: assignment || quiz,
        learner: req.user.id,
        attemptNumber: nextAttemptNumber,
        isPharmacySubmission: isPharmacySubmission || false,
        collection: isPharmacySubmission ? 'pharmacysubmissions' : 'submissions',
      });

      // Check if there's an existing submission that should be updated
      let existingSubmission = null
      if (isPharmacySubmission) {
        // First, find any existing submission for this quiz/assignment (regardless of attemptNumber)
        // IMPORTANT: Always include course to match submissions from the same course
        const existingQuery = {
          learner: req.user.id,
          course: course,
          itemKey: pharmacyItemKey,
        };
        console.log('Pharmacy submission - existing query (itemKey):', JSON.stringify(existingQuery, null, 2));
        
        console.log('Pharmacy submission - existing query:', JSON.stringify(existingQuery, null, 2));
        
        console.log('Looking for existing submission with query:', JSON.stringify(existingQuery, null, 2));
        // Find the latest submission to update (attemptNumber for quizzes, createdAt for assignments)
        let existingSubs = await SubmissionModel.find(existingQuery).sort(
          isAssignmentSubmission ? { createdAt: -1 } : { attemptNumber: -1 }
        );
        existingSubmission = existingSubs.length > 0 ? existingSubs[0] : null;

        // Fallback for legacy documents created before itemKey existed (keyed by quiz/moduleItemId/assignment)
        if (!existingSubmission) {
          const legacyExistingQuery = { learner: req.user.id, course: course };
          if (moduleItemId) {
            legacyExistingQuery.moduleItemId = moduleItemId;
          } else if (assignment) {
            legacyExistingQuery.assignment = assignment;
          } else if (quiz && mongoose.Types.ObjectId.isValid(quiz)) {
            legacyExistingQuery.quiz = quiz;
          }
          existingSubs = await SubmissionModel.find(legacyExistingQuery).sort({ attemptNumber: -1 });
          existingSubmission = existingSubs.length > 0 ? existingSubs[0] : null;
        }
        
        if (existingSubmission) {
          // Ensure itemKey/moduleId are set for future lookups (lazy migration)
          if (!existingSubmission.itemKey) {
            existingSubmission.itemKey = pharmacyItemKey;
          }
          if (moduleId && mongoose.Types.ObjectId.isValid(moduleId) && !existingSubmission.moduleId) {
            existingSubmission.moduleId = moduleId;
          }
          console.log('Found existing submission to update:', {
            id: existingSubmission._id,
            currentAttemptNumber: existingSubmission.attemptNumber,
            newAttemptNumber: nextAttemptNumber,
            moduleItemId: existingSubmission.moduleItemId,
            itemKey: existingSubmission.itemKey,
            quiz: existingSubmission.quiz ? existingSubmission.quiz.toString() : 'null',
            assignment: existingSubmission.assignment ? existingSubmission.assignment.toString() : 'null',
            course: existingSubmission.course ? existingSubmission.course.toString() : 'null',
          });
          
          // If the existing submission has the same attemptNumber we're trying to create, use it
          // This handles the case where the submission already exists with this attemptNumber
          if (existingSubmission.attemptNumber === nextAttemptNumber) {
            console.log('Existing submission already has the same attemptNumber, will update it');
          }
        } else {
          console.log('No existing submission found, will create new one with attemptNumber:', nextAttemptNumber);
          console.log('Submission data will have:', {
            quiz: quiz ? quiz.toString() : 'null',
            assignment: assignment ? assignment.toString() : 'null',
            course: course ? course.toString() : 'null',
            moduleItemId: req.body.moduleItemId || 'null',
            attemptNumber: nextAttemptNumber,
          });
          
          // Before creating, check if a submission with this exact attemptNumber already exists
          // This handles race conditions where two requests try to create with the same attemptNumber
          // CRITICAL: Use the same query logic as the initial check to ensure we match the SAME quiz
          const exactAttemptQuery = {
            learner: req.user.id,
            course: course,
            itemKey: pharmacyItemKey,
            attemptNumber: nextAttemptNumber,
          };
          
          const exactAttemptSubmission = await SubmissionModel.findOne(exactAttemptQuery);
          if (exactAttemptSubmission) {
            console.log('Found submission with exact attemptNumber, will update instead of create:', {
              id: exactAttemptSubmission._id,
              attemptNumber: exactAttemptSubmission.attemptNumber,
            });
            existingSubmission = exactAttemptSubmission;
          }
        }
      }

      // If existing submission found, update it instead of creating new one
      let submission;
      let isUpdate = false;
      if (existingSubmission) {
        // Pharmacy assignments: only update while Draft; submitting will flip to Submitted/Late.
        if (isPharmacySubmission && isAssignmentSubmission && existingSubmission.status && existingSubmission.status !== 'Draft') {
          return res.status(400).json({
            success: false,
            message: 'You have already submitted this assignment.',
          });
        }
        // Update existing submission (replace previous attempt)
        // For pharmacy submissions, update the first submission but increment attemptNumber
        existingSubmission.answers = processedAnswers
        existingSubmission.status = status
        existingSubmission.score = score
        existingSubmission.grade = grade
        existingSubmission.timeSpent = timeSpent ? parseInt(timeSpent) : 0
        existingSubmission.submittedAt = new Date()
        // Update attemptNumber to reflect the current attempt
        existingSubmission.attemptNumber = nextAttemptNumber
        submission = await existingSubmission.save()
        isUpdate = true
        console.log('Updated existing submission for attempt:', nextAttemptNumber);
      } else {
        // Try to create the submission - MongoDB's unique index will prevent duplicates
        try {
          submission = await SubmissionModel.create(submissionData);
        } catch (createError) {
          // If it's a duplicate key error, find the actual existing submission
          if (createError.code === 11000) {
            console.error('Duplicate key error detected!');
            console.error('Error keyPattern:', createError.keyPattern);
            console.error('Error keyValue:', createError.keyValue);
            
            // Find the actual existing submission to get the correct attempt number
            // Use the same query logic as before to ensure consistency
            let existingQuery = {
              learner: req.user.id,
              course: course,
            };
            
            if (isPharmacySubmission) {
              existingQuery.itemKey = pharmacyItemKey;
            } else {
              // For regular submissions
              if (assignment) {
                existingQuery.assignment = assignment;
              } else if (quiz) {
                existingQuery.quiz = quiz;
              }
            }
            
            console.log('Searching for existing submissions with query:', JSON.stringify(existingQuery));
            const actualExisting = await SubmissionModel.find(existingQuery).sort({ attemptNumber: -1 });
            console.log(`Found ${actualExisting.length} existing submission(s) in duplicate check`);
            
            if (actualExisting.length > 0) {
              console.log('Existing submissions:', actualExisting.map(s => ({
                id: s._id,
                attemptNumber: s.attemptNumber,
                quiz: s.quiz,
                assignment: s.assignment,
                moduleItemId: s.moduleItemId,
                course: s.course,
              })));
              const maxAttempt = actualExisting[0].attemptNumber;
              return res.status(400).json({
                success: false,
                message: isPharmacySubmission && isAssignmentSubmission
                  ? 'You have already submitted this assignment.'
                  : `You have already submitted this ${assignment ? 'assignment' : 'quiz'}. Your latest attempt was #${maxAttempt}.`,
              });
            }
            
            // If we still can't find it, try to update the existing submission instead
            // This handles race conditions where two submissions are created simultaneously
            console.log('No existing submission found in duplicate check, trying to find and update...');
            
            // Try to find by the unique index fields
            const uniqueQuery = {
              learner: req.user.id,
              course: course,
            };
            
            if (assignment) {
              uniqueQuery.assignment = assignment;
            } else if (quiz && mongoose.Types.ObjectId.isValid(quiz)) {
              uniqueQuery.quiz = quiz;
            }
            
            if (isPharmacySubmission) {
              uniqueQuery.itemKey = pharmacyItemKey;
            }
            
            const foundSubmission = await SubmissionModel.findOne(uniqueQuery).sort({ attemptNumber: -1 });
            
            if (foundSubmission) {
              // Update the existing submission
              foundSubmission.answers = processedAnswers;
              foundSubmission.status = status;
              foundSubmission.score = score;
              foundSubmission.grade = grade;
              foundSubmission.timeSpent = timeSpent ? parseInt(timeSpent) : 0;
              foundSubmission.submittedAt = new Date();
              foundSubmission.attemptNumber = nextAttemptNumber;
              
              try {
                submission = await foundSubmission.save();
                isUpdate = true;
                console.log('Updated existing submission after duplicate key error');
                // Continue to response section - submission is now set
              } catch (updateError) {
                console.error('Error updating submission:', updateError);
                return res.status(400).json({
                  success: false,
                  message: isPharmacySubmission && isAssignmentSubmission
                    ? 'You have already submitted this assignment.'
                    : `You have already submitted this ${assignment ? 'assignment' : 'quiz'}. Your latest attempt was #${foundSubmission.attemptNumber}.`,
                });
              }
            } else {
              // If we still can't find it, there might be a data inconsistency
              console.error('WARNING: Duplicate key error but no submissions found in query!');
              console.error('This might indicate a data inconsistency or query issue.');
              return res.status(400).json({
                success: false,
                message: 'Submission already exists for this attempt. Please refresh the page and try again.',
              });
            }
          } else {
            // Re-throw if it's not a duplicate key error
            throw createError;
          }
        }
      }

      // Populate references
      await submission.populate([
        { path: assignment ? 'assignment' : 'quiz' },
        { path: 'learner', select: 'firstName lastName email profilePicture' },
        { path: 'course', select: 'name code' },
      ]);

      res.status(isUpdate ? 200 : 201).json({
        success: true,
        message: isUpdate ? 'Submission updated successfully' : 'Submission created successfully',
        data: submission,
      });
    } catch (error) {
      console.error('Create submission error:', error);
      
      // Handle multer errors
      if (error.message.includes('File type')) {
        return res.status(400).json({
          success: false,
          message: error.message,
        });
      }

      // Other errors are handled here (duplicate key errors are handled in the inner try-catch above)

      res.status(500).json({
        success: false,
        message: 'Error creating submission',
        error: error.message,
      });
    }
  }
);

// @route   GET /api/submissions
// @desc    Get submissions (filtered by learner if learner, or all if admin/instructor)
// @access  Private
router.get('/', protect, async (req, res) => {
  try {
    const {
      assignment,
      quiz,
      learner,
      course,
      status,
      itemKey,
    } = req.query;

    // Build query
    const query = {};

    // If user is a learner, only show their own submissions
    if (req.user.role === 'learner') {
      query.learner = req.user.id;
    } else if (learner) {
      // Admins/instructors can filter by learner
      query.learner = learner;
    }

    // Check if assignment/quiz ID is a course-based ID (format: courseId_moduleIndex_itemIndex)
    let isCourseBased = false;
    let courseId = null;
    let moduleIndex = null;
    let itemIndex = null;
    let itemType = null;

    if (assignment) {
      // Check if assignment ID matches course-based pattern: courseId_moduleIndex_assignmentIndex
      const assignmentParts = assignment.split('_');
      if (assignmentParts.length === 3 && mongoose.Types.ObjectId.isValid(assignmentParts[0])) {
        isCourseBased = true;
        courseId = assignmentParts[0];
        moduleIndex = parseInt(assignmentParts[1]);
        itemIndex = parseInt(assignmentParts[2]);
        itemType = 'assignment';
      } else {
        query.assignment = assignment;
      }
    }

    if (quiz) {
      // Check if quiz ID matches course-based pattern: courseId_moduleIndex_quizIndex
      const quizParts = quiz.split('_');
      if (quizParts.length === 3 && mongoose.Types.ObjectId.isValid(quizParts[0])) {
        isCourseBased = true;
        courseId = quizParts[0];
        moduleIndex = parseInt(quizParts[1]);
        itemIndex = parseInt(quizParts[2]);
        itemType = 'quiz';
      } else {
        query.quiz = quiz;
      }
    }

    // If it's a course-based assignment/quiz, fetch from CourseSubmission
    if (isCourseBased) {
      try {
        // Fetch the course to get module information
        const courseDoc = await Course.findById(courseId);
        if (!courseDoc || !courseDoc.modules || !courseDoc.modules[moduleIndex]) {
          return res.status(200).json({
            success: true,
            data: [],
          });
        }

        const module = courseDoc.modules[moduleIndex];
        
        // Modules have _id (mongoose generates it for embedded documents)
        const moduleId = module._id ? module._id.toString() : null;
        
        if (!moduleId) {
          return res.status(200).json({
            success: true,
            data: [],
          });
        }

        // Get the specific quiz/assignment from the module using itemIndex
        let item = null;
        if (itemType === 'quiz') {
          if (!module.quizzes || !Array.isArray(module.quizzes) || !module.quizzes[itemIndex]) {
            return res.status(200).json({
              success: true,
              data: [],
            });
          }
          item = module.quizzes[itemIndex];
        } else if (itemType === 'assignment') {
          if (!module.assignments || !Array.isArray(module.assignments) || !module.assignments[itemIndex]) {
            return res.status(200).json({
              success: true,
              data: [],
            });
          }
          item = module.assignments[itemIndex];
        }

        // Get the item's _id (Mongoose generates _id for embedded documents)
        const itemId = item && item._id ? item._id : null;
        
        if (!itemId) {
          return res.status(200).json({
            success: true,
            data: [],
          });
        }

        // Build CourseSubmission query - include itemId to filter by specific quiz/assignment
        const courseSubmissionQuery = {
          courseId: courseId,
          moduleId: moduleId,
          itemType: itemType,
          itemId: itemId, // Filter by specific quiz/assignment
        };

        // If learner filter is provided
        if (req.user.role === 'learner') {
          courseSubmissionQuery.userId = req.user.id;
          // Learners can see their own drafts, so don't filter isDraft for learners
        } else {
          // For admin/instructor views, exclude draft submissions (only show submitted/graded submissions)
          courseSubmissionQuery.isDraft = false;
          if (learner) {
            courseSubmissionQuery.userId = learner;
          }
        }

        // If status filter is provided
        if (status) {
          courseSubmissionQuery.status = status;
        }

        // Fetch course submissions for this course, module, and itemType
        const courseSubmissions = await CourseSubmission.find(courseSubmissionQuery)
          .populate('userId', 'firstName lastName email studentId profilePicture')
          .populate('courseId', 'name code')
          .sort({ submittedAt: -1 });

        // Fetch grades for these submissions
        const CourseGrade = require('../models/CourseGrade');
        const submissionIds = courseSubmissions.map(s => s._id);
        const grades = await CourseGrade.find({ courseSubmissionId: { $in: submissionIds } })
          .populate('instructorId', 'firstName lastName email');

        // Create a map of submissionId -> grade for quick lookup
        const gradeMap = {};
        grades.forEach(grade => {
          gradeMap[grade.courseSubmissionId.toString()] = {
            score: grade.score,
            grade: grade.grade,
            feedback: grade.feedback,
            gradedBy: grade.instructorId,
            gradedAt: grade.updatedAt || grade.createdAt,
          };
        });

        // Submissions are already filtered by itemId in the query, so use them directly
        const filteredSubmissions = courseSubmissions;

        // Transform CourseSubmission to match Submission format
        const transformedSubmissions = filteredSubmissions.map(submission => {
          const submissionObj = submission.toObject();
          const gradeData = gradeMap[submissionObj._id.toString()] || {};
          
          return {
            _id: submissionObj._id,
            assignment: itemType === 'assignment' ? assignment : null,
            quiz: itemType === 'quiz' ? quiz : null,
            learner: submissionObj.userId,
            course: submissionObj.courseId,
            answers: submissionObj.answers || [],
            status: submissionObj.status,
            score: gradeData.score || submissionObj.score || null,
            grade: gradeData.grade || submissionObj.grade || null,
            feedback: gradeData.feedback || null,
            submittedAt: submissionObj.submittedAt || submissionObj.createdAt,
            attemptNumber: submissionObj.attemptNumber || 1,
            gradedBy: gradeData.gradedBy || null,
            gradedAt: gradeData.gradedAt || null,
            createdAt: submissionObj.createdAt,
          };
        });

        return res.status(200).json({
          success: true,
          data: transformedSubmissions,
        });
      } catch (error) {
        console.error('Error fetching course submissions:', error);
        return res.status(500).json({
          success: false,
          message: 'Error fetching submissions',
          error: error.message,
        });
      }
    }

    if (course) {
      query.course = course;
    }

    if (status) {
      query.status = status;
    }

    // Pharmacy submissions can be queried by canonical itemKey (quiz:<id> or embedded:<moduleId>:<moduleItemId>)
    // We also support legacy submissions created before itemKey existed by OR-ing equivalent fields.
    if (itemKey) {
      query.itemKey = itemKey;
    }

    // Check if querying for pharmacy submissions
    const isPharmacyQuery = req.query.isPharmacySubmission === 'true' || req.query.isPharmacySubmission === true;
    const SubmissionModel = isPharmacyQuery ? PharmacySubmission : Submission;

    // Legacy support: if itemKey is provided for pharmacy submissions, also match older documents
    // that don't have itemKey but have the equivalent legacy fields set.
    if (isPharmacyQuery && itemKey) {
      const or = [{ itemKey }];

      if (typeof itemKey === 'string') {
        if (itemKey.startsWith('quiz:')) {
          const quizId = itemKey.slice('quiz:'.length);
          if (mongoose.Types.ObjectId.isValid(quizId)) {
            or.push({ quiz: quizId });
          }
        } else if (itemKey.startsWith('assignment:')) {
          const assignmentId = itemKey.slice('assignment:'.length);
          if (mongoose.Types.ObjectId.isValid(assignmentId)) {
            or.push({ assignment: assignmentId });
          }
        } else if (itemKey.startsWith('embedded:')) {
          const parts = itemKey.split(':');
          // embedded:<moduleIdOrCourseId>:<moduleItemId>
          const moduleIdOrCourseId = parts.length >= 3 ? parts[1] : null;
          const moduleItemId = parts.length >= 3 ? parts.slice(2).join(':') : null;
          if (moduleItemId) {
            // Match by moduleItemId (and moduleId when available)
            or.push({ moduleItemId });
            if (moduleIdOrCourseId) {
              // Some newer documents have moduleId set; older ones won't.
              or.push({ moduleItemId, moduleId: moduleIdOrCourseId });
            }
          }
        }
      }

      // Replace strict itemKey match with OR (itemKey OR legacy fields)
      delete query.itemKey;
      query.$or = or;
    }

    // Get submissions
    // NOTE: For pharmacy submissions, quiz/assignment references point to PharmacyQuiz/PharmacyAssignment,
    // so we must populate with the correct model. Also, we populate BOTH fields because query params
    // don't reliably indicate whether each submission is a quiz or assignment.
    let submissionsQuery = SubmissionModel.find(query)
      .populate('learner', 'firstName lastName email studentId profilePicture')
      .populate('course', 'name code')
      .populate('gradedBy', 'firstName lastName email')
      .sort({ submittedAt: -1 });

    if (isPharmacyQuery) {
      submissionsQuery = submissionsQuery
        .populate({ path: 'quiz', model: 'PharmacyQuiz' })
        .populate({ path: 'assignment', model: 'PharmacyAssignment' });
    } else {
      submissionsQuery = submissionsQuery.populate('quiz').populate('assignment');
    }

    const submissions = await submissionsQuery;

    res.status(200).json({
      success: true,
      data: submissions,
    });
  } catch (error) {
    console.error('Get submissions error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching submissions',
      error: error.message,
    });
  }
});

// @route   GET /api/submissions/assignment/:assignmentId
// @desc    Get all submissions for a specific assignment
// @access  Private (Instructor, Admin)
router.get('/assignment/:assignmentId', protect, async (req, res) => {
  try {
    const { assignmentId } = req.params;
    const { status } = req.query;

    // Build query
    const query = { assignment: assignmentId };

    // Add status filter if provided
    if (status) {
      query.status = status;
    }

    // Get submissions with populated data
    const submissions = await Submission.find(query)
      .populate('learner', 'firstName lastName email studentId profilePicture')
      .populate('gradedBy', 'firstName lastName email')
      .populate('assignment', 'title totalPoints dueDate')
      .sort({ submittedAt: -1 });

    // Check if assignment exists and user has permission
    const assignment = await Assignment.findById(assignmentId);
    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: 'Assignment not found',
      });
    }

    // Check if user is instructor and owns this assignment
    if (req.user.role === 'instructor' && assignment.instructor.toString() !== req.user.id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view submissions for this assignment',
      });
    }

    // Mark late submissions
    const now = new Date();
    const enrichedSubmissions = submissions.map(submission => {
      const submissionObj = submission.toObject();
      const isLate = assignment.dueDate && new Date(submission.submittedAt) > new Date(assignment.dueDate);
      submissionObj.isLate = isLate;
      return submissionObj;
    });

    res.status(200).json({
      success: true,
      count: enrichedSubmissions.length,
      data: enrichedSubmissions,
    });
  } catch (error) {
    console.error('Get assignment submissions error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching submissions',
      error: error.message,
    });
  }
});

// @route   GET /api/submissions/:id
// @desc    Get single submission by ID
// @access  Private
router.get('/:id', protect, async (req, res) => {
  try {
    // Try to find in regular Submission model first
    let submission = await Submission.findById(req.params.id)
      .populate('assignment')
      .populate('quiz')
      .populate('learner', 'firstName lastName email studentId profilePicture')
      .populate('course', 'name code')
      .populate('gradedBy', 'firstName lastName email');

    // If not found, try PharmacySubmission model
    let isPharmacySubmission = false;
    if (!submission) {
      submission = await PharmacySubmission.findById(req.params.id)
        .populate('assignment')
        .populate('quiz')
        .populate('learner', 'firstName lastName email studentId profilePicture')
        .populate('course', 'name code')
        .populate('gradedBy', 'firstName lastName email');
      isPharmacySubmission = !!submission;
    }

    if (!submission) {
      return res.status(404).json({
        success: false,
        message: 'Submission not found',
      });
    }

    // Check if user has permission to view this submission
    if (req.user.role === 'learner' && submission.learner._id.toString() !== req.user.id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view this submission',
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
      message: 'Error fetching submission',
      error: error.message,
    });
  }
});

// @route   GET /api/submissions/:id/grade
// @desc    Get grade for a submission
// @access  Private
router.get('/:id/grade', protect, async (req, res) => {
  try {
    const submissionId = req.params.id;

    // Try to find submission first to determine if it's pharmacy or regular
    let submission = await Submission.findById(submissionId);
    let isPharmacySubmission = false;
    
    if (!submission) {
      submission = await PharmacySubmission.findById(submissionId);
      isPharmacySubmission = !!submission;
    }

    if (!submission) {
      return res.status(404).json({
        success: false,
        message: 'Submission not found',
      });
    }

    // Check if user has permission to view this grade
    if (req.user.role === 'learner' && submission.learner.toString() !== req.user.id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to view this grade',
      });
    }

    // Get grade from appropriate collection
    const GradeModel = isPharmacySubmission ? PharmacyGrade : Grade;
    const grade = await GradeModel.findOne({ submission: submissionId })
      .populate('gradedBy', 'firstName lastName email')
      .populate('instructor', 'firstName lastName email');

    if (!grade) {
      // If pharmacy submissions are graded directly on pharmacysubmissions, return from submission.
      if (isPharmacySubmission && (submission.status === 'Graded' || submission.gradedAt || submission.gradedBy)) {
        // Prefer deriving total points from the source item (non-editable),
        // but keep legacy fallbacks for old records.
        let totalPoints = submission.totalPoints || null;
        try {
          if (submission.quiz) {
            const pq = await PharmacyQuiz.findById(submission.quiz).lean();
            totalPoints = pq?.totalPoints ?? totalPoints;
          } else if (submission.assignment) {
            const pa = await PharmacyAssignment.findById(submission.assignment).lean();
            totalPoints = pa?.maxPoints ?? totalPoints;
          } else if (submission.moduleId && submission.moduleItemId) {
            const moduleDoc = await Module.findById(submission.moduleId).lean();
            const child = (moduleDoc?.children || []).find((c) => String(c.id) === String(submission.moduleItemId));
            if (child?.quizData?.totalPoints !== undefined && child?.quizData?.totalPoints !== null) {
              totalPoints = child.quizData.totalPoints;
            } else if (child?.assignmentData?.maxPoints !== undefined && child?.assignmentData?.maxPoints !== null) {
              totalPoints = child.assignmentData.maxPoints;
            }
          }
        } catch (e) {
          // ignore
        }
        if (!totalPoints && submission.maxScore) totalPoints = submission.maxScore; // legacy total points
        if (!totalPoints) totalPoints = 100;

        const pointsEarned =
          submission.points !== undefined && submission.points !== null
            ? submission.points
            : (submission.score !== undefined && submission.score !== null
                ? (parseFloat(submission.score) / 100) * totalPoints
                : undefined);

        return res.status(200).json({
          success: true,
          data: {
            submission: submission._id,
            score: submission.score,
            grade: submission.grade,
            feedback: submission.feedback || '',
            gradingType: 'percentage',
            points: pointsEarned,
            totalPoints,
            gradedBy: submission.gradedBy,
            createdAt: submission.gradedAt || submission.updatedAt || submission.submittedAt,
            updatedAt: submission.updatedAt || submission.gradedAt || submission.submittedAt,
          },
        });
      }

      return res.status(404).json({
        success: false,
        message: 'Grade not found for this submission',
      });
    }

    res.status(200).json({
      success: true,
      data: grade,
    });
  } catch (error) {
    console.error('Get grade error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching grade',
      error: error.message,
    });
  }
});

// @route   PUT /api/submissions/:id/grade
// @desc    Grade a submission (for assignments or manual quiz grading)
// @access  Private (Admin, Instructor)
router.put(
  '/:id/grade',
  protect,
  authorize('admin', 'instructor', 'superadmin'),
  [
    body('score')
      .optional()
      .isFloat({ min: 0 })
      .withMessage('Score must be a positive number'),
    body('grade')
      .optional()
      .isString()
      .withMessage('Grade must be a string'),
    body('feedback')
      .optional()
      .isString()
      .withMessage('Feedback must be a string'),
    body('points')
      .notEmpty()
      .isFloat({ min: 1 })
      .withMessage('Points must be a positive number'),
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

      const { score, grade, feedback, rubricScores, points } = req.body; // rubricScores is an object with criteria as keys

      // Try to find submission in regular Submission model first
      let submission = await Submission.findById(req.params.id)
        .populate('assignment')
        .populate('quiz');

      // If not found, try PharmacySubmission model
      let isPharmacySubmission = false;
      if (!submission) {
        // IMPORTANT: don't populate with regular models for pharmacy submissions
        // (pharmacy quiz/assignment refs point to PharmacyQuiz/PharmacyAssignment)
        submission = await PharmacySubmission.findById(req.params.id);
        isPharmacySubmission = !!submission;
      }

      if (!submission) {
        return res.status(404).json({
          success: false,
          message: 'Submission not found',
        });
      }

      // Check if user has permission to grade this submission
      const item = submission.assignment || submission.quiz;
      if (req.user.role === 'instructor' && item && item.instructor) {
        if (item.instructor.toString() !== req.user.id.toString()) {
          return res.status(403).json({
            success: false,
            message: 'You do not have permission to grade this submission',
          });
        }
      }

      // Get assignment or quiz to get max score and grading settings
      // For pharmacy submissions, assignment/quiz might be in PharmacyAssignment/PharmacyQuiz or null (embedded content)
      let assignmentOrQuiz = null;
      if (submission.assignment) {
        if (isPharmacySubmission) {
          assignmentOrQuiz = await PharmacyAssignment.findById(submission.assignment);
          if (!assignmentOrQuiz) {
            assignmentOrQuiz = await Assignment.findById(submission.assignment);
          }
        } else {
          assignmentOrQuiz = await Assignment.findById(submission.assignment);
        }
      } else if (submission.quiz) {
        if (isPharmacySubmission) {
          assignmentOrQuiz = await PharmacyQuiz.findById(submission.quiz);
          if (!assignmentOrQuiz) {
            assignmentOrQuiz = await Quiz.findById(submission.quiz);
          }
        } else {
          assignmentOrQuiz = await Quiz.findById(submission.quiz);
        }
      }

      // For pharmacy submissions with embedded content (no assignment/quiz), use default values
      if (!assignmentOrQuiz && isPharmacySubmission) {
        // Use default grading settings for embedded quizzes
        assignmentOrQuiz = {
          totalPoints: 100,
          gradingSettings: {
            gradingType: 'points',
          },
          instructor: req.user.id, // Use current user as instructor for embedded content
        };
      } else if (!assignmentOrQuiz) {
        return res.status(404).json({
          success: false,
          message: 'Assignment or quiz not found',
        });
      }

      // Determine score and grade values
      let scoreValue = score !== undefined ? parseFloat(score) : submission.score || 0;
      let gradeValue = grade !== undefined ? grade : submission.grade || null;
      const feedbackValue = feedback !== undefined ? feedback : submission.feedback || '';

      const isAssignment = !!submission.assignment;

      // If only score is provided and grade is not, calculate grade
      if (score !== undefined && grade === undefined && assignmentOrQuiz.gradingSettings) {
        // Assignments are graded in percentage in the UI (Score is %), quizzes can use their grading type.
        const gradingType = isAssignment ? 'percentage' : (assignmentOrQuiz.gradingSettings.gradingType || 'points');
        
        if (gradingType === 'percentage') {
          if (scoreValue >= 90) gradeValue = 'A';
          else if (scoreValue >= 80) gradeValue = 'B';
          else if (scoreValue >= 70) gradeValue = 'C';
          else if (scoreValue >= 60) gradeValue = 'D';
          else gradeValue = 'F';
        } else if (gradingType === 'points') {
          const maxScoreForCalc = points !== undefined ? parseFloat(points) : (assignmentOrQuiz.totalPoints || assignmentOrQuiz.maxPoints || 100);
          const percentage = (scoreValue / maxScoreForCalc) * 100;
          if (percentage >= 90) gradeValue = 'A';
          else if (percentage >= 80) gradeValue = 'B';
          else if (percentage >= 70) gradeValue = 'C';
          else if (percentage >= 60) gradeValue = 'D';
          else gradeValue = 'F';
        } else if (gradingType === 'letter') {
          // If letter grade is provided as score, use it directly
          gradeValue = scoreValue.toString().toUpperCase();
        }
      }

      // Update submission
      submission.score = scoreValue;
      submission.grade = gradeValue;
      submission.feedback = feedbackValue;
      submission.status = 'Graded';
      submission.gradedBy = req.user.id;
      submission.gradedAt = new Date();
      if (isPharmacySubmission) {
        // Points sent from UI are the points the learner earned.
        const pointsEarned = parseFloat(points);
        submission.points = pointsEarned;

        // Derive total points (non-editable):
        // - Additional content quizzes: PharmacyQuiz.totalPoints
        // - Additional content assignments: PharmacyAssignment.maxPoints
        // - Embedded module items: Module.children[].quizData.totalPoints / assignmentData.maxPoints
        // - Legacy fallback: submission.maxScore (old name used for total points)
        // - Last resort: assignmentOrQuiz.totalPoints/maxPoints or 100
        let totalPoints = submission.totalPoints || null;

        try {
          if (submission.quiz) {
            const pq = await PharmacyQuiz.findById(submission.quiz).lean();
            totalPoints = pq?.totalPoints ?? totalPoints;
          } else if (submission.assignment) {
            const pa = await PharmacyAssignment.findById(submission.assignment).lean();
            totalPoints = pa?.maxPoints ?? totalPoints;
          } else if (submission.moduleId && submission.moduleItemId) {
            const moduleDoc = await Module.findById(submission.moduleId).lean();
            const child = (moduleDoc?.children || []).find((c) => String(c.id) === String(submission.moduleItemId));
            if (child?.quizData?.totalPoints !== undefined && child?.quizData?.totalPoints !== null) {
              totalPoints = child.quizData.totalPoints;
            } else if (child?.assignmentData?.maxPoints !== undefined && child?.assignmentData?.maxPoints !== null) {
              totalPoints = child.assignmentData.maxPoints;
            }
          }
        } catch (e) {
          // ignore lookup failures; we'll fallback below
        }

        // Fallbacks
        if (!totalPoints && submission.maxScore) totalPoints = submission.maxScore; // legacy
        if (!totalPoints) {
          totalPoints =
            assignmentOrQuiz?.totalPoints ||
            assignmentOrQuiz?.maxPoints ||
            assignmentOrQuiz?.maxScore ||
            100;
        }

        // Guard: earned points must not exceed total points
        if (Number.isFinite(pointsEarned) && Number.isFinite(totalPoints) && pointsEarned > totalPoints) {
          return res.status(400).json({
            success: false,
            message: `Points earned (${pointsEarned}) cannot exceed total points (${totalPoints}).`,
          });
        }

        submission.totalPoints = totalPoints;
      }

      await submission.save();

      // For pharmacy courses, grades are stored directly on pharmacysubmissions (no separate grade record).
      if (isPharmacySubmission) {
        await submission.populate([
          { path: 'learner', select: 'firstName lastName email studentId profilePicture' },
          { path: 'course', select: 'name code' },
          { path: 'gradedBy', select: 'firstName lastName email' },
        ]);

        if (submission.pharmacy) {
          await submission.populate('pharmacy');
        }

        return res.status(200).json({
          success: true,
          message: 'Submission graded successfully',
          data: submission,
        });
      }

      // Determine which grade model to use based on submission type
      const GradeModel = isPharmacySubmission ? PharmacyGrade : Grade;

      // Points is required by API now; this is the max score shown in grade records.
      const maxScoreValue = parseFloat(points);

      // Prepare grade data
      const gradeData = {
        submission: submission._id,
        learner: submission.learner,
        course: submission.course,
        instructor: assignmentOrQuiz.instructor || req.user.id,
        gradedBy: req.user.id,
        score: scoreValue,
        grade: gradeValue,
        feedback: feedbackValue,
        gradingType: (submission.assignment ? 'percentage' : (assignmentOrQuiz.gradingSettings?.gradingType || 'points')),
        maxScore: maxScoreValue,
      };

      // Add assignment/quiz/moduleItemId based on submission type
      if (submission.assignment) {
        gradeData.assignment = submission.assignment;
      } else if (submission.quiz) {
        gradeData.quiz = submission.quiz;
      }

      // For pharmacy submissions, include pharmacy and moduleItemId if available
      if (isPharmacySubmission) {
        if (submission.pharmacy) {
          gradeData.pharmacy = submission.pharmacy;
        }
        if (submission.moduleItemId) {
          gradeData.moduleItemId = submission.moduleItemId;
        }
        if (submission.attemptNumber) {
          gradeData.attemptNumber = submission.attemptNumber;
        }
      }

      // Check if grade already exists, update or create
      let gradeRecord = await GradeModel.findOne({ submission: submission._id });
      
      if (gradeRecord) {
        // Update existing grade
        gradeRecord.score = scoreValue;
        gradeRecord.grade = gradeValue;
        gradeRecord.feedback = feedbackValue;
        gradeRecord.maxScore = maxScoreValue;
        gradeRecord.gradedBy = req.user.id;
        gradeRecord.updatedAt = new Date();
        await gradeRecord.save();
      } else {
        // Create new grade
        gradeRecord = await GradeModel.create(gradeData);
      }

      // Populate references
      await submission.populate([
        { path: 'assignment' },
        { path: 'quiz' },
        { path: 'learner', select: 'firstName lastName email studentId profilePicture' },
        { path: 'course', select: 'name code' },
        { path: 'gradedBy', select: 'firstName lastName email' },
      ]);

      // Populate pharmacy if it's a pharmacy submission
      if (isPharmacySubmission && submission.pharmacy) {
        await submission.populate('pharmacy');
      }

      // Log activity for instructors
      if (req.user.role === 'instructor') {
        const itemType = submission.assignment ? 'Assignment' : 'Quiz';
        const itemTitle = assignmentOrQuiz?.title || 'Unknown';
        const learnerName = submission.learner ? `${submission.learner.firstName} ${submission.learner.lastName}` : 'Unknown';
        const courseName = submission.course?.name || 'Unknown';
        
        await logInstructorActivity(
          req.user.id,
          itemType === 'Assignment' ? 'Assignment Graded' : 'Quiz Graded',
          `Graded ${itemType.toLowerCase()} "${itemTitle}" for ${learnerName} in course "${courseName}"`,
          {
            courseId: submission.course?._id,
            courseName: courseName,
            itemType: itemType.toLowerCase(),
            itemTitle: itemTitle,
            learnerId: submission.learner?._id,
            score: scoreValue,
          }
        );
      }

      res.status(200).json({
        success: true,
        message: 'Submission graded successfully',
        data: submission,
        grade: gradeRecord,
      });
    } catch (error) {
      console.error('Grade submission error:', error);
      res.status(500).json({
        success: false,
        message: 'Error grading submission',
        error: error.message,
      });
    }
  }
);

// @route   DELETE /api/submissions/:id
// @desc    Delete a submission
// @access  Private (Learner, Admin, Instructor)
router.delete('/:id', protect, async (req, res) => {
  try {
    // Try to find in both collections
    let submission = await Submission.findById(req.params.id);
    let isPharmacySubmission = false;
    
    if (!submission) {
      submission = await PharmacySubmission.findById(req.params.id);
      isPharmacySubmission = true;
    }

    if (!submission) {
      return res.status(404).json({
        success: false,
        message: 'Submission not found',
      });
    }

    // Check if user has permission to delete this submission
    // Learners can only delete their own submissions
    if (req.user.role === 'learner' && submission.learner.toString() !== req.user.id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to delete this submission',
      });
    }

    if (isPharmacySubmission) {
      await PharmacySubmission.findByIdAndDelete(req.params.id);
    } else {
      await Submission.findByIdAndDelete(req.params.id);
    }

    res.status(200).json({
      success: true,
      message: 'Submission deleted successfully',
    });
  } catch (error) {
    console.error('Delete submission error:', error);
    res.status(500).json({
      success: false,
      message: 'Error deleting submission',
      error: error.message,
    });
  }
});

module.exports = router;

