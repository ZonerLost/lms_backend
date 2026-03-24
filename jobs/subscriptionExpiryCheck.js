const cron = require('node-cron');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const PharmacySubscription = require('../models/PharmacySubscription');
const User = require('../models/User');

const mapStripeSubscriptionStatus = (stripeStatus) => {
  if (stripeStatus === 'past_due') return 'past_due';
  if (stripeStatus === 'canceled') return 'canceled';
  if (stripeStatus === 'unpaid' || stripeStatus === 'incomplete' || stripeStatus === 'incomplete_expired') {
    return 'inactive';
  }
  if (stripeStatus === 'active' || stripeStatus === 'trialing') return 'active';
  return 'inactive';
};

const syncUserSubscriptionStatus = async (userId, status) => {
  const user = await User.findById(userId);
  if (!user || !user.pharmacyDetails) return;
  user.pharmacyDetails.subscriptionStatus = status;
  await user.save();
};

const syncSubscriptionFromStripe = async (subscription, now) => {
  if (!subscription.stripeSubscriptionId) return false;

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
    return true;
  } catch (error) {
    console.error(`Failed to sync subscription ${subscription._id} from Stripe:`, error.message);
    return false;
  }
};

/**
 * Cron job to check and update expired subscriptions
 * Runs every day at midnight (00:00)
 */
const subscriptionExpiryCheck = cron.schedule('0 0 * * *', async () => {
  console.log('Running subscription expiry check...');

  try {
    const now = new Date();

    // Find subscriptions that passed period end and reconcile with Stripe.
    const staleSubscriptions = await PharmacySubscription.find({
      status: { $in: ['active', 'past_due', 'expired'] },
      currentPeriodEnd: { $lt: now },
    });

    console.log(`Found ${staleSubscriptions.length} stale subscriptions to reconcile`);

    for (const subscription of staleSubscriptions) {
      await syncSubscriptionFromStripe(subscription, now);
    }

    // Local fallback: if Stripe sync cannot be used and period-end cancellation was requested.
    const canceledSubscriptions = await PharmacySubscription.find({
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: { $lt: now },
      $or: [
        { stripeSubscriptionId: { $exists: false } },
        { stripeSubscriptionId: null },
      ],
    });

    console.log(`Found ${canceledSubscriptions.length} subscriptions to cancel`);

    for (const subscription of canceledSubscriptions) {
      // Update subscription status to canceled
      subscription.status = 'canceled';
      subscription.canceledAt = now;
      await subscription.save();

      await syncUserSubscriptionStatus(subscription.pharmacy, 'canceled');
    }

    console.log('Subscription expiry check completed');
  } catch (error) {
    console.error('Error in subscription expiry check:', error);
  }
}, {
  scheduled: false, // Don't start automatically, will be started manually
  timezone: "America/New_York" // Adjust to your timezone
});

/**
 * Manual check function that can be called directly
 */
const checkExpiredSubscriptions = async () => {
  console.log('Running manual subscription expiry check...');

  try {
    const now = new Date();

    // Find subscriptions that passed period end and reconcile with Stripe.
    const staleSubscriptions = await PharmacySubscription.find({
      status: { $in: ['active', 'past_due', 'expired'] },
      currentPeriodEnd: { $lt: now },
    });

    let updatedCount = 0;

    for (const subscription of staleSubscriptions) {
      const synced = await syncSubscriptionFromStripe(subscription, now);
      if (synced) {
        updatedCount++;
      }
    }

    // Check for subscriptions marked to cancel at period end
    const canceledSubscriptions = await PharmacySubscription.find({
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: { $lt: now },
      $or: [
        { stripeSubscriptionId: { $exists: false } },
        { stripeSubscriptionId: null },
      ],
    });

    for (const subscription of canceledSubscriptions) {
      subscription.status = 'canceled';
      subscription.canceledAt = now;
      await subscription.save();

      await syncUserSubscriptionStatus(subscription.pharmacy, 'canceled');
      updatedCount++;
    }

    return {
      syncedCount: staleSubscriptions.length,
      canceledCount: canceledSubscriptions.length,
      totalUpdated: updatedCount
    };
  } catch (error) {
    console.error('Error in manual subscription check:', error);
    throw error;
  }
};

module.exports = {
  subscriptionExpiryCheck,
  checkExpiredSubscriptions
};
