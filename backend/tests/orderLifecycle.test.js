import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Order from '../src/models/Order.js';
import { cancelOrder, getOrderDetail, getOrderHistory, trackOrder } from '../src/services/orderLifecycleService.js';
import { buildStatusSchedule } from '../src/services/orderPreviewService.js';

const owner = { _id: new mongoose.Types.ObjectId() }; const stranger = { _id: new mongoose.Types.ObjectId() };
const now = new Date('2030-01-01T00:00:00.000Z');
const orderBase = () => {
  const placedAt = new Date('2029-12-31T23:00:00.000Z');
  return { _id: new mongoose.Types.ObjectId(), userId: owner._id, restaurantId: 'R001', restaurantName: 'Test Kitchen', items: [{ dishId: 'D0001', name: 'Bowl', quantity: 2, unitPricePaise: 5000, lineTotalPaise: 10000, allergens: [], diet: 'veg' }], address: { addressId: new mongoose.Types.ObjectId(), line: 'Test Road', city: 'Mumbai', lat: 19, lng: 72 }, totalPaise: 10000, etaMinutes: 30, estimatedDeliveryAt: new Date(placedAt.getTime() + 1800000), status: 'PLACED', statusSchedule: buildStatusSchedule(placedAt, 30), statusHistory: [{ status: 'PLACED', at: placedAt }], placedAt, cancelledAt: null, createdAt: placedAt };
};
const orders = new Map();
function query(value) { return { lean: async () => value, sort() { return this; }, limit() { return this; } }; }
const original = { find: Order.find, findOne: Order.findOne, update: Order.findOneAndUpdate };
Order.find = ({ userId }) => query([...orders.values()].filter((order) => String(order.userId) === String(userId)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 100));
Order.findOne = ({ _id, userId }) => query([...orders.values()].find((order) => String(order._id) === String(_id) && String(order.userId) === String(userId)) ?? null);
Order.findOneAndUpdate = (filter, update) => {
  const order = [...orders.values()].find((item) => String(item._id) === String(filter._id) && String(item.userId) === String(filter.userId));
  if (!order) return query(null);
  const allowed = filter.status?.$in ? filter.status.$in.includes(order.status) : order.status === filter.status;
  if (!allowed) return query(null);
  Object.assign(order, update.$set ?? {});
  if (update.$push?.statusHistory) order.statusHistory.push(update.$push.statusHistory);
  return query(order);
};

try {
  const completed = orderBase();
  completed.statusSchedule = { acceptedAt: new Date('2029-12-31T23:00:01Z'), preparingAt: new Date('2029-12-31T23:00:02Z'), outForDeliveryAt: new Date('2029-12-31T23:00:03Z'), deliveredAt: new Date('2029-12-31T23:00:04Z') };
  orders.set(String(completed._id), completed);
  const tracked = await trackOrder(owner, String(completed._id), now);
  assert.equal(tracked.status, 'DELIVERED'); assert.equal(completed.statusHistory.length, 5);
  assert.equal(tracked.items[0].quantity, 2); assert.equal(tracked.total, 100); assert.equal(tracked.cancellation_eligible, false);
  const afterRestartStyleRead = await trackOrder(owner, String(completed._id), now);
  assert.equal(afterRestartStyleRead.status_history.length, 5, 'repeated reads must not duplicate persisted transitions');
  assert.equal((await getOrderDetail(owner, String(completed._id))).items[0].unit_price, 50);
  await assert.rejects(cancelOrder(owner, String(completed._id), now), (error) => error.code === 'ORDER_TERMINAL');

  const cancellable = orderBase(); orders.set(String(cancellable._id), cancellable);
  const cancelled = await cancelOrder(owner, String(cancellable._id), new Date('2029-12-31T23:00:00.000Z'));
  assert.equal(cancelled.status, 'CANCELLED'); assert.equal(cancelled.status_history.at(-1).status, 'CANCELLED');
  assert.equal(cancelled.eta_minutes, null); assert.equal(cancelled.estimated_delivery_at, null);
  assert.equal(cancelled.delivery_notice, 'Delivery cancelled.');
  assert.equal(cancelled.items[0].quantity, 2); assert.equal(cancelled.cancellation_eligible, undefined);
  await assert.rejects(trackOrder(owner, String(cancellable._id), now).then(() => cancelOrder(owner, String(cancellable._id), now)), (error) => error.code === 'ORDER_TERMINAL');
  await assert.rejects(getOrderDetail(stranger, String(cancellable._id)), (error) => error.code === 'ORDER_NOT_FOUND');
  await assert.rejects(trackOrder(owner, 'bad-id', now), (error) => error.code === 'INVALID_ORDER_ID');

  const dispatching = orderBase();
  dispatching.status = 'PREPARING'; dispatching.statusHistory.push({ status: 'ACCEPTED', at: new Date('2029-12-31T23:00:01Z') }, { status: 'PREPARING', at: new Date('2029-12-31T23:00:02Z') });
  dispatching.statusSchedule.outForDeliveryAt = now; dispatching.statusSchedule.deliveredAt = new Date(now.getTime() + 60000);
  orders.set(String(dispatching._id), dispatching);
  await assert.rejects(cancelOrder(owner, String(dispatching._id), now), (error) => error.code === 'CANCELLATION_NOT_ALLOWED');
  assert.equal(dispatching.status, 'OUT_FOR_DELIVERY');

  const racing = orderBase(); racing.status = 'PREPARING'; racing.statusHistory.push({ status: 'ACCEPTED', at: new Date('2029-12-31T23:00:01Z') }, { status: 'PREPARING', at: new Date('2029-12-31T23:00:02Z') });
  racing.statusSchedule.outForDeliveryAt = now; racing.statusSchedule.deliveredAt = new Date(now.getTime() + 60000); orders.set(String(racing._id), racing);
  const race = await Promise.allSettled([cancelOrder(owner, String(racing._id), now), trackOrder(owner, String(racing._id), now)]);
  assert.ok(race.some((result) => result.status === 'fulfilled')); assert.ok(['CANCELLED', 'OUT_FOR_DELIVERY'].includes(racing.status));
  assert.equal(racing.statusHistory.filter((entry) => entry.status === racing.status).length, 1, 'conditional transitions must append once');

  const immutable = orderBase(); assert.equal(Order.schema.path('items').options.immutable, true); assert.equal(Order.schema.path('totalPaise').options.immutable, true);
  assert.equal(immutable.items[0].unitPricePaise, 5000);
  const history = await getOrderHistory(owner); assert.ok(history.every((item) => item.simulated_delivery));
  console.log('PASS: durable status milestones, progression/history, cancellation boundary, terminal states, owner isolation, immutable snapshots and transition race protection');
} finally {
  Order.find = original.find; Order.findOne = original.findOne; Order.findOneAndUpdate = original.update;
}
