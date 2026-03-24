const mongoose = require('mongoose');

const instructorPermissionSchema = new mongoose.Schema(
  {
    instructorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true,
    },
    canManageCourses: {
      type: Boolean,
      default: true,
    },
    canManageStudents: {
      type: Boolean,
      default: true,
    },
    canAccessReports: {
      type: Boolean,
      default: true,
    },
    canManageGroups: {
      type: Boolean,
      default: true,
    },
    canManageDiscussions: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('InstructorPermission', instructorPermissionSchema);
