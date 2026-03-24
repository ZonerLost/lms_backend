const { changeBillingDateForAdmin, BillingServiceError } = require('../services/billing.service');

const changeBillingDate = async (req, res) => {
  try {
    const { billingDate } = req.body;

    const result = await changeBillingDateForAdmin({
      adminId: req.user._id,
      billingDate,
    });

    return res.json(result);
  } catch (error) {
    if (error instanceof BillingServiceError) {
      return res.status(error.statusCode).json({
        success: false,
        message: 'Failed to change billing date',
        error: error.message,
      });
    }

    console.error('Billing controller error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to change billing date',
      error: error.message,
    });
  }
};

module.exports = {
  changeBillingDate,
};
