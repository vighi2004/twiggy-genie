import mongoose from 'mongoose';

export async function connectDatabase() {
  const uri = process.env.MONGODB_URI?.trim();

  if (!uri || uri.includes('<username>') || uri.includes('<password>')) {
    throw new Error('MONGODB_URI is missing or still uses the example placeholder.');
  }

  const timeout = Number.parseInt(
    process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS ?? '10000',
    10,
  );

  if (!Number.isInteger(timeout) || timeout < 1000) {
    throw new Error('MONGODB_SERVER_SELECTION_TIMEOUT_MS must be an integer of at least 1000.');
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: timeout });
}
