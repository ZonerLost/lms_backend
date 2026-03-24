const express = require('express');
const User = require('../models/User');
const Course = require('../models/Course');
const PharmacyTransaction = require('../models/PharmacyTransaction');
const PharmacySubscription = require('../models/PharmacySubscription');
const CourseEnrollment = require('../models/CourseEnrollment');
const CourseCompletion = require('../models/CourseCompletion');
const { protect } = require('../middleware/auth');

const router = express.Router();

// Helper function to get date range based on timeRange
const getDateRange = (timeRange) => {
  const now = new Date();
  let startDate, previousStartDate, previousEndDate;

  switch (timeRange) {
    case 'daily':
      startDate = new Date(now);
      startDate.setHours(0, 0, 0, 0);
      previousStartDate = new Date(startDate);
      previousStartDate.setDate(previousStartDate.getDate() - 1);
      previousEndDate = new Date(startDate);
      break;
    case 'weekly':
      startDate = new Date(now);
      startDate.setDate(startDate.getDate() - 7);
      previousStartDate = new Date(startDate);
      previousStartDate.setDate(previousStartDate.getDate() - 7);
      previousEndDate = new Date(startDate);
      break;
    case 'monthly':
      startDate = new Date(now);
      startDate.setMonth(startDate.getMonth() - 1);
      previousStartDate = new Date(startDate);
      previousStartDate.setMonth(previousStartDate.getMonth() - 1);
      previousEndDate = new Date(startDate);
      break;
    case 'yearly':
      startDate = new Date(now);
      startDate.setFullYear(startDate.getFullYear() - 1);
      previousStartDate = new Date(startDate);
      previousStartDate.setFullYear(previousStartDate.getFullYear() - 1);
      previousEndDate = new Date(startDate);
      break;
    default:
      startDate = new Date(now);
      startDate.setFullYear(startDate.getFullYear() - 1);
      previousStartDate = new Date(startDate);
      previousStartDate.setFullYear(previousStartDate.getFullYear() - 1);
      previousEndDate = new Date(startDate);
  }

  return { startDate, previousStartDate, previousEndDate, now };
};

// @route   GET /api/superadminstatistics/overview
// @desc    Get overview statistics for superadmin (revenue, teachers, students, courses, AOV, conversion rate, MRR)
// @access  Private (Superadmin only)
router.get('/overview', protect, async (req, res) => {
  try {
    // Only allow superadmin users
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    const { timeRange = 'yearly' } = req.query;
    const { startDate, previousStartDate, previousEndDate, now } = getDateRange(timeRange);

    // Run all independent DB queries in parallel for fast response
    const [
      revenueResult,
      previousRevenueResult,
      totalTeachers,
      previousTeachers,
      totalStudents,
      previousStudents,
      totalCourses,
      previousCourses,
      txStats,
      previousTxStats,
      activeSubscriptions,
      previousActiveSubscriptions,
    ] = await Promise.all([
      // 1. Current period revenue
      PharmacyTransaction.aggregate([
        { $match: { status: 'succeeded', createdAt: { $gte: startDate, $lte: now } } },
        { $group: { _id: null, totalRevenue: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
      // 2. Previous period revenue
      PharmacyTransaction.aggregate([
        { $match: { status: 'succeeded', createdAt: { $gte: previousStartDate, $lt: previousEndDate } } },
        { $group: { _id: null, totalRevenue: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
      // 3. Teachers
      User.countDocuments({ role: 'instructor' }),
      User.countDocuments({ role: 'instructor', createdAt: { $lt: previousStartDate } }),
      // 4. Students
      User.countDocuments({ role: 'learner' }),
      User.countDocuments({ role: 'learner', createdAt: { $lt: previousStartDate } }),
      // 5. Courses
      Course.countDocuments(),
      Course.countDocuments({ createdAt: { $lt: previousStartDate } }),
      // 6. Current period transaction stats (revenue + success count + total count in one query)
      PharmacyTransaction.aggregate([
        { $match: { createdAt: { $gte: startDate, $lte: now } } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            successCount: { $sum: { $cond: [{ $eq: ['$status', 'succeeded'] }, 1, 0] } },
            successRevenue: { $sum: { $cond: [{ $eq: ['$status', 'succeeded'] }, '$amount', 0] } },
          },
        },
      ]),
      // 7. Previous period transaction stats
      PharmacyTransaction.aggregate([
        { $match: { createdAt: { $gte: previousStartDate, $lt: previousEndDate } } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            successCount: { $sum: { $cond: [{ $eq: ['$status', 'succeeded'] }, 1, 0] } },
            successRevenue: { $sum: { $cond: [{ $eq: ['$status', 'succeeded'] }, '$amount', 0] } },
          },
        },
      ]),
      // 8. Active subscriptions (lean for speed)
      PharmacySubscription.find({ status: 'active', currentPeriodEnd: { $gte: now } }).select('amount billingCycle').lean(),
      PharmacySubscription.find({
        status: 'active',
        currentPeriodStart: { $lte: previousEndDate },
        currentPeriodEnd: { $gte: previousStartDate },
      }).select('amount billingCycle').lean(),
    ]);

    const totalRevenue = revenueResult[0]?.totalRevenue || 0;
    const previousRevenue = previousRevenueResult[0]?.totalRevenue || 0;
    const revenueChange = previousRevenue > 0 ? ((totalRevenue - previousRevenue) / previousRevenue * 100).toFixed(1) : 0;

    const teachersChange = previousTeachers > 0 ? ((totalTeachers - previousTeachers) / previousTeachers * 100).toFixed(1) : 0;
    const studentsChange = previousStudents > 0 ? ((totalStudents - previousStudents) / previousStudents * 100).toFixed(1) : 0;
    const coursesChange = previousCourses > 0 ? ((totalCourses - previousCourses) / previousCourses * 100).toFixed(1) : 0;

    const tx = txStats[0] || { successCount: 0, total: 0, successRevenue: 0 };
    const prevTx = previousTxStats[0] || { successCount: 0, total: 0, successRevenue: 0 };
    const successfulTransactionsCount = tx.successCount;
    const totalTransactionsCount = tx.total;
    const averageOrderValue = successfulTransactionsCount > 0 ? tx.successRevenue / successfulTransactionsCount : 0;
    const previousAOV = prevTx.successCount > 0 ? prevTx.successRevenue / prevTx.successCount : 0;
    const aovChange = previousAOV > 0 ? ((averageOrderValue - previousAOV) / previousAOV * 100).toFixed(1) : 0;

    const conversionRate = totalTransactionsCount > 0 ? (successfulTransactionsCount / totalTransactionsCount * 100) : 0;
    const previousConversionRate = prevTx.total > 0 ? (prevTx.successCount / prevTx.total * 100) : 0;
    const conversionRateChange = previousConversionRate > 0 ? (conversionRate - previousConversionRate).toFixed(1) : 0;

    let monthlyRecurring = 0;
    activeSubscriptions.forEach((s) => {
      monthlyRecurring += s.billingCycle === 'monthly' ? s.amount : s.billingCycle === 'yearly' ? s.amount / 12 : 0;
    });
    let previousMRR = 0;
    previousActiveSubscriptions.forEach((s) => {
      previousMRR += s.billingCycle === 'monthly' ? s.amount : s.billingCycle === 'yearly' ? s.amount / 12 : 0;
    });
    const mrrChange = previousMRR > 0 ? ((monthlyRecurring - previousMRR) / previousMRR * 100).toFixed(1) : 0;

    res.status(200).json({
      success: true,
      data: {
        totalRevenue: totalRevenue.toFixed(2),
        revenueChange: parseFloat(revenueChange),
        totalTeachers,
        teachersChange: parseFloat(teachersChange),
        totalStudents,
        studentsChange: parseFloat(studentsChange),
        totalCourses,
        coursesChange: parseFloat(coursesChange),
        averageOrderValue: averageOrderValue.toFixed(2),
        aovChange: parseFloat(aovChange),
        conversionRate: conversionRate.toFixed(1),
        conversionRateChange: parseFloat(conversionRateChange),
        monthlyRecurring: monthlyRecurring.toFixed(2),
        mrrChange: parseFloat(mrrChange),
      },
    });
  } catch (error) {
    console.error('Get superadmin statistics error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching statistics',
      error: error.message,
    });
  }
});

// @route   GET /api/superadminstatistics/download-report
// @desc    Download statistics report as CSV
// @access  Private (Superadmin only)
router.get('/download-report', protect, async (req, res) => {
  try {
    // Only allow superadmin users
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    const { timeRange = 'yearly' } = req.query;
    const { startDate, previousStartDate, previousEndDate, now } = getDateRange(timeRange);

    // Get all statistics (reuse the same logic from overview endpoint)
    const revenueResult = await PharmacyTransaction.aggregate([
      {
        $match: {
          status: 'succeeded',
          createdAt: { $gte: startDate, $lte: now },
        },
      },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: '$amount' },
        },
      },
    ]);
    const totalRevenue = revenueResult[0]?.totalRevenue || 0;

    const previousRevenueResult = await PharmacyTransaction.aggregate([
      {
        $match: {
          status: 'succeeded',
          createdAt: { $gte: previousStartDate, $lt: previousEndDate },
        },
      },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: '$amount' },
        },
      },
    ]);
    const previousRevenue = previousRevenueResult[0]?.totalRevenue || 0;
    const revenueChange = previousRevenue > 0 
      ? ((totalRevenue - previousRevenue) / previousRevenue * 100).toFixed(1)
      : 0;

    const totalTeachers = await User.countDocuments({ role: 'instructor' });
    const previousTeachers = await User.countDocuments({
      role: 'instructor',
      createdAt: { $lt: previousStartDate },
    });
    const teachersChange = previousTeachers > 0
      ? ((totalTeachers - previousTeachers) / previousTeachers * 100).toFixed(1)
      : 0;

    const totalStudents = await User.countDocuments({ role: 'learner' });
    const previousStudents = await User.countDocuments({
      role: 'learner',
      createdAt: { $lt: previousStartDate },
    });
    const studentsChange = previousStudents > 0
      ? ((totalStudents - previousStudents) / previousStudents * 100).toFixed(1)
      : 0;

    const totalCourses = await Course.countDocuments();
    const previousCourses = await Course.countDocuments({
      createdAt: { $lt: previousStartDate },
    });
    const coursesChange = previousCourses > 0
      ? ((totalCourses - previousCourses) / previousCourses * 100).toFixed(1)
      : 0;

    const successfulTransactionsCount = await PharmacyTransaction.countDocuments({
      status: 'succeeded',
      createdAt: { $gte: startDate, $lte: now },
    });
    const averageOrderValue = successfulTransactionsCount > 0
      ? totalRevenue / successfulTransactionsCount
      : 0;

    const previousSuccessfulTransactionsCount = await PharmacyTransaction.countDocuments({
      status: 'succeeded',
      createdAt: { $gte: previousStartDate, $lt: previousEndDate },
    });
    const previousAOV = previousSuccessfulTransactionsCount > 0
      ? previousRevenue / previousSuccessfulTransactionsCount
      : 0;
    const aovChange = previousAOV > 0
      ? ((averageOrderValue - previousAOV) / previousAOV * 100).toFixed(1)
      : 0;

    const totalTransactionsCount = await PharmacyTransaction.countDocuments({
      createdAt: { $gte: startDate, $lte: now },
    });
    const conversionRate = totalTransactionsCount > 0
      ? (successfulTransactionsCount / totalTransactionsCount * 100)
      : 0;

    const previousTotalTransactionsCount = await PharmacyTransaction.countDocuments({
      createdAt: { $gte: previousStartDate, $lt: previousEndDate },
    });
    const previousConversionRate = previousTotalTransactionsCount > 0
      ? (previousSuccessfulTransactionsCount / previousTotalTransactionsCount * 100)
      : 0;
    const conversionRateChange = previousConversionRate > 0
      ? (conversionRate - previousConversionRate).toFixed(1)
      : 0;

    const activeSubscriptions = await PharmacySubscription.find({
      status: 'active',
      currentPeriodEnd: { $gte: now },
    });

    let monthlyRecurring = 0;
    activeSubscriptions.forEach((subscription) => {
      if (subscription.billingCycle === 'monthly') {
        monthlyRecurring += subscription.amount;
      } else if (subscription.billingCycle === 'yearly') {
        monthlyRecurring += subscription.amount / 12;
      }
    });

    const previousActiveSubscriptions = await PharmacySubscription.find({
      status: 'active',
      currentPeriodStart: { $lte: previousEndDate },
      currentPeriodEnd: { $gte: previousStartDate },
    });

    let previousMRR = 0;
    previousActiveSubscriptions.forEach((subscription) => {
      if (subscription.billingCycle === 'monthly') {
        previousMRR += subscription.amount;
      } else if (subscription.billingCycle === 'yearly') {
        previousMRR += subscription.amount / 12;
      }
    });

    const mrrChange = previousMRR > 0
      ? ((monthlyRecurring - previousMRR) / previousMRR * 100).toFixed(1)
      : 0;

    // Format dates for report
    const formatDate = (date) => {
      return date.toLocaleDateString('en-US', { 
        year: 'numeric', 
        month: 'long', 
        day: 'numeric' 
      });
    };

    const periodLabel = timeRange.charAt(0).toUpperCase() + timeRange.slice(1);
    const reportDate = new Date().toLocaleDateString('en-US', { 
      year: 'numeric', 
      month: 'long', 
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });

    // Generate CSV content
    const csvRows = [
      ['LMS SuperAdmin Dashboard Report'],
      [`Generated on: ${reportDate}`],
      [`Time Range: ${periodLabel}`],
      [`Period: ${formatDate(startDate)} to ${formatDate(now)}`],
      [],
      ['Metric', 'Value', 'Change from Previous Period'],
      ['Total Revenue', `$${totalRevenue.toFixed(2)}`, `${revenueChange >= 0 ? '+' : ''}${revenueChange}%`],
      ['Monthly Recurring Revenue', `$${monthlyRecurring.toFixed(2)}`, `${mrrChange >= 0 ? '+' : ''}${mrrChange}%`],
      ['Average Order Value', `$${averageOrderValue.toFixed(2)}`, `${aovChange >= 0 ? '+' : ''}${aovChange}%`],
      ['Conversion Rate', `${conversionRate.toFixed(1)}%`, `${conversionRateChange >= 0 ? '+' : ''}${conversionRateChange}%`],
      ['Total Teachers', totalTeachers.toString(), `${teachersChange >= 0 ? '+' : ''}${teachersChange}%`],
      ['Total Students', totalStudents.toString(), `${studentsChange >= 0 ? '+' : ''}${studentsChange}%`],
      ['Total Courses', totalCourses.toString(), `${coursesChange >= 0 ? '+' : ''}${coursesChange}%`],
      [],
      ['Transaction Details'],
      ['Total Transactions', totalTransactionsCount.toString(), ''],
      ['Successful Transactions', successfulTransactionsCount.toString(), ''],
      ['Failed Transactions', (totalTransactionsCount - successfulTransactionsCount).toString(), ''],
      [],
      ['Subscription Details'],
      ['Active Subscriptions', activeSubscriptions.length.toString(), ''],
    ];

    // Convert to CSV string
    const csvContent = csvRows.map(row => {
      return row.map(cell => {
        // Escape quotes and wrap in quotes if contains comma, newline, or quote
        if (cell.includes(',') || cell.includes('\n') || cell.includes('"')) {
          return `"${cell.replace(/"/g, '""')}"`;
        }
        return cell;
      }).join(',');
    }).join('\n');

    // Set headers for CSV download
    const fileName = `LMS_Report_${periodLabel}_${new Date().toISOString().split('T')[0]}.csv`;
    
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(csvContent);
  } catch (error) {
    console.error('Download report error:', error);
    res.status(500).json({
      success: false,
      message: 'Error generating report',
      error: error.message,
    });
  }
});

// @route   GET /api/superadminstatistics/revenue-mrr-chart
// @desc    Get monthly revenue and MRR data for the current calendar year (January to December)
// @access  Private (Superadmin only)
router.get('/revenue-mrr-chart', protect, async (req, res) => {
  try {
    // Only allow superadmin users
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    
    // Initialize arrays for 12 months (January to December)
    const revenueByMonth = new Array(12).fill(0);
    const mrrByMonth = new Array(12).fill(0);

    // Get revenue data for the current calendar year (January 1 to now)
    const yearStart = new Date(currentYear, 0, 1); // January 1st of current year
    const revenueData = await PharmacyTransaction.aggregate([
      {
        $match: {
          status: 'succeeded',
          createdAt: {
            $gte: yearStart,
            $lte: now,
          },
        },
      },
      {
        $group: {
          _id: {
            year: { $year: '$createdAt' },
            month: { $month: '$createdAt' },
          },
          totalRevenue: { $sum: '$amount' },
        },
      },
    ]);

    // Process revenue data - map to calendar year months (0-11 for Jan-Dec)
    revenueData.forEach((item) => {
      const monthIndex = item._id.month - 1; // Convert to 0-based index (0=Jan, 11=Dec)
      const year = item._id.year;
      
      // Only process data from the current year
      if (year === currentYear && monthIndex >= 0 && monthIndex < 12) {
        revenueByMonth[monthIndex] = Math.round(item.totalRevenue * 100) / 100;
      }
    });

    // Get all active subscriptions that were active at any point in the current year
    const allSubscriptions = await PharmacySubscription.find({
      status: 'active',
      $or: [
        {
          currentPeriodEnd: { $gte: yearStart },
        },
        {
          createdAt: { $gte: yearStart },
        },
      ],
    }).select('amount billingCycle currentPeriodStart currentPeriodEnd createdAt').lean();

    // Calculate MRR for each month of the current calendar year (January to December)
    for (let i = 0; i < 12; i++) {
      const monthStart = new Date(currentYear, i, 1); // i=0 is January, i=11 is December
      const monthEnd = new Date(currentYear, i + 1, 0, 23, 59, 59, 999); // Last day of the month

      let monthlyMRR = 0;
      allSubscriptions.forEach((s) => {
        // Check if subscription was active during this month
        const wasActive = (
          (s.currentPeriodStart && s.currentPeriodEnd && 
           s.currentPeriodStart <= monthEnd && s.currentPeriodEnd >= monthStart) ||
          (s.createdAt && s.createdAt >= monthStart && s.createdAt <= monthEnd)
        );

        if (wasActive) {
          if (s.billingCycle === 'monthly') {
            monthlyMRR += s.amount;
          } else if (s.billingCycle === 'yearly') {
            monthlyMRR += s.amount / 12;
          }
        }
      });

      mrrByMonth[i] = Math.round(monthlyMRR * 100) / 100;
    }

    // Calculate percentage change (current month vs previous month)
    const currentRevenue = currentMonth < 12 ? revenueByMonth[currentMonth] || 0 : 0;
    const previousRevenue = currentMonth > 0 ? revenueByMonth[currentMonth - 1] || 0 : 0;
    const revenueGrowth = previousRevenue > 0 
      ? ((currentRevenue - previousRevenue) / previousRevenue * 100).toFixed(1)
      : 0;

    res.status(200).json({
      success: true,
      data: {
        revenue: revenueByMonth,
        mrr: mrrByMonth,
        revenueGrowth: parseFloat(revenueGrowth),
      },
    });
  } catch (error) {
    console.error('Get revenue MRR chart error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching revenue MRR chart data',
      error: error.message,
    });
  }
});

// @route   GET /api/superadminstatistics/enrollment-chart
// @desc    Get enrollment and completion chart data for all courses (superadmin - overall data)
// @access  Private (Superadmin only)
router.get('/enrollment-chart', protect, async (req, res) => {
  try {
    // Only allow superadmin users
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    // Get all course IDs (no filtering - superadmin sees all courses)
    const courses = await Course.find().select('_id').lean();
    const courseIds = courses.map(c => c._id);

    if (courseIds.length === 0) {
      // No courses, return empty data
      const currentYear = new Date().getFullYear();
      return res.status(200).json({
        success: true,
        data: {
          enrollments: new Array(12).fill(0),
          completions: new Array(12).fill(0),
          percentageChange: 0,
          year: currentYear,
        },
      });
    }

    // Get current year and previous year
    const currentYear = new Date().getFullYear();
    const previousYear = currentYear - 1;

    // Initialize arrays for 12 months
    const enrollmentsByMonth = new Array(12).fill(0);
    const completionsByMonth = new Array(12).fill(0);
    let previousYearEnrollments = 0;
    let previousYearCompletions = 0;

    // Helper function to count course items
    const countCourseItems = (course) => {
      let totalItems = 0;
      if (!course.modules || !Array.isArray(course.modules)) {
        return 0;
      }
      course.modules.forEach((module) => {
        if (module.videos && Array.isArray(module.videos)) {
          totalItems += module.videos.length;
        }
        if (module.pdfs && Array.isArray(module.pdfs)) {
          totalItems += module.pdfs.length;
        }
        if (module.lessons && Array.isArray(module.lessons)) {
          totalItems += module.lessons.length;
        }
        if (module.quizzes && Array.isArray(module.quizzes)) {
          totalItems += module.quizzes.length;
        }
        if (module.assignments && Array.isArray(module.assignments)) {
          totalItems += module.assignments.length;
        }
        if (module.externalUrls && Array.isArray(module.externalUrls)) {
          totalItems += module.externalUrls.length;
        }
      });
      return totalItems;
    };

    // Fetch enrollments for current year (all courses)
    const enrollments = await CourseEnrollment.find({
      course: { $in: courseIds },
      status: 'active',
    })
      .select('course enrolledDate createdAt')
      .lean();

    // Process enrollments by month
    enrollments.forEach((enrollment) => {
      const enrollmentDate = enrollment.enrolledDate || enrollment.createdAt;
      if (!enrollmentDate) return;

      const date = new Date(enrollmentDate);
      const year = date.getFullYear();
      const month = date.getMonth(); // 0-11

      if (year === currentYear && month >= 0 && month < 12) {
        enrollmentsByMonth[month]++;
      } else if (year === previousYear) {
        previousYearEnrollments++;
      }
    });

    // Fetch all courses with modules for completion calculation
    const coursesWithModules = await Course.find()
      .select('modules')
      .lean();

    // Create a map to store total items per course
    const courseTotalItemsMap = new Map();
    coursesWithModules.forEach((course) => {
      const totalItems = countCourseItems(course);
      if (totalItems > 0) {
        courseTotalItemsMap.set(course._id.toString(), totalItems);
      }
    });

    // Get all active enrollments for all courses
    const allEnrollments = await CourseEnrollment.find({
      course: { $in: courseIds },
      status: 'active',
    })
      .select('user course')
      .lean();

    // Get all completions for all courses
    const allCompletions = await CourseCompletion.find({
      courseId: { $in: courseIds },
    })
      .select('learnerId courseId dateTime createdAt')
      .lean();

    // Group completions by learner+course
    const completionsByLearnerCourse = new Map();
    allCompletions.forEach((completion) => {
      const key = `${completion.learnerId.toString()}_${completion.courseId.toString()}`;
      if (!completionsByLearnerCourse.has(key)) {
        completionsByLearnerCourse.set(key, []);
      }
      completionsByLearnerCourse.get(key).push(completion);
    });

    // Track which learner+course combinations are completed
    const completedLearnerCourses = new Set();

    // Process each enrollment to check for completion
    for (const enrollment of allEnrollments) {
      const learnerId = enrollment.user?.toString();
      const courseId = enrollment.course?.toString();
      if (!learnerId || !courseId) continue;

      const key = `${learnerId}_${courseId}`;
      const totalItems = courseTotalItemsMap.get(courseId);
      if (!totalItems) continue;

      // Check if this learner+course combination is already processed
      if (completedLearnerCourses.has(key)) continue;

      // Get completions for this learner+course
      const learnerCompletions = completionsByLearnerCourse.get(key) || [];
      const completedItemsCount = learnerCompletions.length;

      // Calculate progress
      const progress = totalItems > 0
        ? Math.round((completedItemsCount / totalItems) * 100)
        : 0;

      // If progress is 100%, it's a completion
      if (progress === 100 && learnerCompletions.length > 0) {
        // Find the last completion date
        let lastCompletionDate = null;
        for (const comp of learnerCompletions) {
          const compDate = comp.dateTime || comp.createdAt;
          if (compDate) {
            const date = new Date(compDate);
            if (!lastCompletionDate || date > lastCompletionDate) {
              lastCompletionDate = date;
            }
          }
        }

        if (lastCompletionDate) {
          const year = lastCompletionDate.getFullYear();
          const month = lastCompletionDate.getMonth(); // 0-11

          if (year === currentYear && month >= 0 && month < 12) {
            completionsByMonth[month]++;
            completedLearnerCourses.add(key);
          } else if (year === previousYear) {
            previousYearCompletions++;
            completedLearnerCourses.add(key);
          }
        }
      }
    }

    // Calculate percentage change (based on enrollments)
    const currentYearTotalEnrollments = enrollmentsByMonth.reduce((a, b) => a + b, 0);
    const percentageChange = previousYearEnrollments > 0
      ? parseFloat(((currentYearTotalEnrollments - previousYearEnrollments) / previousYearEnrollments * 100).toFixed(1))
      : currentYearTotalEnrollments > 0 ? 100 : 0;

    res.status(200).json({
      success: true,
      data: {
        enrollments: enrollmentsByMonth,
        completions: completionsByMonth,
        percentageChange: percentageChange,
        year: currentYear,
      },
    });
  } catch (error) {
    console.error('Get enrollment chart error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching enrollment chart data',
      error: error.message,
    });
  }
});

// @route   GET /api/superadminstatistics/payment-methods-chart
// @desc    Get payment methods distribution for current year (superadmin)
// @access  Private (Superadmin only)
router.get('/payment-methods-chart', protect, async (req, res) => {
  try {
    // Only allow superadmin users
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    const now = new Date();
    const currentYear = now.getFullYear();
    const yearStart = new Date(currentYear, 0, 1); // January 1st of current year

    // Get all succeeded transactions for current year
    const transactions = await PharmacyTransaction.aggregate([
      {
        $match: {
          status: 'succeeded',
          createdAt: {
            $gte: yearStart,
            $lte: now,
          },
        },
      },
      {
        $group: {
          _id: '$paymentMethod',
          count: { $sum: 1 },
        },
      },
    ]);

    // Initialize counts
    let creditCardCount = 0;
    let bankTransferCount = 0;
    let walletCount = 0;
    let otherCount = 0;

    // Process the aggregated results
    transactions.forEach((item) => {
      const method = item._id || 'other';
      const count = item.count || 0;

      if (method === 'card') {
        creditCardCount = count;
      } else if (method === 'bank_transfer') {
        bankTransferCount = count;
      } else if (method === 'wallet') {
        walletCount = count;
      } else {
        otherCount += count;
      }
    });

    // Calculate total
    const total = creditCardCount + bankTransferCount + walletCount + otherCount;

    // Calculate percentages
    const creditCardPercentage = total > 0 ? Math.round((creditCardCount / total) * 100) : 0;
    const bankTransferPercentage = total > 0 ? Math.round((bankTransferCount / total) * 100) : 0;
    const walletPercentage = total > 0 ? Math.round((walletCount / total) * 100) : 0;
    const otherPercentage = total > 0 ? Math.round((otherCount / total) * 100) : 0;

    // Build response data - always include all three methods (Credit Card, Bank Transfer, Other)
    // Combine wallet and other into "Other" for display
    const combinedOtherCount = walletCount + otherCount;
    const combinedOtherPercentage = total > 0 ? Math.round((combinedOtherCount / total) * 100) : 0;

    const methods = ['Credit Card', 'Bank Transfer', 'Other'];
    const data = [creditCardCount, bankTransferCount, combinedOtherCount];
    const colors = ['#10B981', '#F59E0B', '#6B7280']; // Green, Amber, Grey

    res.status(200).json({
      success: true,
      data: {
        labels: methods,
        data: data,
        colors: colors,
        counts: {
          creditCard: creditCardCount,
          bankTransfer: bankTransferCount,
          wallet: walletCount,
          other: combinedOtherCount,
        },
        percentages: {
          creditCard: creditCardPercentage,
          bankTransfer: bankTransferPercentage,
          other: combinedOtherPercentage,
        },
        total: total,
      },
    });
  } catch (error) {
    console.error('Get payment methods chart error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching payment methods chart data',
      error: error.message,
    });
  }
});

module.exports = router;

