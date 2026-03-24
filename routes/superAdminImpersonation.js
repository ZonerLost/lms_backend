const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const User = require('../models/User');
const SuperAdminImpersonationLog = require('../models/SuperAdminImpersonationLog');
const generateToken = require('../utils/generateToken');

// @route   POST /api/super-admin-impersonation/start/:pharmacyAdminId
// @desc    Start impersonating a pharmacy admin (Superadmin only)
// @access  Private (Superadmin only)
router.post('/start/:pharmacyAdminId', protect, async (req, res) => {
  try {
    const { pharmacyAdminId } = req.params;
    const { reason } = req.body;

    // Check if user is superadmin
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Only superadmins can impersonate pharmacy admins',
      });
    }

    // Find the pharmacy admin to impersonate
    const pharmacyAdmin = await User.findById(pharmacyAdminId).select('-password');

    if (!pharmacyAdmin) {
      return res.status(404).json({
        success: false,
        message: 'Pharmacy admin not found',
      });
    }

    // Check if pharmacy admin is active
    if (!pharmacyAdmin.isActive) {
      return res.status(400).json({
        success: false,
        message: 'Cannot impersonate deactivated user',
      });
    }

    // Check if pharmacy admin is actually an admin
    if (pharmacyAdmin.role !== 'admin') {
      return res.status(400).json({
        success: false,
        message: 'Can only impersonate pharmacy admins',
      });
    }

    // Generate impersonation token
    const impersonationToken = generateToken(pharmacyAdminId, {
      superAdminId: req.user._id.toString(),
      impersonatedAdminId: pharmacyAdminId,
      isImpersonating: true,
      impersonationType: 'admin',
    });

    // Get IP address from request
    const ipAddress = req.ip || req.connection.remoteAddress || req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || 'Unknown';

    // Create impersonation log entry
    const impersonationLog = await SuperAdminImpersonationLog.create({
      superAdminId: req.user._id,
      pharmacyAdminId: pharmacyAdminId,
      reason: reason || null,
      startTime: new Date(),
      ipAddress: ipAddress,
      status: 'active',
    });

    // Log to console as well
    console.log(`SuperAdmin Impersonation started: SuperAdmin ${req.user._id} (${req.user.email}) impersonating Pharmacy Admin ${pharmacyAdminId} (${pharmacyAdmin.email}) - Reason: ${reason || 'No reason provided'} - Log ID: ${impersonationLog._id}`);

    res.json({
      success: true,
      data: {
        token: impersonationToken,
        admin: {
          id: pharmacyAdmin._id.toString(),
          name: `${pharmacyAdmin.firstName} ${pharmacyAdmin.lastName}`,
          email: pharmacyAdmin.email,
          role: pharmacyAdmin.role,
          firstName: pharmacyAdmin.firstName,
          lastName: pharmacyAdmin.lastName,
        },
        logId: impersonationLog._id.toString(),
      },
    });
  } catch (error) {
    console.error('SuperAdmin Impersonation error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to start impersonation',
      error: error.message,
    });
  }
});

// @route   POST /api/super-admin-impersonation/end
// @desc    End impersonation and return to superadmin account
// @access  Private (Superadmin only - must be impersonating)
router.post('/end', protect, async (req, res) => {
  try {
    // Check if currently impersonating
    if (!req.isImpersonating || !req.superAdmin) {
      return res.status(400).json({
        success: false,
        message: 'Not currently impersonating',
      });
    }

    // Find the active impersonation log for this superadmin and pharmacy admin
    const impersonationLog = await SuperAdminImpersonationLog.findOne({
      superAdminId: req.superAdmin._id,
      pharmacyAdminId: req.user._id,
      status: 'active',
    }).sort({ startTime: -1 }); // Get the most recent active session

    // Update the log if found
    if (impersonationLog) {
      await impersonationLog.endImpersonation();
      console.log(`SuperAdmin Impersonation ended: SuperAdmin ${req.superAdmin._id} (${req.superAdmin.email}) finished impersonating Pharmacy Admin ${req.user._id} (${req.user.email}) - Duration: ${impersonationLog.duration}ms - Log ID: ${impersonationLog._id}`);
    } else {
      console.warn(`No active superadmin impersonation log found for SuperAdmin ${req.superAdmin._id} and Pharmacy Admin ${req.user._id}`);
    }

    // Generate new superadmin token
    const superAdminToken = generateToken(req.superAdmin._id.toString());

    res.json({
      success: true,
      data: {
        token: superAdminToken,
      },
    });
  } catch (error) {
    console.error('End superadmin impersonation error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to end impersonation',
      error: error.message,
    });
  }
});

module.exports = router;

