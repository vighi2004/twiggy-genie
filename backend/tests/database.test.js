import assert from 'node:assert/strict';
import { connectDatabase } from '../src/config/database.js';

async function main() {
  const previousUri = process.env.MONGODB_URI;
  delete process.env.MONGODB_URI;

  try {
    await assert.rejects(connectDatabase(), /MONGODB_URI is missing/);
    console.log('PASS: missing MongoDB URI is rejected without starting a connection.');
  } finally {
    if (previousUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = previousUri;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
