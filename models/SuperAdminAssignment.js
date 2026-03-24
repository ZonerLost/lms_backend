const mongoose = require('mongoose');

const superAdminAssignmentSchema = new mongoose.Schema({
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
  course: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SuperAdminCourse',
    required: [true, 'Course is required'],
  },
  dueDate: {
    type: Date,
    required: [true, 'Due date is required'],
  },
  startDate: {
    type: Date,
    required: [true, 'Start date is required'],
  },
  fileUrl: {
    type: String,
    default: null,
  },
  filePublicId: {
    type: String,
    default: null,
  },
  fileName: {
    type: String,
    default: null,
  },
  fileType: {
    type: String,
    default: null,
  },
  fileSize: {
    type: Number,
    default: null,
  },
  status: {
    type: String,
    default: 'Pending',
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'CreatedBy is required'],
  },
}, {
  timestamps: true,
});

module.exports = mongoose.model('SuperAdminAssignment', superAdminAssignmentSchema, 'superadminassignments');

