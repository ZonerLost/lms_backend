const cron = require('node-cron');
const PharmacySubscription = require('../models/PharmacySubscription');
const BillingAuditLog = require('../models/BillingAuditLog');
const OverviewNotification = require('../models/OverviewNotification');
const User = require('../models/User');
const { createPaymentReminderNotification } = require('../utils/overviewNotificationService');
const { sendPaymentReminderEmail } = require('../utils/sendEmail');

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const startOfDay = (date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

const getUpcomingBillingDate = async (subscription) => {
  const latestBillingChange = await BillingAuditLog.findOne({
    pharmacy: subscription.pharmacy,
    subscription: subscription._id,
    action: 'billing_date_change',
    requestedBillingDate: { $gt: new Date() },
  })
    .sort({ createdAt: -1 })
    .select('requestedBillingDate')
    .lean();

  return latestBillingChange?.requestedBillingDate || subscription.currentPeriodEnd;
};

const checkPaymentReminders = async () => {
  const now = new Date();
  const today = startOfDay(now);

  const subscriptions = await PharmacySubscription.find({
    status: 'active',
  }).select('pharmacy planName amount currentPeriodEnd');

  for (const subscription of subscriptions) {
    try {
      const user = await User.findById(subscription.pharmacy).select(
        'firstName lastName email pharmacyDetails'
      );
      if (!user) continue;

      const remindersEnabled = user?.pharmacyDetails?.paymentRemindersEnabled ?? true;
      if (!remindersEnabled) continue;

      const nextBillingDateRaw = await getUpcomingBillingDate(subscription);
      if (!nextBillingDateRaw) continue;

      const nextBillingDate = startOfDay(new Date(nextBillingDateRaw));
      const daysLeft = Math.round((nextBillingDate - today) / MS_PER_DAY);

      // Minimal reminder windows: 1 day before and on due date.
      if (![1, 0].includes(daysLeft)) continue;

      const billingDateKey = new Date(nextBillingDateRaw).toISOString();
      const existingReminder = await OverviewNotification.findOne({
        type: 'payment_reminder',
        adminId: subscription.pharmacy,
        'metadata.subscriptionId': subscription._id.toString(),
        'metadata.billingDate': billingDateKey,
        'metadata.daysLeft': daysLeft,
      }).select('_id');

      if (existingReminder) continue;

      await createPaymentReminderNotification({
        adminId: subscription.pharmacy,
        subscriptionId: subscription._id,
        planName: subscription.planName,
        amount: subscription.amount,
        billingDate: nextBillingDateRaw,
        daysLeft,
      });

      const reminderEmailEnabled = user?.pharmacyDetails?.paymentReminderEmailEnabled ?? true;
      if (reminderEmailEnabled && user.email) {
        await sendPaymentReminderEmail({
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          planName: subscription.planName,
          amount: subscription.amount,
          billingDate: nextBillingDateRaw,
          daysLeft,
        });
      }
    } catch (error) {
      console.error('Error processing payment reminder for subscription:', subscription._id, error);
    }
  }
};

const paymentReminderScheduler = cron.schedule('0 9 * * *', async () => {
  console.log('Running payment reminder scheduler...');
  try {
    await checkPaymentReminders();
    console.log('Payment reminder scheduler completed');
  } catch (error) {
    console.error('Payment reminder scheduler failed:', error);
  }
}, {
  scheduled: false,
  timezone: 'America/New_York',
});

module.exports = {
  paymentReminderScheduler,
  checkPaymentReminders,
};
