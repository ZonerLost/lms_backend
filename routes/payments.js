const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { protect } = require('../middleware/auth');
const PaymentMethod = require('../models/PaymentMethod');
const Transaction = require('../models/Transaction');
const Subscription = require('../models/Subscription');
const PharmacySubscription = require('../models/PharmacySubscription');
const PharmacyTransaction = require('../models/PharmacyTransaction');
const InvoiceGeneration = require('../models/InvoiceGeneration');
const User = require('../models/User');
const Pharmacy = require('../models/Pharmacy');
const Plan = require('../models/Plan');
const { v4: uuidv4 } = require('uuid');
const Stripe = require('stripe');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// @route   POST /api/payments/methods
// @desc    Add a new payment method (card)
// @access  Private
router.post('/methods', protect, async (req, res) => {
  try {
    const { cardNumber, expiryDate, cvv, cardholderName, pharmacyId, setAsDefault } = req.body;

    // Validation
    if (!cardNumber || !expiryDate || !cvv || !cardholderName) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all card details',
      });
    }

    // Parse expiry date (MM/YY format)
    const [expMonth, expYear] = expiryDate.split('/').map(Number);
    if (!expMonth || !expYear) {
      return res.status(400).json({
        success: false,
        message: 'Invalid expiry date format. Use MM/YY',
      });
    }

    // Convert 2-digit year to 4-digit
    const fullYear = expYear < 100 ? 2000 + expYear : expYear;

    // Extract last 4 digits and card brand for display
    const cleanedCardNumber = cardNumber.replace(/\s/g, '');
    const last4 = cleanedCardNumber.slice(-4);
    
    // Determine card brand from first digit
    let brand = 'unknown';
    const firstDigit = cleanedCardNumber[0];
    if (firstDigit === '4') brand = 'visa';
    else if (firstDigit === '5') brand = 'mastercard';
    else if (firstDigit === '3') brand = 'amex';
    else if (firstDigit === '6') brand = 'discover';

    // If setting as default, unset other default payment methods
    if (setAsDefault) {
      await PaymentMethod.updateMany(
        { user: req.user.id, isDefault: true },
        { isDefault: false }
      );
    }

    // Save payment method to database (local storage only, no gateway connection)
    const paymentMethod = await PaymentMethod.create({
      user: req.user.id,
      pharmacy: pharmacyId || null,
      type: 'card',
      gateway: null,
      last4: last4,
      brand: brand,
      expiryMonth: expMonth,
      expiryYear: fullYear,
      cardholderName,
      isDefault: setAsDefault || false,
      status: 'active',
    });

    res.status(201).json({
      success: true,
      message: 'Payment method saved successfully',
      data: paymentMethod,
    });
  } catch (error) {
    console.error('Error adding payment method:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to add payment method',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
});

// @route   GET /api/payments/methods
// @desc    Get user's payment methods
// @access  Private
router.get('/methods', protect, async (req, res) => {
  try {
    const { pharmacyId } = req.query;

    const query = { user: req.user.id };
    if (pharmacyId) {
      query.pharmacy = pharmacyId;
    }

    const paymentMethods = await PaymentMethod.find(query)
      .populate('pharmacy', 'organizationName')
      .sort({ isDefault: -1, createdAt: -1 });

    res.json({
      success: true,
      count: paymentMethods.length,
      data: paymentMethods,
    });
  } catch (error) {
    console.error('Error fetching payment methods:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch payment methods',
      error: error.message,
    });
  }
});

// @route   PUT /api/payments/methods/:id
// @desc    Update payment method (set as default, etc.)
// @access  Private
router.put('/methods/:id', protect, async (req, res) => {
  try {
    const { setAsDefault } = req.body;

    const paymentMethod = await PaymentMethod.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!paymentMethod) {
      return res.status(404).json({
        success: false,
        message: 'Payment method not found',
      });
    }

    // If setting as default, unset other defaults
    if (setAsDefault) {
      await PaymentMethod.updateMany(
        { user: req.user.id, _id: { $ne: req.params.id }, isDefault: true },
        { isDefault: false }
      );
      paymentMethod.isDefault = true;
    }

    await paymentMethod.save();

    res.json({
      success: true,
      message: 'Payment method updated successfully',
      data: paymentMethod,
    });
  } catch (error) {
    console.error('Error updating payment method:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update payment method',
      error: error.message,
    });
  }
});

// @route   DELETE /api/payments/methods/:id
// @desc    Delete payment method
// @access  Private
router.delete('/methods/:id', protect, async (req, res) => {
  try {
    const paymentMethod = await PaymentMethod.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!paymentMethod) {
      return res.status(404).json({
        success: false,
        message: 'Payment method not found',
      });
    }

    await paymentMethod.deleteOne();

    res.json({
      success: true,
      message: 'Payment method deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting payment method:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete payment method',
      error: error.message,
    });
  }
});

// @route   POST /api/payments/process
// @desc    Process a payment
// @access  Private
router.post('/process', protect, async (req, res) => {
  try {
    const { paymentMethodId, amount, currency, description, pharmacyId, metadata } = req.body;

    // Validation
    if (!paymentMethodId || !amount) {
      return res.status(400).json({
        success: false,
        message: 'Please provide payment method ID and amount',
      });
    }

    if (amount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Amount must be greater than 0',
      });
    }

    // Get payment method
    const paymentMethod = await PaymentMethod.findOne({
      _id: paymentMethodId,
      user: req.user.id,
      status: 'active',
    });

    if (!paymentMethod) {
      return res.status(404).json({
        success: false,
        message: 'Payment method not found or inactive',
      });
    }

    // Create transaction record (payment processing removed)
    const transaction = await Transaction.create({
      transactionId: `TRX-${uuidv4().split('-')[0].toUpperCase()}`,
      user: req.user.id,
      pharmacy: pharmacyId || null,
      amount,
      currency: currency || 'USD',
      status: 'pending',
      paymentMethod: paymentMethod._id,
      gateway: null,
      description: description || 'Payment',
      metadata: {
        ...metadata,
      },
    });

    // If payment is for subscription, update pharmacy subscription status
    if (pharmacyId) {
      const pharmacy = await Pharmacy.findById(pharmacyId);
      if (pharmacy) {
        pharmacy.subscriptionStatus = 'active';
        pharmacy.lastActivity = new Date();
        await pharmacy.save();
      }
    }

    return res.json({
      success: true,
      message: 'Payment record created',
      data: {
        transaction,
      },
    });
  } catch (error) {
    console.error('Error processing payment:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to process payment',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
});

// @route   GET /api/payments/transactions
// @desc    Get user's transactions (or all transactions for superadmin)
// @access  Private
router.get('/transactions', protect, async (req, res) => {
  try {
    const { pharmacyId, status, limit = 50, page = 1 } = req.query;

    // If user is superadmin, get all transactions; otherwise get only user's transactions
    const query = req.user.role === 'superadmin' ? {} : { user: req.user.id };
    
    if (pharmacyId) {
      query.pharmacy = pharmacyId;
    }
    if (status) {
      query.status = status;
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const transactions = await Transaction.find(query)
      .populate('paymentMethod', 'last4 brand cardholderName')
      .populate('pharmacy', 'organizationName logo')
      .populate('user', 'firstName lastName email')
      .sort({ createdAt: -1 })
      .limit(parseInt(limit))
      .skip(skip);

    const total = await Transaction.countDocuments(query);

    res.json({
      success: true,
      count: transactions.length,
      total,
      page: parseInt(page),
      pages: Math.ceil(total / parseInt(limit)),
      data: transactions,
    });
  } catch (error) {
    console.error('Error fetching transactions:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch transactions',
      error: error.message,
    });
  }
});

// @route   GET /api/payments/pharmacy-transactions
// @desc    Get pharmacy transactions (for superadmin - shows admin/pharmacy transactions)
// @access  Private (Superadmin only)
router.get('/pharmacy-transactions', protect, async (req, res) => {
  try {
    // Only allow superadmin to access this endpoint
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    const { pharmacyId, status, limit = 50, page = 1 } = req.query;

    // Build query
    const query = {};

    if (pharmacyId) {
      query.pharmacy = pharmacyId;
    }
    if (status) {
      query.status = status;
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    // Fetch pharmacy transactions with populated pharmacy/user and subscription data
    const transactions = await PharmacyTransaction.find(query)
      .populate('pharmacy', 'firstName lastName email pharmacyDetails role')
      .populate('subscription', 'planType planName status')
      .sort({ createdAt: -1 })
      .limit(parseInt(limit))
      .skip(skip);

    const total = await PharmacyTransaction.countDocuments(query);

    res.json({
      success: true,
      count: transactions.length,
      total,
      page: parseInt(page),
      pages: Math.ceil(total / parseInt(limit)),
      data: transactions,
    });
  } catch (error) {
    console.error('Error fetching pharmacy transactions:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch pharmacy transactions',
      error: error.message,
    });
  }
});

// @route   GET /api/payments/transactions/:id
// @desc    Get single transaction
// @access  Private
router.get('/transactions/:id', protect, async (req, res) => {
  try {
    const transaction = await Transaction.findOne({
      _id: req.params.id,
      user: req.user.id,
    })
      .populate('paymentMethod')
      .populate('pharmacy')
      .populate('user', 'firstName lastName email');

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: 'Transaction not found',
      });
    }

    res.json({
      success: true,
      data: transaction,
    });
  } catch (error) {
    console.error('Error fetching transaction:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch transaction',
      error: error.message,
    });
  }
});

// @route   POST /api/payments/subscriptions
// @desc    Create subscription
// @access  Private
router.post('/subscriptions', protect, async (req, res) => {
  try {
    const { pharmacyId, plan, paymentMethodId, billingCycle = 'monthly' } = req.body;

    // Validation
    if (!pharmacyId || !plan || !paymentMethodId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide pharmacy ID, plan, and payment method ID',
      });
    }

    // Plan pricing (you can move this to a config file)
    const planPricing = {
      basic: { monthly: 19.99, yearly: 199.99 },
      standard: { monthly: 49.99, yearly: 499.99 },
      premium: { monthly: 99.99, yearly: 999.99 },
    };

    if (!planPricing[plan]) {
      return res.status(400).json({
        success: false,
        message: 'Invalid plan type',
      });
    }

    const amount = planPricing[plan][billingCycle];

    // Get payment method
    const paymentMethod = await PaymentMethod.findOne({
      _id: paymentMethodId,
      user: req.user.id,
      status: 'active',
    });

    if (!paymentMethod) {
      return res.status(404).json({
        success: false,
        message: 'Payment method not found',
      });
    }

    // Check if pharmacy exists
    const pharmacy = await Pharmacy.findById(pharmacyId);
    if (!pharmacy) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy not found',
      });
    }

    // Calculate dates
    const startDate = new Date();
    const endDate = new Date();
    if (billingCycle === 'monthly') {
      endDate.setMonth(endDate.getMonth() + 1);
    } else {
      endDate.setFullYear(endDate.getFullYear() + 1);
    }

    // Create subscription record
    const subscription = await Subscription.create({
      pharmacy: pharmacyId,
      user: req.user.id,
      plan,
      amount,
      currency: 'USD',
      startDate,
      endDate,
      nextBillingDate: endDate,
      status: 'active',
      paymentMethod: paymentMethod._id,
      gateway: null,
      billingCycle,
      autoRenew: true,
    });

    // Update pharmacy subscription
    pharmacy.subscriptionPlan = plan;
    pharmacy.subscriptionStatus = 'active';
    await pharmacy.save();

    // Create transaction for initial payment
    const transaction = await Transaction.create({
      transactionId: `TRX-${uuidv4().split('-')[0].toUpperCase()}`,
      user: req.user.id,
      pharmacy: pharmacyId,
      amount,
      currency: 'USD',
      status: 'completed',
      paymentMethod: paymentMethod._id,
      gateway: null,
      description: `${plan.charAt(0).toUpperCase() + plan.slice(1)} Plan - ${billingCycle} subscription`,
      metadata: {
        subscriptionId: subscription._id.toString(),
        plan,
        billingCycle,
      },
    });

    res.status(201).json({
      success: true,
      message: 'Subscription created successfully',
      data: {
        subscription,
        transaction,
      },
    });
  } catch (error) {
    console.error('Error creating subscription:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create subscription',
      error: error.message,
    });
  }
});

// @route   GET /api/payments/subscriptions
// @desc    Get user's subscriptions (or all subscriptions for superadmin)
// @access  Private
router.get('/subscriptions', protect, async (req, res) => {
  try {
    const { pharmacyId, status } = req.query;

    // If user is superadmin, get all subscriptions; otherwise get only user's subscriptions
    const query = req.user.role === 'superadmin' ? {} : { user: req.user.id };
    
    if (pharmacyId) {
      query.pharmacy = pharmacyId;
    }
    if (status) {
      query.status = status;
    }

    const subscriptions = await Subscription.find(query)
      .populate('pharmacy', 'organizationName logo')
      .populate('user', 'firstName lastName email')
      .populate('planId', 'name displayName price billingCycle')
      .populate('paymentMethod', 'last4 brand')
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      count: subscriptions.length,
      data: subscriptions,
    });
  } catch (error) {
    console.error('Error fetching subscriptions:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch subscriptions',
      error: error.message,
    });
  }
});

// @route   GET /api/payments/pharmacy-subscriptions
// @desc    Get pharmacy subscriptions (for superadmin - shows admin/pharmacy subscriptions)
// @access  Private (Superadmin only)
router.get('/pharmacy-subscriptions', protect, async (req, res) => {
  try {
    // Only allow superadmin to access this endpoint
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    const { pharmacyId, status } = req.query;

    // Build query
    const query = {};

    if (pharmacyId) {
      query.pharmacy = pharmacyId;
    }
    if (status) {
      query.status = status;
    }

    // Fetch pharmacy subscriptions with populated pharmacy/user data
    const pharmacySubscriptions = await PharmacySubscription.find(query)
      .populate('pharmacy', 'firstName lastName email pharmacyDetails role')
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      count: pharmacySubscriptions.length,
      data: pharmacySubscriptions,
    });
  } catch (error) {
    console.error('Error fetching pharmacy subscriptions:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch pharmacy subscriptions',
      error: error.message,
    });
  }
});

// @route   DELETE /api/payments/subscriptions/:id
// @desc    Cancel subscription
// @access  Private
router.delete('/subscriptions/:id', protect, async (req, res) => {
  try {
    const subscription = await Subscription.findOne({
      _id: req.params.id,
      user: req.user.id,
    });

    if (!subscription) {
      return res.status(404).json({
        success: false,
        message: 'Subscription not found',
      });
    }

    subscription.status = 'canceled';
    subscription.autoRenew = false;
    await subscription.save();

    // Update pharmacy subscription status
    const pharmacy = await Pharmacy.findById(subscription.pharmacy);
    if (pharmacy) {
      pharmacy.subscriptionStatus = 'inactive';
      await pharmacy.save();
    }

    res.json({
      success: true,
      message: 'Subscription canceled successfully',
      data: subscription,
    });
  } catch (error) {
    console.error('Error canceling subscription:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to cancel subscription',
      error: error.message,
    });
  }
});

// @route   POST /api/payments/create-checkout-session
// @desc    Create Stripe checkout session for pharmacy subscription
// @access  Private
router.post('/create-checkout-session', protect, async (req, res) => {
  try {
    const { pharmacyId, planId } = req.body;

    // Validation
    if (!pharmacyId || !planId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide pharmacy ID and plan ID',
      });
    }

    // Get pharmacy
    const pharmacy = await Pharmacy.findById(pharmacyId);
    if (!pharmacy) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy not found',
      });
    }

    // Get plan
    const plan = await Plan.findById(planId);
    if (!plan) {
      return res.status(404).json({
        success: false,
        message: 'Plan not found',
      });
    }

    if (!plan.isActive) {
      return res.status(400).json({
        success: false,
        message: 'Plan is not active',
      });
    }

    if (!plan.stripePriceId) {
      return res.status(400).json({
        success: false,
        message: 'Plan does not have a Stripe price ID',
      });
    }

    // Get user
    const user = await User.findById(req.user.id);

    // Create Stripe checkout session
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price: plan.stripePriceId,
          quantity: 1,
        },
      ],
      mode: 'subscription',
      success_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/learner-dashboard/courses?payment_success=true&session_id={CHECKOUT_SESSION_ID}&pharmacy_id=${pharmacyId}`,
      cancel_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/learner-dashboard/courses?payment_canceled=true`,
      customer_email: user.email,
      metadata: {
        userId: req.user.id.toString(),
        pharmacyId: pharmacyId.toString(),
        planId: planId.toString(),
        planName: plan.name,
      },
      subscription_data: {
        metadata: {
          userId: req.user.id.toString(),
          pharmacyId: pharmacyId.toString(),
          planId: planId.toString(),
          planName: plan.name,
        },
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

// @route   POST /api/payments/webhook
// @desc    Stripe webhook handler (Optional - requires STRIPE_WEBHOOK_SECRET)
// @access  Public (Stripe calls this)
router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  // Check if webhook secret is configured
  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    console.log('Webhook secret not configured. Skipping webhook processing.');
    return res.status(200).json({ received: true, message: 'Webhook secret not configured' });
  }

  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // Handle the event
  switch (event.type) {
    case 'checkout.session.completed':
      const session = event.data.object;
      if (session.mode === 'subscription') {
        // Handle subscription creation
        const subscription = await stripe.subscriptions.retrieve(session.subscription);
        await handleSubscriptionCreated(session, subscription);
      }
      break;

    case 'customer.subscription.created':
    case 'customer.subscription.updated':
      const subscription = event.data.object;
      await handleSubscriptionUpdate(subscription);
      break;

    case 'customer.subscription.deleted':
      const deletedSubscription = event.data.object;
      await handleSubscriptionDeleted(deletedSubscription);
      break;

    case 'invoice.payment_succeeded':
      const invoice = event.data.object;
      await handleInvoicePaymentSucceeded(invoice);
      break;

    case 'invoice.payment_failed':
      const failedInvoice = event.data.object;
      await handleInvoicePaymentFailed(failedInvoice);
      break;

    default:
      console.log(`Unhandled event type ${event.type}`);
  }

  res.json({ received: true });
});

// @route   POST /api/payments/confirm-subscription
// @desc    Confirm subscription after Stripe checkout (used when webhooks are not configured)
// @access  Private
router.post('/confirm-subscription', protect, async (req, res) => {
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
      subscription: session.subscription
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
    
    // Verify subscription exists
    if (!session.subscription) {
      console.error('No subscription found in session');
      return res.status(400).json({
        success: false,
        message: 'No subscription found in checkout session',
      });
    }

    // Check if subscription already exists
    const existingSubscription = await Subscription.findOne({
      stripeSubscriptionId: session.subscription,
    });

    if (existingSubscription) {
      return res.json({
        success: true,
        message: 'Subscription already confirmed',
        data: existingSubscription,
      });
    }

    // Retrieve subscription from Stripe
    console.log('Retrieving subscription from Stripe:', session.subscription);
    const subscription = await stripe.subscriptions.retrieve(session.subscription, {
      expand: ['items.data.price.product']
    });
    console.log('Stripe subscription retrieved:', subscription.id, subscription.status);
    console.log('Subscription current_period_start:', subscription.current_period_start);
    console.log('Subscription current_period_end:', subscription.current_period_end);

    // Use the helper function to create subscription
    console.log('Calling handleSubscriptionCreated...');
    const subscriptionRecord = await handleSubscriptionCreated(session, subscription);
    
    if (!subscriptionRecord) {
      console.error('Subscription record was not created');
      return res.status(500).json({
        success: false,
        message: 'Failed to create subscription record',
      });
    }

    // Fetch the created subscription to ensure it's in DB
    const savedSubscription = await Subscription.findById(subscriptionRecord._id)
      .populate('planId', 'name displayName price')
      .populate('user', 'firstName lastName email')
      .populate('pharmacy', 'organizationName');

    console.log('Subscription saved to database:', savedSubscription?._id);

    res.json({
      success: true,
      message: 'Subscription confirmed successfully',
      data: savedSubscription || subscriptionRecord,
    });
  } catch (error) {
    console.error('Error confirming subscription:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to confirm subscription',
      error: error.message,
    });
  }
});

// Helper function to handle subscription creation
async function handleSubscriptionCreated(session, subscription) {
  try {
    console.log('=== Starting subscription creation ===');
    console.log('Session metadata:', session.metadata);
    console.log('Stripe subscription ID:', subscription.id);
    
    const { userId, pharmacyId, planId } = session.metadata;

    if (!userId || !pharmacyId || !planId) {
      console.error('Missing required metadata:', { userId, pharmacyId, planId });
      throw new Error('Missing required metadata in session');
    }

    const plan = await Plan.findById(planId);
    if (!plan) {
      console.error('Plan not found:', planId);
      throw new Error(`Plan not found: ${planId}`);
    }
    console.log('Plan found:', plan.name, plan.price);

    const pharmacy = await Pharmacy.findById(pharmacyId);
    if (!pharmacy) {
      console.error('Pharmacy not found:', pharmacyId);
      throw new Error(`Pharmacy not found: ${pharmacyId}`);
    }
    console.log('Pharmacy found:', pharmacy.organizationName);

    // Calculate dates from Stripe subscription
    console.log('Subscription keys:', Object.keys(subscription));
    console.log('Subscription current_period_start:', subscription.current_period_start, typeof subscription.current_period_start);
    console.log('Subscription current_period_end:', subscription.current_period_end, typeof subscription.current_period_end);
    
    // Stripe timestamps are in seconds (Unix timestamp), convert to milliseconds
    let startDate, endDate;
    
    // Check if current_period_start exists and is a valid number
    if (subscription.current_period_start !== undefined && subscription.current_period_start !== null) {
      const startTimestamp = Number(subscription.current_period_start);
      if (!isNaN(startTimestamp) && startTimestamp > 0) {
        startDate = new Date(startTimestamp * 1000);
        console.log('StartDate from subscription:', startDate.toISOString());
      } else {
        console.log('Invalid startTimestamp, using current date');
        startDate = new Date();
      }
    } else {
      console.log('current_period_start not found, using current date');
      startDate = new Date();
    }
    
    // Check if current_period_end exists and is a valid number
    if (subscription.current_period_end !== undefined && subscription.current_period_end !== null) {
      const endTimestamp = Number(subscription.current_period_end);
      if (!isNaN(endTimestamp) && endTimestamp > 0) {
        endDate = new Date(endTimestamp * 1000);
        console.log('EndDate from subscription:', endDate.toISOString());
      } else {
        console.log('Invalid endTimestamp, using 30 days from now');
        endDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      }
    } else {
      console.log('current_period_end not found, using 30 days from now');
      endDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    }
    
    // Final validation - ensure dates are valid
    if (isNaN(startDate.getTime())) {
      console.error('StartDate is still invalid, forcing to current date');
      startDate = new Date();
    }
    if (isNaN(endDate.getTime())) {
      console.error('EndDate is still invalid, forcing to 30 days from now');
      endDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    }
    
    // Ensure endDate is after startDate
    if (endDate <= startDate) {
      console.log('EndDate is before or equal to startDate, adjusting to 30 days from startDate');
      endDate = new Date(startDate.getTime() + 30 * 24 * 60 * 60 * 1000);
    }
    
    console.log('Final validated startDate:', startDate.toISOString());
    console.log('Final validated endDate:', endDate.toISOString());

    // Create or update subscription record
    let subscriptionRecord = await Subscription.findOne({
      pharmacy: pharmacyId,
      user: userId,
      status: { $in: ['active', 'pending'] },
    });

    if (subscriptionRecord) {
      console.log('Updating existing subscription record:', subscriptionRecord._id);
      subscriptionRecord.stripeSubscriptionId = subscription.id;
      subscriptionRecord.plan = plan.name;
      subscriptionRecord.planId = plan._id;
      subscriptionRecord.amount = plan.price;
      subscriptionRecord.startDate = startDate;
      subscriptionRecord.endDate = endDate;
      subscriptionRecord.nextBillingDate = endDate;
      subscriptionRecord.status = subscription.status === 'active' ? 'active' : 'pending';
      subscriptionRecord.gateway = 'stripe';
      subscriptionRecord.billingCycle = plan.billingCycle;
      await subscriptionRecord.save();
      console.log('Subscription updated successfully:', subscriptionRecord._id);
    } else {
      // Create a default payment method (or find existing)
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
          stripeCustomerId: subscription.customer,
          status: 'active',
          isDefault: true,
        });
        console.log('Payment method created:', paymentMethod._id);
      } else {
        console.log('Using existing payment method:', paymentMethod._id);
        paymentMethod.stripeCustomerId = subscription.customer;
        await paymentMethod.save();
      }

      console.log('Creating new subscription record...');
      subscriptionRecord = await Subscription.create({
        pharmacy: pharmacyId,
        user: userId,
        plan: plan.name,
        planId: plan._id,
        amount: plan.price,
        currency: plan.currency,
        startDate,
        endDate,
        nextBillingDate: endDate,
        status: subscription.status === 'active' ? 'active' : 'pending',
        paymentMethod: paymentMethod._id,
        gateway: 'stripe',
        stripeSubscriptionId: subscription.id,
        billingCycle: plan.billingCycle,
        autoRenew: true,
      });
      console.log('Subscription created successfully:', subscriptionRecord._id);
    }

    // Update pharmacy subscription
    pharmacy.subscriptionPlan = plan.name;
    pharmacy.subscriptionStatus = 'active';
    await pharmacy.save();

    // Fetch payment intent from Stripe to get transaction details
    let stripePaymentIntentId = null;
    let stripeChargeId = null;
    let stripeInvoiceId = null;
    
    try {
      // Get the latest invoice for the subscription
      const invoices = await stripe.invoices.list({
        subscription: subscription.id,
        limit: 1,
      });
      
      if (invoices.data.length > 0) {
        const invoice = invoices.data[0];
        stripeInvoiceId = invoice.id;
        
        // Get payment intent from invoice
        if (invoice.payment_intent) {
          const paymentIntent = await stripe.paymentIntents.retrieve(invoice.payment_intent);
          stripePaymentIntentId = paymentIntent.id;
          
          // Get charge from payment intent
          if (paymentIntent.latest_charge) {
            const charge = await stripe.charges.retrieve(paymentIntent.latest_charge);
            stripeChargeId = charge.id;
          }
        }
      }
    } catch (stripeError) {
      console.error('Error fetching Stripe payment details:', stripeError);
      // Continue without Stripe IDs if fetch fails
    }
    
    // Create transaction record
    console.log('Creating transaction record...');
    await Transaction.create({
      transactionId: stripeChargeId || stripePaymentIntentId || `TRX-${uuidv4().split('-')[0].toUpperCase()}`,
      user: userId,
      pharmacy: pharmacyId,
      amount: plan.price,
      currency: plan.currency,
      status: 'completed',
      paymentMethod: subscriptionRecord.paymentMethod,
      gateway: 'stripe',
      stripePaymentIntentId: stripePaymentIntentId,
      description: `${plan.displayName} - ${plan.billingCycle} subscription`,
      metadata: {
        subscriptionId: subscriptionRecord._id.toString(),
        plan: plan.name,
        planId: plan._id.toString(),
        billingCycle: plan.billingCycle,
        stripeSubscriptionId: subscription.id,
        stripeSessionId: session.id,
        stripeInvoiceId: stripeInvoiceId,
        stripeChargeId: stripeChargeId,
      },
    });
    console.log('Transaction created successfully');

    console.log('=== Subscription creation completed successfully ===');
    console.log('Subscription ID:', subscriptionRecord._id);
    console.log('User ID:', userId);
    console.log('Pharmacy ID:', pharmacyId);
    console.log('Plan ID:', planId);
    console.log('Amount:', plan.price);
    return subscriptionRecord;
  } catch (error) {
    console.error('=== Error handling subscription creation ===');
    console.error('Error details:', error);
    console.error('Error message:', error.message);
    console.error('Error stack:', error.stack);
    throw error; // Re-throw to be caught by caller
  }
}

// Helper function to handle subscription update
async function handleSubscriptionUpdate(subscription) {
  try {
    const subscriptionRecord = await Subscription.findOne({
      stripeSubscriptionId: subscription.id,
    });

    if (subscriptionRecord) {
      const startDate = new Date(subscription.current_period_start * 1000);
      const endDate = new Date(subscription.current_period_end * 1000);

      subscriptionRecord.startDate = startDate;
      subscriptionRecord.endDate = endDate;
      subscriptionRecord.nextBillingDate = endDate;
      subscriptionRecord.status = subscription.status === 'active' ? 'active' : 'canceled';
      await subscriptionRecord.save();

      // Update pharmacy if needed
      const pharmacy = await Pharmacy.findById(subscriptionRecord.pharmacy);
      if (pharmacy) {
        pharmacy.subscriptionStatus = subscription.status === 'active' ? 'active' : 'inactive';
        await pharmacy.save();
      }
    }
  } catch (error) {
    console.error('Error handling subscription update:', error);
  }
}

// Helper function to handle subscription deletion
async function handleSubscriptionDeleted(subscription) {
  try {
    const subscriptionRecord = await Subscription.findOne({
      stripeSubscriptionId: subscription.id,
    });

    if (subscriptionRecord) {
      subscriptionRecord.status = 'canceled';
      subscriptionRecord.autoRenew = false;
      await subscriptionRecord.save();

      // Update pharmacy
      const pharmacy = await Pharmacy.findById(subscriptionRecord.pharmacy);
      if (pharmacy) {
        pharmacy.subscriptionStatus = 'inactive';
        await pharmacy.save();
      }
    }
  } catch (error) {
    console.error('Error handling subscription deletion:', error);
  }
}

// Helper function to handle successful invoice payment
async function handleInvoicePaymentSucceeded(invoice) {
  try {
    const subscriptionId = invoice.subscription;
    const subscriptionRecord = await Subscription.findOne({
      stripeSubscriptionId: subscriptionId,
    });

    if (subscriptionRecord) {
      // Fetch payment intent from invoice to get transaction details
      let stripePaymentIntentId = null;
      let stripeChargeId = null;
      
      try {
        if (invoice.payment_intent) {
          const paymentIntent = await stripe.paymentIntents.retrieve(invoice.payment_intent);
          stripePaymentIntentId = paymentIntent.id;
          
          // Get charge from payment intent
          if (paymentIntent.latest_charge) {
            const charge = await stripe.charges.retrieve(paymentIntent.latest_charge);
            stripeChargeId = charge.id;
          }
        }
      } catch (stripeError) {
        console.error('Error fetching Stripe payment details for invoice:', stripeError);
        // Continue without Stripe IDs if fetch fails
      }
      
      // Check if transaction already exists for this invoice
      const existingTransaction = await Transaction.findOne({
        'metadata.stripeInvoiceId': invoice.id,
      });
      
      if (!existingTransaction) {
        // Create transaction record for recurring payment
        await Transaction.create({
          transactionId: stripeChargeId || stripePaymentIntentId || `TRX-${uuidv4().split('-')[0].toUpperCase()}`,
          user: subscriptionRecord.user,
          pharmacy: subscriptionRecord.pharmacy,
          amount: invoice.amount_paid / 100, // Convert from cents
          currency: invoice.currency.toUpperCase(),
          status: 'completed',
          paymentMethod: subscriptionRecord.paymentMethod,
          gateway: 'stripe',
          stripePaymentIntentId: stripePaymentIntentId,
          description: `Recurring payment - ${subscriptionRecord.plan} plan`,
          metadata: {
            subscriptionId: subscriptionRecord._id.toString(),
            plan: subscriptionRecord.plan,
            planId: subscriptionRecord.planId?.toString(),
            billingCycle: subscriptionRecord.billingCycle,
            stripeInvoiceId: invoice.id,
            stripeSubscriptionId: subscriptionId,
            stripeChargeId: stripeChargeId,
          },
        });
      }

      // Update next billing date
      subscriptionRecord.nextBillingDate = new Date(invoice.period_end * 1000);
      await subscriptionRecord.save();
    }
  } catch (error) {
    console.error('Error handling invoice payment succeeded:', error);
  }
}

// Helper function to handle failed invoice payment
async function handleInvoicePaymentFailed(invoice) {
  try {
    const subscriptionId = invoice.subscription;
    const subscriptionRecord = await Subscription.findOne({
      stripeSubscriptionId: subscriptionId,
    });

    if (subscriptionRecord) {
      // Update subscription status or handle failed payment
      subscriptionRecord.status = 'pending';
      await subscriptionRecord.save();

      // Update pharmacy
      const pharmacy = await Pharmacy.findById(subscriptionRecord.pharmacy);
      if (pharmacy) {
        pharmacy.subscriptionStatus = 'expired';
        await pharmacy.save();
      }
    }
  } catch (error) {
    console.error('Error handling invoice payment failed:', error);
  }
}

// @route   GET /api/payments/plans-statistics
// @desc    Get subscription plans with statistics (active clients, revenue, renewal rate)
// @access  Private (Superadmin only)
router.get('/plans-statistics', protect, async (req, res) => {
  try {
    // Only allow superadmin to access this endpoint
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    // Fetch all active plans from plans collection
    const plans = await Plan.find({ isActive: true }).sort({ sortOrder: 1, createdAt: 1 });

    // Calculate statistics for each plan
    const plansWithStats = await Promise.all(
      plans.map(async (plan) => {
        const planType = plan.name; // 'basic', 'standard', 'premium'

        // Count distinct active clients (pharmacies) for this plan
        const activeClientsResult = await PharmacySubscription.aggregate([
          {
            $match: {
              planType: planType,
              status: 'active',
            },
          },
          {
            $group: {
              _id: '$pharmacy',
            },
          },
          {
            $count: 'activeClients',
          },
        ]);
        const activeClients = activeClientsResult[0]?.activeClients || 0;

        // Calculate total revenue from successful transactions for this plan
        const revenueResult = await PharmacyTransaction.aggregate([
          {
            $match: {
              planType: planType,
              status: 'succeeded',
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

        // Calculate renewal rate
        // Find expired subscriptions for this plan
        const expiredSubscriptions = await PharmacySubscription.find({
          planType: planType,
          status: 'expired',
        }).select('pharmacy currentPeriodEnd');

        let renewedCount = 0;
        const now = new Date();

        for (const expiredSub of expiredSubscriptions) {
          // Check if there's a new active subscription for the same pharmacy and plan after expiration
          const renewedSubscription = await PharmacySubscription.findOne({
            pharmacy: expiredSub.pharmacy,
            planType: planType,
            status: 'active',
            currentPeriodStart: { $gt: expiredSub.currentPeriodEnd },
          });

          if (renewedSubscription) {
            renewedCount++;
          }
        }

        const renewalRate = expiredSubscriptions.length > 0
          ? Math.round((renewedCount / expiredSubscriptions.length) * 100)
          : 0;

        return {
          id: plan._id.toString(),
          name: plan.displayName || plan.name,
          price: plan.price,
          period: plan.billingCycle || 'monthly',
          students: activeClients,
          revenue: totalRevenue,
          renewalRate: renewalRate,
        };
      })
    );

    res.json({
      success: true,
      data: plansWithStats,
    });
  } catch (error) {
    console.error('Error fetching plans statistics:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch plans statistics',
      error: error.message,
    });
  }
});

// @route   GET /api/payments/subscription-analytics
// @desc    Get subscription analytics (MRR, ARPU, Churn Rate, Revenue Growth)
// @access  Private (Superadmin only)
router.get('/subscription-analytics', protect, async (req, res) => {
  try {
    // Only allow superadmin to access this endpoint
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    // Get date range from query parameter (weekly, monthly, quarterly, yearly)
    const { dateRange = 'monthly' } = req.query;
    
    // Calculate dates based on date range
    const now = new Date();
    let periodStart, previousPeriodStart, previousPeriodEnd;
    
    switch (dateRange) {
      case 'weekly':
        periodStart = new Date();
        periodStart.setDate(periodStart.getDate() - 7);
        previousPeriodStart = new Date(periodStart);
        previousPeriodStart.setDate(previousPeriodStart.getDate() - 7);
        previousPeriodEnd = new Date(periodStart);
        break;
      case 'monthly':
        periodStart = new Date();
        periodStart.setDate(periodStart.getDate() - 30);
        previousPeriodStart = new Date(periodStart);
        previousPeriodStart.setDate(previousPeriodStart.getDate() - 30);
        previousPeriodEnd = new Date(periodStart);
        break;
      case 'quarterly':
        periodStart = new Date();
        periodStart.setDate(periodStart.getDate() - 90);
        previousPeriodStart = new Date(periodStart);
        previousPeriodStart.setDate(previousPeriodStart.getDate() - 90);
        previousPeriodEnd = new Date(periodStart);
        break;
      case 'yearly':
        periodStart = new Date();
        periodStart.setFullYear(periodStart.getFullYear() - 1);
        previousPeriodStart = new Date(periodStart);
        previousPeriodStart.setFullYear(previousPeriodStart.getFullYear() - 1);
        previousPeriodEnd = new Date(periodStart);
        break;
      default:
        periodStart = new Date();
        periodStart.setDate(periodStart.getDate() - 30);
        previousPeriodStart = new Date(periodStart);
        previousPeriodStart.setDate(previousPeriodStart.getDate() - 30);
        previousPeriodEnd = new Date(periodStart);
    }

    // Calculate Monthly Recurring Revenue (MRR) - Current period
    const mrrResult = await PharmacySubscription.aggregate([
      {
        $match: {
          status: 'active',
          $or: [
            { currentPeriodStart: { $gte: periodStart } },
            { createdAt: { $gte: periodStart } },
          ],
        },
      },
      {
        $group: {
          _id: null,
          mrr: { $sum: '$amount' },
        },
      },
    ]);
    const monthlyRecurringRevenue = mrrResult[0]?.mrr || 0;

    // Calculate Monthly Recurring Revenue (MRR) - Previous period
    const previousMrrResult = await PharmacySubscription.aggregate([
      {
        $match: {
          status: 'active',
          $or: [
            { currentPeriodStart: { $gte: previousPeriodStart, $lt: previousPeriodEnd } },
            { createdAt: { $gte: previousPeriodStart, $lt: previousPeriodEnd } },
          ],
        },
      },
      {
        $group: {
          _id: null,
          mrr: { $sum: '$amount' },
        },
      },
    ]);
    const previousMonthlyRecurringRevenue = previousMrrResult[0]?.mrr || 0;

    // Calculate MRR percentage change
    const mrrPercentageChange = previousMonthlyRecurringRevenue > 0
      ? Math.round(((monthlyRecurringRevenue - previousMonthlyRecurringRevenue) / previousMonthlyRecurringRevenue) * 100 * 10) / 10
      : 0;

    // Count distinct active clients (pharmacies) - Current period
    const activeClientsResult = await PharmacySubscription.aggregate([
      {
        $match: {
          status: 'active',
          $or: [
            { currentPeriodStart: { $gte: periodStart } },
            { createdAt: { $gte: periodStart } },
          ],
        },
      },
      {
        $group: {
          _id: '$pharmacy',
        },
      },
      {
        $count: 'activeClients',
      },
    ]);
    const activeClientsCount = activeClientsResult[0]?.activeClients || 0;

    // Count distinct active clients (pharmacies) - Previous period
    const previousActiveClientsResult = await PharmacySubscription.aggregate([
      {
        $match: {
          status: 'active',
          $or: [
            { currentPeriodStart: { $gte: previousPeriodStart, $lt: previousPeriodEnd } },
            { createdAt: { $gte: previousPeriodStart, $lt: previousPeriodEnd } },
          ],
        },
      },
      {
        $group: {
          _id: '$pharmacy',
        },
      },
      {
        $count: 'activeClients',
      },
    ]);
    const previousActiveClientsCount = previousActiveClientsResult[0]?.activeClients || 0;

    // Calculate Average Revenue Per User (ARPU) - Current
    const arpu = activeClientsCount > 0 ? monthlyRecurringRevenue / activeClientsCount : 0;

    // Calculate Average Revenue Per User (ARPU) - Previous period
    const previousArpu = previousActiveClientsCount > 0
      ? previousMonthlyRecurringRevenue / previousActiveClientsCount
      : 0;

    // Calculate ARPU percentage change
    const arpuPercentageChange = previousArpu > 0
      ? Math.round(((arpu - previousArpu) / previousArpu) * 100 * 10) / 10
      : 0;

    // Calculate Churn Rate (Option B) - Current period
    const expiredSubscriptions = await PharmacySubscription.find({
      status: 'expired',
      currentPeriodEnd: { $gte: periodStart },
    }).select('pharmacy planType currentPeriodEnd');

    const activeSubscriptionsAtStart = await PharmacySubscription.countDocuments({
      status: 'active',
      $or: [
        { currentPeriodStart: { $lte: periodStart } },
        { createdAt: { $lte: periodStart } },
      ],
    });

    let churnedCount = 0;

    for (const expiredSub of expiredSubscriptions) {
      const renewedSubscription = await PharmacySubscription.findOne({
        pharmacy: expiredSub.pharmacy,
        planType: expiredSub.planType,
        status: 'active',
        currentPeriodStart: { $gt: expiredSub.currentPeriodEnd },
      });

      if (!renewedSubscription) {
        churnedCount++;
      }
    }

    const churnRate = activeSubscriptionsAtStart > 0
      ? Math.round((churnedCount / activeSubscriptionsAtStart) * 100 * 10) / 10
      : 0;

    // Calculate Churn Rate - Previous period
    const previousExpiredSubscriptions = await PharmacySubscription.find({
      status: 'expired',
      currentPeriodEnd: { $gte: previousPeriodStart, $lt: previousPeriodEnd },
    }).select('pharmacy planType currentPeriodEnd');

    const previousActiveSubscriptionsAtStart = await PharmacySubscription.countDocuments({
      status: 'active',
      $or: [
        { currentPeriodStart: { $lte: previousPeriodStart } },
        { createdAt: { $lte: previousPeriodStart } },
      ],
    });

    let previousChurnedCount = 0;

    for (const expiredSub of previousExpiredSubscriptions) {
      const renewedSubscription = await PharmacySubscription.findOne({
        pharmacy: expiredSub.pharmacy,
        planType: expiredSub.planType,
        status: 'active',
        currentPeriodStart: { $gt: expiredSub.currentPeriodEnd },
      });

      if (!renewedSubscription) {
        previousChurnedCount++;
      }
    }

    const previousChurnRate = previousActiveSubscriptionsAtStart > 0
      ? Math.round((previousChurnedCount / previousActiveSubscriptionsAtStart) * 100 * 10) / 10
      : 0;

    // Calculate Churn Rate percentage change
    const churnRatePercentageChange = previousChurnRate > 0
      ? Math.round(((churnRate - previousChurnRate) / previousChurnRate) * 100 * 10) / 10
      : churnRate > 0 ? 100 : 0;

    // Calculate Revenue Growth
    // Current period revenue from successful transactions
    const currentRevenueResult = await PharmacyTransaction.aggregate([
      {
        $match: {
          status: 'succeeded',
          createdAt: { $gte: periodStart },
        },
      },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: '$amount' },
        },
      },
    ]);
    const currentRevenue = currentRevenueResult[0]?.totalRevenue || 0;

    // Previous period revenue from successful transactions
    const previousRevenueResult = await PharmacyTransaction.aggregate([
      {
        $match: {
          status: 'succeeded',
          createdAt: { $gte: previousPeriodStart, $lt: previousPeriodEnd },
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

    // Calculate revenue growth percentage
    const revenueGrowth = previousRevenue > 0
      ? Math.round(((currentRevenue - previousRevenue) / previousRevenue) * 100 * 10) / 10
      : currentRevenue > 0 ? 100 : 0;

    // Calculate Payment Success Rate for the period
    const totalTransactionsResult = await PharmacyTransaction.aggregate([
      {
        $match: {
          createdAt: { $gte: periodStart },
        },
      },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
        },
      },
    ]);
    const totalTransactions = totalTransactionsResult[0]?.total || 0;

    const completedTransactionsResult = await PharmacyTransaction.aggregate([
      {
        $match: {
          status: 'succeeded',
          createdAt: { $gte: periodStart },
        },
      },
      {
        $group: {
          _id: null,
          completed: { $sum: 1 },
        },
      },
    ]);
    const completedTransactions = completedTransactionsResult[0]?.completed || 0;

    const paymentSuccessRate = totalTransactions > 0
      ? Math.round((completedTransactions / totalTransactions) * 100 * 10) / 10
      : 0;

    res.json({
      success: true,
      data: {
        monthlyRecurringRevenue: Math.round(monthlyRecurringRevenue * 100) / 100,
        arpu: Math.round(arpu * 100) / 100,
        churnRate: churnRate,
        revenueGrowth: revenueGrowth,
        paymentSuccessRate: paymentSuccessRate,
        mrrPercentageChange: mrrPercentageChange,
        arpuPercentageChange: arpuPercentageChange,
        churnRatePercentageChange: churnRatePercentageChange,
      },
    });
  } catch (error) {
    console.error('Error fetching subscription analytics:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch subscription analytics',
      error: error.message,
    });
  }
});

// @route   POST /api/payments/track-invoice-generation
// @desc    Track invoice generation for a transaction
// @access  Private (Superadmin only)
router.post('/track-invoice-generation', protect, async (req, res) => {
  try {
    // Only allow superadmin to access this endpoint
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    const { transactionId } = req.body;

    if (!transactionId) {
      return res.status(400).json({
        success: false,
        message: 'Transaction ID is required',
      });
    }

    // Find the transaction to get its ObjectId
    let transaction = await PharmacyTransaction.findOne({ transactionId });

    if (!transaction) {
      console.log(`Transaction not found with transactionId: ${transactionId}`)
      // Try to find by _id if transactionId might be an ObjectId
      try {
        if (mongoose.Types.ObjectId.isValid(transactionId)) {
          transaction = await PharmacyTransaction.findById(transactionId);
        }
      } catch (idError) {
        console.error('Error finding transaction by _id:', idError);
      }
    }

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: `Transaction not found with ID: ${transactionId}`,
      });
    }

    // Create invoice generation record
    const invoiceGeneration = await InvoiceGeneration.create({
      transactionId,
      transaction: transaction._id,
      generatedAt: new Date(),
    });

    res.json({
      success: true,
      message: 'Invoice generation tracked successfully',
      data: invoiceGeneration,
    });
  } catch (error) {
    console.error('Error tracking invoice generation:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to track invoice generation',
      error: error.message,
    });
  }
});

// @route   GET /api/payments/invoice-statistics
// @desc    Get invoice generation statistics
// @access  Private (Superadmin only)
router.get('/invoice-statistics', protect, async (req, res) => {
  try {
    // Only allow superadmin to access this endpoint
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Superadmin only.',
      });
    }

    // Count total invoices generated (all-time)
    const totalInvoices = await InvoiceGeneration.countDocuments();

    // Get the most recent invoice generation
    const lastInvoice = await InvoiceGeneration.findOne()
      .sort({ generatedAt: -1 })
      .select('generatedAt');

    // Format time difference
    let lastGeneratedText = 'Never';
    if (lastInvoice && lastInvoice.generatedAt) {
      const now = new Date();
      const diffMs = now - new Date(lastInvoice.generatedAt);
      const diffMinutes = Math.floor(diffMs / (1000 * 60));
      const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      const diffMonths = Math.floor(diffDays / 30);
      const diffYears = Math.floor(diffDays / 365);

      if (diffMinutes < 1) {
        lastGeneratedText = 'Just now';
      } else if (diffMinutes < 60) {
        lastGeneratedText = `${diffMinutes} ${diffMinutes === 1 ? 'minute' : 'minutes'} ago`;
      } else if (diffHours < 24) {
        lastGeneratedText = `${diffHours} ${diffHours === 1 ? 'hour' : 'hours'} ago`;
      } else if (diffDays < 30) {
        lastGeneratedText = `${diffDays} ${diffDays === 1 ? 'day' : 'days'} ago`;
      } else if (diffMonths < 12) {
        lastGeneratedText = `${diffMonths} ${diffMonths === 1 ? 'month' : 'months'} ago`;
      } else {
        lastGeneratedText = `${diffYears} ${diffYears === 1 ? 'year' : 'years'} ago`;
      }
    }

    res.json({
      success: true,
      data: {
        totalInvoices,
        lastGeneratedAt: lastInvoice?.generatedAt || null,
        lastGeneratedText,
      },
    });
  } catch (error) {
    console.error('Error fetching invoice statistics:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch invoice statistics',
      error: error.message,
    });
  }
});

module.exports = router;

