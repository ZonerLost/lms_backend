const mongoose = require('mongoose');

const pharmacyTextLessonSchema = new mongoose.Schema({
  title: {
    type: String,
    required: [true, 'Text lesson title is required'],
    trim: true,
  },
  description: {
    type: String,
    trim: true,
    default: '',
  },
  content: {
    type: String,
    required: [true, 'Text lesson content is required'],
    trim: true,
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
pharmacyTextLessonSchema.index({ title: 'text', description: 'text', content: 'text' });
// Indexes for faster queries on commonly used fields
pharmacyTextLessonSchema.index({ order: 1, createdAt: -1 });
pharmacyTextLessonSchema.index({ assignedPharmacies: 1 });
pharmacyTextLessonSchema.index({ status: 1 });

module.exports = mongoose.model('PharmacyTextLesson', pharmacyTextLessonSchema);
