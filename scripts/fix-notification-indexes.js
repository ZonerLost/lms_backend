/**
 * Script to fix notification indexes
 * Run this once to drop old indexes and let Mongoose recreate the new ones
 * 
 * Usage: node backend/scripts/fix-notification-indexes.js
 */

const path = require('path');

// Load environment variables (try multiple paths)
require('dotenv').config(); // Try from current directory
if (!process.env.MONGODB_URI) {
  // Try from project root (when running from root: F:\Lms)
  require('dotenv').config({ path: path.join(__dirname, '../../.env') });
}
if (!process.env.MONGODB_URI) {
  // Try from backend directory (when running from backend: F:\Lms\backend)
  require('dotenv').config({ path: path.join(__dirname, '../.env') });
}

const mongoose = require('mongoose');
// Adjust path based on where script is run from
const LearnerNotification = require(path.join(__dirname, '../models/LearnerNotification'));

async function fixIndexes() {
  try {
    // Check if MongoDB URI is available
    const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI;
    if (!mongoUri) {
      console.error('\n❌ Error: MONGODB_URI or MONGO_URI not found in environment variables.');
      console.error('\nPlease check:');
      console.error('  1. Your .env file exists in the project root (F:\\Lms\\.env)');
      console.error('  2. It contains either MONGODB_URI or MONGO_URI');
      console.error('  3. The variable name matches exactly (case-sensitive)');
      console.error('\nExample .env content:');
      console.error('  MONGODB_URI=mongodb://localhost:27017/lms');
      console.error('  OR');
      console.error('  MONGO_URI=mongodb://localhost:27017/lms');
      process.exit(1);
    }

    console.log('Connecting to MongoDB...');
    // Connect to MongoDB
    await mongoose.connect(mongoUri, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    });
    console.log('✓ Connected to MongoDB');

    const collection = mongoose.connection.db.collection('learnernotifications');

    // List all existing indexes
    const existingIndexes = await collection.indexes();
    console.log('\nExisting indexes:');
    existingIndexes.forEach(idx => {
      console.log(`  - ${idx.name}: ${JSON.stringify(idx.key)}`);
    });

    // Drop old indexes that might conflict
    const indexesToDrop = [
      'learnerId_1_courseId_1_type_1',
      'courseId_1_type_1_itemId_1',
      'learnerId_1', // Simple index on learnerId if it exists
    ];

    console.log('\nDropping old indexes...');
    for (const indexName of indexesToDrop) {
      try {
        await collection.dropIndex(indexName);
        console.log(`  ✓ Dropped index: ${indexName}`);
      } catch (err) {
        if (err.code === 27) {
          // Index doesn't exist, that's fine
          console.log(`  - Index doesn't exist: ${indexName}`);
        } else {
          console.error(`  ✗ Error dropping ${indexName}:`, err.message);
        }
      }
    }

    // Let Mongoose create the new indexes
    console.log('\nCreating new indexes...');
    await LearnerNotification.createIndexes();
    console.log('  ✓ New indexes created');

    // List indexes again to verify
    const newIndexes = await collection.indexes();
    console.log('\nNew indexes:');
    newIndexes.forEach(idx => {
      console.log(`  - ${idx.name}: ${JSON.stringify(idx.key)}`);
      if (idx.partialFilterExpression) {
        console.log(`    Partial filter: ${JSON.stringify(idx.partialFilterExpression)}`);
      }
    });

    console.log('\n✓ Index fix completed successfully!');
    process.exit(0);
  } catch (error) {
    console.error('Error fixing indexes:', error);
    process.exit(1);
  }
}

fixIndexes();

