const dotenv = require('dotenv');
const mongoose = require('mongoose');
const connectDB = require('../config/database');
const PharmacyQuiz = require('../models/PharmacyQuiz');
const PharmacyAssignment = require('../models/PharmacyAssignment');

// One-time helper:
// Some additional-content quizzes/assignments were being created as `draft` but still assigned to pharmacies.
// Learners can see them (assigned-content) but cannot submit because submissions require `published`.
// This script marks any draft content that is assigned to at least one pharmacy as `published`.
(async () => {
  try {
    dotenv.config();
    await connectDB();

    const quizResult = await PharmacyQuiz.updateMany(
      { status: 'draft', assignedPharmacies: { $exists: true, $not: { $size: 0 } } },
      { $set: { status: 'published' } }
    );

    const assignmentResult = await PharmacyAssignment.updateMany(
      { status: 'draft', assignedPharmacies: { $exists: true, $not: { $size: 0 } } },
      { $set: { status: 'published' } }
    );

    console.log('Updated PharmacyQuiz:', {
      matched: quizResult.matchedCount,
      modified: quizResult.modifiedCount,
    });

    console.log('Updated PharmacyAssignment:', {
      matched: assignmentResult.matchedCount,
      modified: assignmentResult.modifiedCount,
    });

    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('Failed to publish assigned pharmacy content:', err);
    try {
      await mongoose.disconnect();
    } catch (e) {
      // ignore
    }
    process.exit(1);
  }
})();
