const FinancialAlert = require('../models/FinancialAlert');
const User = require('../models/User');
 
/**
 * Create a financial alert for subscription creation
 */
async function createSubscriptionCreatedAlert(pharmacySubscription) {
  try {
    const pharmacy = await User.findById(pharmacySubscription.pharmacy).select('pharmacyDetails');
    if (!pharmacy) {
      console.error('Pharmacy not found for alert creation');
      return null;
    }

    const pharmacyName = pharmacy.pharmacyDetails?.organizationName || 
                         `${pharmacy.firstName || ''} ${pharmacy.lastName || ''}`.trim() || 
                         'Unknown Pharmacy';

    const message = `New pharmacy subscription created: ${pharmacyName} subscribed to ${pharmacySubscription.planName} for $${pharmacySubscription.amount.toFixed(2)}/month.`;

    const alert = await FinancialAlert.create({
      type: 'subscription_created',
      pharmacy: pharmacySubscription.pharmacy,
      pharmacySubscription: pharmacySubscription._id,
      pharmacyName: pharmacyName,
      planType: pharmacySubscription.planType,
      planName: pharmacySubscription.planName,
      amount: pharmacySubscription.amount,
      message: message,
      status: 'unread'
    });

    return alert;
  } catch (error) {
    console.error('Error creating subscription created alert:', error);
    return null;
  }
}

/**
 * Create a financial alert for subscription renewal
 */
async function createSubscriptionRenewedAlert(pharmacySubscription, transaction = null) {
  try {
    const pharmacy = await User.findById(pharmacySubscription.pharmacy).select('pharmacyDetails');
    if (!pharmacy) {
      console.error('Pharmacy not found for alert creation');
      return null;
    }

    const pharmacyName = pharmacy.pharmacyDetails?.organizationName || 
                         `${pharmacy.firstName || ''} ${pharmacy.lastName || ''}`.trim() || 
                         'Unknown Pharmacy';

    const amount = transaction?.amount || pharmacySubscription.amount;
    const message = `Pharmacy subscription renewed: ${pharmacyName} renewed ${pharmacySubscription.planName} subscription for $${amount.toFixed(2)}.`;

    const alert = await FinancialAlert.create({
      type: 'subscription_renewed',
      pharmacy: pharmacySubscription.pharmacy,
      pharmacySubscription: pharmacySubscription._id,
      pharmacyName: pharmacyName,
      planType: pharmacySubscription.planType,
      planName: pharmacySubscription.planName,
      amount: amount,
      message: message,
      status: 'unread'
    });

    return alert;
  } catch (error) {
    console.error('Error creating subscription renewed alert:', error);
    return null;
  }
}

/**
 * Create a financial alert for subscription expiration
 */
async function createSubscriptionExpiredAlert(pharmacySubscription) {
  try {
    const pharmacy = await User.findById(pharmacySubscription.pharmacy).select('pharmacyDetails');
    if (!pharmacy) {
      console.error('Pharmacy not found for alert creation');
      return null;
    }

    const pharmacyName = pharmacy.pharmacyDetails?.organizationName || 
                         `${pharmacy.firstName || ''} ${pharmacy.lastName || ''}`.trim() || 
                         'Unknown Pharmacy';

    const expirationDate = new Date(pharmacySubscription.currentPeriodEnd).toLocaleDateString();
    const message = `Pharmacy subscription expired: ${pharmacyName}'s ${pharmacySubscription.planName} subscription expired on ${expirationDate}. Potential renewal value: $${pharmacySubscription.amount.toFixed(2)}.`;

    const alert = await FinancialAlert.create({
      type: 'subscription_expired',
      pharmacy: pharmacySubscription.pharmacy,
      pharmacySubscription: pharmacySubscription._id,
      pharmacyName: pharmacyName,
      planType: pharmacySubscription.planType,
      planName: pharmacySubscription.planName,
      amount: pharmacySubscription.amount,
      message: message,
      status: 'unread'
    });

    return alert;
  } catch (error) {
    console.error('Error creating subscription expired alert:', error);
    return null;
  }
}

module.exports = {
  createSubscriptionCreatedAlert,
  createSubscriptionRenewedAlert,
  createSubscriptionExpiredAlert
};

