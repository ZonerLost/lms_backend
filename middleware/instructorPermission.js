const { getInstructorPermissions } = require('../utils/instructorPermissionUtils');

const requireInstructorPermission = (permissionKey, deniedMessage) => {
  return async (req, res, next) => {
    try {
      if (!req.user || req.user.role !== 'instructor') {
        return next();
      }

      const permissions = await getInstructorPermissions(req.user.id);
      if (!permissions[permissionKey]) {
        return res.status(403).json({
          success: false,
          message: deniedMessage || 'You do not have permission to perform this action',
        });
      }

      return next();
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Server error while validating instructor permissions',
        error: error.message,
      });
    }
  };
};

module.exports = { requireInstructorPermission };
