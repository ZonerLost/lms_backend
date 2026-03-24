const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { protect, authorize } = require('../middleware/auth');
const CourseEnrollment = require('../models/CourseEnrollment');
const Transaction = require('../models/Transaction');
const PaymentMethod = require('../models/PaymentMethod');
const Course = require('../models/Course');
const User = require('../models/User');
const CourseCompletion = require('../models/CourseCompletion');
const { v4: uuidv4 } = require('uuid');
const Stripe = require('stripe');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

/**
 * Calculate course progress for a user based on coursecompletions collection
 * @param {String} courseId - Course ID
 * @param {String} userId - User ID
 * @returns {Promise<Number>} Progress percentage (0-100)
 */
const calculateUserProgress = async (courseId, userId) => {
  try {
    // Get course structure
    const course = await Course.findById(courseId);
    if (!course || !course.modules) {
      return 0;
    }

    // Count total items across all modules
    let totalItems = 0;
    const itemIds = [];

    course.modules.forEach((module) => {
      // Count videos
      if (module.videos && module.videos.length > 0) {
        module.videos.forEach((video) => {
          if (video._id) {
            totalItems++;
            itemIds.push(video._id.toString());
          }
        });
      }

      // Count PDFs
      if (module.pdfs && module.pdfs.length > 0) {
        module.pdfs.forEach((pdf) => {
          if (pdf._id) {
            totalItems++;
            itemIds.push(pdf._id.toString());
          }
        });
      }

      // Count lessons
      if (module.lessons && module.lessons.length > 0) {
        module.lessons.forEach((lesson) => {
          if (lesson._id) {
            totalItems++;
            itemIds.push(lesson._id.toString());
          }
        });
      }

      // Count quizzes
      if (module.quizzes && module.quizzes.length > 0) {
        module.quizzes.forEach((quiz) => {
          if (quiz._id) {
            totalItems++;
            itemIds.push(quiz._id.toString());
          }
        });
      }

      // Count assignments
      if (module.assignments && module.assignments.length > 0) {
        module.assignments.forEach((assignment) => {
          if (assignment._id) {
            totalItems++;
            itemIds.push(assignment._id.toString());
          }
        });
      }

      // Count external URLs
      if (module.externalUrls && module.externalUrls.length > 0) {
        module.externalUrls.forEach((externalUrl) => {
          if (externalUrl._id) {
            totalItems++;
            itemIds.push(externalUrl._id.toString());
          }
        });
      }
    });

    // If no items in course, return 0
    if (totalItems === 0) {
      return 0;
    }

    // Query coursecompletions collection for completed items
    const completedItems = await CourseCompletion.find({
      learnerId: userId,
      courseId: courseId,
    }).select('itemId').lean();

    // Count unique completed items by converting to strings for comparison
    const completedItemIds = new Set(
      completedItems.map((completion) => {
        if (completion.itemId) {
          return completion.itemId.toString();
        }
        return null;
      }).filter(Boolean)
    );

    // Count how many of the course items are completed
    let completedCount = 0;
    itemIds.forEach((itemId) => {
      if (completedItemIds.has(itemId)) {
        completedCount++;
      }
    });

    // Calculate percentage
    const progress = totalItems > 0 ? Math.round((completedCount / totalItems) * 100) : 0;

    return Math.min(100, Math.max(0, progress));
  } catch (error) {
    console.error('Error calculating user progress:', error);
    return 0;
  }
};

// @route   POST /api/course-payments/enroll-free
// @desc    Enroll in a free course
// @access  Private
router.post('/enroll-free', protect, async (req, res) => {
  try {
    const { courseId } = req.body;

    // Validation
    if (!courseId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide course ID',
      });
    }

    // Get course
    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if user already has active subscription to this course
    const existingSubscription = await CourseEnrollment.findOne({
      user: req.user.id,
      course: courseId,
      status: 'active',
    });

    if (existingSubscription && existingSubscription.isActive()) {
      return res.status(400).json({
        success: false,
        message: 'You are already enrolled in this course',
      });
    }

    // Check if course has reached maximum enrollment capacity
    if (course.maxEnrollment !== null && course.maxEnrollment !== undefined) {
      const currentEnrollmentCount = await CourseEnrollment.countDocuments({
        course: courseId,
        status: 'active',
      });

      if (currentEnrollmentCount >= course.maxEnrollment) {
        return res.status(400).json({
          success: false,
          message: 'This course has reached its maximum enrollment capacity',
        });
      }
    }

    // Create course enrollment
    const courseSubscription = await CourseEnrollment.create({
      user: req.user.id,
      course: courseId,
      status: 'active',
      enrolledDate: new Date(),
      expiryDate: null, // Lifetime access
      progress: 0,
    });

    // Increment course enrollment count
    course.enrollmentCount = (course.enrollmentCount || 0) + 1;
    await course.save();

    // Create overview notification for admin (non-blocking)
    setImmediate(async () => {
      try {
        const { createCourseEnrollmentNotification } = require('../utils/overviewNotificationService');
        await createCourseEnrollmentNotification(req.user.id, courseId);
      } catch (error) {
        console.error('Error creating course enrollment notification:', error);
      }
    });

    // Populate subscription before sending response
    const populatedSubscription = await CourseEnrollment.findById(courseSubscription._id)
      .populate('course', 'name code description')
      .populate('user', 'firstName lastName email');

    // Create enrollment notification (non-blocking)
    try {
      const { createEnrollmentNotification, emitNotification } = require('../utils/notificationService');
      const courseWithModules = await Course.findById(courseId);
      const notification = await createEnrollmentNotification(req.user.id, courseId, courseWithModules);
      if (notification) {
        emitNotification(req.user.id, notification);
      }
    } catch (notificationError) {
      console.error('Error creating enrollment notification:', notificationError);
      // Don't block enrollment if notification fails
    }

    res.json({
      success: true,
      message: 'Successfully enrolled in the course',
      data: populatedSubscription,
    });
  } catch (error) {
    console.error('Error enrolling in free course:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to enroll in course',
      error: error.message,
    });
  }
});

// @route   POST /api/course-payments/create-checkout-session
// @desc    Create Stripe checkout session for course one-time payment
// @access  Private
router.post('/create-checkout-session', protect, async (req, res) => {
  try {
    const { courseId } = req.body;

    // Validation
    if (!courseId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide course ID',
      });
    }

    // Get course
    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if course has a price
    if (!course.price || course.price <= 0) {
      return res.status(400).json({
        success: false,
        message: 'This course is free or price is not set',
      });
    }

    // Check if user already has active subscription to this course
    const existingSubscription = await CourseEnrollment.findOne({
      user: req.user.id,
      course: courseId,
      status: 'active',
    });

    if (existingSubscription && existingSubscription.isActive()) {
      return res.status(400).json({
        success: false,
        message: 'You already have access to this course',
      });
    }

    // Get user
    const user = await User.findById(req.user.id);

    // Create Stripe checkout session for one-time payment
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: course.name,
              description: course.description,
              images: course.thumbnail ? [course.thumbnail] : [],
            },
            unit_amount: Math.round(course.price * 100), // Convert to cents
          },
          quantity: 1,
        },
      ],
      mode: 'payment', // One-time payment
      success_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/learner-dashboard/all-courses?payment_success=true&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/learner-dashboard/all-courses?payment_canceled=true`,
      customer_email: user.email,
      locale: 'en', // Force English locale
      billing_address_collection: 'required', // Disable automatic detection
      submit_type: 'pay', // Show "Pay" instead of currency-specific button
      metadata: {
        userId: req.user.id.toString(),
        courseId: courseId.toString(),
        courseName: course.name,
        courseCode: course.code,
      },
    });

    res.json({
      success: true,
      sessionId: session.id,
      url: session.url,
    });
  } catch (error) {
    console.error('Error creating checkout session:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create checkout session',
      error: error.message,
    });
  }
});

// @route   POST /api/course-payments/confirm-payment
// @desc    Confirm course payment after Stripe checkout
// @access  Private
router.post('/confirm-payment', protect, async (req, res) => {
  try {
    const { sessionId } = req.body;

    if (!sessionId) {
      return res.status(400).json({
        success: false,
        message: 'Session ID is required',
      });
    }

    // Retrieve the checkout session from Stripe
    const session = await stripe.checkout.sessions.retrieve(sessionId);

    console.log('Checkout session status:', {
      payment_status: session.payment_status,
      status: session.status,
      mode: session.mode,
    });

    // Verify payment status - must be 'paid' for successful payment
    if (session.payment_status !== 'paid') {
      console.error('Payment not completed. Status:', session.payment_status);
      return res.status(400).json({
        success: false,
        message: `Payment not completed. Status: ${session.payment_status}`,
        payment_status: session.payment_status,
      });
    }

    // Verify session is completed
    if (session.status !== 'complete') {
      console.error('Session not complete. Status:', session.status);
      return res.status(400).json({
        success: false,
        message: `Checkout session not completed. Status: ${session.status}`,
        session_status: session.status,
      });
    }

    const { userId, courseId } = session.metadata;

    if (!userId || !courseId) {
      console.error('Missing required metadata:', { userId, courseId });
      return res.status(400).json({
        success: false,
        message: 'Missing required metadata in session',
      });
    }

    // Check if subscription already exists
    const existingSubscription = await CourseEnrollment.findOne({
      stripeSessionId: sessionId,
    });

    if (existingSubscription) {
      return res.json({
        success: true,
        message: 'Course subscription already confirmed',
        data: existingSubscription,
      });
    }

    // Get course details
    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Create or find payment method
    let paymentMethod = await PaymentMethod.findOne({
      user: userId,
      isDefault: true,
      status: 'active',
    });

    if (!paymentMethod) {
      // Create a placeholder payment method
      console.log('Creating payment method for user:', userId);
      paymentMethod = await PaymentMethod.create({
        user: userId,
        type: 'stripe',
        gateway: 'stripe',
        stripeCustomerId: session.customer,
        status: 'active',
        isDefault: true,
      });
    }

    // Get payment intent details
    let stripePaymentIntentId = null;
    let stripeChargeId = null;

    try {
      if (session.payment_intent) {
        const paymentIntent = await stripe.paymentIntents.retrieve(session.payment_intent);
        stripePaymentIntentId = paymentIntent.id;

        if (paymentIntent.latest_charge) {
          const charge = await stripe.charges.retrieve(paymentIntent.latest_charge);
          stripeChargeId = charge.id;
        }
      }
    } catch (stripeError) {
      console.error('Error fetching Stripe payment details:', stripeError);
    }

    // Create course subscription
    const courseSubscription = await CourseEnrollment.create({
      user: userId,
      course: courseId,
      amount: course.price,
      currency: 'USD',
      status: 'active',
      paymentMethod: paymentMethod._id,
      gateway: 'stripe',
      stripeSessionId: sessionId,
      stripePaymentIntentId: stripePaymentIntentId,
      purchaseDate: new Date(),
      expiryDate: null, // Lifetime access
      progress: 0,
    });

    // Create transaction record
    await Transaction.create({
      transactionId: stripeChargeId || stripePaymentIntentId || `TRX-${uuidv4().split('-')[0].toUpperCase()}`,
      user: userId,
      pharmacy: null,
      amount: course.price,
      currency: 'USD',
      status: 'completed',
      paymentMethod: paymentMethod._id,
      gateway: 'stripe',
      stripePaymentIntentId: stripePaymentIntentId,
      description: `Course Purchase - ${course.name}`,
      metadata: {
        courseSubscriptionId: courseSubscription._id.toString(),
        courseId: courseId.toString(),
        courseName: course.name,
        courseCode: course.code,
        stripeSessionId: sessionId,
        stripeChargeId: stripeChargeId,
      },
    });

    // Create enrollment notification (non-blocking)
    try {
      const { createEnrollmentNotification, emitNotification } = require('../utils/notificationService');
      const courseWithModules = await Course.findById(courseId);
      const notification = await createEnrollmentNotification(userId, courseId, courseWithModules);
      if (notification) {
        emitNotification(userId, notification);
      }
    } catch (notificationError) {
      console.error('Error creating enrollment notification:', notificationError);
      // Don't block enrollment if notification fails
    }

    // Increment course enrollment count
    course.enrollmentCount = (course.enrollmentCount || 0) + 1;
    await course.save();

    // Create overview notification for admin (non-blocking)
    setImmediate(async () => {
      try {
        const { createCourseEnrollmentNotification } = require('../utils/overviewNotificationService');
        await createCourseEnrollmentNotification(userId, courseId);
      } catch (error) {
        console.error('Error creating course enrollment notification:', error);
      }
    });

    // Create enrollment notification (non-blocking)
    try {
      const { createEnrollmentNotification, emitNotification } = require('../utils/notificationService');
      const courseWithModules = await Course.findById(courseId);
      const notification = await createEnrollmentNotification(userId, courseId, courseWithModules);
      if (notification) {
        emitNotification(userId, notification);
      }
    } catch (notificationError) {
      console.error('Error creating enrollment notification:', notificationError);
      // Don't block enrollment if notification fails
    }

    // Populate subscription before sending response
    const populatedSubscription = await CourseEnrollment.findById(courseSubscription._id)
      .populate('course', 'name code description price')
      .populate('user', 'firstName lastName email');

    res.json({
      success: true,
      message: 'Course purchase confirmed successfully',
      data: populatedSubscription,
    });
  } catch (error) {
    console.error('Error confirming course payment:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to confirm course payment',
      error: error.message,
    });
  }
});

// @route   GET /api/course-payments/my-courses
// @desc    Get user's purchased courses
// @access  Private
router.get('/my-courses', protect, async (req, res) => {
  try {
    const { status } = req.query;

    const query = { user: req.user.id };
    if (status) {
      query.status = status;
    }

    const subscriptions = await CourseEnrollment.find(query)
      .populate('course', 'name code description price thumbnail level duration category')
      .sort({ purchaseDate: -1 });

    // Filter out subscriptions with null courses (in case course was deleted)
    const validSubscriptions = subscriptions.filter(sub => sub.course);

    // Calculate real-time progress from CourseCompletion for each subscription
    const subscriptionsWithProgress = await Promise.all(
      validSubscriptions.map(async (subscription) => {
        const courseId = subscription.course._id || subscription.course;
        const userId = req.user.id;
        
        // Calculate progress from CourseCompletion collection
        const calculatedProgress = await calculateUserProgress(courseId, userId);
        
        // Create a new object with calculated progress
        const subscriptionObj = subscription.toObject ? subscription.toObject() : subscription;
        subscriptionObj.progress = calculatedProgress;
        
        return subscriptionObj;
      })
    );

    res.json({
      success: true,
      count: subscriptionsWithProgress.length,
      data: subscriptionsWithProgress,
    });
  } catch (error) {
    console.error('Error fetching purchased courses:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch purchased courses',
      error: error.message,
    });
  }
});

// @route   GET /api/course-payments/check-access/:courseId
// @desc    Check if user has access to a specific course
// @access  Private
router.get('/check-access/:courseId', protect, async (req, res) => {
  try {
    const { courseId } = req.params;

    const subscription = await CourseEnrollment.findOne({
      user: req.user.id,
      course: courseId,
      status: 'active',
    });

    const hasAccess = subscription ? subscription.isActive() : false;

    res.json({
      success: true,
      hasAccess,
      subscription: subscription || null,
    });
  } catch (error) {
    console.error('Error checking course access:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to check course access',
      error: error.message,
    });
  }
});

// @route   GET /api/course-payments/subscription/:courseId
// @desc    Get user's subscription details for a specific course
// @access  Private
router.get('/subscription/:courseId', protect, async (req, res) => {
  try {
    const { courseId } = req.params;

    const subscription = await CourseEnrollment.findOne({
      user: req.user.id,
      course: courseId,
    })
      .populate('course', 'name code description price thumbnail')
      .populate('paymentMethod', 'last4 brand');

    if (!subscription) {
      return res.status(404).json({
        success: false,
        message: 'No subscription found for this course',
      });
    }

    res.json({
      success: true,
      data: subscription,
    });
  } catch (error) {
    console.error('Error fetching subscription:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch subscription',
      error: error.message,
    });
  }
});

// @route   PUT /api/course-payments/update-progress/:courseId
// @desc    Update course progress
// @access  Private
router.put('/update-progress/:courseId', protect, async (req, res) => {
  try {
    const { courseId } = req.params;
    const { progress, completedModules } = req.body;

    const subscription = await CourseEnrollment.findOne({
      user: req.user.id,
      course: courseId,
      status: 'active',
    });

    if (!subscription) {
      return res.status(404).json({
        success: false,
        message: 'No active subscription found for this course',
      });
    }

    if (progress !== undefined) {
      subscription.progress = Math.min(100, Math.max(0, progress));
    }

    if (completedModules) {
      subscription.completedModules = completedModules;
    }

    subscription.lastAccessedAt = new Date();
    await subscription.save();

    res.json({
      success: true,
      message: 'Progress updated successfully',
      data: subscription,
    });
  } catch (error) {
    console.error('Error updating progress:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update progress',
      error: error.message,
    });
  }
});

// @route   POST /api/course-payments/request-enrollment
// @desc    Request enrollment in a restricted course
// @access  Private
router.post('/request-enrollment', protect, async (req, res) => {
  try {
    const { courseId } = req.body;

    // Validation
    if (!courseId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide course ID',
      });
    }

    // Get course
    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // Check if course enrollment type is Restricted
    if (course.enrollmentType !== 'Restricted') {
      return res.status(400).json({
        success: false,
        message: 'This course does not require enrollment approval',
      });
    }

    // Check if user already has pending or active enrollment for this course
    const existingEnrollment = await CourseEnrollment.findOne({
      user: req.user.id,
      course: courseId,
      status: { $in: ['pending', 'active'] },
    });

    if (existingEnrollment) {
      if (existingEnrollment.status === 'active') {
        return res.status(400).json({
          success: false,
          message: 'You are already enrolled in this course',
        });
      }
      if (existingEnrollment.status === 'pending') {
        return res.status(400).json({
          success: false,
          message: 'You already have a pending enrollment request for this course',
        });
      }
    }

    // Check if course has reached maximum enrollment capacity
    if (course.maxEnrollment !== null && course.maxEnrollment !== undefined) {
      const currentEnrollmentCount = await CourseEnrollment.countDocuments({
        course: courseId,
        status: 'active',
      });

      if (currentEnrollmentCount >= course.maxEnrollment) {
        return res.status(400).json({
          success: false,
          message: 'This course has reached its maximum enrollment capacity',
        });
      }
    }

    // Create enrollment request with pending status
    const enrollmentRequest = await CourseEnrollment.create({
      user: req.user.id,
      course: courseId,
      status: 'pending',
      enrolledDate: null, // Will be set when approved
      expiryDate: null,
      progress: 0,
    });

    // Populate before sending response
    const populatedRequest = await CourseEnrollment.findById(enrollmentRequest._id)
      .populate('course', 'name code description')
      .populate('user', 'firstName lastName email');

    res.json({
      success: true,
      message: 'Enrollment request sent successfully. You will be notified once approved.',
      data: populatedRequest,
    });
  } catch (error) {
    console.error('Error creating enrollment request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to send enrollment request',
      error: error.message,
    });
  }
});

// @route   GET /api/course-payments/course/:courseId/enrollments
// @desc    Get all enrollments for a course with calculated progress
// @access  Private (Admin, Instructor, Superadmin)
router.get('/course/:courseId/enrollments', protect, authorize('admin', 'instructor', 'superadmin'), async (req, res) => {
  try {
    const { courseId } = req.params;

    // Validate course ID
    if (!courseId || !mongoose.Types.ObjectId.isValid(courseId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid course ID',
      });
    }

    // Get course to verify it exists and check instructor access
    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // If user is instructor, verify they own this course
    if (
      req.user.role === 'instructor' &&
      !(
        (course.instructor && course.instructor.toString() === req.user.id.toString()) ||
        (Array.isArray(course.coInstructors) && course.coInstructors.some(id => id && id.toString() === req.user.id.toString()))
      )
    ) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to view enrollments for this course',
      });
    }

    // Get all active enrollments for this course
    const enrollments = await CourseEnrollment.find({
      course: courseId,
      status: 'active',
    })
      .populate('user', 'firstName lastName email')
      .sort({ enrolledDate: -1 });

    // Calculate progress for each enrollment
    const enrollmentsWithProgress = await Promise.all(
      enrollments.map(async (enrollment) => {
        const progress = await calculateUserProgress(courseId, enrollment.user._id.toString());
        return {
          _id: enrollment._id,
          userId: enrollment.user._id,
          name: `${enrollment.user.firstName} ${enrollment.user.lastName}`,
          email: enrollment.user.email,
          enrolledDate: enrollment.enrolledDate,
          progress: progress,
          status: enrollment.status,
        };
      })
    );

    res.json({
      success: true,
      count: enrollmentsWithProgress.length,
      data: enrollmentsWithProgress,
    });
  } catch (error) {
    console.error('Error fetching course enrollments:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch course enrollments',
      error: error.message,
    });
  }
});

// @route   GET /api/course-payments/course/:courseId/pending-requests
// @desc    Get pending enrollment requests for a course
// @access  Private (Admin, Instructor, Superadmin)
router.get('/course/:courseId/pending-requests', protect, authorize('admin', 'instructor', 'superadmin'), async (req, res) => {
  try {
    const { courseId } = req.params;

    // Validate course ID
    if (!courseId || !mongoose.Types.ObjectId.isValid(courseId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid course ID',
      });
    }

    // Get course to verify it exists and check instructor access
    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // If user is instructor, verify they own this course
    if (
      req.user.role === 'instructor' &&
      !(
        (course.instructor && course.instructor.toString() === req.user.id.toString()) ||
        (Array.isArray(course.coInstructors) && course.coInstructors.some(id => id && id.toString() === req.user.id.toString()))
      )
    ) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to view enrollment requests for this course',
      });
    }

    // Get all pending enrollment requests for this course
    const pendingRequests = await CourseEnrollment.find({
      course: courseId,
      status: 'pending',
    })
      .populate('user', 'firstName lastName email')
      .sort({ createdAt: -1 });

    // Format response
    const formattedRequests = pendingRequests.map((request) => ({
      _id: request._id,
      id: request._id,
      userId: request.user._id,
      name: `${request.user.firstName} ${request.user.lastName}`,
      email: request.user.email,
      requestedDate: request.createdAt,
      status: request.status,
    }));

    res.json({
      success: true,
      count: formattedRequests.length,
      data: formattedRequests,
    });
  } catch (error) {
    console.error('Error fetching pending enrollment requests:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch pending enrollment requests',
      error: error.message,
    });
  }
});

// @route   PUT /api/course-payments/enrollment/:enrollmentId/approve
// @desc    Approve an enrollment request
// @access  Private (Admin, Instructor, Superadmin)
router.put('/enrollment/:enrollmentId/approve', protect, authorize('admin', 'instructor', 'superadmin'), async (req, res) => {
  try {
    const { enrollmentId } = req.params;

    // Validate enrollment ID
    if (!enrollmentId || !mongoose.Types.ObjectId.isValid(enrollmentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid enrollment ID',
      });
    }

    // Find enrollment request
    const enrollment = await CourseEnrollment.findById(enrollmentId)
      .populate('course')
      .populate('user', 'firstName lastName email');

    if (!enrollment) {
      return res.status(404).json({
        success: false,
        message: 'Enrollment request not found',
      });
    }

    // Verify status is pending
    if (enrollment.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: 'This enrollment request is not pending',
      });
    }

    // Get course
    const course = enrollment.course;
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // If user is instructor, verify they own this course
    if (
      req.user.role === 'instructor' &&
      !(
        (course.instructor && course.instructor.toString() === req.user.id.toString()) ||
        (Array.isArray(course.coInstructors) && course.coInstructors.some(id => id && id.toString() === req.user.id.toString()))
      )
    ) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to approve enrollment requests for this course',
      });
    }

    // Check if course still has capacity
    if (course.maxEnrollment !== null && course.maxEnrollment !== undefined) {
      const currentEnrollmentCount = await CourseEnrollment.countDocuments({
        course: course._id,
        status: 'active',
      });

      if (currentEnrollmentCount >= course.maxEnrollment) {
        return res.status(400).json({
          success: false,
          message: 'This course has reached its maximum enrollment capacity',
        });
      }
    }

    // Update enrollment status to active
    enrollment.status = 'active';
    enrollment.enrolledDate = new Date();
    await enrollment.save();

    // Increment course enrollment count
    course.enrollmentCount = (course.enrollmentCount || 0) + 1;
    await course.save();

    // Create overview notification for admin (non-blocking)
    setImmediate(async () => {
      try {
        const { createCourseEnrollmentNotification } = require('../utils/overviewNotificationService');
        await createCourseEnrollmentNotification(enrollment.user._id || enrollment.user, course._id || course);
      } catch (error) {
        console.error('Error creating course enrollment notification:', error);
      }
    });

    res.json({
      success: true,
      message: 'Enrollment request approved successfully',
      data: enrollment,
    });
  } catch (error) {
    console.error('Error approving enrollment request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to approve enrollment request',
      error: error.message,
    });
  }
});

// @route   PUT /api/course-payments/enrollment/:enrollmentId/reject
// @desc    Reject an enrollment request (delete the document)
// @access  Private (Admin, Instructor, Superadmin)
router.put('/enrollment/:enrollmentId/reject', protect, authorize('admin', 'instructor', 'superadmin'), async (req, res) => {
  try {
    const { enrollmentId } = req.params;

    // Validate enrollment ID
    if (!enrollmentId || !mongoose.Types.ObjectId.isValid(enrollmentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid enrollment ID',
      });
    }

    // Find enrollment request
    const enrollment = await CourseEnrollment.findById(enrollmentId)
      .populate('course');

    if (!enrollment) {
      return res.status(404).json({
        success: false,
        message: 'Enrollment request not found',
      });
    }

    // Verify status is pending
    if (enrollment.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: 'This enrollment request is not pending',
      });
    }

    // Get course
    const course = enrollment.course;
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // If user is instructor, verify they own this course
    if (
      req.user.role === 'instructor' &&
      !(
        (course.instructor && course.instructor.toString() === req.user.id.toString()) ||
        (Array.isArray(course.coInstructors) && course.coInstructors.some(id => id && id.toString() === req.user.id.toString()))
      )
    ) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to reject enrollment requests for this course',
      });
    }

    // Delete the enrollment document
    await CourseEnrollment.findByIdAndDelete(enrollmentId);

    res.json({
      success: true,
      message: 'Enrollment request rejected successfully',
    });
  } catch (error) {
    console.error('Error rejecting enrollment request:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to reject enrollment request',
      error: error.message,
    });
  }
});

// @route   GET /api/course-payments/learners
// @desc    Get all learners for enrollment dropdown (Admin, Instructor, Superadmin)
// @access  Private (Admin, Instructor, Superadmin)
router.get('/learners', protect, authorize('admin', 'instructor', 'superadmin'), async (req, res) => {
  try {
    // Build query filter based on user role
    let queryFilter = { role: 'learner', isActive: true };

    if (req.user.role === 'admin') {
      // For admins: show learners created by this admin OR created by instructors added by this admin
      const instructorsAddedByAdmin = await User.find({
        role: 'instructor',
        createdBy: req.user.id
      }).select('_id');

      const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);

      queryFilter = {
        role: 'learner',
        isActive: true,
        $or: [
          { createdBy: req.user.id },
          { createdBy: { $in: instructorIds } }
        ]
      };
    } else if (req.user.role === 'instructor') {
      // For instructors: show all learners of the pharmacy (same as admin)
      // Get the admin who created this instructor
      const adminId = req.user.createdBy;
      
      if (adminId) {
        // Find all instructors that were created by this admin
        const instructorsAddedByAdmin = await User.find({
          role: 'instructor',
          createdBy: adminId
        }).select('_id');

        const instructorIds = instructorsAddedByAdmin.map(inst => inst._id);

        // Filter: learners created by admin OR learners created by admin's instructors
        queryFilter = {
          role: 'learner',
          isActive: true,
          $or: [
            { createdBy: adminId }, // Learners created by the admin
            { createdBy: { $in: instructorIds } } // Learners created by instructors added by the admin
          ]
        };
      } else {
        // If instructor has no createdBy (shouldn't happen), fallback to showing only their own learners
        queryFilter = {
          role: 'learner',
          isActive: true,
          createdBy: req.user.id
        };
      }
    }
    // For superadmin: no additional filter (show all active learners)

    // Get learners based on filter
    const learners = await User.find(queryFilter)
      .select('_id firstName lastName email studentId department')
      .sort({ firstName: 1, lastName: 1 });

    // Format response for dropdown
    const formattedLearners = learners.map(learner => ({
      id: learner._id,
      value: learner._id.toString(),
      label: `${learner.firstName} ${learner.lastName} (${learner.email})`,
      name: `${learner.firstName} ${learner.lastName}`,
      email: learner.email,
      studentId: learner.studentId,
      department: learner.department,
    }));

    res.json({
      success: true,
      count: formattedLearners.length,
      data: formattedLearners,
    });
  } catch (error) {
    console.error('Error fetching learners:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch learners',
      error: error.message,
    });
  }
});

// @route   POST /api/course-payments/enrollments/bulk-enroll
// @desc    Bulk enroll users in a course
// @access  Private (Admin, Instructor, Superadmin)
router.post('/enrollments/bulk-enroll', protect, authorize('admin', 'instructor', 'superadmin'), async (req, res) => {
  try {
    const { courseId, userIds } = req.body;

    // Validation
    if (!courseId || !mongoose.Types.ObjectId.isValid(courseId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid course ID is required',
      });
    }

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'User IDs array is required',
      });
    }

    // Get course
    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({
        success: false,
        message: 'Course not found',
      });
    }

    // If user is instructor, verify they own this course
    if (
      req.user.role === 'instructor' &&
      !(
        (course.instructor && course.instructor.toString() === req.user.id.toString()) ||
        (Array.isArray(course.coInstructors) && course.coInstructors.some(id => id && id.toString() === req.user.id.toString()))
      )
    ) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to enroll users in this course',
      });
    }

    // Check if course has reached maximum enrollment capacity
    if (course.maxEnrollment !== null && course.maxEnrollment !== undefined) {
      const currentEnrollmentCount = await CourseEnrollment.countDocuments({
        course: courseId,
        status: 'active',
      });

      if (currentEnrollmentCount + userIds.length > course.maxEnrollment) {
        return res.status(400).json({
          success: false,
          message: `Cannot enroll ${userIds.length} user(s). Course capacity would be exceeded.`,
        });
      }
    }

    // Check for existing enrollments
    const existingEnrollments = await CourseEnrollment.find({
      course: courseId,
      user: { $in: userIds },
      status: 'active',
    });

    const existingUserIds = new Set(
      existingEnrollments.map(enrollment => enrollment.user.toString())
    );

    // Filter out users who are already enrolled
    const newUserIds = userIds.filter(userId => !existingUserIds.has(userId.toString()));

    if (newUserIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'All selected users are already enrolled in this course',
      });
    }

    // Create enrollments
    const enrollments = await Promise.all(
      newUserIds.map(userId =>
        CourseEnrollment.create({
          user: userId,
          course: courseId,
          status: 'active',
          enrolledDate: new Date(),
          expiryDate: null,
          progress: 0,
        })
      )
    );

    // Update course enrollment count
    course.enrollmentCount = (course.enrollmentCount || 0) + newUserIds.length;
    await course.save();

    // Create enrollment notifications for each new enrollment (non-blocking)
    try {
      const { createEnrollmentNotification, emitNotification } = require('../utils/notificationService');
      const courseWithModules = await Course.findById(courseId);
      
      for (const userId of newUserIds) {
        try {
          const notification = await createEnrollmentNotification(userId, courseId, courseWithModules);
          if (notification) {
            emitNotification(userId, notification);
          }
        } catch (err) {
          console.error(`Error creating notification for user ${userId}:`, err);
          // Continue with other users
        }
      }
    } catch (notificationError) {
      console.error('Error creating enrollment notifications:', notificationError);
      // Don't block enrollment if notification fails
    }

    // Create overview notifications for admin (non-blocking)
    setImmediate(async () => {
      try {
        const { createCourseEnrollmentNotification } = require('../utils/overviewNotificationService');
        for (const userId of newUserIds) {
          try {
            await createCourseEnrollmentNotification(userId, courseId);
          } catch (err) {
            console.error(`Error creating overview notification for user ${userId}:`, err);
            // Continue with other users
          }
        }
      } catch (error) {
        console.error('Error creating course enrollment overview notifications:', error);
      }
    });

    res.json({
      success: true,
      message: `Successfully enrolled ${newUserIds.length} user(s)`,
      data: {
        enrolled: newUserIds.length,
        skipped: userIds.length - newUserIds.length,
      },
    });
  } catch (error) {
    console.error('Error bulk enrolling users:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to enroll users',
      error: error.message,
    });
  }
});

// @route   POST /api/course-payments/enrollments/bulk-unenroll
// @desc    Bulk unenroll users from a course (delete enrollments and course completions)
// @access  Private (Admin, Instructor, Superadmin)
router.post('/enrollments/bulk-unenroll', protect, authorize('admin', 'instructor', 'superadmin'), async (req, res) => {
  try {
    const { enrollmentIds } = req.body;

    // Validation
    if (!Array.isArray(enrollmentIds) || enrollmentIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Enrollment IDs array is required',
      });
    }

    // Validate all enrollment IDs
    const validEnrollmentIds = enrollmentIds.filter(id => 
      id && mongoose.Types.ObjectId.isValid(id)
    );

    if (validEnrollmentIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid enrollment IDs provided',
      });
    }

    // Find enrollments
    const enrollments = await CourseEnrollment.find({
      _id: { $in: validEnrollmentIds },
      status: 'active',
    }).populate('course');

    if (enrollments.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'No active enrollments found',
      });
    }

    // If user is instructor, verify they own all courses
    if (req.user.role === 'instructor') {
      const unauthorizedEnrollments = enrollments.filter(
        enrollment => enrollment.course && 
        enrollment.course.instructor && 
        enrollment.course.instructor.toString() !== req.user.id.toString()
      );

      if (unauthorizedEnrollments.length > 0) {
        return res.status(403).json({
          success: false,
          message: 'You are not authorized to unenroll users from some of these courses',
        });
      }
    }

    // Get unique course IDs and user IDs
    const courseIds = [...new Set(enrollments.map(e => e.course._id.toString()))];
    const userIds = [...new Set(enrollments.map(e => e.user.toString()))];

    // Delete course completions for all user-course combinations
    await CourseCompletion.deleteMany({
      learnerId: { $in: userIds },
      courseId: { $in: courseIds },
    });

    // Delete enrollments
    const enrollmentObjectIds = enrollments.map(e => e._id);
    await CourseEnrollment.deleteMany({
      _id: { $in: enrollmentObjectIds },
    });

    // Update course enrollment counts
    const courseUpdatePromises = courseIds.map(async (courseId) => {
      const course = await Course.findById(courseId);
      if (course) {
        const countToDecrement = enrollments.filter(
          e => e.course._id.toString() === courseId
        ).length;
        course.enrollmentCount = Math.max(0, (course.enrollmentCount || 0) - countToDecrement);
        await course.save();
      }
    });

    await Promise.all(courseUpdatePromises);

    res.json({
      success: true,
      message: `Successfully unenrolled ${enrollments.length} user(s)`,
      data: {
        unenrolled: enrollments.length,
      },
    });
  } catch (error) {
    console.error('Error bulk unenrolling users:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to unenroll users',
      error: error.message,
    });
  }
});

module.exports = router;
