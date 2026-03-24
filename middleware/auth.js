const jwt = require('jsonwebtoken');
const User = require('../models/User');

// Protect routes - verify JWT token
exports.protect = async (req, res, next) => {
  let token;
 
  // Check if token exists in headers
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    token = req.headers.authorization.split(' ')[1];
  }
 
  // Make sure token exists
  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Not authorized to access this route',
    });
  }

  try {
    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Check if this is a superadmin impersonation token
    if (decoded.isImpersonating && decoded.impersonatedAdminId && decoded.impersonationType === 'admin') {
      // Get the impersonated pharmacy admin
      req.user = await User.findById(decoded.impersonatedAdminId).select('-password');
      
      // Store superadmin info for audit logging
      if (decoded.superAdminId) {
        req.superAdmin = await User.findById(decoded.superAdminId).select('-password');
      }
      
      // Mark that we're impersonating
      req.isImpersonating = true;
      req.impersonationType = 'admin';
    } 
    // Check if this is a learner impersonation token
    else if (decoded.isImpersonating && decoded.impersonatedUserId) {
      // Get the impersonated user (student)
      req.user = await User.findById(decoded.impersonatedUserId).select('-password');
      
      // Store admin info for audit logging
      if (decoded.adminId) {
        req.admin = await User.findById(decoded.adminId).select('-password');
      }
      
      // Mark that we're impersonating
      req.isImpersonating = true;
      req.impersonationType = 'student';
    } else {
      // Normal token - get user from token
      req.user = await User.findById(decoded.id).select('-password');
      req.isImpersonating = false;
    }

    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'User not found',
      });
    }

    if (!req.user.isActive) {
      return res.status(401).json({
        success: false,
        message: 'User account is deactivated',
      });
    }

    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: 'Not authorized to access this route',
    });
  }
};

// Grant access to specific roles
exports.authorize = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `User role '${req.user.role}' is not authorized to access this route`,
      });
    }
    next();
  };
};












