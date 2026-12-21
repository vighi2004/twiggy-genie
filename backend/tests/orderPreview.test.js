import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import app from '../src/app.js';
import Cart from '../src/models/Cart.js';
import Confirmation from '../src/models/Confirmation.js';
import Dish from '../src/models/Dish.js';
import Order, { ORDER_STATUSES } from '../src/models/Order.js';
import Restaurant from '../src/models/Restaurant.js';
import User from '../src/models/User.js';
import { confirmationExpired, snapshotDigest } from '../src/services/orderPreviewService.js';

process.env.JWT_SECRET = 'order-preview-test-secret-at-least-32-characters';
process.env.JWT_ISSUER = 'twiggy-order-tests'; process.env.JWT_AUDIENCE = 'twiggy-test-client'; process.env.JWT_EXPIRES_IN = '1h';

assert.deepEqual(ORDER_STATUSES, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']);
const ownerId = new mongoose.Types.ObjectId(); const strangerId = new mongoose.Types.ObjectId(); const addressId = new mongoose.Types.ObjectId();
const owner = { _id: ownerId, city: 'Mumbai', dietaryPreference: 'veg', allergens: ['peanut'], defaultBudget: 2500, profileVersion: 3, defaultAddressId: addressId, deliveryAddresses: [{ _id: addressId, line: '1 Test Road', city: 'Mumbai', lat: 19, lng: 72.5 }] };
let cart = { _id: new mongoose.Types.ObjectId(), userId: ownerId, restaurantId: 'R001', version: 8, items: [{ dishId: 'D0001', quantity: 2 }] };
const restaurant = { id: 'R001', name: 'Mumbai Kitchen', city: 'Mumbai', is_open: true, lat: 19, lng: 72 };
const dish = { id: 'D0001', restaurant_id: 'R001', name: 'Veg Bowl', veg_type: 'veg', jain_friendly: true, allergens: ['dairy'], price: 400, prep_minutes: 35 };
const saved = [];
const originals = { user: User.findById, cart: Cart.findOne, restaurant: Restaurant.findOne, dish: Dish.find, create: Confirmation.create };
User.findById = (id) => ({ select: async () => String(id) === String(ownerId) ? owner : { ...owner, _id: strangerId } });
Cart.findOne = ({ userId }) => ({ lean: async () => String(userId) === String(ownerId) ? cart : null });
Restaurant.findOne = () => ({ lean: async () => restaurant });
Dish.find = () => ({ lean: async () => [dish] });
Confirmation.create = async (record) => { saved.push(record); return record; };
const server = app.listen(0); await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
async function request(path, token) { const response = await fetch(`${base}${path}`, { method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, body: '{}' }); return { status: response.status, body: await response.json() }; }
try {
  const { createAccessToken } = await import('../src/middleware/authenticate.js');
  const token = createAccessToken(ownerId); const otherToken = createAccessToken(strangerId);
  assert.equal((await request('/api/orders/preview')).status, 401);
  let result = await request('/api/orders/preview', token);
  assert.equal(result.status, 200);
  assert.equal(result.body.preview.total, 800); assert.equal(result.body.preview.eta_minutes, 193);
  assert.equal(result.body.preview.confirmed, false); assert.equal(result.body.preview.placed, false);
  assert.equal(result.body.preview.additional_approval_required, false);
  const confirmation = saved.at(-1);
  assert.equal(confirmation.userId, ownerId); assert.equal(confirmation.cartVersion, 8); assert.equal(confirmation.profileVersion, 3);
  assert.equal(confirmation.snapshot.items[0].unitPricePaise, 40000);
  assert.equal(confirmation.snapshotHash, snapshotDigest(confirmation.snapshot));
  assert.notEqual(confirmation.snapshotHash, snapshotDigest({ ...confirmation.snapshot, totalPaise: 1 }));
  assert.equal(confirmation.id.length >= 40, true);
  assert.equal(confirmationExpired(confirmation, new Date(confirmation.expiresAt.getTime() - 1)), false);
  assert.equal(confirmationExpired(confirmation, confirmation.expiresAt), true);
  assert.equal((await request('/api/orders/preview', otherToken)).status, 409);
  cart = { ...cart, items: [] }; assert.equal((await request('/api/orders/preview', token)).body.error.code, 'EMPTY_CART');
  cart = { ...cart, items: [{ dishId: 'D0001', quantity: 1 }] };
  restaurant.is_open = false; assert.equal((await request('/api/orders/preview', token)).body.error.code, 'RESTAURANT_CLOSED'); restaurant.is_open = true;
  owner.deliveryAddresses[0].city = 'Pune'; assert.equal((await request('/api/orders/preview', token)).body.error.code, 'INVALID_DELIVERY_ADDRESS'); owner.deliveryAddresses[0].city = 'Mumbai';
  dish.veg_type = 'nonveg'; assert.equal((await request('/api/orders/preview', token)).body.error.code, 'DIET_VIOLATION'); dish.veg_type = 'veg';
  dish.allergens = ['peanut']; assert.equal((await request('/api/orders/preview', token)).body.error.code, 'ALLERGEN_VIOLATION'); dish.allergens = ['dairy'];
  owner.defaultBudget = 399; assert.equal((await request('/api/orders/preview', token)).body.error.code, 'BUDGET_EXCEEDED'); owner.defaultBudget = 2500;
  dish.price = 2100; result = await request('/api/orders/preview', token);
  assert.equal(result.body.preview.additional_approval_required, true); assert.equal(saved.at(-1).highValueApprovalRequired, true);
  const emptyOrder = new Order({ userId: ownerId, confirmationId: 'example', restaurantId: 'R001', restaurantName: 'x', items: [], address: { addressId, line: 'x', city: 'Mumbai', lat: 19, lng: 72 }, totalPaise: 1, etaMinutes: 1, estimatedDeliveryAt: new Date(), placedAt: new Date() });
  assert.ok(emptyOrder.validateSync());
  console.log('PASS: order schema states; protected preview validation, owner isolation, secure version/snapshot binding, expiry boundary, authoritative prices/selected-dish ETA, and high-value flag');
} finally {
  User.findById = originals.user; Cart.findOne = originals.cart; Restaurant.findOne = originals.restaurant; Dish.find = originals.dish; Confirmation.create = originals.create;
  await new Promise((resolve) => server.close(resolve));
}
