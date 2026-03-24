const express = require('express');
const mongoose = require('mongoose');
const { protect, authorize } = require('../middleware/auth');
const User = require('../models/User');
const Course = require('../models/Course');
const CourseEnrollment = require('../models/CourseEnrollment');
const CourseCompletion = require('../models/CourseCompletion');
const CourseSubmission = require('../models/CourseSubmission');
const CourseGrade = require('../models/CourseGrade');

const router = express.Router();

// Helper: calculate progress for a course
const calculateUserProgress = async (courseId, userId) => {
  try {
    const course = await Course.findById(courseId);
    if (!course || !course.modules) return 0;

    const itemIds = [];
    (course.modules || []).forEach((module) => {
      ['videos', 'pdfs', 'lessons', 'quizzes', 'assignments', 'externalUrls'].forEach((key) => {
        const items = module[key];
        if (items && items.length) {
          items.forEach((item) => {
            if (item._id) itemIds.push(item._id.toString());
          });
        }
      });
    });

    if (itemIds.length === 0) return 0;

    const completed = await CourseCompletion.find({
      learnerId: userId,
      courseId: courseId,
      itemId: { $in: itemIds.map((id) => new mongoose.Types.ObjectId(id)) },
    }).select('itemId').lean();

    const completedSet = new Set(completed.map((c) => (c.itemId ? c.itemId.toString() : null)).filter(Boolean));
    const completedCount = itemIds.filter((id) => completedSet.has(id)).length;
    return Math.min(100, Math.round((completedCount / itemIds.length) * 100));
  } catch {
    return 0;
  }
};

// @route   GET /api/learner-report
// @desc    Get learner overview and report data (courses, hours, points, submissions, certificates)
// @access  Private (Learner)
router.get('/', protect, authorize('learner'), async (req, res) => {
  try {
    const userId = req.user._id;
    const learnerId = new mongoose.Types.ObjectId(userId);

    // 1. User info
    const user = await User.findById(userId).select('firstName lastName email studentId').lean();
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // 2. Enrolled courses with progress
    const enrollments = await CourseEnrollment.find({ user: userId, status: 'active' })
      .populate('course', 'name code description')
      .lean();

    const courses = await Promise.all(
      enrollments
        .filter((e) => e.course)
        .map(async (e) => {
          const progress = await calculateUserProgress(e.course._id, userId);
          return {
            name: e.course.name,
            code: e.course.code || '',
            progress,
            enrolledDate: e.enrolledDate,
          };
        })
    );

    // 3. Activity by month (completion counts) + Course progress for chart
    const year = new Date().getFullYear();
    const studyTypes = ['video', 'pdf', 'document', 'text', 'policy', 'unknown', 'link'];
    const examTypes = ['quiz', 'assignment'];

    const completions = await CourseCompletion.find({
      learnerId,
      dateTime: { $gte: new Date(year, 0, 1), $lt: new Date(year + 1, 0, 1) },
    })
      .select('itemType dateTime')
      .lean();

    const contentByMonth = Array(12).fill(0);
    const assessmentByMonth = Array(12).fill(0);
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    completions.forEach((c) => {
      const m = new Date(c.dateTime).getMonth();
      if (studyTypes.includes(c.itemType)) {
        contentByMonth[m] += 1;
      } else if (examTypes.includes(c.itemType)) {
        assessmentByMonth[m] += 1;
      }
    });

    const activityByMonth = {
      categories: monthNames,
      content: contentByMonth,
      assessments: assessmentByMonth,
    };

    // Activity summaries for time-range dropdown on learner overview
    const allCompletions = await CourseCompletion.find({ learnerId })
      .select('itemType dateTime')
      .lean();

    const getRangeCount = (startDate, endDate) => {
      const result = { content: 0, assessments: 0 };
      allCompletions.forEach((item) => {
        const date = new Date(item.dateTime);
        if (date >= startDate && date < endDate) {
          if (studyTypes.includes(item.itemType)) {
            result.content += 1;
          } else if (examTypes.includes(item.itemType)) {
            result.assessments += 1;
          }
        }
      });
      return result;
    };

    const getProgressPercent = (currentTotal, previousTotal) => {
      if (previousTotal <= 0) return currentTotal > 0 ? 100 : 0;
      return Math.min(100, Math.round((currentTotal / previousTotal) * 100));
    };

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfTomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);

    const dayOfWeek = now.getDay();
    const mondayOffset = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset);
    const startOfNextWeek = new Date(startOfWeek.getFullYear(), startOfWeek.getMonth(), startOfWeek.getDate() + 7);
    const startOfLastWeek = new Date(startOfWeek.getFullYear(), startOfWeek.getMonth(), startOfWeek.getDate() - 7);

    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfNextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

    const startOfYear = new Date(now.getFullYear(), 0, 1);
    const startOfNextYear = new Date(now.getFullYear() + 1, 0, 1);
    const startOfLastYear = new Date(now.getFullYear() - 1, 0, 1);

    const dailyCurrent = getRangeCount(startOfToday, startOfTomorrow);
    const dailyPrevious = getRangeCount(startOfYesterday, startOfToday);
    const weeklyCurrent = getRangeCount(startOfWeek, startOfNextWeek);
    const weeklyPrevious = getRangeCount(startOfLastWeek, startOfWeek);
    const monthlyCurrent = getRangeCount(startOfMonth, startOfNextMonth);
    const monthlyPrevious = getRangeCount(startOfLastMonth, startOfMonth);
    const yearlyCurrent = getRangeCount(startOfYear, startOfNextYear);
    const yearlyPrevious = getRangeCount(startOfLastYear, startOfYear);

    // Course progress data (always has data if enrolled)
    const courseProgressData = {
      categories: courses.map((c) => c.name?.slice(0, 15) + (c.name?.length > 15 ? '…' : '') || 'Course'),
      series: courses.map((c) => c.progress || 0),
    };

    // Overall progress % (average of course progress)
    const overallProgress = courses.length > 0
      ? Math.round(courses.reduce((sum, c) => sum + (c.progress || 0), 0) / courses.length)
      : 0;

    const dailyTotal = dailyCurrent.content + dailyCurrent.assessments;
    const dailyPrevTotal = dailyPrevious.content + dailyPrevious.assessments;
    const weeklyTotal = weeklyCurrent.content + weeklyCurrent.assessments;
    const weeklyPrevTotal = weeklyPrevious.content + weeklyPrevious.assessments;
    const monthlyTotal = monthlyCurrent.content + monthlyCurrent.assessments;
    const monthlyPrevTotal = monthlyPrevious.content + monthlyPrevious.assessments;
    const yearlyTotal = yearlyCurrent.content + yearlyCurrent.assessments;
    const yearlyPrevTotal = yearlyPrevious.content + yearlyPrevious.assessments;

    const progressByTimeRange = {
      daily: {
        progress: getProgressPercent(dailyTotal, dailyPrevTotal),
        content: dailyCurrent.content,
        assessments: dailyCurrent.assessments,
        totalActivities: dailyTotal,
      },
      weekly: {
        progress: getProgressPercent(weeklyTotal, weeklyPrevTotal),
        content: weeklyCurrent.content,
        assessments: weeklyCurrent.assessments,
        totalActivities: weeklyTotal,
      },
      monthly: {
        progress: getProgressPercent(monthlyTotal, monthlyPrevTotal),
        content: monthlyCurrent.content,
        assessments: monthlyCurrent.assessments,
        totalActivities: monthlyTotal,
      },
      yearly: {
        progress: overallProgress,
        content: yearlyCurrent.content,
        assessments: yearlyCurrent.assessments,
        totalActivities: yearlyTotal,
      },
    };

    // 4. Assignments and quizzes (submissions with grades)
    const submissions = await CourseSubmission.find({ userId })
      .populate('courseId', 'name code')
      .sort({ submittedAt: -1 })
      .lean();

    const submissionIds = submissions.map((s) => s._id);
    const gradeList = await CourseGrade.find({ courseSubmissionId: { $in: submissionIds } }).lean();
    const gradeMap = {};
    gradeList.forEach((g) => {
      gradeMap[g.courseSubmissionId.toString()] = g;
    });

    const assignments = [];
    const quizzes = [];
    submissions.forEach((s) => {
      const grade = gradeMap[s._id.toString()];
      const row = {
        courseName: s.courseId?.name || 'N/A',
        courseCode: s.courseId?.code || '',
        itemType: s.itemType,
        submittedAt: s.submittedAt,
        score: grade?.score ?? null,
        pointsEarned: grade?.pointsEarned ?? null,
        totalPoints: grade?.totalPoints ?? null,
        feedback: grade?.feedback ?? null,
      };
      if (s.itemType === 'assignment') assignments.push(row);
      else quizzes.push(row);
    });

    // 6. Certificates = completed courses (100%)
    const certificates = courses.filter((c) => c.progress >= 100).map((c) => ({ name: c.name, code: c.code }));

    // 7. Badges - placeholder (no backend badge model yet)
    const badges = certificates.map((c) => ({ title: `${c.name} Certificate`, earned: true }));

    res.status(200).json({
      success: true,
      data: {
        user: {
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          studentId: user.studentId || null,
        },
        courses,
        activityByMonth,
        courseProgressData,
        overallProgress,
        progressByTimeRange,
        assignments,
        quizzes,
        certificates,
        badges,
        reportYear: year,
      },
    });
  } catch (err) {
    console.error('Learner report error:', err);
    res.status(500).json({
      success: false,
      message: err.message || 'Server error',
    });
  }
});

module.exports = router;
