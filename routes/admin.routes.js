const express = require('express');
const { protect, authorize } = require('../middleware/auth');
const { changeBillingDate } = require('../controllers/billing.controller');

const router = express.Router();

// @route   POST /api/admin/billing/change-date
// @desc    Change subscription billing date using Stripe schedules
// @access  Private (Admin only)
router.post('/billing/change-date', protect, authorize('admin'), changeBillingDate);

module.exports = router;
