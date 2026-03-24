const mongoose = require('mongoose');

const invoiceGenerationSchema = new mongoose.Schema({
  transactionId: {
    type: String,
    required: true,
    index: true
  },
  transaction: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'PharmacyTransaction',
    required: true,
    index: true
  },
  generatedAt: {
    type: Date,
    default: Date.now,
    required: true,
    index: true
  }
}, {
  timestamps: true
});

// Index for faster queries
invoiceGenerationSchema.index({ transactionId: 1, generatedAt: -1 });
invoiceGenerationSchema.index({ generatedAt: -1 });

module.exports = mongoose.model('InvoiceGeneration', invoiceGenerationSchema);

