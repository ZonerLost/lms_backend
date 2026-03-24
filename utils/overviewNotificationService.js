const OverviewNotification = require('../models/OverviewNotification');
const User = require('../models/User');
const Course = require('../models/Course');
const Event = require('../models/Event');
const { getIO } = require('../socket/socketInstance');

/**
 * Find admin for a student
 * Student -> Instructor -> Admin or Student -> Admin
 */
const findAdminForStudent = async (studentId) => {
  try {
    const student = await User.findById(studentId).select('createdBy role');
    if (!student) return null;

    // If student was created by admin directly
    if (student.createdBy) {
      const creator = await User.findById(student.createdBy).select('role');
      if (creator && creator.role === 'admin') {
        return creator._id;
      }
      
      // If student was created by instructor, find the admin
      if (creator && creator.role === 'instructor' && creator.createdBy) {
        const admin = await User.findById(creator.createdBy).select('role');
        if (admin && admin.role === 'admin') {
          return admin._id;
        }
      }
    }

    return null;
  } catch (error) {
    console.error('Error finding admin for student:', error);
    return null;
  }
};

/**
 * Count total items in a course
 */
const countTotalItemsInCourse = (course) => {
  if (!course || !course.modules) return 0;

  let totalItems = 0;
  course.modules.forEach((module) => {
    if (module.videos) totalItems += module.videos.length;
    if (module.pdfs) totalItems += module.pdfs.length;
    if (module.lessons) totalItems += module.lessons.length;
    if (module.quizzes) totalItems += module.quizzes.length;
    if (module.assignments) totalItems += module.assignments.length;
    if (module.externalUrls) totalItems += module.externalUrls.length;
  });

  return totalItems;
};

/**
 * Create course completion notification
 */
const createCourseCompletionNotification = async (studentId, courseId) => {
  try {
    // Find admin for this student
    const adminId = await findAdminForStudent(studentId);
    if (!adminId) {
      console.log('No admin found for student:', studentId);
      return null;
    }

    // Check if notification already exists (prevent duplicates)
    const existingNotification = await OverviewNotification.findOne({
      type: 'course_completion',
      adminId,
      studentId,
      courseId,
      isRead: false,
      createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }, // Last 24 hours
    });

    if (existingNotification) {
      console.log('Course completion notification already exists');
      return existingNotification;
    }

    // Get student and course details
    const student = await User.findById(studentId).select('firstName lastName');
    const course = await Course.findById(courseId).select('name');

    if (!student || !course) {
      console.log('Student or course not found');
      return null;
    }

    const studentName = `${student.firstName} ${student.lastName || ''}`.trim();
    const courseName = course.name;

    // Create notification
    const notification = await OverviewNotification.create({
      type: 'course_completion',
      adminId,
      studentId,
      courseId,
      title: 'Course Completed',
      message: `${studentName} just completed ${courseName}`,
      metadata: {
        studentName,
        courseName,
      },
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // Expire after 30 days
    });

    // Populate and emit via Socket.IO
    await notification.populate([
      { path: 'studentId', select: 'firstName lastName' },
      { path: 'courseId', select: 'name' },
    ]);

    const io = getIO();
    if (io) {
      const notificationData = {
        id: notification._id.toString(),
        type: notification.type,
        title: notification.title,
        message: notification.message,
        studentName,
        courseName,
        courseId: courseId.toString(),
        timestamp: notification.createdAt,
        isRead: notification.isRead,
      };

      io.to(`admin:${adminId}`).emit('overview_notification', notificationData);
    }

    return notification;
  } catch (error) {
    console.error('Error creating course completion notification:', error);
    return null;
  }
};

/**
 * Create event starting soon notification
 */
const createEventStartingSoonNotification = async (adminId, eventId) => {
  try {
    // Check if notification already exists (prevent duplicates)
    // Check for ANY notification (read or unread) for this event in the last 24 hours
    const existingNotification = await OverviewNotification.findOne({
      type: 'event_starting_soon',
      adminId,
      eventId,
      createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }, // Last 24 hours
    });

    if (existingNotification) {
      console.log('Event notification already exists');
      return existingNotification;
    }

    // Get event details
    const event = await Event.findById(eventId).select('title eventDate startTime meetingLink');
    if (!event) {
      console.log('Event not found');
      return null;
    }

    // Create notification
    const notification = await OverviewNotification.create({
      type: 'event_starting_soon',
      adminId,
      eventId,
      title: 'Live Session Starting Soon',
      message: `${event.title} starting in 15 minutes`,
      metadata: {
        eventTitle: event.title,
        eventDate: event.eventDate,
        startTime: event.startTime,
        meetingLink: event.meetingLink,
      },
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // Expire after 24 hours
    });

    // Emit via Socket.IO
    const io = getIO();
    if (io) {
      const notificationData = {
        id: notification._id.toString(),
        type: notification.type,
        title: notification.title,
        message: notification.message,
        eventTitle: event.title,
        eventId: eventId.toString(),
        eventDate: event.eventDate,
        startTime: event.startTime,
        meetingLink: event.meetingLink,
        timestamp: notification.createdAt,
        isRead: notification.isRead,
      };

      io.to(`admin:${adminId}`).emit('overview_notification', notificationData);
    }

    return notification;
  } catch (error) {
    console.error('Error creating event starting soon notification:', error);
    return null;
  }
};

/**
 * Create course enrollment notification
 */
const createCourseEnrollmentNotification = async (learnerId, courseId) => {
  try {
    // Find admin for this learner
    const adminId = await findAdminForStudent(learnerId);
    if (!adminId) {
      console.log('No admin found for learner:', learnerId);
      return null;
    }

    // Check if notification already exists (prevent duplicates)
    const existingNotification = await OverviewNotification.findOne({
      type: 'course_enrollment',
      adminId,
      studentId: learnerId,
      courseId,
      isRead: false,
      createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }, // Last 24 hours
    });

    if (existingNotification) {
      console.log('Course enrollment notification already exists');
      return existingNotification;
    }

    // Get learner and course details
    const learner = await User.findById(learnerId).select('firstName lastName');
    const course = await Course.findById(courseId).select('name');

    if (!learner || !course) {
      console.log('Learner or course not found');
      return null;
    }

    const studentName = `${learner.firstName} ${learner.lastName || ''}`.trim();
    const courseName = course.name;

    // Create notification
    const notification = await OverviewNotification.create({
      type: 'course_enrollment',
      adminId,
      studentId: learnerId,
      courseId,
      title: 'New Course Enrollment',
      message: `${studentName} just enrolled in ${courseName}`,
      metadata: {
        studentName,
        courseName,
      },
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // Expire after 30 days
    });

    // Populate and emit via Socket.IO
    await notification.populate([
      { path: 'studentId', select: 'firstName lastName' },
      { path: 'courseId', select: 'name' },
    ]);

    const io = getIO();
    if (io) {
      const notificationData = {
        id: notification._id.toString(),
        type: notification.type,
        title: notification.title,
        message: notification.message,
        studentName,
        courseName,
        courseId: courseId.toString(),
        timestamp: notification.createdAt,
        isRead: notification.isRead,
      };

      io.to(`admin:${adminId}`).emit('overview_notification', notificationData);
    }

    return notification;
  } catch (error) {
    console.error('Error creating course enrollment notification:', error);
    return null;
  }
};

/**
 * Mark notification as read
 */
const markNotificationAsRead = async (notificationId, adminId) => {
  try {
    const notification = await OverviewNotification.findOne({
      _id: notificationId,
      adminId,
    });

    if (!notification) {
      return { success: false, message: 'Notification not found' };
    }

    if (notification.isRead) {
      return { success: true, notification };
    }

    notification.isRead = true;
    notification.readAt = new Date();
    await notification.save();

    // Emit update via Socket.IO
    const io = getIO();
    if (io) {
      io.to(`admin:${adminId}`).emit('overview_notification_read', {
        notificationId: notification._id.toString(),
        isRead: true,
      });
    }

    return { success: true, notification };
  } catch (error) {
    console.error('Error marking notification as read:', error);
    return { success: false, message: error.message };
  }
};

/**
 * Create payment reminder notification for admin dashboard overview/profile feeds.
 */
const createPaymentReminderNotification = async ({
  adminId,
  subscriptionId,
  planName,
  amount,
  billingDate,
  daysLeft,
}) => {
  try {
    const billingDateKey = new Date(billingDate).toISOString();
    const existingNotification = await OverviewNotification.findOne({
      type: 'payment_reminder',
      adminId,
      'metadata.subscriptionId': subscriptionId.toString(),
      'metadata.billingDate': billingDateKey,
      'metadata.daysLeft': daysLeft,
    });

    if (existingNotification) {
      return existingNotification;
    }

    const amountLabel = typeof amount === 'number' ? amount.toFixed(2) : '0.00';
    const reminderTitle = daysLeft === 0 ? 'Payment Due Today' : 'Upcoming Payment Reminder';
    const reminderMessage =
      daysLeft === 0
        ? `Your ${planName} payment of $${amountLabel} is due today.`
        : `Your ${planName} payment of $${amountLabel} is due in ${daysLeft} day${daysLeft > 1 ? 's' : ''}.`;

    const notification = await OverviewNotification.create({
      type: 'payment_reminder',
      adminId,
      title: reminderTitle,
      message: reminderMessage,
      metadata: {
        subscriptionId: subscriptionId.toString(),
        billingDate: billingDateKey,
        planName,
        amount: amountLabel,
        daysLeft,
      },
      expiresAt: new Date(new Date(billingDate).getTime() + 7 * 24 * 60 * 60 * 1000),
    });

    const io = getIO();
    if (io) {
      io.to(`admin:${adminId}`).emit('overview_notification', {
        id: notification._id.toString(),
        type: notification.type,
        title: notification.title,
        message: notification.message,
        timestamp: notification.createdAt,
        isRead: notification.isRead,
      });
    }

    return notification;
  } catch (error) {
    console.error('Error creating payment reminder notification:', error);
    return null;
  }
};

module.exports = {
  createCourseCompletionNotification,
  createEventStartingSoonNotification,
  createCourseEnrollmentNotification,
  createPaymentReminderNotification,
  markNotificationAsRead,
  findAdminForStudent,
  countTotalItemsInCourse,
};

