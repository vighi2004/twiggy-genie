import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Dish from '../models/Dish.js';
import Restaurant from '../models/Restaurant.js';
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
  const cancelled = order.status === 'CANCELLED';
  return {
    order_id: String(order._id), restaurant: { id: order.restaurantId, name: order.restaurantName },
    items: order.items.map((item) => ({ dish_id: item.dishId, name: item.name, quantity: item.quantity, unit_price: item.unitPricePaise / 100, line_total: item.lineTotalPaise / 100, allergens: item.allergens, diet: item.diet })),
    address: order.address, total: order.totalPaise / 100, currency: 'INR', eta_minutes: cancelled ? null : order.etaMinutes,
    estimated_delivery_at: cancelled ? null : order.estimatedDeliveryAt, status: order.status,
    status_history: order.statusHistory, placed_at: order.placedAt,
    simulated_delivery: true, delivery_notice: cancelled ? 'Delivery cancelled.' : 'Delivery status is simulated; no real restaurant, courier, payment, or delivery is involved.',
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

export async function getOrderPreferences(user) {
  const completedOrders = await Order.find({ userId: user._id, status: 'DELIVERED' })
    .select('restaurantId items totalPaise placedAt').sort({ placedAt: -1 }).limit(100).lean();
  if (!completedOrders.length) return { available: false, completed_order_count: 0 };

  const restaurantIds = [...new Set(completedOrders.map((order) => order.restaurantId))];
  const dishIds = [...new Set(completedOrders.flatMap((order) => order.items.map((item) => item.dishId)))];
  const [restaurants, dishes] = await Promise.all([
    Restaurant.find({ id: { $in: restaurantIds } }).select('id name cuisine').lean(),
    Dish.find({ id: { $in: dishIds } }).select('id restaurant_id name').lean(),
  ]);
  const restaurantsById = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));
  const dishesById = new Map(dishes.map((dish) => [dish.id, dish]));
  const cuisineCounts = new Map();
  const restaurantCounts = new Map();
  const dishCounts = new Map();

  for (const order of completedOrders) {
    const restaurant = restaurantsById.get(order.restaurantId);
    if (restaurant) {
      const cuisine = cuisineCounts.get(restaurant.cuisine) ?? 0;
      cuisineCounts.set(restaurant.cuisine, cuisine + 1);
      const restaurantCount = restaurantCounts.get(restaurant.id) ?? { restaurant, orders: 0 };
      restaurantCount.orders += 1;
      restaurantCounts.set(restaurant.id, restaurantCount);
    }
    for (const item of order.items) {
      const dish = dishesById.get(item.dishId);
      if (!dish || dish.restaurant_id !== order.restaurantId) continue;
      const count = dishCounts.get(dish.id) ?? { dish, orders: 0, quantity: 0 };
      count.orders += 1;
      count.quantity += item.quantity;
      dishCounts.set(dish.id, count);
    }
  }

  const rank = (left, right) => {
    const byFrequency = right.orders - left.orders;
    if (byFrequency) return byFrequency;
    const leftName = left.name ?? left.dish?.name ?? '';
    const rightName = right.name ?? right.dish?.name ?? '';
    return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
  };
  const cuisines = [...cuisineCounts].map(([name, orders]) => ({ name, orders }))
    .sort(rank).slice(0, 3);
  const favoriteRestaurants = [...restaurantCounts.values()].map(({ restaurant, orders }) => ({
    restaurant_id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine, orders,
  })).sort(rank).slice(0, 3);
  const favoriteDishes = [...dishCounts.values()].map(({ dish, orders, quantity }) => ({
    dish_id: dish.id, name: dish.name, restaurant_id: dish.restaurant_id,
    restaurant_name: restaurantsById.get(dish.restaurant_id)?.name ?? '', orders, quantity,
  })).sort(rank).slice(0, 5);

  const spends = completedOrders.map((order) => order.totalPaise / 100).filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = (fraction) => spends[Math.floor((spends.length - 1) * fraction)];
  const roundRupees = (amount) => Math.round(amount / 10) * 10;
  return {
    available: true,
    completed_order_count: completedOrders.length,
    cuisines,
    restaurants: favoriteRestaurants,
    dishes: favoriteDishes,
    typical_spend: { low: roundRupees(percentile(0.25)), high: roundRupees(percentile(0.75)),
      median: roundRupees(percentile(0.5)), currency: 'INR' },
  };
}

export async function getOrderDetail(user, orderId) {
  await ownedOrder(user, orderId);
  return publicOrder(await advanceOrderStatus(user, orderId));
}

export async function trackOrder(user, orderId, now = new Date()) {
  const order = await advanceOrderStatus(user, orderId, now);
  return {
    ...publicOrder(order),
    eta_minutes: order.status === 'DELIVERED' ? 0 : order.status === 'CANCELLED' ? null : order.etaMinutes,
    cancellation_eligible: ['PLACED', 'ACCEPTED', 'PREPARING'].includes(order.status),
  };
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
