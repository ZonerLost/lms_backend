const mongoose = require('mongoose');

const pharmacyDocumentSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Document title is required'],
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
    default: 'Reference',
  },
  fileUrl: {
    type: String,
    required: [true, 'Document file URL is required'],
  },
  filePublicId: {
    type: String,
    required: [true, 'Document public ID is required'],
  },
  fileType: {
    type: String, // pdf, doc, docx, etc.
    default: 'pdf',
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
pharmacyDocumentSchema.index({ title: 'text', description: 'text', tags: 'text' });
// Indexes for faster queries on commonly used fields
pharmacyDocumentSchema.index({ order: 1, createdAt: -1 });
pharmacyDocumentSchema.index({ assignedPharmacies: 1 });
pharmacyDocumentSchema.index({ status: 1 });

module.exports = mongoose.model('PharmacyDocument', pharmacyDocumentSchema);
