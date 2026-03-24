const mongoose = require('mongoose');

const groupSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Group name is required'],
    trim: true,
  },
  groupCode: {
    type: String,
    trim: true,
    unique: true,
    sparse: true,
  },
  description: {
    type: String,
    trim: true,
  },
  branch: {
    type: String,
    trim: true,
  },
  department: {
    type: String,
    required: [true, 'Department is required'],
    trim: true,
  },
  maxMembers: {
    type: Number,
    required: [true, 'Max members is required'],
    min: 1,
  },
  instructor: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Instructor is required'],
  },
  location: {
    type: String,
    trim: true,
  },
  timing: {
    type: String,
    trim: true,
  },
  courses: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Course',
  }],
  tags: [{
    type: String,
    trim: true,
  }],
  members: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  groupLink: {
    type: String,
    trim: true,
  },
  profileImage: {
    type: String,
    default: null,
  },
  status: {
    type: String,
    enum: ['Active', 'Inactive', 'Archived'],
    default: 'Active',
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
}, {
  timestamps: true,
});

// Auto-generate group code if not provided
groupSchema.pre('save', async function(next) {
  if (!this.groupCode) {
    // Find the highest group code number
    const lastGroup = await mongoose.model('Group').findOne({}, {}, { sort: { createdAt: -1 } });
    let nextNumber = 1;
    if (lastGroup && lastGroup.groupCode) {
      const match = lastGroup.groupCode.match(/GRP(\d+)/);
      if (match) {
        nextNumber = parseInt(match[1]) + 1;
      }
    }
    this.groupCode = `GRP${String(nextNumber).padStart(3, '0')}`;
  }
  next();
});

module.exports = mongoose.model('Group', groupSchema);

