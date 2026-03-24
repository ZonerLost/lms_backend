const mongoose = require('mongoose');

const pharmacySchema = new mongoose.Schema({
  organizationName: {
    type: String,
    required: [true, 'Organization name is required'],
    trim: true,
  },
  licenseNumber: {
    type: String,
    required: [true, 'License number is required'],
    trim: true,
    unique: true,
  },
  primaryContact: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  email: {
    type: String,
    required: [true, 'Email is required'],
    trim: true,
    lowercase: true,
    match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email address'],
  },
  phoneCountryCode: {
    type: String,
    required: [true, 'Phone country code is required'],
    trim: true,
  },
  phoneNumber: {
    type: String,
    required: [true, 'Phone number is required'],
    trim: true,
  },
  subscriptionPlan: {
    type: String,
    required: [true, 'Subscription plan is required'],
    enum: ['basic', 'standard', 'premium'],
    default: 'basic',
  },
  subscriptionStatus: {
    type: String,
    enum: ['active', 'trial', 'inactive', 'expired'],
    default: 'active',
  },
  courseType: {
    type: String,
    enum: ['mandatory', 'elective'],
    default: 'mandatory',
  },
  address: {
    type: String,
    trim: true,
  },
  specialties: [{
    type: String,
    trim: true,
  }],
  logo: {
    type: String,
    trim: true,
  },
  activeUsers: {
    type: Number,
    default: 0,
  },
  coursesEnrolled: {
    type: Number,
    default: 0,
  },
  totalRevenue: {
    type: Number,
    default: 0,
  },
  establishedDate: {
    type: Date,
    default: Date.now,
  },
  lastActivity: {
    type: Date,
    default: Date.now,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
}, {
  timestamps: true,
});

// Index for faster queries
pharmacySchema.index({ organizationName: 1 });
pharmacySchema.index({ email: 1 });
pharmacySchema.index({ licenseNumber: 1 });
pharmacySchema.index({ createdBy: 1 });
pharmacySchema.index({ primaryContact: 1 }); // Index for instructor lookup

module.exports = mongoose.model('Pharmacy', pharmacySchema);

