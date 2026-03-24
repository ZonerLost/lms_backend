const jwt = require('jsonwebtoken');

const generateToken = (id, impersonationData = null) => {
  const payload = { id };
  
  // If impersonation data is provided, include it in the token
  if (impersonationData) {
    // For learner impersonation
    if (impersonationData.adminId && impersonationData.impersonatedUserId) {
      payload.adminId = impersonationData.adminId;
      payload.impersonatedUserId = impersonationData.impersonatedUserId;
      payload.isImpersonating = true;
      payload.impersonationType = 'student';
    }
    // For superadmin impersonation
    if (impersonationData.superAdminId && impersonationData.impersonatedAdminId) {
      payload.superAdminId = impersonationData.superAdminId;
      payload.impersonatedAdminId = impersonationData.impersonatedAdminId;
      payload.isImpersonating = true;
      payload.impersonationType = impersonationData.impersonationType || 'admin';
    }
  }
  
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE || '7d',
  });
};

module.exports = generateToken;












