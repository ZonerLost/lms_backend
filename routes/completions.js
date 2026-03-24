const express = require('express');
const mongoose = require('mongoose');
const { protect, authorize } = require('../middleware/auth');
const CourseCompletion = require('../models/CourseCompletion');
const Course = require('../models/Course');
const CourseSubmission = require('../models/CourseSubmission');
const CourseGrade = require('../models/CourseGrade');
const CourseEnrollment = require('../models/CourseEnrollment');
const Module = require('../models/Module');
const Video = require('../models/Video');
const Document = require('../models/Document');
const PharmacyVideo = require('../models/PharmacyVideo');
const PharmacyDocument = require('../models/PharmacyDocument');
const PharmacyQuiz = require('../models/PharmacyQuiz');
const PharmacyAssignment = require('../models/PharmacyAssignment');
const PharmacyTextLesson = require('../models/PharmacyTextLesson');

const router = express.Router();

// GET /api/completions?course=<id>
// Returns all completed itemIds for the current learner in a course (pharmacy courses included).
router.get('/', protect, authorize('learner'), async (req, res) => {
  try {
    const { course } = req.query;
    if (!course || !mongoose.Types.ObjectId.isValid(course)) {
      return res.status(400).json({ success: false, message: 'Valid course is required' });
    }

    const courseObjectId = new mongoose.Types.ObjectId(course);
    const docs = await CourseCompletion.find({ learnerId: req.user.id, courseId: courseObjectId })
      .select('itemId itemType moduleId dateTime')
      .lean();

    // Transform response to match expected frontend format
    const transformedDocs = docs.map(doc => ({
      itemId: doc.itemId ? doc.itemId.toString() : doc.itemId, // Convert ObjectId to string for frontend
      itemType: doc.itemType,
      moduleId: doc.moduleId ? doc.moduleId.toString() : doc.moduleId, // Convert ObjectId to string for frontend
      completedAt: doc.dateTime, // Map dateTime to completedAt for backward compatibility
    }));

    return res.status(200).json({
      success: true,
      data: transformedDocs,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Server error' });
  }
});

// POST /api/completions
// Body: { course (courseId), itemId, itemType?, moduleId? }
router.post('/', protect, authorize('learner'), async (req, res) => {
  try {
    const { course, itemId, itemType, moduleId } = req.body;

    if (!course || !mongoose.Types.ObjectId.isValid(course)) {
      return res.status(400).json({ success: false, message: 'Valid course is required' });
    }
    if (!itemId || !mongoose.Types.ObjectId.isValid(itemId)) {
      return res.status(400).json({ success: false, message: 'Valid itemId (ObjectId) is required' });
    }

    const safeType =
      typeof itemType === 'string' && itemType.trim()
        ? itemType.trim()
        : 'unknown';

    // Convert itemId to ObjectId
    const itemIdObjectId = new mongoose.Types.ObjectId(itemId);
    const courseObjectId = new mongoose.Types.ObjectId(course);

    // Validation for assignments: check if score >= passing score
    if (safeType === 'assignment') {
      if (!moduleId || !mongoose.Types.ObjectId.isValid(moduleId)) {
        return res.status(400).json({ 
          success: false, 
          message: 'Module ID is required for assignment completion' 
        });
      }

      const moduleIdObjectId = new mongoose.Types.ObjectId(moduleId);
      
      // Find the submission
      const submission = await CourseSubmission.findOne({
        userId: req.user.id,
        courseId: courseObjectId,
        moduleId: moduleIdObjectId,
        itemId: itemIdObjectId,
        itemType: 'assignment'
      });

      if (!submission) {
        return res.status(400).json({
          success: false,
          message: 'Assignment has not been submitted yet. Please submit the assignment first before marking as complete.'
        });
      }

      // Find the grade
      const grade = await CourseGrade.findOne({
        courseSubmissionId: submission._id
      });

      if (!grade) {
        return res.status(400).json({
          success: false,
          message: 'Assignment has not been graded yet. Please wait for instructor feedback.'
        });
      }

      if (grade.score === null || grade.score === undefined) {
        return res.status(400).json({
          success: false,
          message: 'Assignment grade is incomplete. Please contact instructor.'
        });
      }

      // Fetch course to get passing score
      const courseDoc = await Course.findById(courseObjectId);
      if (!courseDoc) {
        return res.status(404).json({
          success: false,
          message: 'Course not found'
        });
      }

      // Find the assignment in course modules
      let passingScore = null;
      for (const module of courseDoc.modules || []) {
        if (module._id.toString() === moduleId) {
          if (module.assignments && module.assignments.length > 0) {
            const assignment = module.assignments.find(
              a => a._id && a._id.toString() === itemIdObjectId.toString()
            );
            if (assignment && assignment.passingScore !== undefined && assignment.passingScore !== null) {
              passingScore = assignment.passingScore;
              break;
            }
          }
        }
      }

      if (passingScore === null) {
        return res.status(400).json({
          success: false,
          message: 'Passing score not found for this assignment. Please contact instructor.'
        });
      }

      // Compare score with passing score
      if (grade.score < passingScore) {
        return res.status(400).json({
          success: false,
          message: `Cannot mark assignment as complete. Your score (${grade.score}%) must be equal to or greater than the passing score (${passingScore}%).`
        });
      }
    }

    // Validation for quizzes: check if score >= passing score
    if (safeType === 'quiz') {
      if (!moduleId || !mongoose.Types.ObjectId.isValid(moduleId)) {
        return res.status(400).json({ 
          success: false, 
          message: 'Module ID is required for quiz completion' 
        });
      }

      const moduleIdObjectId = new mongoose.Types.ObjectId(moduleId);
      
      // Find the submission
      const submission = await CourseSubmission.findOne({
        userId: req.user.id,
        courseId: courseObjectId,
        moduleId: moduleIdObjectId,
        itemId: itemIdObjectId,
        itemType: 'quiz'
      });

      if (!submission) {
        return res.status(400).json({
          success: false,
          message: 'Quiz has not been submitted yet. Please submit the quiz first before marking as complete.'
        });
      }

      // Find the grade
      const grade = await CourseGrade.findOne({
        courseSubmissionId: submission._id
      });

      if (!grade) {
        return res.status(400).json({
          success: false,
          message: 'Quiz has not been graded yet. Please wait for instructor feedback.'
        });
      }

      if (grade.score === null || grade.score === undefined) {
        return res.status(400).json({
          success: false,
          message: 'Quiz grade is incomplete. Please contact instructor.'
        });
      }

      // Fetch course to get passing score
      const courseDoc = await Course.findById(courseObjectId);
      if (!courseDoc) {
        return res.status(404).json({
          success: false,
          message: 'Course not found'
        });
      }

      // Find the quiz in course modules
      let passingScore = null;
      for (const module of courseDoc.modules || []) {
        if (module._id.toString() === moduleId) {
          if (module.quizzes && module.quizzes.length > 0) {
            const quiz = module.quizzes.find(
              q => q._id && q._id.toString() === itemIdObjectId.toString()
            );
            if (quiz && quiz.passingScore !== undefined && quiz.passingScore !== null) {
              passingScore = quiz.passingScore;
              break;
            }
          }
        }
      }

      if (passingScore === null) {
        return res.status(400).json({
          success: false,
          message: 'Passing score not found for this quiz. Please contact instructor.'
        });
      }

      // Compare score with passing score
      if (grade.score < passingScore) {
        return res.status(400).json({
          success: false,
          message: `Cannot mark quiz as complete. Your score (${grade.score}%) must be equal to or greater than the passing score (${passingScore}%).`
        });
      }
    }

    const update = {
      itemType: safeType,
      dateTime: new Date(),
    };
    if (moduleId && mongoose.Types.ObjectId.isValid(moduleId)) {
      update.moduleId = new mongoose.Types.ObjectId(moduleId);
    }

    const doc = await CourseCompletion.findOneAndUpdate(
      { learnerId: req.user.id, courseId: courseObjectId, itemId: itemIdObjectId },
      { 
        $set: update, 
        $setOnInsert: { 
          learnerId: req.user.id, 
          courseId: courseObjectId, 
          itemId: itemIdObjectId
        } 
      },
      { new: true, upsert: true }
    ).lean();

    // Calculate progress and create/update notification (non-blocking)
    try {
      const { createOrUpdateProgressNotification, emitNotification } = require('../utils/notificationService');
      
      // Calculate new progress
      const course = await Course.findById(courseObjectId);
      if (course && course.modules) {
        // Count total items
        let totalItems = 0;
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

        if (totalItems > 0) {
          // Count completed items
          const completedItems = await CourseCompletion.find({
            learnerId: req.user.id,
            courseId: courseObjectId,
          }).select('itemId').lean();

          const completedItemIds = new Set(
            completedItems.map((completion) => {
              if (completion.itemId) {
                return completion.itemId.toString();
              }
              return null;
            }).filter(Boolean)
          );

          let completedCount = 0;
          itemIds.forEach((itemId) => {
            if (completedItemIds.has(itemId)) {
              completedCount++;
            }
          });

          const newProgress = Math.min(100, Math.max(0, Math.round((completedCount / totalItems) * 100)));

          // Check if course is fully completed and create notification
          if (completedCount === totalItems && totalItems > 0) {
            // Course is fully completed - create overview notification (non-blocking)
            setImmediate(async () => {
              try {
                const { createCourseCompletionNotification } = require('../utils/overviewNotificationService');
                await createCourseCompletionNotification(req.user.id, courseObjectId);
              } catch (error) {
                console.error('Error creating course completion notification:', error);
              }
            });
          }

          // Get previous progress from enrollment
          const enrollment = await CourseEnrollment.findOne({
            user: req.user.id,
            course: courseObjectId,
          });

          const previousProgress = enrollment?.progress || 0;

          // If progress increased, create/update notification
          if (newProgress > previousProgress) {
            // Get moduleId from request body or from the saved completion document
            let moduleIdForNotification = null;
            if (moduleId && mongoose.Types.ObjectId.isValid(moduleId)) {
              moduleIdForNotification = moduleId;
            } else if (doc.moduleId) {
              // Fallback: use moduleId from the saved completion document
              moduleIdForNotification = doc.moduleId;
            }

            const notification = await createOrUpdateProgressNotification(
              req.user.id,
              courseObjectId,
              newProgress,
              course,
              moduleIdForNotification
            );

            if (notification) {
              // Update enrollment progress
              if (enrollment) {
                enrollment.progress = newProgress;
                await enrollment.save();
              }

              // Emit notification via Socket.IO
              emitNotification(req.user.id, notification);
            }
          }
        }
      }
    } catch (notificationError) {
      console.error('Error creating/updating progress notification:', notificationError);
      // Don't block completion if notification fails
    }

    return res.status(200).json({
      success: true,
      message: 'Item marked as completed',
      data: doc,
    });
  } catch (err) {
    // Handle unique index race
    if (err && err.code === 11000) {
      return res.status(200).json({ success: true, message: 'Item already completed' });
    }
    return res.status(500).json({ success: false, message: err.message || 'Server error' });
  }
});

// POST /api/completions/progress
// Body: { courses: [<pharmacyId>, ...] }
// Returns progress summary for current learner per pharmacy course: { [courseId]: { percent, completed, total } }
router.post('/progress', protect, authorize('learner'), async (req, res) => {
  try {
    const { courses } = req.body;
    const ids = Array.isArray(courses) ? courses.filter(Boolean) : [];
    const validIds = ids.filter((c) => mongoose.Types.ObjectId.isValid(c));
    const objIds = validIds.map((c) => new mongoose.Types.ObjectId(c));

    if (objIds.length === 0) {
      return res.status(200).json({ success: true, data: {} });
    }

    const learnerId = new mongoose.Types.ObjectId(req.user.id);

    // Completed counts per course
    const completedAgg = await CourseCompletion.aggregate([
      { $match: { learnerId: learnerId, courseId: { $in: objIds } } },
      { $group: { _id: '$courseId', completed: { $sum: 1 } } },
    ]);
    const completedMap = new Map(completedAgg.map((r) => [String(r._id), r.completed]));

    // Embedded (module) items per pharmacy: sum size(children) grouped by assignedPharmacies
    const embeddedAgg = await Module.aggregate([
      { $match: { assignedPharmacies: { $in: objIds } } },
      { $unwind: '$assignedPharmacies' },
      { $match: { assignedPharmacies: { $in: objIds } } },
      {
        $project: {
          course: '$assignedPharmacies',
          n: { $size: { $ifNull: ['$children', []] } },
        },
      },
      { $group: { _id: '$course', total: { $sum: '$n' } } },
    ]);

    const groupCountByAssigned = async (Model, match = {}) => {
      return Model.aggregate([
        { $match: { assignedPharmacies: { $in: objIds }, ...match } },
        { $unwind: '$assignedPharmacies' },
        { $match: { assignedPharmacies: { $in: objIds } } },
        { $group: { _id: '$assignedPharmacies', total: { $sum: 1 } } },
      ]);
    };

    // Additional content counts (note: quizzes/assignments should be published for learners)
    const [
      regularVideosAgg,
      pharmacyVideosAgg,
      regularDocumentsAgg,
      pharmacyDocumentsAgg,
      quizzesAgg,
      assignmentsAgg,
      textLessonsAgg,
    ] = await Promise.all([
      groupCountByAssigned(Video),
      groupCountByAssigned(PharmacyVideo),
      groupCountByAssigned(Document),
      groupCountByAssigned(PharmacyDocument),
      groupCountByAssigned(PharmacyQuiz, { status: 'published' }),
      groupCountByAssigned(PharmacyAssignment, { status: 'published' }),
      groupCountByAssigned(PharmacyTextLesson),
    ]);

    const totalMap = new Map();
    const addTotals = (aggRows) => {
      aggRows.forEach((r) => {
        const k = String(r._id);
        totalMap.set(k, (totalMap.get(k) || 0) + (r.total || 0));
      });
    };

    addTotals(embeddedAgg);
    addTotals(regularVideosAgg);
    addTotals(pharmacyVideosAgg);
    addTotals(regularDocumentsAgg);
    addTotals(pharmacyDocumentsAgg);
    addTotals(quizzesAgg);
    addTotals(assignmentsAgg);
    addTotals(textLessonsAgg);

    const out = {};
    validIds.forEach((courseId) => {
      const total = totalMap.get(courseId) || 0;
      const completed = completedMap.get(courseId) || 0;
      const percent = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
      out[courseId] = { percent, completed, total };
    });

    return res.status(200).json({ success: true, data: out });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Server error' });
  }
});

module.exports = router;

