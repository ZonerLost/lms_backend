const InstructorPermission = require('../models/InstructorPermission');

const DEFAULT_INSTRUCTOR_PERMISSIONS = {
  canManageCourses: true,
  canManageStudents: true,
  canAccessReports: true,
  canManageGroups: true,
  canManageDiscussions: true,
};

const sanitizeInstructorPermissions = (value = {}) => ({
  canManageCourses:
    value.canManageCourses !== undefined
      ? Boolean(value.canManageCourses)
      : DEFAULT_INSTRUCTOR_PERMISSIONS.canManageCourses,
  canManageStudents:
    value.canManageStudents !== undefined
      ? Boolean(value.canManageStudents)
      : DEFAULT_INSTRUCTOR_PERMISSIONS.canManageStudents,
  canAccessReports:
    value.canAccessReports !== undefined
      ? Boolean(value.canAccessReports)
      : DEFAULT_INSTRUCTOR_PERMISSIONS.canAccessReports,
  canManageGroups:
    value.canManageGroups !== undefined
      ? Boolean(value.canManageGroups)
      : DEFAULT_INSTRUCTOR_PERMISSIONS.canManageGroups,
  canManageDiscussions:
    value.canManageDiscussions !== undefined
      ? Boolean(value.canManageDiscussions)
      : DEFAULT_INSTRUCTOR_PERMISSIONS.canManageDiscussions,
});

const getInstructorPermissions = async (instructorId) => {
  const doc = await InstructorPermission.findOne({ instructorId }).lean();
  if (!doc) return { ...DEFAULT_INSTRUCTOR_PERMISSIONS };
  return sanitizeInstructorPermissions(doc);
};

const ensureInstructorPermissionRecord = async (
  instructorId,
  defaults = DEFAULT_INSTRUCTOR_PERMISSIONS
) => {
  await InstructorPermission.findOneAndUpdate(
    { instructorId },
    { $setOnInsert: sanitizeInstructorPermissions(defaults) },
    { upsert: true, new: false }
  );
};

module.exports = {
  DEFAULT_INSTRUCTOR_PERMISSIONS,
  sanitizeInstructorPermissions,
  getInstructorPermissions,
  ensureInstructorPermissionRecord,
};
