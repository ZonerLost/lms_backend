const express = require('express');
const router = express.Router();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const PharmacySubscription = require('../models/PharmacySubscription');
const PharmacyTransaction = require('../models/PharmacyTransaction');
const User = require('../models/User');

// @route   POST /api/stripe-webhook
// @desc    Handle Stripe webhook events
// @access  Public (verified by Stripe signature)
router.post('/', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  let event;

  try {
    // Verify webhook signature
    if (webhookSecret) {
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } else {
      // For development without webhook secret
      event = JSON.parse(req.body.toString());
    }
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // Handle the event
  try {
    switch (event.type) {
      case 'checkout.session.completed':
        await handleCheckoutSessionCompleted(event.data.object);
        break;

      case 'customer.subscription.created':
        await handleSubscriptionCreated(event.data.object);
        break;

      case 'customer.subscription.updated':
        await handleSubscriptionUpdated(event.data.object);
        break;

      case 'customer.subscription.deleted':
        await handleSubscriptionDeleted(event.data.object);
        break;

      case 'invoice.payment_succeeded':
        await handleInvoicePaymentSucceeded(event.data.object);
        break;

      case 'invoice.paid':
        await handleInvoicePaymentSucceeded(event.data.object);
        break;

      case 'invoice.created':
        await handleInvoiceCreated(event.data.object);
        break;

      case 'invoice.payment_failed':
        await handleInvoicePaymentFailed(event.data.object);
        break;

      case 'invoice.payment_action_required':
        await handleInvoicePaymentActionRequired(event.data.object);
        break;

      case 'charge.refunded':
        await handleChargeRefunded(event.data.object);
        break;

      case 'charge.dispute.created':
        await handleChargeDisputeCreated(event.data.object);
        break;

      case 'customer.subscription.trial_will_end':
        await handleSubscriptionTrialWillEnd(event.data.object);
        break;

      case 'subscription_schedule.created':
        await handleSubscriptionScheduleCreated(event.data.object);
        break;

      case 'subscription_schedule.updated':
        await handleSubscriptionScheduleUpdated(event.data.object);
        break;

      default:
        console.log(`Unhandled event type: ${event.type}`);
    }

    res.json({ received: true });
  } catch (error) {
    console.error('Webhook handler error:', error);
    res.status(500).json({ error: 'Webhook handler failed' });
  }
});

// Handle checkout session completed
async function handleCheckoutSessionCompleted(session) {
  console.log('Checkout session completed:', session.id);

  if (session.mode === 'subscription') {
    const userId = session.metadata?.userId;
    if (!userId) return;

    // Subscription will be handled by subscription.created event
    console.log('Subscription checkout completed for user:', userId);
  }
}

// Handle subscription created
async function handleSubscriptionCreated(subscription) {
  console.log('Subscription created:', subscription.id);

  const userId = subscription.metadata?.userId;
  if (!userId) return;

  // Check if subscription already exists
  const existingSubscription = await PharmacySubscription.findOne({
    stripeSubscriptionId: subscription.id
  });

  if (existingSubscription) {
    console.log('Subscription already exists in database');
    return;
  }

  // This will be created by confirm-subscription endpoint
  console.log('Subscription created in Stripe, waiting for confirmation');
}

// Handle subscription updated
async function handleSubscriptionUpdated(subscription) {
  console.log('Subscription updated:', subscription.id);

  const pharmacySubscription = await PharmacySubscription.findOne({
    stripeSubscriptionId: subscription.id
  });

  if (!pharmacySubscription) {
    console.log('Subscription not found in database');
    return;
  }

  // Update subscription status
  let status = 'active';
  if (subscription.status === 'past_due') status = 'past_due';
  else if (subscription.status === 'canceled') status = 'canceled';
  else if (subscription.status === 'unpaid') status = 'inactive';
  else if (subscription.status === 'active') status = 'active';

  pharmacySubscription.status = status;
  pharmacySubscription.currentPeriodStart = new Date(subscription.current_period_start * 1000);
  pharmacySubscription.currentPeriodEnd = new Date(subscription.current_period_end * 1000);
  pharmacySubscription.cancelAtPeriodEnd = subscription.cancel_at_period_end;

  if (subscription.canceled_at) {
    pharmacySubscription.canceledAt = new Date(subscription.canceled_at * 1000);
  }

  await pharmacySubscription.save();

  // Update user status
  const user = await User.findById(pharmacySubscription.pharmacy);
  if (user && user.pharmacyDetails) {
    user.pharmacyDetails.subscriptionStatus = status;
    await user.save();
  }

  console.log('Subscription updated in database:', pharmacySubscription._id);
}

// Handle subscription deleted
async function handleSubscriptionDeleted(subscription) {
  console.log('Subscription deleted:', subscription.id);

  const pharmacySubscription = await PharmacySubscription.findOne({
    stripeSubscriptionId: subscription.id
  });

  if (!pharmacySubscription) {
    console.log('Subscription not found in database');
    return;
  }

  // Update subscription status to canceled
  pharmacySubscription.status = 'canceled';
  pharmacySubscription.canceledAt = new Date();
  await pharmacySubscription.save();

  // Update user status to expired
  const user = await User.findById(pharmacySubscription.pharmacy);
  if (user && user.pharmacyDetails) {
    user.pharmacyDetails.subscriptionStatus = 'expired';
    await user.save();
  }

  console.log('Subscription marked as canceled in database');
}

async function syncSubscriptionPlanFromInvoice(pharmacySubscription, invoice) {
  try {
    let invoiceLine = invoice?.lines?.data?.find((line) => line.type === 'subscription') || invoice?.lines?.data?.[0];

    // Webhook payload can be compact; retrieve expanded invoice when needed.
    if (!invoiceLine?.price && invoice?.id) {
      const expandedInvoice = await stripe.invoices.retrieve(invoice.id, {
        expand: ['lines.data.price.product'],
      });
      invoiceLine =
        expandedInvoice?.lines?.data?.find((line) => line.type === 'subscription') ||
        expandedInvoice?.lines?.data?.[0];
    }

    const linePriceRef = invoiceLine?.price;
    const linePriceId = typeof linePriceRef === 'string' ? linePriceRef : linePriceRef?.id;
    if (!linePriceId) return;

    const hasPendingPlan =
      (pharmacySubscription.metadata instanceof Map && pharmacySubscription.metadata.get('pendingPlanType')) ||
      pharmacySubscription.metadata?.pendingPlanType;

    if (!hasPendingPlan && pharmacySubscription.stripePriceId === linePriceId) return;

    const stripePrice = await stripe.prices.retrieve(linePriceId, { expand: ['product'] });
    const stripeProduct = stripePrice.product;

    const planTypeFromMetadata = (
      stripePrice.metadata?.planType ||
      (typeof stripeProduct === 'object' ? stripeProduct.metadata?.planType : '')
    ).toLowerCase();

    const normalizedPlanType = ['basic', 'standard', 'premium'].includes(planTypeFromMetadata)
      ? planTypeFromMetadata
      : pharmacySubscription.planType;

    const planNameByType = {
      basic: 'Basic Plan',
      standard: 'Standard Plan',
      premium: 'Premium Plan',
    };

    const metadataObject =
      pharmacySubscription.metadata instanceof Map
        ? Object.fromEntries(pharmacySubscription.metadata)
        : (pharmacySubscription.metadata || {});

    const {
      pendingPlanType,
      pendingPlanName,
      pendingPriceId,
      planChangeRequestedBy,
      planChangeRequestedAt,
      planChangeEffectiveFrom,
      ...remainingMetadata
    } = metadataObject;

    pharmacySubscription.planType = normalizedPlanType;
    pharmacySubscription.planName = planNameByType[normalizedPlanType] || pharmacySubscription.planName;
    pharmacySubscription.amount =
      typeof stripePrice.unit_amount === 'number'
        ? stripePrice.unit_amount / 100
        : pharmacySubscription.amount;
    pharmacySubscription.stripePriceId = stripePrice.id;
    pharmacySubscription.stripeProductId =
      typeof stripeProduct === 'string' ? stripeProduct : (stripeProduct?.id || pharmacySubscription.stripeProductId);
    pharmacySubscription.metadata = {
      ...remainingMetadata,
      activePlanType: pharmacySubscription.planType,
      activePlanName: pharmacySubscription.planName,
    };
    await pharmacySubscription.save();

    const user = await User.findById(pharmacySubscription.pharmacy);
    if (user?.pharmacyDetails) {
      user.pharmacyDetails.subscriptionPlan = pharmacySubscription.planType;
      await user.save();
    }
  } catch (error) {
    console.error('Error syncing subscription plan from invoice:', error.message);
  }
}

// Handle invoice payment succeeded (Automatic recurring payments)
async function handleInvoicePaymentSucceeded(invoice) {
  console.log('Invoice payment succeeded:', invoice.id);
  console.log('Invoice type:', invoice.billing_reason); // 'subscription_create', 'subscription_cycle', etc.

  if (!invoice.subscription) {
    console.log('No subscription associated with invoice');
    return;
  }

  const pharmacySubscription = await PharmacySubscription.findOne({
    stripeSubscriptionId: invoice.subscription
  });

  if (!pharmacySubscription) {
    console.log('Subscription not found for invoice');
    return;
  }

  // Align local plan fields with Stripe invoice/price when a plan change was scheduled.
  await syncSubscriptionPlanFromInvoice(pharmacySubscription, invoice);

  // Check if transaction already exists (idempotency)
  const existingTransaction = await PharmacyTransaction.findOne({
    stripeInvoiceId: invoice.id
  });

  if (existingTransaction) {
    console.log('Transaction already exists for this invoice:', existingTransaction._id);
    // Still update subscription period in case it changed
    pharmacySubscription.currentPeriodStart = new Date(invoice.period_start * 1000);
    pharmacySubscription.currentPeriodEnd = new Date(invoice.period_end * 1000);
    pharmacySubscription.status = 'active';
    await pharmacySubscription.save();
    return;
  }

    try {
      // Get payment intent and charge details
      let paymentIntent = null;
      let charge = null;

      if (invoice.payment_intent) {
        try {
          paymentIntent = await stripe.paymentIntents.retrieve(invoice.payment_intent);
          if (paymentIntent.latest_charge) {
            try {
              charge = await stripe.charges.retrieve(paymentIntent.latest_charge);
            } catch (chargeError) {
              console.log('Could not retrieve charge:', chargeError.message);
            }
          }
        } catch (piError) {
          console.log('Could not retrieve payment intent:', piError.message);
        }
      }

    // Determine if this is a recurring payment or initial payment
    const isRecurring = invoice.billing_reason === 'subscription_cycle' || 
                       invoice.billing_reason === 'subscription_update' ||
                       invoice.billing_reason === 'subscription_renewal';

    // Create transaction record
    const transaction = await PharmacyTransaction.create({
      pharmacy: pharmacySubscription.pharmacy,
      subscription: pharmacySubscription._id,
      transactionId: `TXN-${Date.now()}-${Math.random().toString(36).substr(2, 9).toUpperCase()}`,
      stripePaymentIntentId: paymentIntent?.id || null,
      stripeInvoiceId: invoice.id,
      stripeChargeId: charge?.id || null,
      amount: invoice.amount_paid / 100,
      currency: invoice.currency,
      status: 'succeeded',
      paymentMethod: charge?.payment_method_details?.type || 'card',
      cardBrand: charge?.payment_method_details?.card?.brand || null,
      cardLast4: charge?.payment_method_details?.card?.last4 || null,
      planType: pharmacySubscription.planType,
      planName: pharmacySubscription.planName,
      billingPeriodStart: new Date(invoice.period_start * 1000),
      billingPeriodEnd: new Date(invoice.period_end * 1000),
      description: isRecurring 
        ? `${pharmacySubscription.planName} - Recurring Payment (${invoice.billing_reason})`
        : `${pharmacySubscription.planName} - Subscription Payment`,
      receiptUrl: charge?.receipt_url || null,
      invoiceUrl: invoice.hosted_invoice_url || null,
      metadata: {
        billingReason: invoice.billing_reason,
        isRecurring: isRecurring,
        invoiceNumber: invoice.number,
      }
    });

    console.log(`✓ Transaction created: ${transaction._id} (${isRecurring ? 'Recurring' : 'Initial'} payment)`);

    // Update subscription period and status
    pharmacySubscription.currentPeriodStart = new Date(invoice.period_start * 1000);
    pharmacySubscription.currentPeriodEnd = new Date(invoice.period_end * 1000);
    pharmacySubscription.status = 'active';
    pharmacySubscription.autoRenew = true; // Ensure auto-renew is enabled
    await pharmacySubscription.save();

    console.log(`✓ Subscription period updated: ${pharmacySubscription.currentPeriodStart.toISOString()} to ${pharmacySubscription.currentPeriodEnd.toISOString()}`);

    // Update user status
    const user = await User.findById(pharmacySubscription.pharmacy);
    if (user && user.pharmacyDetails) {
      user.pharmacyDetails.subscriptionStatus = 'active';
      await user.save();
      console.log(`✓ User status updated: ${user.email}`);
    }

    // Create financial alert for subscription renewal (only for recurring payments)
    if (isRecurring) {
      try {
        const { createSubscriptionRenewedAlert } = require('../utils/financialAlertService');
        await createSubscriptionRenewedAlert(pharmacySubscription, transaction);
      } catch (alertError) {
        console.error('Error creating subscription renewed alert:', alertError);
        // Don't fail the webhook if alert creation fails
      }
    }

  } catch (error) {
    console.error('Error processing invoice payment:', error);
    throw error;
  }
}

// Handle invoice payment failed
async function handleInvoicePaymentFailed(invoice) {
  console.log('Invoice payment failed:', invoice.id);

  if (!invoice.subscription) return;

  const pharmacySubscription = await PharmacySubscription.findOne({
    stripeSubscriptionId: invoice.subscription
  });

  if (!pharmacySubscription) {
    console.log('Subscription not found for failed invoice');
    return;
  }

  // Create failed transaction record
  await PharmacyTransaction.create({
    pharmacy: pharmacySubscription.pharmacy,
    subscription: pharmacySubscription._id,
    transactionId: `TXN-${Date.now()}-${Math.random().toString(36).substr(2, 9).toUpperCase()}`,
    stripePaymentIntentId: invoice.payment_intent,
    stripeInvoiceId: invoice.id,
    amount: invoice.amount_due / 100,
    currency: invoice.currency,
    status: 'failed',
    paymentMethod: 'card',
    planType: pharmacySubscription.planType,
    planName: pharmacySubscription.planName,
    description: `${pharmacySubscription.planName} - Payment Failed`,
    failureReason: invoice.last_finalization_error?.message || 'Payment failed',
    invoiceUrl: invoice.hosted_invoice_url
  });

  // Update subscription status to past_due
  pharmacySubscription.status = 'past_due';
  await pharmacySubscription.save();

  // Update user status
  const user = await User.findById(pharmacySubscription.pharmacy);
  if (user && user.pharmacyDetails) {
    user.pharmacyDetails.subscriptionStatus = 'past_due';
    await user.save();
  }

  console.log('Failed payment recorded for subscription:', pharmacySubscription._id);
}

// Handle invoice payment action required (3D Secure, etc.)
async function handleInvoicePaymentActionRequired(invoice) {
  console.log('Invoice payment action required:', invoice.id);

  if (!invoice.subscription) return;

  const pharmacySubscription = await PharmacySubscription.findOne({
    stripeSubscriptionId: invoice.subscription
  });

  if (!pharmacySubscription) {
    console.log('Subscription not found for invoice requiring action');
    return;
  }

  // Update subscription status
  pharmacySubscription.status = 'past_due';
  await pharmacySubscription.save();

  // Update user status
  const user = await User.findById(pharmacySubscription.pharmacy);
  if (user && user.pharmacyDetails) {
    user.pharmacyDetails.subscriptionStatus = 'past_due';
    await user.save();
  }

  console.log('Payment action required for subscription:', pharmacySubscription._id);
  console.log('Action URL:', invoice.hosted_invoice_url);
}

// Handle charge refunded
async function handleChargeRefunded(charge) {
  console.log('Charge refunded:', charge.id);

  // Find transaction by charge ID
  const transaction = await PharmacyTransaction.findOne({
    stripeChargeId: charge.id
  });

  if (!transaction) {
    console.log('Transaction not found for refunded charge');
    return;
  }

  // Update transaction status
  transaction.status = 'refunded';
  transaction.refundedAmount = charge.amount_refunded / 100;
  transaction.refundedAt = new Date();
  await transaction.save();

  console.log('Transaction marked as refunded:', transaction._id);

  // Optionally update subscription status if full refund
  if (charge.amount_refunded === charge.amount) {
    const pharmacySubscription = await PharmacySubscription.findById(transaction.subscription);
    if (pharmacySubscription) {
      // Full refund - might want to cancel subscription
      console.log('Full refund detected for subscription:', pharmacySubscription._id);
      // You can add logic here to handle full refunds
    }
  }
}

// Handle charge dispute created (chargeback)
async function handleChargeDisputeCreated(dispute) {
  console.log('Charge dispute created:', dispute.id);

  // Find transaction by charge ID
  const transaction = await PharmacyTransaction.findOne({
    stripeChargeId: dispute.charge
  });

  if (!transaction) {
    console.log('Transaction not found for disputed charge');
    return;
  }

  // Update transaction with dispute information
  transaction.status = 'refunded'; // Or create a new status for disputes
  transaction.refundedAmount = dispute.amount / 100;
  transaction.refundedAt = new Date();
  transaction.failureReason = `Dispute: ${dispute.reason} - ${dispute.status}`;
  await transaction.save();

  console.log('Transaction marked as disputed:', transaction._id);
  console.log('Dispute reason:', dispute.reason);
  console.log('Dispute status:', dispute.status);
}

// Handle subscription trial will end
async function handleSubscriptionTrialWillEnd(subscription) {
  console.log('Subscription trial will end:', subscription.id);

  const pharmacySubscription = await PharmacySubscription.findOne({
    stripeSubscriptionId: subscription.id
  });

  if (!pharmacySubscription) {
    console.log('Subscription not found for trial ending notification');
    return;
  }

  // You can add logic here to send notifications to users
  // For example, send email notification that trial is ending
  console.log('Trial ending for subscription:', pharmacySubscription._id);
  console.log('Trial ends at:', new Date(subscription.trial_end * 1000));
}

// Handle invoice created
async function handleInvoiceCreated(invoice) {
  console.log('Invoice created:', invoice.id);
}

// Handle subscription schedule created
async function handleSubscriptionScheduleCreated(schedule) {
  console.log('Subscription schedule created:', schedule.id);

  const stripeSubscriptionId = typeof schedule.subscription === 'string'
    ? schedule.subscription
    : schedule.subscription?.id;

  if (!stripeSubscriptionId) return;

  const pharmacySubscription = await PharmacySubscription.findOne({
    stripeSubscriptionId,
  });

  if (!pharmacySubscription) return;

  pharmacySubscription.stripeScheduleId = schedule.id;
  if (schedule.phases?.length > 1 && schedule.phases[1]?.start_date) {
    pharmacySubscription.scheduledBillingDate = new Date(schedule.phases[1].start_date * 1000);
  }
  await pharmacySubscription.save();
}

// Handle subscription schedule updated
async function handleSubscriptionScheduleUpdated(schedule) {
  console.log('Subscription schedule updated:', schedule.id);

  const stripeSubscriptionId = typeof schedule.subscription === 'string'
    ? schedule.subscription
    : schedule.subscription?.id;

  if (!stripeSubscriptionId) return;

  const pharmacySubscription = await PharmacySubscription.findOne({
    stripeSubscriptionId,
  });

  if (!pharmacySubscription) return;

  pharmacySubscription.stripeScheduleId = schedule.id;

  if (schedule.status === 'released' || schedule.status === 'completed' || schedule.status === 'canceled') {
    pharmacySubscription.scheduledBillingDate = undefined;
  } else if (schedule.phases?.length > 1 && schedule.phases[1]?.start_date) {
    pharmacySubscription.scheduledBillingDate = new Date(schedule.phases[1].start_date * 1000);
  }

  await pharmacySubscription.save();
}

module.exports = router;
