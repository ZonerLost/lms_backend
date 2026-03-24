const mongoose = require('mongoose');

const superAdminCourseSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Course name is required'],
    trim: true,
  },
  code: {
    type: String,
    required: [true, 'Course code is required'],
    trim: true,
    unique: true,
  },
  description: {
    type: String,
    required: [true, 'Course description is required'],
    trim: true,
  },
  category: {
    type: String,
    required: [true, 'Category is required'],
    trim: true,
  },
  level: {
    type: String,
    required: [true, 'Level is required'],
    enum: ['Beginner', 'Intermediate', 'Advanced'],
  },
  thumbnail: {
    type: String, // URL from Cloudinary
  },
  certificate: {
    type: Boolean,
    default: false,
  },
  certificateTemplate: {
    type: String, // URL from Cloudinary for certificate template
  },
  modules: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Module',
  }],
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false,
  },
  enrollmentCount: {
    type: Number,
    default: 0,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

// Update the updatedAt field before saving
superAdminCourseSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

// Indexes for faster queries
superAdminCourseSchema.index({ createdAt: -1 });
superAdminCourseSchema.index({ code: 1 }); // Already unique, but explicit index helps

module.exports = mongoose.model('SuperAdminCourse', superAdminCourseSchema, 'superadmincourses');

