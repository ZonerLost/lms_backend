const mongoose = require('mongoose');

const pharmacyVideoSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Video title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
    default: '',
  },
  tags: {
    type: String,
    trim: true,
    default: '',
  },
  category: {
    type: String,
    enum: ['Tutorial', 'Lecture', 'Reference', 'Guide'],
    default: 'Tutorial',
  },
  videoUrl: {
    type: String,
    required: [true, 'Video URL is required'],
  },
  thumbnail: {
    type: String,
    default: '',
  },
  thumbnailPublicId: {
    type: String,
    default: '',
  },
  videoPublicId: {
    type: String,
    required: [true, 'Video public ID is required'],
  },
  duration: {
    type: Number, // Duration in seconds
    default: 0,
  },
  fileSize: {
    type: Number, // File size in bytes
    default: 0,
  },
  order: {
    type: Number,
    default: 0,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  assignedPharmacies: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Pharmacy',
  }],
  status: {
    type: String,
    enum: ['draft', 'published', 'archived'],
    default: 'draft',
  },
}, {
  timestamps: true,
});

// Index for search
pharmacyVideoSchema.index({ title: 'text', description: 'text', tags: 'text' });
// Indexes for faster queries on commonly used fields
pharmacyVideoSchema.index({ order: 1, createdAt: -1 });
pharmacyVideoSchema.index({ assignedPharmacies: 1 });
pharmacyVideoSchema.index({ status: 1 });

module.exports = mongoose.model('PharmacyVideo', pharmacyVideoSchema);
