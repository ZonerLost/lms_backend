const express = require('express');
const User = require('../models/User');
const Course = require('../models/Course');
const CourseEnrollment = require('../models/CourseEnrollment');
const CourseCompletion = require('../models/CourseCompletion');
const OverviewNotification = require('../models/OverviewNotification');
const { protect } = require('../middleware/auth');
const { markNotificationAsRead } = require('../utils/overviewNotificationService');

const router = express.Router();
const MONTHS_IN_YEAR = 12;

const buildAdminCourseFilter = (adminId, instructorIds) => ({
  $or: [
    { createdBy: adminId },
    { instructor: { $in: instructorIds } },
  ],
});

const getAdminInstructorIds = async (adminId) => User.distinct('_id', {
  role: 'instructor',
  createdBy: adminId,
});

const getOverviewCounts = async (adminId, instructorIds) => {
  const creators = [adminId, ...instructorIds];
  const courseFilter = buildAdminCourseFilter(adminId, instructorIds);

  const [totalTeachers, totalStudents, totalCourses] = await Promise.all([
    User.countDocuments({ role: 'instructor', createdBy: adminId }),
    User.countDocuments({ role: 'learner', createdBy: { $in: creators } }),
    Course.countDocuments(courseFilter),
  ]);

  return {
    totalTeachers,
    totalStudents,
    totalCourses,
  };
};

const getCourseTotals = async (courseFilter) => {
  const totals = await Course.aggregate([
    { $match: courseFilter },
    {
      $project: {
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
                  { $size: { $ifNull: ['$$module.externalUrls', []] } },
                ],
              },
            },
          },
        },
      },
    },
  ]);

  const courseTotalItemsMap = new Map();
  const courseIds = [];

  totals.forEach((course) => {
    const courseId = course._id.toString();
    courseIds.push(course._id);
    if (course.totalItems > 0) {
      courseTotalItemsMap.set(courseId, course.totalItems);
    }
  });

  return { courseIds, courseTotalItemsMap };
};

const getComparisonChartData = async (adminId, instructorIds) => {
  const courseFilter = buildAdminCourseFilter(adminId, instructorIds);
  const { courseIds, courseTotalItemsMap } = await getCourseTotals(courseFilter);

  const currentYear = new Date().getFullYear();
  const previousYear = currentYear - 1;
  const startPreviousYear = new Date(previousYear, 0, 1);
  const startNextYear = new Date(currentYear + 1, 0, 1);

  if (courseIds.length === 0) {
    return {
      enrollments: new Array(MONTHS_IN_YEAR).fill(0),
      completions: new Array(MONTHS_IN_YEAR).fill(0),
      percentageChange: 0,
      year: currentYear,
    };
  }

  const [enrollmentBuckets, activeEnrollmentPairs, completionBuckets] = await Promise.all([
    CourseEnrollment.aggregate([
      {
        $match: {
          course: { $in: courseIds },
          status: 'active',
        },
      },
      {
        $project: {
          effectiveDate: { $ifNull: ['$enrolledDate', '$createdAt'] },
        },
      },
      {
        $match: {
          effectiveDate: { $gte: startPreviousYear, $lt: startNextYear },
        },
      },
      {
        $group: {
          _id: {
            year: { $year: '$effectiveDate' },
            month: { $month: '$effectiveDate' },
          },
          count: { $sum: 1 },
        },
      },
    ]),
    CourseEnrollment.aggregate([
      {
        $match: {
          course: { $in: courseIds },
          status: 'active',
        },
      },
      {
        $group: {
          _id: {
            learnerId: '$user',
            courseId: '$course',
          },
        },
      },
    ]),
    CourseCompletion.aggregate([
      {
        $match: {
          courseId: { $in: courseIds },
        },
      },
      {
        $group: {
          _id: {
            learnerId: '$learnerId',
            courseId: '$courseId',
          },
          completedItemsCount: { $sum: 1 },
          lastCompletionDate: {
            $max: { $ifNull: ['$dateTime', '$createdAt'] },
          },
        },
      },
    ]),
  ]);

  const enrollmentsByMonth = new Array(MONTHS_IN_YEAR).fill(0);
  const completionsByMonth = new Array(MONTHS_IN_YEAR).fill(0);
  let previousYearEnrollments = 0;

  enrollmentBuckets.forEach((bucket) => {
    const year = bucket._id?.year;
    const month = (bucket._id?.month || 1) - 1;
    const count = bucket.count || 0;

    if (year === currentYear && month >= 0 && month < MONTHS_IN_YEAR) {
      enrollmentsByMonth[month] += count;
    } else if (year === previousYear) {
      previousYearEnrollments += count;
    }
  });

  const activeEnrollmentSet = new Set(
    activeEnrollmentPairs.map(
      (entry) => `${entry._id.learnerId.toString()}_${entry._id.courseId.toString()}`
    )
  );

  completionBuckets.forEach((entry) => {
    const learnerId = entry._id?.learnerId?.toString();
    const courseId = entry._id?.courseId?.toString();
    if (!learnerId || !courseId) return;

    const enrollmentKey = `${learnerId}_${courseId}`;
    if (!activeEnrollmentSet.has(enrollmentKey)) return;

    const totalItems = courseTotalItemsMap.get(courseId);
    if (!totalItems || entry.completedItemsCount < totalItems) return;

    const completionDate = entry.lastCompletionDate ? new Date(entry.lastCompletionDate) : null;
    if (!completionDate) return;

    const year = completionDate.getFullYear();
    const month = completionDate.getMonth();
    if (year === currentYear && month >= 0 && month < MONTHS_IN_YEAR) {
      completionsByMonth[month] += 1;
    }
  });

  const currentYearTotalEnrollments = enrollmentsByMonth.reduce((sum, value) => sum + value, 0);
  const percentageChange = previousYearEnrollments > 0
    ? parseFloat((((currentYearTotalEnrollments - previousYearEnrollments) / previousYearEnrollments) * 100).toFixed(1))
    : currentYearTotalEnrollments > 0
      ? 100
      : 0;

  return {
    enrollments: enrollmentsByMonth,
    completions: completionsByMonth,
    percentageChange,
    year: currentYear,
  };
};

const getOverviewNotifications = async (adminId, rawLimit) => {
  const requestedLimit = parseInt(rawLimit, 10);
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(1, Math.min(requestedLimit, 50))
    : 10;

  const notifications = await OverviewNotification.find({
    adminId,
  })
    .populate('studentId', 'firstName lastName')
    .populate('courseId', 'name')
    .populate('eventId', 'title eventDate startTime meetingLink')
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  return notifications.map((notif) => {
    const baseNotification = {
      id: notif._id.toString(),
      type: notif.type,
      title: notif.title,
      message: notif.message,
      timestamp: notif.createdAt,
      isRead: notif.isRead,
    };

    if (notif.type === 'course_completion' || notif.type === 'course_enrollment') {
      const studentName = notif.studentId
        ? `${notif.studentId.firstName} ${notif.studentId.lastName || ''}`.trim()
        : notif.metadata?.studentName || 'Student';
      const courseName = notif.courseId?.name || notif.metadata?.courseName || 'Course';

      return {
        ...baseNotification,
        studentName,
        courseName,
        courseId: notif.courseId?._id?.toString() || notif.courseId?.toString(),
      };
    }

    if (notif.type === 'event_starting_soon') {
      const eventTitle = notif.eventId?.title || notif.metadata?.eventTitle || 'Event';

      return {
        ...baseNotification,
        eventTitle,
        eventId: notif.eventId?._id?.toString() || notif.eventId?.toString(),
        eventDate: notif.eventId?.eventDate || notif.metadata?.eventDate,
        startTime: notif.eventId?.startTime || notif.metadata?.startTime,
        meetingLink: notif.eventId?.meetingLink || notif.metadata?.meetingLink,
      };
    }

    return baseNotification;
  });
};

// @route   GET /api/adminstatistics/overview
// @desc    Get overview statistics for admin (teachers, students, courses count)
// @access  Private (Admin only)
router.get('/overview', protect, async (req, res) => {
  try {
    // Only allow admin users
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Admin only.',
      });
    }

    const adminId = req.user._id;
    const instructorIds = await getAdminInstructorIds(adminId);
    const { totalTeachers, totalStudents, totalCourses } = await getOverviewCounts(adminId, instructorIds);

    res.status(200).json({
      success: true,
      data: {
        totalTeachers,
        totalStudents,
        totalCourses,
      },
    });
  } catch (error) {
    console.error('Get admin statistics error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching statistics',
      error: error.message,
    });
  }
});

// @route   GET /api/adminstatistics/overview-notifications
// @desc    Get all overview notifications for admin (read and unread)
// @access  Private (Admin only)
router.get('/overview-notifications', protect, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Admin only.',
      });
    }

    const adminId = req.user._id;
    const formattedNotifications = await getOverviewNotifications(adminId, req.query.limit);

    res.status(200).json({
      success: true,
      data: {
        notifications: formattedNotifications,
      },
    });
  } catch (error) {
    console.error('Get overview notifications error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching notifications',
      error: error.message,
    });
  }
});

// @route   PUT /api/adminstatistics/overview-notifications/:id/read
// @desc    Mark notification as read
// @access  Private (Admin only)
router.put('/overview-notifications/:id/read', protect, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Admin only.',
      });
    }

    const result = await markNotificationAsRead(req.params.id, req.user._id);

    if (!result.success) {
      return res.status(404).json({
        success: false,
        message: result.message || 'Notification not found',
      });
    }

    res.status(200).json({
      success: true,
      message: 'Notification marked as read',
      data: result.notification,
    });
  } catch (error) {
    console.error('Mark notification as read error:', error);
    res.status(500).json({
      success: false,
      message: 'Error marking notification as read',
      error: error.message,
    });
  }
});

// @route   PUT /api/adminstatistics/overview-notifications/mark-all-read
// @desc    Mark all notifications as read for admin
// @access  Private (Admin only)
router.put('/overview-notifications/mark-all-read', protect, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Admin only.',
      });
    }

    const adminId = req.user._id;
    const result = await OverviewNotification.updateMany(
      {
        adminId,
        isRead: false,
      },
      {
        $set: {
          isRead: true,
          readAt: new Date(),
        },
      }
    );

    // Emit Socket.IO update
    const { getIO } = require('../socket/socketInstance');
    const io = getIO();
    if (io) {
      io.to(`admin:${adminId}`).emit('overview_notifications_all_read', {
        count: result.modifiedCount,
      });
    }

    res.status(200).json({
      success: true,
      message: 'All notifications marked as read',
      data: {
        count: result.modifiedCount,
      },
    });
  } catch (error) {
    console.error('Mark all notifications as read error:', error);
    res.status(500).json({
      success: false,
      message: 'Error marking all notifications as read',
      error: error.message,
    });
  }
});

// @route   GET /api/adminstatistics/comparison-chart
// @desc    Get comparison chart data (enrollments vs completions) for admin
// @access  Private (Admin only)
router.get('/comparison-chart', protect, async (req, res) => {
  try {
    // Only allow admin users
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Admin only.',
      });
    }

    const adminId = req.user._id;
    const instructorIds = await getAdminInstructorIds(adminId);
    const chartData = await getComparisonChartData(adminId, instructorIds);

    res.status(200).json({
      success: true,
      data: chartData,
    });
  } catch (error) {
    console.error('Get comparison chart error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching comparison chart data',
      error: error.message,
    });
  }
});

// @route   GET /api/adminstatistics/dashboard
// @desc    Get all overview dashboard data in one request
// @access  Private (Admin only)
router.get('/dashboard', protect, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Admin only.',
      });
    }

    const adminId = req.user._id;
    const instructorIds = await getAdminInstructorIds(adminId);

    const [overview, comparisonChart, notifications] = await Promise.all([
      getOverviewCounts(adminId, instructorIds),
      getComparisonChartData(adminId, instructorIds),
      getOverviewNotifications(adminId, req.query.limit),
    ]);

    res.status(200).json({
      success: true,
      data: {
        overview,
        comparisonChart,
        notifications,
      },
    });
  } catch (error) {
    console.error('Get admin dashboard data error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching dashboard data',
      error: error.message,
    });
  }
});

module.exports = router;

