import 'dotenv/config';
import app from './app.js';
import { connectDatabase } from './config/database.js';
import { validateJwtConfig } from './middleware/authenticate.js';

const port = Number(process.env.PORT ?? '5000');

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

try {
  validateJwtConfig();
  await connectDatabase();
  app.listen(port, () => {
    console.log(`Twiggy Genie API listening on port ${port}`);
  });
} catch {
  console.error('Startup configuration or MongoDB initialization failed. Check required environment values and Atlas network access. Server was not started.');
  process.exitCode = 1;
}
