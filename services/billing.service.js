const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const PharmacySubscription = require('../models/PharmacySubscription');
const BillingAuditLog = require('../models/BillingAuditLog');

class BillingServiceError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'BillingServiceError';
    this.statusCode = statusCode;
  }
}

const isIsoLikeDateString = (value) => {
  if (typeof value !== 'string') return false;
  return /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(value);
};

const buildPhaseItems = (subscription) => {
  return subscription.items.data.map((item) => ({
    price: item.price.id,
    quantity: item.quantity || 1,
  }));
};

const changeBillingDateForAdmin = async ({ adminId, billingDate }) => {
  if (!billingDate) {
    throw new BillingServiceError('Billing date is required', 400);
  }

  if (!isIsoLikeDateString(billingDate)) {
    throw new BillingServiceError('Billing date must be a valid ISO date', 400);
  }

  const parsedDate = new Date(billingDate);
  if (isNaN(parsedDate.getTime())) {
    throw new BillingServiceError('Billing date must be a valid ISO date', 400);
  }

  const now = new Date();
  if (parsedDate <= now) {
    throw new BillingServiceError('Billing date must be in the future', 400);
  }

  const localSubscription = await PharmacySubscription.findOne({
    pharmacy: adminId,
    status: { $in: ['active', 'past_due'] },
  }).sort({ createdAt: -1 });

  if (!localSubscription) {
    throw new BillingServiceError('No active subscription found', 404);
  }

  if (!localSubscription.currentPeriodEnd) {
    throw new BillingServiceError('Current billing period is unavailable', 400);
  }

  if (parsedDate <= localSubscription.currentPeriodEnd) {
    throw new BillingServiceError('Billing date must be greater than current billing period end', 400);
  }

  if (!localSubscription.stripeSubscriptionId) {
    throw new BillingServiceError('Stripe subscription reference is missing', 400);
  }

  const stripeSubscription = await stripe.subscriptions.retrieve(localSubscription.stripeSubscriptionId);

  if (!stripeSubscription || !stripeSubscription.id) {
    throw new BillingServiceError('Stripe subscription not found', 404);
  }

  if (!['active', 'trialing'].includes(stripeSubscription.status)) {
    throw new BillingServiceError('Subscription status must be active or trialing', 400);
  }

  if (!stripeSubscription.items?.data?.length) {
    throw new BillingServiceError('Stripe subscription items are missing', 400);
  }

  const customTimestamp = Math.floor(parsedDate.getTime() / 1000);
  const phaseItems = buildPhaseItems(stripeSubscription);

  let schedule;

  if (stripeSubscription.schedule) {
    const existingSchedule = await stripe.subscriptionSchedules.retrieve(stripeSubscription.schedule);
    const terminalStates = ['released', 'canceled', 'completed'];

    if (!terminalStates.includes(existingSchedule.status)) {
      const immutableStartDate = existingSchedule.current_phase?.start_date || existingSchedule.phases?.[0]?.start_date;
      if (!immutableStartDate) {
        throw new BillingServiceError('Current schedule phase start is unavailable', 400);
      }

      schedule = await stripe.subscriptionSchedules.update(existingSchedule.id, {
        phases: [
          {
            items: phaseItems,
            start_date: immutableStartDate,
            end_date: customTimestamp,
            proration_behavior: 'none',
          },
          {
            items: phaseItems,
            start_date: customTimestamp,
            proration_behavior: 'none',
          },
        ],
        end_behavior: 'release',
      });
    }
  }

  if (!schedule) {
    const createdSchedule = await stripe.subscriptionSchedules.create({
      from_subscription: stripeSubscription.id,
    });

    const immutableStartDate = createdSchedule.current_phase?.start_date || createdSchedule.phases?.[0]?.start_date;
    if (!immutableStartDate) {
      throw new BillingServiceError('Current schedule phase start is unavailable', 400);
    }

    schedule = await stripe.subscriptionSchedules.update(createdSchedule.id, {
      phases: [
        {
          items: phaseItems,
          start_date: immutableStartDate,
          end_date: customTimestamp,
          proration_behavior: 'none',
        },
        {
          items: phaseItems,
          start_date: customTimestamp,
          proration_behavior: 'none',
        },
      ],
      end_behavior: 'release',
    });
  }

  localSubscription.stripeScheduleId = schedule.id;
  localSubscription.scheduledBillingDate = parsedDate;
  await localSubscription.save();

  await BillingAuditLog.create({
    admin: adminId,
    pharmacy: localSubscription.pharmacy,
    subscription: localSubscription._id,
    stripeSubscriptionId: stripeSubscription.id,
    stripeScheduleId: schedule.id,
    previousBillingDate: localSubscription.currentPeriodEnd,
    requestedBillingDate: parsedDate,
  });

  return {
    success: true,
    message: 'Billing date updated successfully',
    nextBillingDate: billingDate,
  };
};

module.exports = {
  changeBillingDateForAdmin,
  BillingServiceError,
};
