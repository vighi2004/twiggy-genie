import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Order from '../src/models/Order.js';
import Dish from '../src/models/Dish.js';
import Restaurant from '../src/models/Restaurant.js';
import { getOrderPreferences } from '../src/services/orderLifecycleService.js';
import orderRoutes from '../src/routes/orderRoutes.js';
import { createAccessToken } from '../src/middleware/authenticate.js';

const alice = { _id: new mongoose.Types.ObjectId() };
const bob = { _id: new mongoose.Types.ObjectId() };
const history = [
  { userId: alice._id, status: 'DELIVERED', restaurantId: 'R001', totalPaise: 15000, items: [{ dishId: 'D0001', quantity: 1 }, { dishId: 'D9999', quantity: 4 }] },
  { userId: alice._id, status: 'DELIVERED', restaurantId: 'R001', totalPaise: 25000, items: [{ dishId: 'D0001', quantity: 2 }] },
  { userId: alice._id, status: 'DELIVERED', restaurantId: 'R002', totalPaise: 50000, items: [{ dishId: 'D0002', quantity: 1 }] },
  { userId: alice._id, status: 'CANCELLED', restaurantId: 'R002', totalPaise: 99000, items: [{ dishId: 'D0002', quantity: 8 }] },
];
const originals = { orderFind: Order.find, dishFind: Dish.find, restaurantFind: Restaurant.find, userFind: User.findById };
Order.find = (filter) => {
  assert.equal(String(filter.userId), String(alice._id));
  assert.equal(filter.status, 'DELIVERED');
  let limit = 100;
  return { select() { return this; }, sort() { return this; }, limit(value) { limit = value; return this; },
    lean: async () => history.filter((order) => String(order.userId) === String(filter.userId) && order.status === filter.status).slice(0, limit) };
};
Dish.find = ({ id }) => ({ select() { return this; }, lean: async () => [
  { id: 'D0001', restaurant_id: 'R001', name: 'Current Masala Dosa' },
  { id: 'D0002', restaurant_id: 'R002', name: 'Current Veg Biryani' },
].filter((dish) => id.$in.includes(dish.id)) });
Restaurant.find = ({ id }) => ({ select() { return this; }, lean: async () => [
  { id: 'R001', name: 'Dosa House', cuisine: 'South Indian' },
  { id: 'R002', name: 'Biryani House', cuisine: 'Biryani' },
].filter((restaurant) => id.$in.includes(restaurant.id)) });

try {
  const summary = await getOrderPreferences(alice);
  assert.equal(summary.available, true);
  assert.equal(summary.completed_order_count, 3);
  assert.deepEqual(summary.cuisines, [{ name: 'South Indian', orders: 2 }, { name: 'Biryani', orders: 1 }]);
  assert.equal(summary.dishes.length, 2, 'missing historical catalog IDs are excluded');
  assert.deepEqual(summary.dishes[0], { dish_id: 'D0001', name: 'Current Masala Dosa', restaurant_id: 'R001', restaurant_name: 'Dosa House', orders: 2, quantity: 3 });
  assert.deepEqual(summary.typical_spend, { low: 150, high: 250, median: 250, currency: 'INR' });
  assert.equal(JSON.stringify(summary).includes('address'), false);
  Order.find = () => ({ select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => [] });
  assert.deepEqual(await getOrderPreferences(bob), { available: false, completed_order_count: 0 });
  process.env.JWT_SECRET = 'preferences-test-secret-which-is-at-least-32-bytes';
  process.env.JWT_ISSUER = 'twiggy-test'; process.env.JWT_AUDIENCE = 'twiggy-test-client'; process.env.JWT_EXPIRES_IN = '1h';
  User.findById = (id) => ({ select: async () => ({ _id: new mongoose.Types.ObjectId(id) }) });
  Order.find = (filter) => ({ select() { return this; }, sort() { return this; }, limit() { return this; },
    lean: async () => history.filter((order) => String(order.userId) === String(filter.userId) && order.status === filter.status) });
  const app = express(); app.use('/api/orders', orderRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/orders/preferences`;
    const anonymous = await fetch(base);
    const aliceResponse = await fetch(base, { headers: { Authorization: `Bearer ${createAccessToken(alice._id)}` } });
    const bobResponse = await fetch(base, { headers: { Authorization: `Bearer ${createAccessToken(bob._id)}` } });
    assert.equal(anonymous.status, 401);
    assert.equal((await aliceResponse.json()).completed_order_count, 3);
    assert.deepEqual(await bobResponse.json(), { available: false, completed_order_count: 0 });
  } finally { await new Promise((resolve) => server.close(resolve)); }
  console.log('PASS: delivered-order preference aggregation, current catalog revalidation, owner scoping, spending summary, and empty history.');
} finally {
  Order.find = originals.orderFind; Dish.find = originals.dishFind; Restaurant.find = originals.restaurantFind; User.findById = originals.userFind;
}
