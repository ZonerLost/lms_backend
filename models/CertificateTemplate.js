const mongoose = require('mongoose');

const certificateTemplateSchema = new mongoose.Schema({
  templateUrl: {
    type: String,
    required: [true, 'Certificate template URL is required'],
  },
  fileType: {
    type: String,
    enum: ['image', 'pdf'],
    required: [true, 'File type is required'],
  },
  fileName: {
    type: String,
    required: [true, 'File name is required'],
  },
  fileSize: {
    type: Number,
    required: false,
  },
  uploadedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Uploader is required'],
  },
  uploadedAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

// Update the updatedAt field before saving
certificateTemplateSchema.pre('save', function (next) {
  this.updatedAt = Date.now();
  next();
});

module.exports = mongoose.model('CertificateTemplate', certificateTemplateSchema);

