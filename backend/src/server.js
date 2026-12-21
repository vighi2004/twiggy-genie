import 'dotenv/config';
import app from './app.js';
import { connectDatabase } from './config/database.js';

const port = Number.parseInt(process.env.PORT ?? '5000', 10);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

try {
  await connectDatabase();
  app.listen(port, () => {
    console.log(`Twiggy Genie API listening on port ${port}`);
  });
} catch {
  console.error('MongoDB connection failed. Check MONGODB_URI and Atlas network access. Server was not started.');
  process.exitCode = 1;
}
