const mongoose = require('mongoose');

const importCourseNotificationSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Title is required'],
    trim: true,
  },
  description: {
    type: String,
    required: [true, 'Description is required'],
    trim: true,
  },
  courseId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
    required: true,
  },
  courseName: {
    type: String,
    required: true,
  },
  courseCode: {
    type: String,
    required: true,
  },
  importedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  importedByName: {
    type: String,
    required: true,
  },
  superAdminCourseId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SuperAdminCourse',
    required: true,
  },
  isRead: {
    type: Boolean,
    default: false,
  },
  readAt: {
    type: Date,
    default: null,
  },
}, {
  timestamps: true,
});

// Index for faster queries
importCourseNotificationSchema.index({ createdAt: -1 });
importCourseNotificationSchema.index({ isRead: 1 });

module.exports = mongoose.model('ImportCourseNotification', importCourseNotificationSchema);

