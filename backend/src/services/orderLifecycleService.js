import mongoose from 'mongoose';
import Order from '../models/Order.js';
import { buildStatusSchedule } from './orderPreviewService.js';

const fail = (status, code, message) => { const error = new Error(message); error.status = status; error.code = code; throw error; };
const nextStatus = { PLACED: ['ACCEPTED', 'acceptedAt'], ACCEPTED: ['PREPARING', 'preparingAt'], PREPARING: ['OUT_FOR_DELIVERY', 'outForDeliveryAt'], OUT_FOR_DELIVERY: ['DELIVERED', 'deliveredAt'] };
const terminal = new Set(['DELIVERED', 'CANCELLED']);

function validId(orderId) {
  if (!mongoose.isValidObjectId(orderId)) fail(400, 'INVALID_ORDER_ID', 'order_id must be a valid order identifier.');
  return new mongoose.Types.ObjectId(orderId);
}
async function ownedOrder(user, orderId) {
  const _id = validId(orderId);
  const order = await Order.findOne({ _id, userId: user._id }).lean();
  if (!order) fail(404, 'ORDER_NOT_FOUND', 'Order was not found for this user.');
  return order;
}
function statusSchedule(order) {
  if (order.statusSchedule) return order.statusSchedule;
  // Backfill behavior for pre-schedule orders: milestones remain deterministic from persisted placedAt.
  return buildStatusSchedule(order.placedAt, order.etaMinutes);
}
function publicOrder(order) {
  return {
    order_id: String(order._id), restaurant: { id: order.restaurantId, name: order.restaurantName },
    items: order.items.map((item) => ({ dish_id: item.dishId, name: item.name, quantity: item.quantity, unit_price: item.unitPricePaise / 100, line_total: item.lineTotalPaise / 100, allergens: item.allergens, diet: item.diet })),
    address: order.address, total: order.totalPaise / 100, currency: 'INR', eta_minutes: order.etaMinutes,
    estimated_delivery_at: order.estimatedDeliveryAt, status: order.status,
    status_history: order.statusHistory, placed_at: order.placedAt,
    simulated_delivery: true, delivery_notice: 'Delivery status is simulated; no real restaurant, courier, payment, or delivery is involved.',
  };
}

export async function advanceOrderStatus(user, orderId, now = new Date()) {
  const _id = validId(orderId);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const order = await Order.findOne({ _id, userId: user._id }).lean();
    if (!order) fail(404, 'ORDER_NOT_FOUND', 'Order was not found for this user.');
    if (terminal.has(order.status)) return order;
    const next = nextStatus[order.status];
    if (!next) fail(409, 'INVALID_ORDER_TRANSITION', 'Order status cannot advance from its current state.');
    const [newStatus, milestone] = next;
    if (now < statusSchedule(order)[milestone]) return order;
    const transitioned = await Order.findOneAndUpdate(
      { _id, userId: user._id, status: order.status },
      { $set: { status: newStatus }, $push: { statusHistory: { status: newStatus, at: now } } },
      { new: true, runValidators: true },
    ).lean();
    if (!transitioned) continue;
  }
  const current = await Order.findOne({ _id, userId: user._id }).lean();
  if (!current) fail(404, 'ORDER_NOT_FOUND', 'Order was not found for this user.');
  return current;
}

export async function getOrderHistory(user) {
  const orders = await Order.find({ userId: user._id }).sort({ createdAt: -1 }).limit(100).lean();
  const current = [];
  for (const order of orders) current.push(await advanceOrderStatus(user, order._id));
  return current.map(publicOrder);
}

export async function getOrderDetail(user, orderId) {
  await ownedOrder(user, orderId);
  return publicOrder(await advanceOrderStatus(user, orderId));
}

export async function trackOrder(user, orderId, now = new Date()) {
  const order = await advanceOrderStatus(user, orderId, now);
  return { order_id: String(order._id), status: order.status, eta_minutes: order.status === 'DELIVERED' ? 0 : order.etaMinutes, estimated_delivery_at: order.estimatedDeliveryAt, status_history: order.statusHistory, simulated_delivery: true, delivery_notice: 'This is a simulated order status, not real-time delivery tracking.' };
}

export async function cancelOrder(user, orderId, now = new Date()) {
  const _id = validId(orderId);
  const current = await advanceOrderStatus(user, orderId, now);
  if (terminal.has(current.status)) fail(409, 'ORDER_TERMINAL', 'Delivered or cancelled orders are terminal.');
  if (current.status === 'OUT_FOR_DELIVERY') fail(409, 'CANCELLATION_NOT_ALLOWED', 'Orders cannot be cancelled after they are out for delivery.');
  const cancelled = await Order.findOneAndUpdate(
    { _id, userId: user._id, status: { $in: ['PLACED', 'ACCEPTED', 'PREPARING'] } },
    { $set: { status: 'CANCELLED', cancelledAt: now }, $push: { statusHistory: { status: 'CANCELLED', at: now } } },
    { new: true, runValidators: true },
  ).lean();
  if (!cancelled) {
    const latest = await ownedOrder(user, orderId);
    if (terminal.has(latest.status)) fail(409, 'ORDER_TERMINAL', 'Delivered or cancelled orders are terminal.');
    fail(409, 'CANCELLATION_NOT_ALLOWED', 'Order advanced to a stage that cannot be cancelled.');
  }
  return publicOrder(cancelled);
}
