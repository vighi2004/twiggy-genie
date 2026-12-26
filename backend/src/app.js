import cors from 'cors';
import express from 'express';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import healthRoutes from './routes/healthRoutes.js';
import authRoutes from './routes/authRoutes.js';
import profileRoutes from './routes/profileRoutes.js';
import evalRoutes from './routes/evalRoutes.js';
import restaurantRoutes from './routes/restaurantRoutes.js';
import cartRoutes from './routes/cartRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import groupOrderRoutes from './routes/groupOrderRoutes.js';
import recommendationRoutes from './routes/recommendationRoutes.js';
import dishRoutes from './routes/dishRoutes.js';

const app = express();

const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

for (const origin of allowedOrigins) {
  let parsed;
  try { parsed = new URL(origin); } catch { throw new Error('ALLOWED_ORIGINS must contain valid HTTP(S) origins.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
    throw new Error('ALLOWED_ORIGINS must contain origins without paths or trailing slashes.');
  }
}

app.use(cors({ origin: allowedOrigins.length ? allowedOrigins : false }));
app.use(express.json({ limit: '1mb' }));
app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/eval', evalRoutes);
app.use('/api/restaurants', restaurantRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/groups', groupOrderRoutes);
app.use('/api/recommendations', recommendationRoutes);
app.use('/api/dishes', dishRoutes);
app.use(notFound);
app.use(errorHandler);

export default app;
