const mongoose = require('mongoose');

const instructorActivityLogSchema = new mongoose.Schema({
  instructorId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  action: {
    type: String,
    required: true,
    enum: [
      'Login',
      'Password Reset',
      'Course Created',
      'Course Updated',
      'Course Deleted',
      'Assignment Graded',
      'Quiz Graded',
      'Course Item Added',
      'Group Created',
      'Group Updated',
      'Discussion Created',
    ],
  },
  details: {
    type: String,
    required: true,
  },
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
  timestamp: {
    type: Date,
    default: Date.now,
  },
});

// Index for efficient querying
instructorActivityLogSchema.index({ instructorId: 1, timestamp: -1 });

module.exports = mongoose.model('InstructorActivityLog', instructorActivityLogSchema);

