const dotenv = require('dotenv');
const mongoose = require('mongoose');
const connectDB = require('../config/database');
const PharmacySubmission = require('../models/PharmacySubmission');

// Sync PharmacySubmission indexes with the current schema.
// This will DROP old indexes that no longer exist in the schema and CREATE the new ones.
// Run once after deploying schema changes.
(async () => {
  try {
    dotenv.config();

    await connectDB();

    const before = await PharmacySubmission.collection.indexes();
    console.log('PharmacySubmission indexes (before):', before.map((i) => i.name));

    const syncResult = await PharmacySubmission.syncIndexes();
    console.log('syncIndexes result:', syncResult);

    const after = await PharmacySubmission.collection.indexes();
    console.log('PharmacySubmission indexes (after):', after.map((i) => i.name));

    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('Failed to sync PharmacySubmission indexes:', err);
    try {
      await mongoose.disconnect();
    } catch (e) {
      // ignore
    }
    process.exit(1);
  }
})();
