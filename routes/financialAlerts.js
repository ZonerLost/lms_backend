const express = require('express');
const router = express.Router();
const { protect, authorize } = require('../middleware/auth');
const FinancialAlert = require('../models/FinancialAlert');

// @route   GET /api/financial-alerts
// @desc    Get financial alerts for superadmin
// @access  Private (Superadmin only)
router.get('/', protect, authorize('superadmin'), async (req, res) => {
  try {
    const { limit, offset, type, status } = req.query;

    // Build query
    const query = {};
    if (type) {
      query.type = type;
    }
    if (status) {
      query.status = status;
    }

    // Parse limit and offset
    const limitNum = limit ? parseInt(limit) : undefined;
    const offsetNum = offset ? parseInt(offset) : 0;

    // Build query options
    let queryOptions = FinancialAlert.find(query)
      .populate('pharmacy', 'firstName lastName email pharmacyDetails')
      .populate('pharmacySubscription', 'planType planName amount status currentPeriodEnd')
      .sort({ createdAt: -1 });

    if (limitNum) {
      queryOptions = queryOptions.limit(limitNum).skip(offsetNum);
    }

    const alerts = await queryOptions;
    const total = await FinancialAlert.countDocuments(query);

    res.json({
      success: true,
      data: alerts,
      total: total,
      limit: limitNum,
      offset: offsetNum
    });
  } catch (error) {
    console.error('Error fetching financial alerts:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch financial alerts',
      error: error.message
    });
  }
});

// @route   PUT /api/financial-alerts/:id/read
// @desc    Mark financial alert as read
// @access  Private (Superadmin only)
router.put('/:id/read', protect, authorize('superadmin'), async (req, res) => {
  try {
    const alert = await FinancialAlert.findById(req.params.id);

    if (!alert) {
      return res.status(404).json({
        success: false,
        message: 'Financial alert not found'
      });
    }

    alert.status = 'read';
    await alert.save();

    res.json({
      success: true,
      data: alert
    });
  } catch (error) {
    console.error('Error updating financial alert:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update financial alert',
      error: error.message
    });
  }
});

module.exports = router;

