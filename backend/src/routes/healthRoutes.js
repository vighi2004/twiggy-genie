import { Router } from 'express';
import mongoose from 'mongoose';

const router = Router();

router.get('/', (request, response) => {
  response.status(200).json({ status: 'ok' });
});

router.get('/live', (request, response) => {
  response.status(200).json({ status: 'ok' });
});

router.get('/ready', (request, response) => {
  const ready = mongoose.connection.readyState === 1;
  response.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready' });
});

export default router;
