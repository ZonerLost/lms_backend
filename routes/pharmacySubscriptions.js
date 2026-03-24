const express = require('express');
const router = express.Router();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { protect, authorize } = require('../middleware/auth');
const PharmacySubscription = require('../models/PharmacySubscription');
const PharmacyTransaction = require('../models/PharmacyTransaction');
const BillingAuditLog = require('../models/BillingAuditLog');
const User = require('../models/User');
const Card = require('../models/Card');

// Subscription plans configuration
const SUBSCRIPTION_PLANS = {
  basic: {
    name: 'Basic Plan',
    price: 19.99,
    priceInCents: 1999,
    features: ['Access to basic courses', 'Up to 10 users', 'Email support']
  },
  standard: {
    name: 'Standard Plan',
    price: 49.99,
    priceInCents: 4999,
    features: ['Access to all courses', 'Up to 50 users', 'Priority support', 'Analytics dashboard']
  },
  premium: {
    name: 'Premium Plan',
    price: 99.99,
    priceInCents: 9999,
    features: ['Access to all courses', 'Unlimited users', '24/7 Priority support', 'Advanced analytics', 'Custom branding']
  }
};

const getOrCreateStripePlanPrice = async (planType) => {
  const plan = SUBSCRIPTION_PLANS[planType];
  if (!plan) {
    throw new Error('Invalid plan type');
  }

  const products = await stripe.products.list({ limit: 100 });
  let product = products.data.find((p) => p.metadata.planType === planType);

  if (!product) {
    product = await stripe.products.create({
      name: plan.name,
      description: `${plan.name} - Monthly Subscription`,
      metadata: { planType },
    });
  }

  const prices = await stripe.prices.list({
    product: product.id,
    active: true,
  });

  let price = prices.data.find(
    (p) => p.unit_amount === plan.priceInCents && p.recurring?.interval === 'month'
  );

  if (!price) {
    price = await stripe.prices.create({
      product: product.id,
      unit_amount: plan.priceInCents,
      currency: 'usd',
      recurring: { interval: 'month' },
      metadata: { planType },
    });
  }

  return { plan, product, price };
};

const isScheduleManagedCancellationError = (error) => {
  const message = error?.message || '';
  return message.includes('managed by the subscription schedule');
};

const updateScheduleEndBehaviorForSubscription = async (stripeSubscriptionId, endBehavior) => {
  const stripeSubscription = await stripe.subscriptions.retrieve(stripeSubscriptionId, {
    expand: ['schedule'],
  });

  const scheduleRef = stripeSubscription?.schedule;
  const scheduleId =
    typeof scheduleRef === 'string' ? scheduleRef : scheduleRef?.id;

  if (!scheduleId) {
    return false;
  }

  const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId);
  const terminalStates = ['released', 'canceled', 'completed'];
  if (terminalStates.includes(schedule.status)) {
    return false;
  }

  await stripe.subscriptionSchedules.update(scheduleId, {
    end_behavior: endBehavior,
  });

  return true;
};

const mapStripeSubscriptionStatus = (stripeStatus) => {
  if (stripeStatus === 'past_due') return 'past_due';
  if (stripeStatus === 'canceled') return 'canceled';
  if (stripeStatus === 'unpaid' || stripeStatus === 'incomplete' || stripeStatus === 'incomplete_expired') {
    return 'inactive';
  }
  if (stripeStatus === 'active' || stripeStatus === 'trialing') return 'active';
  return 'inactive';
};

const mapStatusForFrontend = (status) => {
  if (status === 'past_due' || status === 'canceled' || status === 'inactive') return 'inactive';
  return status;
};

const syncUserSubscriptionStatus = async (userId, status) => {
  const user = await User.findById(userId);
  if (!user || !user.pharmacyDetails) return;
  user.pharmacyDetails.subscriptionStatus = status;
  await user.save();
};

const syncSubscriptionFromStripeIfStale = async (subscription) => {
  if (!subscription?.stripeSubscriptionId) {
    return subscription;
  }

  const now = new Date();
  const shouldSyncFromStripe =
    ['active', 'past_due', 'expired'].includes(subscription.status) &&
    subscription.currentPeriodEnd &&
    subscription.currentPeriodEnd < now;

  if (!shouldSyncFromStripe) {
    return subscription;
  }

  try {
    const stripeSubscription = await stripe.subscriptions.retrieve(subscription.stripeSubscriptionId);
    const mappedStatus = mapStripeSubscriptionStatus(stripeSubscription.status);

    subscription.status = mappedStatus;
    if (stripeSubscription.current_period_start) {
      subscription.currentPeriodStart = new Date(stripeSubscription.current_period_start * 1000);
    }
    if (stripeSubscription.current_period_end) {
      subscription.currentPeriodEnd = new Date(stripeSubscription.current_period_end * 1000);
    }
    subscription.cancelAtPeriodEnd = !!stripeSubscription.cancel_at_period_end;
    subscription.autoRenew = !stripeSubscription.cancel_at_period_end && ['active', 'past_due'].includes(mappedStatus);
    if (mappedStatus === 'canceled' && !subscription.canceledAt) {
      subscription.canceledAt = now;
    }

    await subscription.save();
    await syncUserSubscriptionStatus(subscription.pharmacy, mappedStatus);
  } catch (syncError) {
    console.error('Unable to sync subscription from Stripe:', syncError.message);
  }

  return subscription;
};

// @route   POST /api/pharmacy-subscriptions/subscribe-with-saved-card
// @desc    Create subscription using saved payment method
// @access  Private (Admin only)
router.post('/subscribe-with-saved-card', protect, authorize('admin'), async (req, res) => {
  try {
    console.log('=== RENEWING WITH SAVED PAYMENT METHOD ===');
    const { planType, paymentMethodId } = req.body;
    console.log('Request body:', { planType, paymentMethodId });
    console.log('User ID:', req.user._id);

    // Validate plan type
    if (!SUBSCRIPTION_PLANS[planType]) {
      console.error('Invalid plan type:', planType);
      return res.status(400).json({ message: 'Invalid plan type' });
    }

    if (!paymentMethodId) {
      console.error('Payment method ID missing');
      return res.status(400).json({ message: 'Payment method is required' });
    }

    const plan = SUBSCRIPTION_PLANS[planType];
    console.log('Plan details:', plan);

    const pharmacy = await User.findById(req.user._id);
    console.log('Pharmacy/User found:', {
      id: pharmacy._id,
      email: pharmacy.email,
      stripeCustomerId: pharmacy.stripeCustomerId
    });

    if (!pharmacy) {
      console.error('Pharmacy not found');
      return res.status(404).json({ message: 'Pharmacy not found' });
    }

    // Check if pharmacy already has an active subscription
    const existingSubscription = await PharmacySubscription.findOne({
      pharmacy: pharmacy._id,
      status: 'active'
    });
    console.log('Existing subscription:', existingSubscription ? existingSubscription._id : 'None');

    // If user has an active subscription, we'll cancel it in Stripe and create a new one
    if (existingSubscription && existingSubscription.isActive()) {
      console.log('User has active subscription, will cancel and create new one');
      console.log('Current plan:', existingSubscription.planType);
      console.log('New plan:', planType);

      // Cancel the existing subscription in Stripe
      if (existingSubscription.stripeSubscriptionId) {
        try {
          console.log('Canceling existing Stripe subscription:', existingSubscription.stripeSubscriptionId);
          await stripe.subscriptions.cancel(existingSubscription.stripeSubscriptionId);
          console.log('Existing Stripe subscription canceled');
        } catch (cancelError) {
          console.error('Error canceling existing subscription:', cancelError);
          // Continue anyway - the subscription might already be canceled
        }
      }

      // Update the existing subscription status to canceled
      existingSubscription.status = 'canceled';
      existingSubscription.cancelAtPeriodEnd = false;
      existingSubscription.autoRenew = false;
      await existingSubscription.save();
      console.log('Existing subscription marked as canceled in database');
    }

    if (!pharmacy.stripeCustomerId) {
      console.error('No Stripe customer ID found for user');
      return res.status(400).json({ message: 'No Stripe customer found' });
    }

    console.log('Stripe customer ID:', pharmacy.stripeCustomerId);

    // Get or create product and price
    const products = await stripe.products.list({ limit: 100 });
    let product = products.data.find(p => p.metadata.planType === planType);

    if (!product) {
      product = await stripe.products.create({
        name: plan.name,
        description: `${plan.name} - Monthly Subscription`,
        metadata: { planType: planType }
      });
    }

    const prices = await stripe.prices.list({
      product: product.id,
      active: true
    });
    let price = prices.data.find(p => p.unit_amount === plan.priceInCents && p.recurring?.interval === 'month');

    if (!price) {
      price = await stripe.prices.create({
        product: product.id,
        unit_amount: plan.priceInCents,
        currency: 'usd',
        recurring: { interval: 'month' },
        metadata: { planType: planType }
      });
    }

    // Create subscription with saved payment method
    console.log('Creating Stripe subscription...');
    const subscription = await stripe.subscriptions.create({
      customer: pharmacy.stripeCustomerId,
      items: [{ price: price.id }],
      default_payment_method: paymentMethodId,
      metadata: {
        userId: pharmacy._id.toString(),
        planType: planType
      }
    });
    console.log('Stripe subscription created:', subscription.id);
    console.log('Subscription period data:', {
      current_period_start: subscription.current_period_start,
      current_period_end: subscription.current_period_end,
      created: subscription.created,
      status: subscription.status
    });

    // Get invoice and payment details
    const invoice = await stripe.invoices.retrieve(subscription.latest_invoice);

    // Extract dates - Stripe timestamps are in seconds, convert to milliseconds
    let currentPeriodStart, currentPeriodEnd;

    if (subscription.current_period_start && !isNaN(subscription.current_period_start)) {
      currentPeriodStart = new Date(subscription.current_period_start * 1000);
    } else {
      console.warn('Invalid current_period_start, using current date');
      currentPeriodStart = new Date();
    }

    if (subscription.current_period_end && !isNaN(subscription.current_period_end)) {
      currentPeriodEnd = new Date(subscription.current_period_end * 1000);
    } else {
      console.warn('Invalid current_period_end, using 30 days from now');
      currentPeriodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    }

    console.log('Calculated period dates:', {
      currentPeriodStart: currentPeriodStart.toISOString(),
      currentPeriodEnd: currentPeriodEnd.toISOString()
    });

    // Create pharmacy subscription record
    const pharmacySubscription = await PharmacySubscription.create({
      pharmacy: req.user._id,
      planType: planType,
      planName: plan.name,
      amount: plan.price,
      currency: 'usd',
      status: 'active',
      stripeSubscriptionId: subscription.id,
      stripeCustomerId: subscription.customer,
      stripePriceId: price.id,
      stripeProductId: product.id,
      currentPeriodStart: currentPeriodStart,
      currentPeriodEnd: currentPeriodEnd,
      billingCycle: 'monthly',
      autoRenew: !subscription.cancel_at_period_end,
      metadata: { planType, planName: plan.name }
    });

    // Create financial alert for subscription creation
    try {
      const { createSubscriptionCreatedAlert } = require('../utils/financialAlertService');
      await createSubscriptionCreatedAlert(pharmacySubscription);
    } catch (alertError) {
      console.error('Error creating subscription created alert:', alertError);
      // Don't fail the request if alert creation fails
    }

    // Create transaction record
    let charge = null;
    let paymentIntent = null;

    if (invoice.charge) {
      charge = await stripe.charges.retrieve(invoice.charge);
      if (charge.payment_intent) {
        paymentIntent = await stripe.paymentIntents.retrieve(charge.payment_intent);
      }
    }

    await PharmacyTransaction.create({
      pharmacy: req.user._id,
      subscription: pharmacySubscription._id,
      transactionId: `TXN-${Date.now()}-${Math.random().toString(36).substr(2, 9).toUpperCase()}`,
      stripePaymentIntentId: paymentIntent?.id || null,
      stripeInvoiceId: invoice.id,
      stripeChargeId: charge?.id || null,
      amount: plan.price,
      currency: 'usd',
      status: 'succeeded',
      paymentMethod: 'card',
      cardBrand: charge?.payment_method_details?.card?.brand || 'card',
      cardLast4: charge?.payment_method_details?.card?.last4 || '',
      planType: planType,
      planName: plan.name,
      billingPeriodStart: currentPeriodStart,
      billingPeriodEnd: currentPeriodEnd,
      description: `${plan.name} - Monthly Subscription`,
      receiptUrl: charge?.receipt_url || '',
      invoiceUrl: invoice.hosted_invoice_url || '',
      metadata: { planType, planName: plan.name }
    });

    // Update user's pharmacy details
    if (pharmacy.pharmacyDetails) {
      pharmacy.pharmacyDetails.subscriptionPlan = planType;
      pharmacy.pharmacyDetails.subscriptionStatus = 'active';
      await pharmacy.save();
    }

    res.json({
      success: true,
      message: 'Subscription created successfully',
      subscription: pharmacySubscription
    });

  } catch (error) {
    console.error('Subscribe with saved card error:', error);
    res.status(500).json({
      message: 'Failed to create subscription',
      error: error.message
    });
  }
});

// @route   POST /api/pharmacy-subscriptions/superadmin/:adminId/change-plan
// @desc    Schedule an admin subscription plan change for next billing cycle
// @access  Private (Superadmin only)
router.post('/superadmin/:adminId/change-plan', protect, authorize('superadmin'), async (req, res) => {
  try {
    const { adminId } = req.params;
    const { newPlanType } = req.body;

    if (!SUBSCRIPTION_PLANS[newPlanType]) {
      return res.status(400).json({ message: 'Invalid plan type' });
    }

    const adminUser = await User.findById(adminId);
    if (!adminUser || adminUser.role !== 'admin') {
      return res.status(404).json({ message: 'Admin user not found' });
    }

    const pharmacySubscription = await PharmacySubscription.findOne({
      pharmacy: adminId,
      status: { $in: ['active', 'past_due'] },
    }).sort({ createdAt: -1 });

    if (!pharmacySubscription) {
      return res.status(404).json({ message: 'No active subscription found for this admin' });
    }

    if (!pharmacySubscription.stripeSubscriptionId) {
      return res.status(400).json({ message: 'Stripe subscription reference is missing' });
    }

    const { plan: newPlan, price: newPrice } = await getOrCreateStripePlanPrice(newPlanType);

    const stripeSubscription = await stripe.subscriptions.retrieve(pharmacySubscription.stripeSubscriptionId, {
      expand: ['items.data.price'],
    });

    const currentItem = stripeSubscription.items?.data?.[0];
    if (!currentItem) {
      return res.status(400).json({ message: 'Stripe subscription items are missing' });
    }

    const currentPriceId =
      typeof currentItem.price === 'string' ? currentItem.price : currentItem.price?.id;

    if (currentPriceId === newPrice.id) {
      return res.json({
        success: true,
        message: 'Selected plan is already applied to this subscription',
      });
    }

    await stripe.subscriptions.update(pharmacySubscription.stripeSubscriptionId, {
      items: [{ id: currentItem.id, price: newPrice.id }],
      proration_behavior: 'none',
    });

    const existingMetadata =
      pharmacySubscription.metadata instanceof Map
        ? Object.fromEntries(pharmacySubscription.metadata)
        : (pharmacySubscription.metadata || {});

    pharmacySubscription.metadata = {
      ...existingMetadata,
      pendingPlanType: newPlanType,
      pendingPlanName: newPlan.name,
      pendingPriceId: newPrice.id,
      planChangeRequestedBy: req.user._id.toString(),
      planChangeRequestedAt: new Date().toISOString(),
      planChangeEffectiveFrom: 'next_billing_cycle',
    };
    await pharmacySubscription.save();

    // Reflect selected plan immediately in user profile field as requested.
    if (adminUser.pharmacyDetails) {
      adminUser.pharmacyDetails.subscriptionPlan = newPlanType;
      await adminUser.save();
    }

    res.json({
      success: true,
      message: 'Subscription plan updated. The new plan will be billed from the next cycle.',
    });
  } catch (error) {
    console.error('Superadmin change plan error:', error);
    res.status(500).json({
      message: 'Failed to update subscription plan',
      error: error.message,
    });
  }
});

// @route   POST /api/pharmacy-subscriptions/create-checkout-session
// @desc    Create Stripe checkout session for pharmacy subscription
// @access  Private (Admin only)
router.post('/create-checkout-session', protect, authorize('admin'), async (req, res) => {
  try {
    const { planType } = req.body;

    // Validate plan type
    if (!SUBSCRIPTION_PLANS[planType]) {
      return res.status(400).json({ message: 'Invalid plan type' });
    }

    const plan = SUBSCRIPTION_PLANS[planType];
    const pharmacy = await User.findById(req.user._id);

    if (!pharmacy) {
      return res.status(404).json({ message: 'Pharmacy not found' });
    }

    console.log('Proceeding with checkout session creation for pharmacy:', pharmacy._id);

    // Create or retrieve Stripe customer
    let stripeCustomerId = pharmacy.stripeCustomerId;

    if (!stripeCustomerId) {
      const customer = await stripe.customers.create({
        email: pharmacy.email,
        name: pharmacy.pharmacyDetails?.organizationName || `${pharmacy.firstName} ${pharmacy.lastName}`,
        metadata: {
          userId: pharmacy._id.toString(),
          role: pharmacy.role
        }
      });
      stripeCustomerId = customer.id;

      // Save customer ID to user
      pharmacy.stripeCustomerId = stripeCustomerId;
      await pharmacy.save();
    }

    // Create Stripe product and price (or use existing)
    let product;
    let price;

    // Check if product already exists
    const products = await stripe.products.list({ limit: 100 });
    product = products.data.find(p => p.metadata.planType === planType);

    if (!product) {
      product = await stripe.products.create({
        name: plan.name,
        description: `${plan.name} - Monthly Subscription`,
        metadata: {
          planType: planType
        }
      });
    }

    // Check if price already exists
    const prices = await stripe.prices.list({
      product: product.id,
      active: true
    });
    price = prices.data.find(p => p.unit_amount === plan.priceInCents && p.recurring?.interval === 'month');

    if (!price) {
      price = await stripe.prices.create({
        product: product.id,
        unit_amount: plan.priceInCents,
        currency: 'usd',
        recurring: {
          interval: 'month'
        },
        metadata: {
          planType: planType
        }
      });
    }

    // Create checkout session
    const session = await stripe.checkout.sessions.create({
      customer: stripeCustomerId,
      payment_method_types: ['card'],
      line_items: [
        {
          price: price.id,
          quantity: 1
        }
      ],
      mode: 'subscription',
      success_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/admin-dashboard/subscription-success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.FRONTEND_URL || 'http://localhost:5173'}/admin-dashboard/subscription-cancel`,
      metadata: {
        userId: pharmacy._id.toString(),
        planType: planType,
        planName: plan.name
      },
      subscription_data: {
        metadata: {
          userId: pharmacy._id.toString(),
          planType: planType
        }
      }
    });

    res.json({
      sessionId: session.id,
      url: session.url,
      planType: planType,
      planName: plan.name,
      amount: plan.price
    });

  } catch (error) {
    console.error('Create checkout session error:', error);
    res.status(500).json({
      message: 'Failed to create checkout session',
      error: error.message
    });
  }
});

// @route   POST /api/pharmacy-subscriptions/confirm-subscription
// @desc    Confirm subscription after successful payment
// @access  Private (Admin only)
router.post('/confirm-subscription', protect, authorize('admin'), async (req, res) => {
  try {
    const { sessionId } = req.body;

    console.log('Confirming subscription for session:', sessionId);

    if (!sessionId) {
      return res.status(400).json({ message: 'Session ID is required' });
    }

    // Retrieve the checkout session from Stripe
    console.log('Retrieving session from Stripe...');
    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['subscription', 'payment_intent']
    });

    console.log('Session retrieved:', {
      id: session.id,
      payment_status: session.payment_status,
      subscription: session.subscription
    });

    if (session.payment_status !== 'paid') {
      return res.status(400).json({ message: 'Payment not completed' });
    }

    const subscription = session.subscription;
    const planType = session.metadata.planType;
    const planName = session.metadata.planName;

    // Get subscription details with expanded invoice and payment intent
    let stripeSubscription;
    if (typeof subscription === 'string') {
      stripeSubscription = await stripe.subscriptions.retrieve(subscription, {
        expand: ['latest_invoice.payment_intent']
      });
    } else {
      // If subscription is already an object, use it directly or retrieve fresh
      stripeSubscription = await stripe.subscriptions.retrieve(subscription.id, {
        expand: ['latest_invoice.payment_intent']
      });
    }

    // Get the current period dates from the subscription item (not the subscription object itself)
    // Stripe stores period dates on the subscription items, not on the subscription
    const subscriptionItem = stripeSubscription.items.data[0];

    console.log('Stripe subscription item periods:', {
      item_id: subscriptionItem.id,
      current_period_start: subscriptionItem.current_period_start,
      current_period_end: subscriptionItem.current_period_end
    });

    const currentPeriodStart = new Date(subscriptionItem.current_period_start * 1000);
    const currentPeriodEnd = new Date(subscriptionItem.current_period_end * 1000);

    console.log('Calculated period dates:', {
      currentPeriodStart,
      currentPeriodEnd
    });

    // Check if subscription already exists in our database
    let pharmacySubscription = await PharmacySubscription.findOne({
      stripeSubscriptionId: stripeSubscription.id
    });

    // Get the invoice to extract payment and period information
    // For subscription invoices, we need to wait for it to be finalized
    let invoice = typeof stripeSubscription.latest_invoice === 'string'
      ? await stripe.invoices.retrieve(stripeSubscription.latest_invoice)
      : stripeSubscription.latest_invoice;

    // If invoice is not finalized yet, finalize it to get payment details
    if (invoice.status === 'draft') {
      console.log('Invoice is draft, finalizing...');
      invoice = await stripe.invoices.finalizeInvoice(invoice.id);
    }

    // Now retrieve with expanded fields
    invoice = await stripe.invoices.retrieve(invoice.id, {
      expand: ['charge', 'payment_intent']
    });

    console.log('Invoice details:', {
      id: invoice.id,
      period_start: invoice.period_start,
      period_end: invoice.period_end,
      payment_intent: invoice.payment_intent
    });

    // Create pharmacy subscription record only if it doesn't exist
    if (!pharmacySubscription) {
      console.log('Creating new pharmacy subscription...');
      pharmacySubscription = await PharmacySubscription.create({
        pharmacy: req.user._id,
        planType: planType,
        planName: planName,
        amount: SUBSCRIPTION_PLANS[planType].price,
        currency: 'usd',
        status: 'active',
        stripeSubscriptionId: stripeSubscription.id,
        stripeCustomerId: stripeSubscription.customer,
        stripePriceId: stripeSubscription.items.data[0].price.id,
        stripeProductId: stripeSubscription.items.data[0].price.product,
        currentPeriodStart: currentPeriodStart,
        currentPeriodEnd: currentPeriodEnd,
        billingCycle: 'monthly',
        autoRenew: !stripeSubscription.cancel_at_period_end,
        metadata: session.metadata
      });
      console.log('Pharmacy subscription created:', pharmacySubscription._id);

      // Create financial alert for subscription creation
      try {
        const { createSubscriptionCreatedAlert } = require('../utils/financialAlertService');
        await createSubscriptionCreatedAlert(pharmacySubscription);
      } catch (alertError) {
        console.error('Error creating subscription created alert:', alertError);
        // Don't fail the request if alert creation fails
      }
    } else {
      console.log('Pharmacy subscription already exists:', pharmacySubscription._id);
    }

    // Check if transaction already exists for this invoice
    let transaction = await PharmacyTransaction.findOne({
      stripeInvoiceId: invoice.id
    });

    // Create transaction record only if it doesn't exist
    if (!transaction) {
      console.log('Creating transaction record...');
      console.log('=== DEBUGGING PAYMENT INTENT ===');
      console.log('Invoice object keys:', Object.keys(invoice));
      console.log('Invoice.payment_intent type:', typeof invoice.payment_intent);
      console.log('Invoice.payment_intent value:', typeof invoice.payment_intent === 'object' ? invoice.payment_intent?.id : invoice.payment_intent);
      console.log('Invoice.charge type:', typeof invoice.charge);
      console.log('Invoice.charge value:', typeof invoice.charge === 'object' ? invoice.charge?.id : invoice.charge);
      if (typeof invoice.charge === 'object' && invoice.charge) {
        console.log('Invoice.charge.payment_intent:', invoice.charge.payment_intent);
      }

      // For subscription invoices, payment_intent and charge may not be immediately available
      // We'll use the invoice as the primary reference
      let charge = null;
      let paymentIntent = null;

      // Try to get charge from invoice if available
      if (invoice.charge) {
        console.log('Found charge on invoice:', typeof invoice.charge);
        charge = typeof invoice.charge === 'string'
          ? await stripe.charges.retrieve(invoice.charge, { expand: ['payment_intent'] })
          : invoice.charge;
        console.log('Charge retrieved:', charge?.id);

        // Get payment intent from charge
        if (charge?.payment_intent) {
          paymentIntent = typeof charge.payment_intent === 'string'
            ? await stripe.paymentIntents.retrieve(charge.payment_intent)
            : charge.payment_intent;
          console.log('PaymentIntent from charge:', paymentIntent?.id);
        }
      }

      // If still no payment intent, try from invoice directly
      if (!paymentIntent && invoice.payment_intent) {
        console.log('Trying payment_intent from invoice:', invoice.payment_intent);
        paymentIntent = typeof invoice.payment_intent === 'string'
          ? await stripe.paymentIntents.retrieve(invoice.payment_intent)
          : invoice.payment_intent;
        console.log('PaymentIntent from invoice:', paymentIntent?.id);
      }

      // If still nothing, list recent payment intents for this customer to find the right one
      if (!paymentIntent && invoice.customer) {
        console.log('Searching for payment intent via customer payment intents...');
        try {
          const paymentIntents = await stripe.paymentIntents.list({
            customer: typeof invoice.customer === 'string' ? invoice.customer : invoice.customer.id,
            limit: 10,
          });

          // Find payment intent that matches this invoice amount and timeframe
          const matchingPI = paymentIntents.data.find(pi =>
            pi.amount === invoice.amount_paid &&
            Math.abs(pi.created - invoice.created) < 300 // Within 5 minutes
          );

          if (matchingPI) {
            paymentIntent = matchingPI;
            console.log('Found matching PaymentIntent:', paymentIntent.id);
          }
        } catch (err) {
          console.error('Error searching payment intents:', err.message);
        }
      }

      console.log('Final PaymentIntent ID:', paymentIntent?.id || 'NULL');
      console.log('=== END DEBUGGING ===');

      console.log('Charge details:', {
        chargeId: charge?.id,
        paymentIntentId: paymentIntent?.id,
        amount: charge?.amount
      });

      transaction = await PharmacyTransaction.create({
        pharmacy: req.user._id,
        subscription: pharmacySubscription._id,
        transactionId: `TXN-${Date.now()}-${Math.random().toString(36).substr(2, 9).toUpperCase()}`,
        stripePaymentIntentId: paymentIntent?.id || null,
        stripeInvoiceId: invoice.id,
        stripeChargeId: charge?.id || null,
        amount: SUBSCRIPTION_PLANS[planType].price,
        currency: 'usd',
        status: 'succeeded',
        paymentMethod: 'card',
        cardBrand: charge?.payment_method_details?.card?.brand || 'card',
        planType: planType,
        planName: planName,
        billingPeriodStart: currentPeriodStart,
        billingPeriodEnd: currentPeriodEnd,
        description: `${planName} - Monthly Subscription`,
        receiptUrl: charge?.receipt_url || '',
        invoiceUrl: invoice.hosted_invoice_url || '',
        metadata: session.metadata
      });
      console.log('Transaction created:', transaction._id);
    } else {
      console.log('Transaction already exists:', transaction._id);
    }

    // Update user's pharmacy details and save Stripe customer ID
    const user = await User.findById(req.user._id);

    // Save Stripe customer ID if not already saved
    if (!user.stripeCustomerId && stripeSubscription.customer) {
      user.stripeCustomerId = stripeSubscription.customer;
      console.log('Saving Stripe customer ID to user:', stripeSubscription.customer);
    }

    if (user.pharmacyDetails) {
      user.pharmacyDetails.subscriptionPlan = planType;
      user.pharmacyDetails.subscriptionStatus = 'active';
    }

    await user.save();
    console.log('User updated:', {
      stripeCustomerId: user.stripeCustomerId,
      subscriptionPlan: user.pharmacyDetails?.subscriptionPlan,
      subscriptionStatus: user.pharmacyDetails?.subscriptionStatus
    });

    // Save payment method to database
    try {
      console.log('=== SAVING PAYMENT METHOD TO DATABASE ===');
      const customerId = stripeSubscription.customer;
      console.log('Stripe Customer ID:', customerId);

      // Get the default payment method from the subscription
      const defaultPaymentMethodId = stripeSubscription.default_payment_method;
      console.log('Default payment method ID from subscription:', defaultPaymentMethodId);

      if (defaultPaymentMethodId) {
        console.log('Retrieving payment method from Stripe:', defaultPaymentMethodId);

        const paymentMethod = await stripe.paymentMethods.retrieve(defaultPaymentMethodId);

        console.log('Payment method retrieved from Stripe:', {
          id: paymentMethod.id,
          brand: paymentMethod.card?.brand,
          last4: paymentMethod.card?.last4,
          exp_month: paymentMethod.card?.exp_month,
          exp_year: paymentMethod.card?.exp_year,
          country: paymentMethod.card?.country,
          funding: paymentMethod.card?.funding
        });

        // Check if card already exists in database
        console.log('Checking if card exists in database...');
        const existingCard = await Card.findOne({
          stripePaymentMethodId: paymentMethod.id
        });
        console.log('Existing card found:', existingCard ? existingCard._id : 'None');

        if (!existingCard) {
          // Save card to database
          console.log('Creating new card in database with data:', {
            user: req.user._id,
            stripePaymentMethodId: paymentMethod.id,
            stripeCustomerId: customerId,
            brand: paymentMethod.card.brand,
            last4: paymentMethod.card.last4,
            expMonth: paymentMethod.card.exp_month,
            expYear: paymentMethod.card.exp_year,
            country: paymentMethod.card.country,
            funding: paymentMethod.card.funding,
            isActive: true
          });

          const savedCard = await Card.create({
            user: req.user._id,
            stripePaymentMethodId: paymentMethod.id,
            stripeCustomerId: customerId,
            brand: paymentMethod.card.brand,
            last4: paymentMethod.card.last4,
            expMonth: paymentMethod.card.exp_month,
            expYear: paymentMethod.card.exp_year,
            country: paymentMethod.card.country,
            funding: paymentMethod.card.funding,
            isActive: true,
            metadata: {
              addedFrom: 'subscription_checkout'
            }
            // Note: fingerprint is intentionally excluded
          });

          console.log('✓ Card successfully saved to database:', {
            _id: savedCard._id,
            user: savedCard.user,
            stripePaymentMethodId: savedCard.stripePaymentMethodId,
            brand: savedCard.brand,
            last4: savedCard.last4
          });

          // Verify the card was saved
          const verifyCard = await Card.findById(savedCard._id);
          console.log('✓ Card verification - exists in DB:', verifyCard ? 'YES' : 'NO');
        } else {
          console.log('Card already exists in database, updating it...');

          // Update existing card to be default and active
          existingCard.isDefault = true;
          existingCard.isActive = true;
          await existingCard.save();

          console.log('✓ Card updated:', {
            _id: existingCard._id,
            isDefault: existingCard.isDefault,
            isActive: existingCard.isActive
          });
        }

        // Set all other cards for this user as non-default
        console.log('Setting all other cards for user as non-default...');
        const updateResult = await Card.updateMany(
          {
            user: req.user._id,
            stripePaymentMethodId: { $ne: paymentMethod.id }
          },
          { isDefault: false }
        );
        console.log('Other cards updated:', updateResult.modifiedCount);

        // Final verification - count all active cards for this user
        const totalCards = await Card.countDocuments({ user: req.user._id, isActive: true });
        console.log('✓ Total active cards for user in database:', totalCards);

        console.log('=== END SAVING PAYMENT METHOD ===');
      } else {
        console.log('⚠ No default payment method found on subscription');
      }
    } catch (cardError) {
      console.error('=== ERROR SAVING PAYMENT METHOD ===');
      console.error('Error:', cardError);
      console.error('Error message:', cardError.message);
      console.error('Error stack:', cardError.stack);
      // Don't fail the whole request if card save fails
    }

    res.json({
      message: 'Subscription confirmed successfully',
      subscription: pharmacySubscription,
      transaction: transaction
    });

  } catch (error) {
    console.error('Confirm subscription error:', error);
    res.status(500).json({
      message: 'Failed to confirm subscription',
      error: error.message
    });
  }
});

// @route   GET /api/pharmacy-subscriptions/current-status
// @desc    Get current subscription status for logged-in pharmacy admin
// @access  Private (Admin only)
router.get('/current-status', protect, authorize('admin'), async (req, res) => {
  try {
    let subscription = await PharmacySubscription.findOne({
      pharmacy: req.user._id
    }).sort({ createdAt: -1 });

    if (!subscription) {
      return res.json({
        success: true,
        status: null,
        subscription: null
      });
    }

    subscription = await syncSubscriptionFromStripeIfStale(subscription);
    const status = subscription.status;

    // Map PharmacySubscription status to frontend status
    const mappedStatus = mapStatusForFrontend(status);

    res.json({
      success: true,
      status: mappedStatus,
      subscription: {
        id: subscription._id,
        planType: subscription.planType,
        planName: subscription.planName,
        status: mappedStatus,
        currentPeriodEnd: subscription.currentPeriodEnd
      }
    });

  } catch (error) {
    console.error('Get current subscription status error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve subscription status',
      error: error.message
    });
  }
});

// @route   GET /api/pharmacy-subscriptions/payment-settings
// @desc    Get payment reminder settings for logged-in pharmacy admin
// @access  Private (Admin only)
router.get('/payment-settings', protect, authorize('admin'), async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('pharmacyDetails');
    const remindersEnabled = user?.pharmacyDetails?.paymentRemindersEnabled ?? true;
    const reminderEmailEnabled = user?.pharmacyDetails?.paymentReminderEmailEnabled ?? true;

    res.json({
      success: true,
      settings: {
        paymentRemindersEnabled: remindersEnabled,
        paymentReminderEmailEnabled: reminderEmailEnabled,
      },
    });
  } catch (error) {
    console.error('Get payment settings error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch payment settings',
      error: error.message,
    });
  }
});

// @route   PATCH /api/pharmacy-subscriptions/payment-settings
// @desc    Update payment reminder settings for logged-in pharmacy admin
// @access  Private (Admin only)
router.patch('/payment-settings', protect, authorize('admin'), async (req, res) => {
  try {
    const { paymentRemindersEnabled, paymentReminderEmailEnabled } = req.body;

    const hasRemindersFlag = typeof paymentRemindersEnabled === 'boolean';
    const hasEmailFlag = typeof paymentReminderEmailEnabled === 'boolean';

    if (!hasRemindersFlag && !hasEmailFlag) {
      return res.status(400).json({
        success: false,
        message: 'At least one valid setting is required',
      });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    if (!user.pharmacyDetails) {
      user.pharmacyDetails = {};
    }

    if (hasRemindersFlag) {
      user.pharmacyDetails.paymentRemindersEnabled = paymentRemindersEnabled;
    }

    if (hasEmailFlag) {
      user.pharmacyDetails.paymentReminderEmailEnabled = paymentReminderEmailEnabled;
    }

    await user.save();

    res.json({
      success: true,
      message: 'Payment settings updated successfully',
      settings: {
        paymentRemindersEnabled: user.pharmacyDetails.paymentRemindersEnabled ?? true,
        paymentReminderEmailEnabled: user.pharmacyDetails.paymentReminderEmailEnabled ?? true,
      },
    });
  } catch (error) {
    console.error('Update payment settings error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update payment settings',
      error: error.message,
    });
  }
});

// @route   GET /api/pharmacy-subscriptions/current
// @desc    Get current subscription for logged-in pharmacy admin
// @access  Private (Admin only)
router.get('/current', protect, authorize('admin'), async (req, res) => {
  try {
    let subscription = await PharmacySubscription.findOne({
      pharmacy: req.user._id,
      status: { $in: ['active', 'past_due'] }
    }).sort({ createdAt: -1 });

    if (!subscription) {
      return res.status(404).json({ message: 'No active subscription found' });
    }

    subscription = await syncSubscriptionFromStripeIfStale(subscription);
    if (!['active', 'past_due'].includes(subscription.status)) {
      return res.status(404).json({ message: 'No active subscription found' });
    }

    const latestBillingChange = await BillingAuditLog.findOne({
      pharmacy: req.user._id,
      subscription: subscription._id,
      action: 'billing_date_change',
      requestedBillingDate: { $gt: new Date() }
    })
      .sort({ createdAt: -1 })
      .select('requestedBillingDate createdAt')
      .lean();

    const subscriptionResponse = subscription.toObject();
    subscriptionResponse.nextBillingDate =
      latestBillingChange?.requestedBillingDate || subscription.currentPeriodEnd;
    subscriptionResponse.nextBillingDateSource =
      latestBillingChange ? 'billing_audit_log' : 'current_period_end';

    res.json(subscriptionResponse);

  } catch (error) {
    console.error('Get current subscription error:', error);
    res.status(500).json({
      message: 'Failed to retrieve subscription',
      error: error.message
    });
  }
});

// @route   GET /api/pharmacy-subscriptions/transactions
// @desc    Get all transactions for logged-in pharmacy admin
// @access  Private (Admin only)
router.get('/transactions', protect, authorize('admin'), async (req, res) => {
  try {
    const { page = 1, limit = 10, status } = req.query;

    const query = { pharmacy: req.user._id };
    if (status) {
      query.status = status;
    }

    const transactions = await PharmacyTransaction.find(query)
      .populate('subscription', 'planType planName status')
      .sort({ createdAt: -1 })
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const count = await PharmacyTransaction.countDocuments(query);

    res.json({
      transactions,
      totalPages: Math.ceil(count / limit),
      currentPage: page,
      total: count
    });

  } catch (error) {
    console.error('Get transactions error:', error);
    res.status(500).json({
      message: 'Failed to retrieve transactions',
      error: error.message
    });
  }
});

// @route   GET /api/pharmacy-subscriptions/transactions/all-invoices
// @desc    Get all-time downloadable invoice links for logged-in pharmacy admin
// @access  Private (Admin only)
router.get('/transactions/all-invoices', protect, authorize('admin'), async (req, res) => {
  try {
    const subscriptions = await PharmacySubscription.find({ pharmacy: req.user._id }).select('_id');
    const subscriptionIds = subscriptions.map((sub) => sub._id);

    if (subscriptionIds.length === 0) {
      return res.json({
        total: 0,
        invoices: []
      });
    }

    const transactions = await PharmacyTransaction.find({
      pharmacy: req.user._id,
      subscription: { $in: subscriptionIds }
    })
      .select('transactionId stripeInvoiceId invoiceUrl receiptUrl createdAt amount currency status planName')
      .sort({ createdAt: -1 });

    const invoices = transactions
      .map((txn) => ({
        _id: txn._id,
        transactionId: txn.transactionId,
        stripeInvoiceId: txn.stripeInvoiceId || null,
        invoiceUrl: txn.invoiceUrl || null,
        receiptUrl: txn.receiptUrl || null,
        downloadUrl: txn.invoiceUrl || txn.receiptUrl || null,
        amount: txn.amount,
        currency: txn.currency,
        status: txn.status,
        planName: txn.planName,
        createdAt: txn.createdAt
      }))
      .filter((item) => Boolean(item.downloadUrl));

    res.json({
      total: invoices.length,
      invoices
    });
  } catch (error) {
    console.error('Get all invoices error:', error);
    res.status(500).json({
      message: 'Failed to retrieve invoice links',
      error: error.message
    });
  }
});

// @route   GET /api/pharmacy-subscriptions/transactions/:id/download-invoice
// @desc    Download a single invoice/receipt file for logged-in pharmacy admin
// @access  Private (Admin only)
router.get('/transactions/:id/download-invoice', protect, authorize('admin'), async (req, res) => {
  try {
    const transaction = await PharmacyTransaction.findOne({
      _id: req.params.id,
      pharmacy: req.user._id
    }).lean();

    if (!transaction) {
      return res.status(404).json({ message: 'Transaction not found' });
    }

    let downloadUrl = transaction.receiptUrl || transaction.invoiceUrl || null;

    // Prefer Stripe's direct PDF URL when available
    if (transaction.stripeInvoiceId) {
      try {
        const stripeInvoice = await stripe.invoices.retrieve(transaction.stripeInvoiceId);
        downloadUrl = stripeInvoice.invoice_pdf || stripeInvoice.hosted_invoice_url || downloadUrl;
      } catch (stripeError) {
        console.warn('Unable to retrieve Stripe invoice PDF:', stripeError.message);
      }
    }

    if (!downloadUrl) {
      return res.status(404).json({ message: 'No downloadable invoice found for this transaction' });
    }

    try {
      const response = await fetch(downloadUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch file (${response.status})`);
      }

      const fileBuffer = Buffer.from(await response.arrayBuffer());
      const contentType = response.headers.get('content-type') || 'application/pdf';
      const filename = `invoice_${transaction.transactionId || transaction._id}.pdf`;

      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(fileBuffer);
    } catch (fetchError) {
      console.warn('Invoice proxy download failed:', fetchError.message);
      return res.status(502).json({
        message: 'Invoice file is currently unreachable. Please try again later.'
      });
    }
  } catch (error) {
    console.error('Download invoice error:', error);
    res.status(500).json({
      message: 'Failed to download invoice',
      error: error.message
    });
  }
});

// @route   POST /api/pharmacy-subscriptions/cancel
// @desc    Cancel subscription (at period end)
// @access  Private (Admin only)
router.post('/cancel', protect, authorize('admin'), async (req, res) => {
  try {
    const subscription = await PharmacySubscription.findOne({
      pharmacy: req.user._id,
      status: 'active'
    });

    if (!subscription) {
      return res.status(404).json({ message: 'No active subscription found' });
    }

    // Cancel subscription at period end in Stripe
    try {
      await stripe.subscriptions.update(
        subscription.stripeSubscriptionId,
        {
          cancel_at_period_end: true
        }
      );
    } catch (stripeError) {
      if (!isScheduleManagedCancellationError(stripeError)) {
        throw stripeError;
      }

      const scheduleUpdated = await updateScheduleEndBehaviorForSubscription(
        subscription.stripeSubscriptionId,
        'cancel'
      );

      if (!scheduleUpdated) {
        throw stripeError;
      }
    }

    // Update local subscription
    subscription.cancelAtPeriodEnd = true;
    subscription.autoRenew = false;
    await subscription.save();

    res.json({
      message: 'Subscription will be canceled at the end of the billing period',
      subscription,
      periodEnd: subscription.currentPeriodEnd
    });

  } catch (error) {
    console.error('Cancel subscription error:', error);
    res.status(500).json({
      message: 'Failed to cancel subscription',
      error: error.message
    });
  }
});

// @route   POST /api/pharmacy-subscriptions/reactivate
// @desc    Reactivate a canceled subscription
// @access  Private (Admin only)
router.post('/reactivate', protect, authorize('admin'), async (req, res) => {
  try {
    const subscription = await PharmacySubscription.findOne({
      pharmacy: req.user._id,
      status: 'active',
      cancelAtPeriodEnd: true
    });

    if (!subscription) {
      return res.status(404).json({ message: 'No canceled subscription found' });
    }

    // Reactivate subscription in Stripe
    try {
      await stripe.subscriptions.update(
        subscription.stripeSubscriptionId,
        {
          cancel_at_period_end: false
        }
      );
    } catch (stripeError) {
      if (!isScheduleManagedCancellationError(stripeError)) {
        throw stripeError;
      }

      const scheduleUpdated = await updateScheduleEndBehaviorForSubscription(
        subscription.stripeSubscriptionId,
        'release'
      );

      if (!scheduleUpdated) {
        throw stripeError;
      }
    }

    // Update local subscription
    subscription.cancelAtPeriodEnd = false;
    subscription.autoRenew = true;
    await subscription.save();

    res.json({
      message: 'Subscription reactivated successfully',
      subscription
    });

  } catch (error) {
    console.error('Reactivate subscription error:', error);
    res.status(500).json({
      message: 'Failed to reactivate subscription',
      error: error.message
    });
  }
});

// @route   GET /api/pharmacy-subscriptions/plans
// @desc    Get available subscription plans
// @access  Public
router.get('/plans', async (req, res) => {
  try {
    res.json({
      plans: [
        {
          type: 'basic',
          ...SUBSCRIPTION_PLANS.basic
        },
        {
          type: 'standard',
          ...SUBSCRIPTION_PLANS.standard
        },
        {
          type: 'premium',
          ...SUBSCRIPTION_PLANS.premium
        }
      ]
    });
  } catch (error) {
    console.error('Get plans error:', error);
    res.status(500).json({
      message: 'Failed to retrieve plans',
      error: error.message
    });
  }
});

// @route   GET /api/pharmacy-subscriptions/payment-methods
// @desc    Get all payment methods for logged-in pharmacy admin
// @access  Private (Admin only)
router.get('/payment-methods', protect, authorize('admin'), async (req, res) => {
  try {
    console.log('=== FETCHING PAYMENT METHODS ===');
    console.log('User ID:', req.user._id);

    const user = await User.findById(req.user._id);
    console.log('User found:', {
      id: user._id,
      email: user.email,
      stripeCustomerId: user.stripeCustomerId
    });

    if (!user.stripeCustomerId) {
      console.log('No Stripe customer ID found for user, returning empty array');
      return res.json({ paymentMethods: [] });
    }

    // Retrieve payment methods from Stripe
    console.log('Fetching payment methods from Stripe for customer:', user.stripeCustomerId);
    const paymentMethods = await stripe.paymentMethods.list({
      customer: user.stripeCustomerId,
      type: 'card'
    });
    console.log('Stripe payment methods count:', paymentMethods.data.length);
    console.log('Stripe payment methods:', paymentMethods.data.map(pm => ({
      id: pm.id,
      brand: pm.card?.brand,
      last4: pm.card?.last4
    })));

    // Get customer to check default payment method
    const customer = await stripe.customers.retrieve(user.stripeCustomerId);
    console.log('Customer default payment method:', customer.invoice_settings?.default_payment_method);

    // Sync with database - save any new cards from Stripe
    console.log('Syncing payment methods with database...');
    for (const pm of paymentMethods.data) {
      const existingCard = await Card.findOne({ stripePaymentMethodId: pm.id });

      if (!existingCard) {
        console.log('Creating new card in database:', pm.id);
        const newCard = await Card.create({
          user: user._id,
          stripePaymentMethodId: pm.id,
          stripeCustomerId: user.stripeCustomerId,
          brand: pm.card.brand,
          last4: pm.card.last4,
          expMonth: pm.card.exp_month,
          expYear: pm.card.exp_year,
          country: pm.card.country,
          funding: pm.card.funding,
          isActive: true
          // Note: fingerprint is intentionally excluded
        });
        console.log('Card created:', newCard._id);
      } else {
        console.log('Card already exists in database:', existingCard._id);
      }
    }

    // Get cards from database
    console.log('Fetching cards from database for user:', user._id);
    const dbCards = await Card.find({
      user: user._id,
      isActive: true
    }).sort({ createdAt: -1 });
    console.log('Database cards count:', dbCards.length);
    console.log('Database cards:', dbCards.map(card => ({
      id: card._id,
      stripePaymentMethodId: card.stripePaymentMethodId,
      brand: card.brand,
      last4: card.last4,
      isDefault: card.isDefault,
      isActive: card.isActive
    })));

    // Format payment methods for frontend
    const formattedMethods = dbCards.map(card => ({
      id: card.stripePaymentMethodId,
      type: card.brand.toLowerCase(),
      brand: card.brand,
      last4: card.last4,
      expMonth: card.expMonth,
      expYear: card.expYear,
      expiry: `${String(card.expMonth).padStart(2, '0')}/${String(card.expYear).slice(-2)}`,
      isDefault: card.isDefault,
      country: card.country,
      funding: card.funding
    }));

    console.log('Formatted methods to return:', formattedMethods);
    console.log('=== END FETCHING PAYMENT METHODS ===');

    res.json({ paymentMethods: formattedMethods });
  } catch (error) {
    console.error('=== ERROR FETCHING PAYMENT METHODS ===');
    console.error('Error:', error);
    console.error('Error message:', error.message);
    console.error('Error stack:', error.stack);
    res.status(500).json({
      message: 'Failed to retrieve payment methods',
      error: error.message
    });
  }
});

// @route   POST /api/pharmacy-subscriptions/create-setup-intent
// @desc    Create Setup Intent for adding payment method
// @access  Private (Admin only)
router.post('/create-setup-intent', protect, authorize('admin'), async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    let stripeCustomerId = user.stripeCustomerId;

    // Create customer if doesn't exist
    if (!stripeCustomerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        name: user.pharmacyDetails?.organizationName || `${user.firstName} ${user.lastName}`,
        metadata: {
          userId: user._id.toString(),
          role: user.role
        }
      });
      stripeCustomerId = customer.id;
      user.stripeCustomerId = stripeCustomerId;
      await user.save();
    }

    // Create Setup Intent
    const setupIntent = await stripe.setupIntents.create({
      customer: stripeCustomerId,
      payment_method_types: ['card'],
      metadata: {
        userId: user._id.toString()
      }
    });

    res.json({
      clientSecret: setupIntent.client_secret,
      customerId: stripeCustomerId
    });
  } catch (error) {
    console.error('Create setup intent error:', error);
    res.status(500).json({
      message: 'Failed to create setup intent',
      error: error.message
    });
  }
});

// @route   POST /api/pharmacy-subscriptions/set-default-payment-method
// @desc    Set default payment method
// @access  Private (Admin only)
router.post('/set-default-payment-method', protect, authorize('admin'), async (req, res) => {
  try {
    const { paymentMethodId } = req.body;
    const user = await User.findById(req.user._id);

    if (!user.stripeCustomerId) {
      return res.status(400).json({ message: 'No Stripe customer found' });
    }

    // Update customer's default payment method in Stripe
    await stripe.customers.update(user.stripeCustomerId, {
      invoice_settings: {
        default_payment_method: paymentMethodId
      }
    });

    // Update in database - set all cards to not default
    await Card.updateMany(
      { user: user._id },
      { isDefault: false }
    );

    // Set the selected card as default
    await Card.updateOne(
      { user: user._id, stripePaymentMethodId: paymentMethodId },
      { isDefault: true }
    );

    res.json({ message: 'Default payment method updated successfully' });
  } catch (error) {
    console.error('Set default payment method error:', error);
    res.status(500).json({
      message: 'Failed to set default payment method',
      error: error.message
    });
  }
});

// @route   DELETE /api/pharmacy-subscriptions/payment-methods/:id
// @desc    Delete a payment method
// @access  Private (Admin only)
router.delete('/payment-methods/:id', protect, authorize('admin'), async (req, res) => {
  try {
    console.log('=== DELETING PAYMENT METHOD ===');
    const { id } = req.params;
    console.log('Payment method ID to delete:', id);
    console.log('User ID:', req.user._id);

    // Check if card exists in database first
    const card = await Card.findOne({
      stripePaymentMethodId: id,
      user: req.user._id
    });
    console.log('Card found in database:', card ? card._id : 'None');

    if (!card) {
      console.error('Card not found or does not belong to user');
      return res.status(404).json({
        message: 'Payment method not found'
      });
    }

    // Detach payment method from customer in Stripe
    console.log('Detaching payment method from Stripe...');
    try {
      await stripe.paymentMethods.detach(id);
      console.log('✓ Payment method detached from Stripe');
    } catch (stripeError) {
      console.error('Error detaching from Stripe:', stripeError.message);
      // Continue with database deletion even if Stripe fails
    }

    // Mark as inactive in database (soft delete)
    console.log('Marking card as inactive in database...');
    const updateResult = await Card.updateOne(
      { stripePaymentMethodId: id },
      { isActive: false, isDefault: false }
    );
    console.log('✓ Card marked as inactive:', updateResult.modifiedCount, 'documents updated');

    console.log('=== PAYMENT METHOD DELETED SUCCESSFULLY ===');
    res.json({ message: 'Payment method deleted successfully' });
  } catch (error) {
    console.error('=== ERROR DELETING PAYMENT METHOD ===');
    console.error('Error:', error);
    console.error('Error message:', error.message);
    res.status(500).json({
      message: 'Failed to delete payment method',
      error: error.message
    });
  }
});

module.exports = router;
