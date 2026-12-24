import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Order from '../src/models/Order.js';
import orderRoutes from '../src/routes/orderRoutes.js';
import { createAccessToken } from '../src/middleware/authenticate.js';

process.env.JWT_SECRET = 'order-sse-test-secret-which-is-at-least-32-bytes';
process.env.JWT_ISSUER = 'twiggy-test';
process.env.JWT_AUDIENCE = 'twiggy-test-client';
process.env.JWT_EXPIRES_IN = '1h';
const ownerId = new mongoose.Types.ObjectId();
const otherId = new mongoose.Types.ObjectId();
const orderId = new mongoose.Types.ObjectId();
const ownerToken = createAccessToken(ownerId);
const otherToken = createAccessToken(otherId);
let reads = 0;
const order = {
  _id: orderId, userId: ownerId, restaurantId: 'R001', restaurantName: 'Test Kitchen',
  items: [{ dishId: 'D0001', name: 'Bowl', quantity: 2, unitPricePaise: 5000, lineTotalPaise: 10000, allergens: [], diet: 'veg' }],
  address: { line: 'Test Road', city: 'Pune' }, totalPaise: 10000, etaMinutes: 30,
  estimatedDeliveryAt: new Date(Date.now() + 1_800_000), status: 'PLACED',
  statusSchedule: { acceptedAt: new Date(Date.now() + 60_000), preparingAt: new Date(Date.now() + 120_000), outForDeliveryAt: new Date(Date.now() + 600_000), deliveredAt: new Date(Date.now() + 1_800_000) },
  statusHistory: [{ status: 'PLACED', at: new Date('2026-12-24T10:00:00Z') }], placedAt: new Date('2026-12-24T10:00:00Z'),
};
const originalUserFind = User.findById;
const originalOrderFind = Order.findOne;
User.findById = (id) => ({ select: async () => ({ _id: id }) });
Order.findOne = (filter) => ({ lean: async () => {
  reads += 1;
  return String(filter._id) === String(orderId) && String(filter.userId) === String(ownerId) ? order : null;
} });

const app = express();
app.use('/api/orders', orderRoutes);
app.use((error, _request, response, _next) => response.status(error.status || 500).json({ error: { code: error.code || 'ERROR', message: error.message } }));
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/orders/${orderId}`;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  const anonymous = await fetch(`${base}/events`);
  assert.equal(anonymous.status, 401, 'SSE route requires bearer auth');
  const foreign = await fetch(`${base}/events`, { headers: { Authorization: `Bearer ${otherToken}` } });
  assert.equal(foreign.status, 404, 'authenticated owner scope applies to SSE order IDs');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  const response = await fetch(`${base}/events`, { headers: { Authorization: `Bearer ${ownerToken}`, Accept: 'text/event-stream' }, signal: controller.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const first = decoder.decode((await reader.read()).value);
  assert.match(first, /data: /);
  assert.equal(JSON.parse(first.slice(first.indexOf('data: ') + 6).trim()).order.status, 'PLACED');
  const nextChunk = await reader.read();
  const next = decoder.decode(nextChunk.value);
  assert.match(next, /data: /, 'server sends the next canonical status snapshot');
  assert.equal(JSON.parse(next.slice(next.indexOf('data: ') + 6).trim()).order.order_id, String(orderId));
  clearTimeout(timeout);

  const readsAtDisconnect = reads;
  controller.abort();
  await delay(2300);
  assert.equal(reads, readsAtDisconnect, 'disconnect clears the server polling interval');
  console.log('PASS: authenticated SSE response, owner isolation, canonical event frames and disconnect cleanup');
} finally {
  User.findById = originalUserFind;
  Order.findOne = originalOrderFind;
  await new Promise((resolve) => server.close(resolve));
}
