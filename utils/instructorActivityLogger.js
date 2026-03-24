const InstructorActivityLog = require('../models/InstructorActivityLog');

/**
 * Log an instructor activity
 * @param {String} instructorId - The ID of the instructor performing the action
 * @param {String} action - The action type (must be one of the enum values)
 * @param {String} details - Description of the action
 * @param {Object} metadata - Optional metadata (courseId, groupId, etc.)
 * @returns {Promise<void>}
 */
const logInstructorActivity = async (instructorId, action, details, metadata = null) => {
  try {
    await InstructorActivityLog.create({
      instructorId,
      action,
      details,
      metadata,
    });
  } catch (error) {
    // Don't throw error - logging should not break main operations
    console.error('Error logging instructor activity:', error);
  }
};

module.exports = { logInstructorActivity };

