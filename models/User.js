const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  firstName: {
    type: String,
    required: [true, 'First name is required'],
    trim: true,
  },
  lastName: {
    type: String,
    required: false,
    trim: true,
    default: '',
  },
  email: {
    type: String,
    required: [true, 'Email is required'],
    unique: true,
    lowercase: true,
    trim: true,
    match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email address'],
  },
  password: {
    type: String,
    required: [true, 'Password is required'],
    minlength: [6, 'Password must be at least 6 characters long'],
    select: false, // Don't return password by default
  },
  role: {
    type: String,
    required: [true, 'Role is required'],
    enum: ['instructor', 'learner', 'admin', 'superadmin'],
    default: 'learner',
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  lastLogin: {
    type: Date,
  },
  isActive: {
    type: Boolean,
    default: true,
  },
  phoneCountryCode: {
    type: String,
    trim: true,
    default: null,
  },
  phoneNumber: {
    type: String,
    trim: true,
    unique: true,
    sparse: true, // Allows multiple null values but enforces uniqueness for non-null values
  },
  profilePicture: {
    type: String,
    default: null,
  },
  address: {
    type: String,
    trim: true,
    default: null,
  },
  employeeId: {
    type: String,
    unique: true,
    sparse: true,
    trim: true,
  },
  studentId: {
    type: String,
    unique: true,
    sparse: true,
    trim: true,
  },
  plainPassword: {
    type: String,
    select: false, // Don't return plain password by default
  },
  department: {
    type: String,
    trim: true,
  },
  pharmacy: {
    type: String,
    trim: true,
  },
  // Stripe customer ID for payment processing
  stripeCustomerId: {
    type: String,
    trim: true,
    default: null,
  },
  // Pharmacy details embedded in admin user
  pharmacyDetails: {
    organizationName: {
      type: String,
      trim: true,
    },
    licenseNumber: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },
    subscriptionPlan: {
      type: String,
      enum: ['basic', 'standard', 'premium'],
    },
    subscriptionStatus: {
      type: String,
      enum: ['active', 'trial', 'inactive', 'expired'],
      default: 'active',
    },
    address: {
      type: String,
      trim: true,
    },
    specialties: [{
      type: String,
      trim: true,
    }],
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
    paymentRemindersEnabled: {
      type: Boolean,
      default: true,
    },
    paymentReminderEmailEnabled: {
      type: Boolean,
      default: true,
    },
  },
  biography: {
    type: String,
    trim: true,
    default: null,
  },
  designation: {
    type: String,
    trim: true,
    default: null, // Only for instructors, not for learners
  },
  notes: {
    type: String,
    trim: true,
    default: null,
  },
  qualifications: {
    type: [String],
    default: [],
  },
  experience: {
    type: String,
    trim: true,
    default: null,
  },
  achievements: [{
    title: {
      type: String,
      trim: true,
      required: true,
    },
    year: {
      type: String,
      trim: true,
      required: true,
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
  }],
  initialCourses: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
  }],
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
});

// Hash password before saving
userSchema.pre('save', async function (next) {
  // Only hash password if it's being modified and is not already hashed
  if (!this.isModified('password')) {
    return next();
  }
  
  try {
    // Do NOT auto-store plainPassword. Only persist if explicitly set upstream.
    const salt = await bcrypt.genSalt(10);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Index for pharmacyDetails queries
userSchema.index({ 'pharmacyDetails.licenseNumber': 1 });
userSchema.index({ role: 1, 'pharmacyDetails.organizationName': 1 });
userSchema.index({ createdBy: 1, role: 1 });
// Index for Stripe customer queries
userSchema.index({ stripeCustomerId: 1 });

// Method to compare password
userSchema.methods.comparePassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

// Method to update last login
userSchema.methods.updateLastLogin = async function () {
  this.lastLogin = new Date();
  await this.save({ validateBeforeSave: false });
};

module.exports = mongoose.model('User', userSchema);

