import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Cart from '../src/models/Cart.js';
import Confirmation from '../src/models/Confirmation.js';
import Dish from '../src/models/Dish.js';
import Order from '../src/models/Order.js';
import Restaurant from '../src/models/Restaurant.js';
import User from '../src/models/User.js';
import { approveHighValueOrder, placeOrder, previewOrder } from '../src/services/orderPreviewService.js';

const userId = new mongoose.Types.ObjectId(); const strangerId = new mongoose.Types.ObjectId(); const addressId = new mongoose.Types.ObjectId();
const user = { _id: userId, city: 'Mumbai', dietaryPreference: 'veg', allergens: [], defaultBudget: 100000, profileVersion: 2, defaultAddressId: addressId, deliveryAddresses: [{ _id: addressId, line: '1 Unit Test Road', city: 'Mumbai', lat: 19, lng: 72.5 }] };
let cart = { _id: new mongoose.Types.ObjectId(), userId, restaurantId: 'R001', version: 1, items: [{ dishId: 'D0001', quantity: 1 }] };
const restaurant = { id: 'R001', name: 'Test Kitchen', city: 'Mumbai', is_open: true, lat: 19, lng: 72 };
const dish = { id: 'D0001', restaurant_id: 'R001', name: 'Test Bowl', veg_type: 'veg', jain_friendly: true, allergens: [], price: 2100, prep_minutes: 20 };
const confirmations = new Map(); const orders = [];
const originals = { user: User.findById, cart: Cart.findOne, cartUpdate: Cart.findOneAndUpdate, restaurant: Restaurant.findOne, dish: Dish.find, confirmCreate: Confirmation.create, confirmFind: Confirmation.findOne, confirmUpdate: Confirmation.findOneAndUpdate, orderCreate: Order.create, startSession: mongoose.startSession };
function query(value) { return { session() { return this; }, lean: async () => value, select: async () => value }; }
User.findById = () => query(user);
Cart.findOne = () => query(cart);
Cart.findOneAndUpdate = async (filter) => {
  if (String(filter._id) !== String(cart._id) || filter.version !== cart.version) return null;
  cart = { ...cart, items: [], restaurantId: null, version: cart.version + 1 }; return cart;
};
Restaurant.findOne = () => query(restaurant);
Dish.find = () => query([dish]);
Confirmation.create = async (record) => { const saved = { ...record, _id: new mongoose.Types.ObjectId() }; confirmations.set(record.id, saved); return saved; };
Confirmation.findOne = ({ id, userId: requestedUser }) => query([...confirmations.values()].find((item) => item.id === id && String(item.userId) === String(requestedUser)) ?? null);
Confirmation.findOneAndUpdate = async (filter, update) => {
  const saved = [...confirmations.values()].find((item) => String(item._id) === String(filter._id) && String(item.userId) === String(filter.userId));
  if (!saved || saved.consumedAt || (filter.highValueApprovedAt === null && saved.highValueApprovedAt) || (filter.expiresAt && saved.expiresAt <= filter.expiresAt.$gt)) return null;
  Object.assign(saved, update.$set); return saved;
};
Order.create = async ([record]) => { const result = { ...record, _id: new mongoose.Types.ObjectId() }; orders.push(result); return [result]; };
mongoose.startSession = async () => ({
  async withTransaction(callback) {
    const beforeCart = { ...cart, items: cart.items.map((item) => ({ ...item })) };
    const beforeConfirmations = new Map([...confirmations].map(([key, value]) => [key, { ...value }])); const orderCount = orders.length;
    try { await callback(); } catch (error) { cart = beforeCart; confirmations.clear(); for (const [key, value] of beforeConfirmations) confirmations.set(key, value); orders.length = orderCount; throw error; }
  }, async endSession() {},
});

try {
  const highPreview = await previewOrder(user);
  assert.equal(highPreview.high_value, true);
  await assert.rejects(placeOrder(user, highPreview.confirmation_id), (error) => error.code === 'HIGH_VALUE_APPROVAL_REQUIRED');
  const beforeApprovalVersion = cart.version;
  const approval = await approveHighValueOrder(user, highPreview.confirmation_id);
  assert.equal(approval.approved, true); assert.equal(confirmations.get(highPreview.confirmation_id).highValueApprovedAt instanceof Date, true);
  const placed = await placeOrder(user, highPreview.confirmation_id);
  assert.equal(placed.status, 'PLACED'); assert.equal(placed.total, 2100); assert.equal(cart.items.length, 0); assert.equal(cart.version, beforeApprovalVersion + 1);
  assert.equal(placed.items[0].quantity, 1); assert.equal(placed.items[0].unit_price, 2100);
  assert.equal(placed.status_history[0].status, 'PLACED'); assert.equal(placed.cancellation_eligible, true);
  assert.equal(confirmations.get(highPreview.confirmation_id).consumedAt instanceof Date, true); assert.equal(orders.length, 1);
  await assert.rejects(placeOrder(user, highPreview.confirmation_id), (error) => error.code === 'CONFIRMATION_CONSUMED');

  cart = { ...cart, version: cart.version + 1, restaurantId: 'R001', items: [{ dishId: 'D0001', quantity: 1 }] };
  const expiredPreview = await previewOrder(user); confirmations.get(expiredPreview.confirmation_id).expiresAt = new Date(Date.now() - 1);
  await assert.rejects(placeOrder(user, expiredPreview.confirmation_id), (error) => error.code === 'CONFIRMATION_EXPIRED');
  await assert.rejects(placeOrder({ ...user, _id: strangerId }, expiredPreview.confirmation_id), (error) => error.code === 'CONFIRMATION_NOT_FOUND');

  const stalePreview = await previewOrder(user); cart = { ...cart, version: cart.version + 1 };
  await assert.rejects(placeOrder(user, stalePreview.confirmation_id), (error) => error.code === 'CONFIRMATION_STALE');

  cart = { ...cart, version: cart.version + 1, items: [{ dishId: 'D0001', quantity: 1 }], restaurantId: 'R001' };
  dish.price = 100;
  const rollbackPreview = await previewOrder(user); const unchangedCart = { ...cart, items: cart.items.map((item) => ({ ...item })) };
  Order.create = async () => { throw new Error('simulated order insert failure'); };
  await assert.rejects(placeOrder(user, rollbackPreview.confirmation_id), /simulated order insert failure/);
  assert.deepEqual(cart.items, unchangedCart.items); assert.equal(cart.version, unchangedCart.version);
  assert.equal(confirmations.get(rollbackPreview.confirmation_id).consumedAt, null);
  console.log('PASS: persisted high-value approval gate, successful placement, replay, stale/expired/foreign confirmation rejection, and transaction rollback invariants');
} finally {
  User.findById = originals.user; Cart.findOne = originals.cart; Cart.findOneAndUpdate = originals.cartUpdate;
  Restaurant.findOne = originals.restaurant; Dish.find = originals.dish; Confirmation.create = originals.confirmCreate;
  Confirmation.findOne = originals.confirmFind; Confirmation.findOneAndUpdate = originals.confirmUpdate; Order.create = originals.orderCreate; mongoose.startSession = originals.startSession;
}
