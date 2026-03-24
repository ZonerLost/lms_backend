const express = require('express');
const mongoose = require('mongoose');
const User = require('../models/User');
const Course = require('../models/Course');
const Event = require('../models/Event');
const CourseEnrollment = require('../models/CourseEnrollment');
const CourseCompletion = require('../models/CourseCompletion');
const { protect } = require('../middleware/auth');

const router = express.Router();

// Build instructor-scoped learner IDs based on creator hierarchy:
// 1) learners created by this instructor
// 2) learners created by the admin who created this instructor
// 3) learners created by instructors created by that same admin
const getInstructorScopedLearnerIds = async (instructorId) => {
  const normalizedInstructorId = instructorId instanceof mongoose.Types.ObjectId
    ? instructorId
    : new mongoose.Types.ObjectId(instructorId);

  const creatorUserIds = new Set([normalizedInstructorId.toString()]);

  const instructorUser = await User.findById(normalizedInstructorId)
    .select('createdBy')
    .lean();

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

  if (creatorObjectIds.length === 0) {
    return [];
  }

  const learners = await User.find({
    role: 'learner',
    createdBy: { $in: creatorObjectIds }
  }).select('_id').lean();

  return learners
    .map((learner) => learner?._id?.toString())
    .filter(Boolean);
};

// @route   GET /api/instructorstatistics/overview
// @desc    Get overview statistics for instructor (events, courses, students count and list)
// @access  Private (Instructor only)
router.get('/overview', protect, async (req, res) => {
  try {
    // Only allow instructor users
    if (req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Instructor only.',
      });
    }

    const instructorId = req.user._id;

    // OPTIMIZED: Run all count queries in parallel
    const [totalEvents, totalCourses, scopedLearnerIds] = await Promise.all([
      // Count events created by this instructor
      Event.countDocuments({
        createdBy: instructorId,
      }),
      // Count courses where this instructor is the instructor
      Course.countDocuments({
        instructor: instructorId,
      }),
      // Get learners based on creator hierarchy scope
      getInstructorScopedLearnerIds(instructorId),
    ]);

    const totalStudents = scopedLearnerIds.length;

    // Get student list for student performance section
    // Check if all students are requested
    const getAllStudents = req.query.all === 'true';
    const studentIds = getAllStudents
      ? scopedLearnerIds
      : scopedLearnerIds.slice(0, 4);
    
    // Convert to ObjectIds for query
    const studentObjectIds = studentIds.map(id => 
      mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : null
    ).filter(Boolean);

    const students = studentObjectIds.length > 0 ? await User.find({
      _id: { $in: studentObjectIds },
      role: 'learner',
    })
      .select('firstName lastName profilePicture email')
      .sort({ firstName: 1, lastName: 1 })
      .lean() : [];

    // Format students for display
    const studentsList = students.map((student, index) => ({
      id: student._id.toString(),
      name: `${student.firstName} ${student.lastName || ''}`.trim(),
      email: student.email,
      profilePicture: student.profilePicture || null,
      label: `Student ${index + 1}`,
    }));

    res.status(200).json({
      success: true,
      data: {
        totalEvents,
        totalCourses,
        totalStudents,
        students: studentsList,
      },
    });
  } catch (error) {
    console.error('Get instructor statistics error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching statistics',
      error: error.message,
    });
  }
});

// @route   GET /api/instructorstatistics/students
// @desc    Get all students for instructor (lightweight endpoint, no statistics)
// @access  Private (Instructor only)
router.get('/students', protect, async (req, res) => {
  try {
    // Only allow instructor users
    if (req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Instructor only.',
      });
    }

    const instructorId = req.user._id;

    // Get learners based on creator hierarchy scope
    const uniqueStudentIds = await getInstructorScopedLearnerIds(instructorId);
    
    if (uniqueStudentIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          students: [],
        },
      });
    }

    // Convert string IDs to ObjectIds for aggregation
    const objectIdArray = uniqueStudentIds.map(id => {
      try {
        return mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : id;
      } catch (e) {
        return id;
      }
    });

    // Fetch students with minimal fields - use aggregation for better performance with large arrays
    const students = await User.aggregate([
      {
        $match: {
          _id: { $in: objectIdArray },
          role: 'learner',
        }
      },
      {
        $project: {
          _id: 1,
          firstName: 1,
          lastName: 1,
          profilePicture: 1,
          email: 1,
        }
      },
      {
        $sort: { firstName: 1, lastName: 1 }
      }
    ]);

    // Format students for display
    const studentsList = students.map((student, index) => ({
      id: student._id.toString(),
      name: `${student.firstName || ''} ${student.lastName || ''}`.trim(),
      email: student.email || '',
      profilePicture: student.profilePicture || null,
      label: `Student ${index + 1}`,
    }));

    res.status(200).json({
      success: true,
      data: {
        students: studentsList,
      },
    });
  } catch (error) {
    console.error('Get instructor students error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching students',
      error: error.message,
    });
  }
});

// @route   GET /api/instructorstatistics/comparison-chart
// @desc    Get comparison chart data (enrollments vs completions) for instructor's courses
// @access  Private (Instructor only)
router.get('/comparison-chart', protect, async (req, res) => {
  try {
    // Only allow instructor users
    if (req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Instructor only.',
      });
    }

    const instructorId = req.user._id;

    // Get current year and previous year
    const currentYear = new Date().getFullYear();
    const previousYear = currentYear - 1;
    const currentYearStart = new Date(currentYear, 0, 1);
    const currentYearEnd = new Date(currentYear, 11, 31, 23, 59, 59);
    const previousYearStart = new Date(previousYear, 0, 1);
    const previousYearEnd = new Date(previousYear, 11, 31, 23, 59, 59);

    // OPTIMIZED: Use aggregation to get course IDs and item counts in one query
    const courseDataWithCounts = await Course.aggregate([
      {
        $match: {
          instructor: instructorId,
        }
      },
      {
        $project: {
          _id: 1,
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
    ]);

    const courseIds = courseDataWithCounts.map(c => c._id);
    const courseObjectIds = courseIds.map(id => 
      id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(id)
    );

    if (courseIds.length === 0) {
      // No courses, return empty data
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

    // Create map for course item counts
    const courseTotalItemsMap = new Map();
    courseDataWithCounts.forEach(course => {
      if (course.totalItems > 0) {
        courseTotalItemsMap.set(course._id.toString(), course.totalItems);
      }
    });

    // OPTIMIZED: Run all queries in parallel
    const [enrollments, completionsByLearnerCourse, allEnrollments] = await Promise.all([
      // Fetch enrollments with dates for current year processing
      CourseEnrollment.find({
        course: { $in: courseObjectIds },
        status: 'active',
      })
        .select('course enrolledDate createdAt')
        .lean(),
      // Use aggregation to get completion counts grouped by learner+course
      CourseCompletion.aggregate([
        {
          $match: {
            courseId: { $in: courseObjectIds }
          }
        },
        {
          $group: {
            _id: {
              learnerId: '$learnerId',
              courseId: '$courseId'
            },
            completedItems: { $sum: 1 },
            lastCompletionDate: { $max: { $ifNull: ['$dateTime', '$createdAt'] } }
          }
        }
      ]),
      // Get all enrollments for completion checking
      CourseEnrollment.find({
        course: { $in: courseObjectIds },
        status: 'active',
      })
        .select('user course')
        .lean()
    ]);

    // Initialize arrays for 12 months
    const enrollmentsByMonth = new Array(12).fill(0);
    const completionsByMonth = new Array(12).fill(0);
    let previousYearEnrollments = 0;
    let previousYearCompletions = 0;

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

    // Create map for completions by learner+course
    const completionsMap = new Map();
    completionsByLearnerCourse.forEach(item => {
      const key = `${item._id.learnerId.toString()}_${item._id.courseId.toString()}`;
      completionsMap.set(key, {
        completedItems: item.completedItems,
        lastCompletionDate: item.lastCompletionDate
      });
    });

    // Process completions - check which learner+course combinations are 100% complete
    const processedCompletions = new Set();
    
    allEnrollments.forEach((enrollment) => {
      const learnerId = enrollment.user?.toString();
      const courseId = enrollment.course?.toString();
      if (!learnerId || !courseId) return;

      const key = `${learnerId}_${courseId}`;
      if (processedCompletions.has(key)) return;

      const totalItems = courseTotalItemsMap.get(courseId);
      if (!totalItems) return;

      const completionData = completionsMap.get(key);
      if (!completionData) return;

      // Check if progress is 100%
      if (completionData.completedItems >= totalItems && completionData.lastCompletionDate) {
        const completionDate = new Date(completionData.lastCompletionDate);
        const year = completionDate.getFullYear();
        const month = completionDate.getMonth(); // 0-11

        if (year === currentYear && month >= 0 && month < 12) {
          completionsByMonth[month]++;
          processedCompletions.add(key);
        } else if (year === previousYear) {
          previousYearCompletions++;
          processedCompletions.add(key);
        }
      }
    });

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
    console.error('Get instructor comparison chart error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching comparison chart data',
      error: error.message,
    });
  }
});

// Helper function to count course items
const countCourseItems = (course) => {
  if (!course || !course.modules) {
    return 0;
  }

  let totalItems = 0;

  course.modules.forEach((module) => {
    // Count videos
    if (module.videos && module.videos.length > 0) {
      module.videos.forEach((video) => {
        if (video._id) {
          totalItems++;
        }
      });
    }

    // Count PDFs
    if (module.pdfs && module.pdfs.length > 0) {
      module.pdfs.forEach((pdf) => {
        if (pdf._id) {
          totalItems++;
        }
      });
    }

    // Count lessons
    if (module.lessons && module.lessons.length > 0) {
      module.lessons.forEach((lesson) => {
        if (lesson._id) {
          totalItems++;
        }
      });
    }

    // Count quizzes
    if (module.quizzes && module.quizzes.length > 0) {
      module.quizzes.forEach((quiz) => {
        if (quiz._id) {
          totalItems++;
        }
      });
    }

    // Count assignments
    if (module.assignments && module.assignments.length > 0) {
      module.assignments.forEach((assignment) => {
        if (assignment._id) {
          totalItems++;
        }
      });
    }

    // Count external URLs
    if (module.externalUrls && module.externalUrls.length > 0) {
      module.externalUrls.forEach((externalUrl) => {
        if (externalUrl._id) {
          totalItems++;
        }
      });
    }
  });

  return totalItems;
};

// @route   GET /api/instructorstatistics/courses-with-progress
// @desc    Get courses with completion percentage for instructor's overview classes section
// @access  Private (Instructor only)
router.get('/courses-with-progress', protect, async (req, res) => {
  try {
    // Only allow instructor users
    if (req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Instructor only.',
      });
    }

    const instructorId = req.user._id;

    // OPTIMIZED: Use aggregation to get course metadata and item counts in one query
    const courseDataWithCounts = await Course.aggregate([
      {
        $match: {
          instructor: instructorId,
        }
      },
      {
        $project: {
          _id: 1,
          name: 1,
          maxEnrollment: 1,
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
    ]);

    // Get course IDs to filter enrollments and completions
    const courseIds = courseDataWithCounts.map(course => course._id);
    const courseObjectIds = courseIds.map(id => 
      id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(id)
    );

    if (courseObjectIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: [],
      });
    }

    // OPTIMIZED: Run queries in parallel, filtering by instructor's courses
    const [allEnrollments, allCompletions] = await Promise.all([
      // Fetch enrollments for instructor's courses only
      CourseEnrollment.find({
        course: { $in: courseObjectIds },
        status: 'active',
      })
        .select('course user')
        .lean(),
      // Fetch completions for instructor's courses only using aggregation
      CourseCompletion.aggregate([
        {
          $match: {
            courseId: { $in: courseObjectIds }
          }
        },
        {
          $group: {
            _id: '$courseId',
            completedItems: { $sum: 1 }
          }
        }
      ])
    ]);

    // Group enrollments by course
    const enrollmentsByCourse = {};
    allEnrollments.forEach(enrollment => {
      const courseId = enrollment.course.toString();
      if (!enrollmentsByCourse[courseId]) {
        enrollmentsByCourse[courseId] = [];
      }
      enrollmentsByCourse[courseId].push(enrollment.user);
    });

    // Map completions by course
    const completionsByCourse = {};
    allCompletions.forEach(item => {
      const courseId = item._id.toString();
      completionsByCourse[courseId] = item.completedItems;
    });

    // Build courses data
    const coursesData = courseDataWithCounts.map(course => {
      const courseId = course._id.toString();
      const totalItemsInCourse = course.totalItems || 0;
      const enrolledStudents = enrollmentsByCourse[courseId] || [];
      const enrolledStudentsCount = enrolledStudents.length;

      // Determine the number of students to use for possible completions
      const studentsForCalculation = course.maxEnrollment !== null && course.maxEnrollment !== undefined
        ? course.maxEnrollment
        : enrolledStudentsCount;

      // Calculate possible completions for this course
      const possibleCompletionsForCourse = studentsForCalculation * totalItemsInCourse;

      // Get actual completions from aggregation result
      const actualCompletionsForCourse = completionsByCourse[courseId] || 0;

      // Calculate progress for this course
      const courseProgress = possibleCompletionsForCourse > 0
        ? Math.round((actualCompletionsForCourse / possibleCompletionsForCourse) * 100)
        : 0;

      return {
        id: courseId,
        name: course.name,
        progress: Math.min(100, Math.max(0, courseProgress)),
        completed: courseProgress === 100,
      };
    });

    res.status(200).json({
      success: true,
      data: coursesData,
    });
  } catch (error) {
    console.error('Get courses with progress error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching courses with progress',
      error: error.message,
    });
  }
});

// Helper function to calculate student progress for a course
const calculateStudentCourseProgress = async (courseId, studentId) => {
  try {
    const course = await Course.findById(courseId).lean();
    if (!course || !course.modules) {
      return 0;
    }

    // Count total items in course using existing helper
    const totalItems = countCourseItems(course);
    if (totalItems === 0) {
      return 0;
    }

    // Get all item IDs
    const itemIds = [];
    course.modules.forEach((module) => {
      ['videos', 'pdfs', 'lessons', 'quizzes', 'assignments', 'externalUrls'].forEach((key) => {
        const items = module[key];
        if (items && items.length > 0) {
          items.forEach((item) => {
            if (item._id) {
              itemIds.push(item._id.toString());
            }
          });
        }
      });
    });

    // Get completed items for this student and course
    const completedItems = await CourseCompletion.find({
      learnerId: studentId,
      courseId: courseId,
    }).select('itemId').lean();

    // Create set of completed item IDs
    const completedItemIds = new Set(
      completedItems.map((completion) => {
        if (completion.itemId) {
          return completion.itemId.toString();
        }
        return null;
      }).filter(Boolean)
    );

    // Count how many items are completed
    let completedCount = 0;
    itemIds.forEach((itemId) => {
      if (completedItemIds.has(itemId)) {
        completedCount++;
      }
    });

    // Calculate progress percentage
    const progress = totalItems > 0 ? Math.round((completedCount / totalItems) * 100) : 0;
    return Math.min(100, Math.max(0, progress));
  } catch (error) {
    console.error('Error calculating student course progress:', error);
    return 0;
  }
};

// @route   GET /api/instructorstatistics/student-performance/:studentId
// @desc    Get student performance for courses where this instructor is the instructor
// @access  Private (Instructor only)
router.get('/student-performance/:studentId', protect, async (req, res) => {
  try {
    // Only allow instructor users
    if (req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Instructor only.',
      });
    }

    const instructorId = req.user._id;
    const studentId = req.params.studentId;

    // Verify student exists
    const student = await User.findById(studentId).select('role').lean();
    if (!student || student.role !== 'learner') {
      return res.status(404).json({
        success: false,
        message: 'Student not found',
      });
    }

    // Get all courses where this instructor is the instructor
    const instructorCourses = await Course.find({
      instructor: instructorId,
    }).select('_id name').lean();

    const instructorCourseIds = instructorCourses.map(course => course._id);

    if (instructorCourseIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          progress: {
            overall: 0,
            courses: 0,
            completed: 0,
          },
          courses: [],
        },
      });
    }

    // Get student's enrollments in instructor's courses
    const enrollments = await CourseEnrollment.find({
      user: studentId,
      course: { $in: instructorCourseIds },
      status: 'active',
    }).select('course').lean();

    if (enrollments.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          progress: {
            overall: 0,
            courses: 0,
            completed: 0,
          },
          courses: [],
        },
      });
    }

    // Get enrolled course IDs
    const enrolledCourseIds = enrollments.map(e => e.course.toString());

    // Filter instructor courses to only those the student is enrolled in
    const enrolledInstructorCourses = instructorCourses.filter(course =>
      enrolledCourseIds.includes(course._id.toString())
    );

    // Calculate progress for each course
    const coursesData = [];
    let totalProgress = 0;
    let completedCourses = 0;

    for (const course of enrolledInstructorCourses) {
      const courseProgress = await calculateStudentCourseProgress(course._id, studentId);
      totalProgress += courseProgress;

      if (courseProgress === 100) {
        completedCourses++;
      }

      coursesData.push({
        id: course._id.toString(),
        name: course.name,
        progress: courseProgress,
        status: courseProgress === 100 ? 'Completed' : 'In Progress',
      });
    }

    // Calculate overall progress (average)
    const overallProgress = coursesData.length > 0
      ? Math.round(totalProgress / coursesData.length)
      : 0;

    res.status(200).json({
      success: true,
      data: {
        progress: {
          overall: overallProgress,
          courses: coursesData.length,
          completed: completedCourses,
        },
        courses: coursesData,
      },
    });
  } catch (error) {
    console.error('Get student performance error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching student performance',
      error: error.message,
    });
  }
});

// @route   GET /api/instructorstatistics/overview-all
// @desc    Get all overview data in one optimized call (statistics, chart, courses)
// @access  Private (Instructor only)
router.get('/overview-all', protect, async (req, res) => {
  try {
    // Only allow instructor users
    if (req.user.role !== 'instructor') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Instructor only.',
      });
    }

    const instructorId = req.user._id;
    const instructorObjectId = instructorId instanceof mongoose.Types.ObjectId 
      ? instructorId 
      : new mongoose.Types.ObjectId(instructorId);

    // Get current year for chart calculations
    const currentYear = new Date().getFullYear();
    const previousYear = currentYear - 1;

    // OPTIMIZED: Single aggregation to get all course data with item counts
    const courseDataWithCounts = await Course.aggregate([
      {
        $match: {
          instructor: instructorObjectId,
        }
      },
      {
        $project: {
          _id: 1,
          name: 1,
          maxEnrollment: 1,
          status: 1,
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
    ]);

    const courseIds = courseDataWithCounts.map(c => c._id);
    const courseObjectIds = courseIds.map(id => 
      id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(id)
    );

    // OPTIMIZED: Run all queries in parallel
    const [
      totalEvents,
      totalCourses,
      scopedLearnerIds,
      allEnrollments,
      allCompletions,
      completionsByLearnerCourse
    ] = await Promise.all([
      // Count events
      Event.countDocuments({ createdBy: instructorObjectId }),
      // Count courses (already have courseDataWithCounts, but count for consistency)
      Promise.resolve(courseDataWithCounts.length),
      // Get learners based on creator hierarchy scope
      getInstructorScopedLearnerIds(instructorObjectId),
      // Get all enrollments
      courseObjectIds.length > 0 ? CourseEnrollment.find({
        course: { $in: courseObjectIds },
        status: 'active',
      })
        .select('course user enrolledDate createdAt')
        .lean() : Promise.resolve([]),
      // Get completions grouped by course
      courseObjectIds.length > 0 ? CourseCompletion.aggregate([
        {
          $match: {
            courseId: { $in: courseObjectIds }
          }
        },
        {
          $group: {
            _id: '$courseId',
            completedItems: { $sum: 1 }
          }
        }
      ]) : Promise.resolve([]),
      // Get completions for chart (grouped by learner+course with dates) - optimized with projection
      courseObjectIds.length > 0 ? CourseCompletion.aggregate([
        {
          $match: {
            courseId: { $in: courseObjectIds }
          }
        },
        {
          $project: {
            learnerId: 1,
            courseId: 1,
            completionDate: { $ifNull: ['$dateTime', '$createdAt'] }
          }
        },
        {
          $group: {
            _id: {
              learnerId: '$learnerId',
              courseId: '$courseId'
            },
            completedItems: { $sum: 1 },
            lastCompletionDate: { $max: '$completionDate' }
          }
        }
      ]) : Promise.resolve([])
    ]);

    // Build student set from creator hierarchy scope
    const studentIdSet = new Set(scopedLearnerIds);

    // Process enrollments
    const enrollmentsByCourse = {};
    const enrollmentsByMonth = new Array(12).fill(0);
    let previousYearEnrollments = 0;

    allEnrollments.forEach(enrollment => {
      const courseId = enrollment.course.toString();
      if (!enrollmentsByCourse[courseId]) {
        enrollmentsByCourse[courseId] = [];
      }
      enrollmentsByCourse[courseId].push(enrollment.user);

      // Process enrollment dates for chart
      const enrollmentDate = enrollment.enrolledDate || enrollment.createdAt;
      if (enrollmentDate) {
        const date = new Date(enrollmentDate);
        const year = date.getFullYear();
        const month = date.getMonth();
        if (year === currentYear && month >= 0 && month < 12) {
          enrollmentsByMonth[month]++;
        } else if (year === previousYear) {
          previousYearEnrollments++;
        }
      }
    });

    const totalStudents = studentIdSet.size;

    // Get student list (first 4)
    const studentIds = Array.from(studentIdSet).slice(0, 4);
    const studentObjectIds = studentIds.map(id => 
      mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : null
    ).filter(Boolean);

    const students = studentObjectIds.length > 0 ? await User.find({
      _id: { $in: studentObjectIds },
      role: 'learner',
    })
      .select('firstName lastName profilePicture email')
      .sort({ firstName: 1, lastName: 1 })
      .lean() : [];

    const studentsList = students.map((student, index) => ({
      id: student._id.toString(),
      name: `${student.firstName} ${student.lastName || ''}`.trim(),
      email: student.email,
      profilePicture: student.profilePicture || null,
      label: `Student ${index + 1}`,
    }));

    // Build courses data with progress
    const completionsByCourse = {};
    allCompletions.forEach(item => {
      const courseId = item._id.toString();
      completionsByCourse[courseId] = item.completedItems;
    });

    const coursesData = courseDataWithCounts.map(course => {
      const courseId = course._id.toString();
      const totalItemsInCourse = course.totalItems || 0;
      const enrolledStudents = enrollmentsByCourse[courseId] || [];
      const enrolledStudentsCount = enrolledStudents.length;

      const studentsForCalculation = course.maxEnrollment !== null && course.maxEnrollment !== undefined
        ? course.maxEnrollment
        : enrolledStudentsCount;

      const possibleCompletionsForCourse = studentsForCalculation * totalItemsInCourse;
      const actualCompletionsForCourse = completionsByCourse[courseId] || 0;

      const courseProgress = possibleCompletionsForCourse > 0
        ? Math.round((actualCompletionsForCourse / possibleCompletionsForCourse) * 100)
        : 0;

      return {
        id: courseId,
        name: course.name,
        progress: Math.min(100, Math.max(0, courseProgress)),
        completed: courseProgress === 100,
      };
    });

    // Process chart completions
    const courseTotalItemsMap = new Map();
    courseDataWithCounts.forEach(course => {
      if (course.totalItems > 0) {
        courseTotalItemsMap.set(course._id.toString(), course.totalItems);
      }
    });

    const completionsByMonth = new Array(12).fill(0);
    let previousYearCompletions = 0;
    const processedCompletions = new Set();

    allEnrollments.forEach((enrollment) => {
      const learnerId = enrollment.user?.toString();
      const courseId = enrollment.course?.toString();
      if (!learnerId || !courseId) return;

      const key = `${learnerId}_${courseId}`;
      if (processedCompletions.has(key)) return;

      const totalItems = courseTotalItemsMap.get(courseId);
      if (!totalItems) return;

      const completionData = completionsByLearnerCourse.find(item => 
        item._id.learnerId.toString() === learnerId && 
        item._id.courseId.toString() === courseId
      );

      if (completionData && completionData.completedItems >= totalItems && completionData.lastCompletionDate) {
        const completionDate = new Date(completionData.lastCompletionDate);
        const year = completionDate.getFullYear();
        const month = completionDate.getMonth();

        if (year === currentYear && month >= 0 && month < 12) {
          completionsByMonth[month]++;
          processedCompletions.add(key);
        } else if (year === previousYear) {
          previousYearCompletions++;
          processedCompletions.add(key);
        }
      }
    });

    const currentYearTotalEnrollments = enrollmentsByMonth.reduce((a, b) => a + b, 0);
    const percentageChange = previousYearEnrollments > 0
      ? parseFloat(((currentYearTotalEnrollments - previousYearEnrollments) / previousYearEnrollments * 100).toFixed(1))
      : currentYearTotalEnrollments > 0 ? 100 : 0;

    res.status(200).json({
      success: true,
      data: {
        statistics: {
          totalEvents,
          totalCourses,
          totalStudents,
          students: studentsList,
        },
        chart: {
          enrollments: enrollmentsByMonth,
          completions: completionsByMonth,
          percentageChange,
          year: currentYear,
        },
        courses: coursesData,
      },
    });
  } catch (error) {
    console.error('Get instructor overview all error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching overview data',
      error: error.message,
    });
  }
});

module.exports = router;

