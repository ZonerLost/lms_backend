const mongoose = require('mongoose');

// Stores course item completion records for learners
const courseCompletionSchema = new mongoose.Schema(
  {
    learnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    courseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Course',
      required: true,
      index: true,
    },
    moduleId: {
      type: mongoose.Schema.Types.ObjectId,
      required: false,
      index: true,
    },
    itemId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    itemType: {
      type: String,
      enum: ['video', 'pdf', 'document', 'text', 'policy', 'quiz', 'assignment', 'unknown', 'link'],
      default: 'unknown',
      index: true,
    },
    dateTime: {
      type: Date,
      required: true,
      default: Date.now,
      index: true,
    },
  },
  { timestamps: true }
);

// One completion record per learner+course+itemId
courseCompletionSchema.index({ learnerId: 1, courseId: 1, itemId: 1 }, { unique: true });

module.exports = mongoose.model('CourseCompletion', courseCompletionSchema);

