const mongoose = require('mongoose');

const learnerNotificationSchema = new mongoose.Schema({
  learnerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false, // Optional for bulk notifications
    // Don't create a separate index here - we use compound indexes below
  },
  learnerIds: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  courseId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
    required: true,
    index: true,
  },
  type: {
    type: String,
    enum: ['course_progress', 'assignment_due', 'quiz_available', 'new_material', 'discussion'],
    default: 'course_progress',
    required: true,
  },
  title: {
    type: String,
    required: true,
    trim: true,
  },
  description: {
    type: String,
    trim: true,
  },
  progress: {
    type: Number,
    min: 0,
    max: 100,
  },
  moduleNo: {
    type: Number,
    min: 1,
  },
  moduleId: {
    type: mongoose.Schema.Types.ObjectId,
  },
  itemId: {
    type: mongoose.Schema.Types.ObjectId,
    index: true,
  },
  itemType: {
    type: String,
    enum: ['video', 'pdf', 'lesson', 'quiz', 'assignment', 'externalUrl'],
  },
  itemTitle: {
    type: String,
    trim: true,
  },
  isRead: {
    type: Boolean,
    default: false,
    index: true,
  },
  readBy: [{
    learnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    readAt: {
      type: Date,
      default: Date.now,
    },
  }],
  isArchived: {
    type: Boolean,
    default: false,
  },
  link: {
    type: String,
    default: '/learner-dashboard/courses',
  },
}, {
  timestamps: true,
  collection: 'learnernotifications',
});

// Partial unique index for individual notifications: one notification per learner-course-type
// Only applies when learnerId exists AND learnerIds does NOT exist (to avoid conflicts with bulk notifications)
learnerNotificationSchema.index(
  { learnerId: 1, courseId: 1, type: 1 },
  { 
    unique: true, 
    partialFilterExpression: { 
      learnerId: { $exists: true, $ne: null },
      learnerIds: { $exists: false }
    } 
  }
);

// Partial unique index for bulk notifications: one notification per course-type-itemId
// Only applies when learnerIds exists AND learnerId does NOT exist (to avoid conflicts with individual notifications)
learnerNotificationSchema.index(
  { courseId: 1, type: 1, itemId: 1 },
  { 
    unique: true, 
    partialFilterExpression: { 
      learnerIds: { $exists: true, $ne: [] },
      learnerId: { $exists: false }
    } 
  }
);

// Index for faster queries
learnerNotificationSchema.index({ learnerId: 1, isRead: 1 });
learnerNotificationSchema.index({ learnerId: 1, createdAt: -1 });
learnerNotificationSchema.index({ learnerId: 1, courseId: 1 });
learnerNotificationSchema.index({ learnerIds: 1 });

module.exports = mongoose.model('LearnerNotification', learnerNotificationSchema);

