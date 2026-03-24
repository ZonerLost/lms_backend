const dotenv = require('dotenv');
const mongoose = require('mongoose');
const connectDB = require('../config/database');
const PharmacyQuiz = require('../models/PharmacyQuiz');

// One-time helper: disable autoGrade for all PharmacyQuiz documents.
(async () => {
  try {
    dotenv.config();
    await connectDB();

    const result = await PharmacyQuiz.updateMany(
      { 'gradingSettings.autoGrade': { $ne: false } },
      { $set: { 'gradingSettings.autoGrade': false } }
    );

    console.log('Updated PharmacyQuiz gradingSettings.autoGrade -> false:', {
      matched: result.matchedCount,
      modified: result.modifiedCount,
    });

    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('Failed to disable PharmacyQuiz autoGrade:', err);
    try {
      await mongoose.disconnect();
    } catch (e) {
      // ignore
    }
    process.exit(1);
  }
})();
