import { createHash, randomBytes } from 'node:crypto';
import Cart from '../models/Cart.js';
import Confirmation from '../models/Confirmation.js';
import Dish from '../models/Dish.js';
import Order from '../models/Order.js';
import Restaurant from '../models/Restaurant.js';
import User from '../models/User.js';
import mongoose from 'mongoose';
import { estimatedDeliveryMinutes, haversineDistanceKm, validCoordinates } from '../utils/geo.js';

const fail = (status, code, message) => { const error = new Error(message); error.status = status; error.code = code; throw error; };
const expiresInMs = 5 * 60 * 1000;
function configuredMs(name, fallback) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < 0 || Number(value) > 86400000) throw new Error(`${name} must be an integer from 0 to 86400000.`);
  return Number(value);
}
export function buildStatusSchedule(placedAt, etaMinutes) {
  const etaMs = etaMinutes * 60_000;
  const accepted = Math.max(configuredMs('ORDER_SIM_MIN_ACCEPTED_MS', 5000), Math.ceil(etaMs * 0.1));
  const preparing = Math.max(configuredMs('ORDER_SIM_MIN_PREPARING_MS', 15000), Math.ceil(etaMs * 0.25), accepted + 1);
  const outForDelivery = Math.max(configuredMs('ORDER_SIM_MIN_OUT_FOR_DELIVERY_MS', 45000), Math.ceil(etaMs * 0.65), preparing + 1);
  const delivered = Math.max(configuredMs('ORDER_SIM_MIN_DELIVERED_MS', 90000), etaMs, outForDelivery + 1);
  return { acceptedAt: new Date(placedAt.getTime() + accepted), preparingAt: new Date(placedAt.getTime() + preparing), outForDeliveryAt: new Date(placedAt.getTime() + outForDelivery), deliveredAt: new Date(placedAt.getTime() + delivered) };
}
export const confirmationExpired = (confirmation, now = new Date()) => confirmation.expiresAt.getTime() <= now.getTime();
export const snapshotDigest = (snapshot) => createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');

function checkDish(dish, user) {
  if (user.dietaryPreference === 'veg' && dish.veg_type !== 'veg') fail(409, 'DIET_VIOLATION', 'Dish does not meet the user’s vegetarian restriction.');
  if (user.dietaryPreference === 'jain' && (dish.veg_type !== 'veg' || dish.jain_friendly !== true)) fail(409, 'DIET_VIOLATION', 'Dish is not verified as Jain-friendly.');
  if (user.dietaryPreference === 'eggetarian' && !['veg', 'egg'].includes(dish.veg_type)) fail(409, 'DIET_VIOLATION', 'Dish does not meet the user’s eggetarian restriction.');
  const tags = dish.allergens;
  if (!Array.isArray(tags)) fail(409, 'ALLERGEN_DATA_UNAVAILABLE', 'Dish allergen information is incomplete.');
  if ((user.allergens ?? []).some((allergen) => tags.includes(allergen))) fail(409, 'ALLERGEN_VIOLATION', 'Dish contains an allergen on the user’s profile.');
}

function withSession(query, session) { return session ? query.session(session) : query; }
async function lean(query, session) { return withSession(query, session).lean(); }

export async function buildCurrentSnapshot(user, cart, session) {
  if (!cart || !cart.items?.length) fail(409, 'EMPTY_CART', 'Add at least one dish before previewing an order.');
  const restaurant = await lean(Restaurant.findOne({ id: cart.restaurantId }), session);
  if (!restaurant) fail(409, 'RESTAURANT_UNAVAILABLE', 'The cart restaurant is no longer available.');
  if (!restaurant.is_open) fail(409, 'RESTAURANT_CLOSED', 'The cart restaurant is closed.');
  if (restaurant.city !== user.city) fail(409, 'RESTAURANT_CITY_MISMATCH', 'Restaurant is outside the user’s delivery city.');
  const address = user.deliveryAddresses?.find((item) => String(item._id) === String(user.defaultAddressId));
  if (!address || address.city !== user.city || !address.line?.trim() || !validCoordinates(address)) fail(409, 'INVALID_DELIVERY_ADDRESS', 'Select a valid delivery address in your profile city.');
  const dishes = await lean(Dish.find({ id: { $in: cart.items.map(({ dishId }) => dishId) } }), session);
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  let totalPaise = 0;
  const items = cart.items.map(({ dishId, quantity }) => {
    const dish = byId.get(dishId);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99 || !dish || dish.restaurant_id !== restaurant.id) fail(409, 'CART_ITEM_INVALID', 'A cart item is invalid or no longer available.');
    checkDish(dish, user);
    const unitPricePaise = dish.price * 100;
    const lineTotalPaise = unitPricePaise * quantity;
    totalPaise += lineTotalPaise;
    return { dishId: dish.id, name: dish.name, quantity, unitPricePaise, lineTotalPaise, allergens: [...dish.allergens], diet: dish.veg_type, jainFriendly: dish.jain_friendly, prepMinutes: dish.prep_minutes };
  });
  if (!Number.isInteger(user.defaultBudget) || totalPaise > user.defaultBudget * 100) fail(409, 'BUDGET_EXCEEDED', `Cart total ₹${totalPaise / 100} exceeds the profile budget ₹${user.defaultBudget}.`);
  const distanceKm = validCoordinates(restaurant) ? haversineDistanceKm(address, restaurant) : null;
  const distanceEta = distanceKm === null ? null : estimatedDeliveryMinutes(Math.max(...items.map((item) => item.prepMinutes)), distanceKm);
  if (!Number.isInteger(distanceEta) || distanceEta < 1) fail(409, 'ETA_UNAVAILABLE', 'Delivery ETA cannot be calculated for this address and restaurant.');
  const snapshot = {
    restaurantId: restaurant.id, restaurantName: restaurant.name, items,
    address: { addressId: String(address._id), line: address.line, city: address.city, lat: address.lat, lng: address.lng },
    totalPaise, etaMinutes: distanceEta,
  };
  return snapshot;
}

export async function validateContributionItems(user, restaurantId, items, session, { enforceMemberCity = true } = {}) {
  if (!Array.isArray(items) || !items.length) return { subtotalPaise: 0, items: [] };
  const restaurant = await lean(Restaurant.findOne({ id: restaurantId }), session);
  if (!restaurant || !restaurant.is_open) fail(409, 'RESTAURANT_CLOSED', 'The selected restaurant is not currently available.');
  if (enforceMemberCity && restaurant.city !== user.city) fail(409, 'RESTAURANT_CITY_MISMATCH', 'The selected restaurant is outside this member’s delivery city.');
  const quantities = new Map();
  for (const item of items) {
    if (!item || typeof item.dishId !== 'string' || !/^D\d{4}$/.test(item.dishId)
        || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) {
      fail(400, 'INVALID_GROUP_CONTRIBUTION', 'Group contributions need a current dish ID and a quantity from 1 to 99.');
    }
    quantities.set(item.dishId, (quantities.get(item.dishId) ?? 0) + item.quantity);
    if (quantities.get(item.dishId) > 99) fail(400, 'INVALID_QUANTITY', 'Combined dish quantity cannot exceed 99.');
  }
  const dishes = await lean(Dish.find({ id: { $in: [...quantities.keys()] } }), session);
  const byId = new Map(dishes.map((dish) => [dish.id, dish]));
  let subtotalPaise = 0;
  const canonicalItems = [...quantities].map(([dishId, quantity]) => {
    const dish = byId.get(dishId);
    if (!dish || dish.restaurant_id !== restaurantId) fail(409, 'DISH_NOT_AVAILABLE', 'A contributed dish is no longer in this restaurant’s menu.');
    checkDish(dish, user);
    const lineTotalPaise = dish.price * 100 * quantity;
    subtotalPaise += lineTotalPaise;
    return { dishId, quantity, unitPricePaise: dish.price * 100, lineTotalPaise };
  });
  if (!Number.isInteger(user.defaultBudget) || subtotalPaise > user.defaultBudget * 100) {
    fail(409, 'BUDGET_EXCEEDED', 'This member’s group contribution exceeds their current budget.');
  }
  return { subtotalPaise, items: canonicalItems };
}

export async function previewOrder(user, now = new Date()) {
  const cart = await Cart.findOne({ userId: user._id }).lean();
  const snapshot = await buildCurrentSnapshot(user, cart);
  const { items, totalPaise, etaMinutes: distanceEta } = snapshot;
  const snapshotHash = snapshotDigest(snapshot);
  const id = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + expiresInMs);
  const highValue = totalPaise > 200000;
  await Confirmation.create({
    id, userId: user._id, cartId: cart._id, cartVersion: cart.version, profileVersion: user.profileVersion ?? 0,
    snapshotHash, snapshot, expiresAt, consumedAt: null, highValue, highValueApprovalRequired: highValue,
  });
  return {
    confirmation_id: id, cart_version: cart.version, items: items.map(({ dishId, name, quantity, unitPricePaise, lineTotalPaise }) => ({ dish_id: dishId, name, quantity, unit_price: unitPricePaise / 100, line_total: lineTotalPaise / 100 })),
    restaurant: { id: snapshot.restaurantId, name: snapshot.restaurantName }, address: snapshot.address,
    total: totalPaise / 100, currency: 'INR', eta_minutes: distanceEta,
    expires_at: expiresAt.toISOString(), high_value: highValue, additional_approval_required: highValue,
    confirmed: false, placed: false,
  };
}

function checkConfirmation(confirm, user, cart, now) {
  if (!confirm) fail(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation was not found for this user.');
  if (confirmationExpired(confirm, now)) fail(409, 'CONFIRMATION_EXPIRED', 'Confirmation expired; request a fresh preview.');
  if (confirm.consumedAt) fail(409, 'CONFIRMATION_CONSUMED', 'Confirmation has already been used.');
  if (!cart || String(cart._id) !== String(confirm.cartId) || cart.version !== confirm.cartVersion || (user.profileVersion ?? 0) !== confirm.profileVersion) {
    fail(409, 'CONFIRMATION_STALE', 'Cart or profile changed; request a fresh preview.');
  }
}

async function getOwnedConfirmation(id, userId, session) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{40,128}$/.test(id)) fail(400, 'INVALID_CONFIRMATION', 'A valid confirmation ID is required.');
  return lean(Confirmation.findOne({ id, userId }), session);
}

async function revalidateConfirmation(confirm, user, cart, now, session) {
  checkConfirmation(confirm, user, cart, now);
  const snapshot = await buildCurrentSnapshot(user, cart, session);
  if (snapshotDigest(snapshot) !== confirm.snapshotHash || snapshotDigest(confirm.snapshot) !== confirm.snapshotHash) {
    fail(409, 'CONFIRMATION_STALE', 'Catalog, address, or order details changed; request a fresh preview.');
  }
  if (confirm.highValue !== (snapshot.totalPaise > 200000) || confirm.highValueApprovalRequired !== (snapshot.totalPaise > 200000)) {
    fail(409, 'CONFIRMATION_STALE', 'Confirmation approval requirements no longer match the preview.');
  }
  return snapshot;
}

export async function approveHighValueOrder(user, confirmationId, now = new Date()) {
  const confirm = await getOwnedConfirmation(confirmationId, user._id);
  if (!confirm) fail(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation was not found for this user.');
  if (!confirm.highValueApprovalRequired || confirm.snapshot.totalPaise <= 200000) fail(409, 'HIGH_VALUE_APPROVAL_NOT_REQUIRED', 'This confirmation does not require high-value approval.');
  const cart = await Cart.findOne({ userId: user._id }).lean();
  await revalidateConfirmation(confirm, user, cart, now);
  if (confirm.highValueApprovedAt) return { confirmation_id: confirm.id, approved: true };
  const updated = await Confirmation.findOneAndUpdate(
    { _id: confirm._id, userId: user._id, consumedAt: null, highValueApprovedAt: null, expiresAt: { $gt: now } },
    { $set: { highValueApprovedAt: now } }, { new: true, runValidators: true },
  );
  if (!updated) fail(409, 'CONFIRMATION_STALE', 'Confirmation changed; request a fresh preview.');
  return { confirmation_id: updated.id, approved: true };
}

export async function placeOrder(user, confirmationId, now = new Date()) {
  if (typeof confirmationId !== 'string' || !/^[A-Za-z0-9_-]{40,128}$/.test(confirmationId)) fail(400, 'INVALID_CONFIRMATION', 'A valid confirmation ID is required.');
  const session = await mongoose.startSession();
  let placed;
  try {
    await session.withTransaction(async () => {
      const confirm = await getOwnedConfirmation(confirmationId, user._id, session);
      const cart = await lean(Cart.findOne({ userId: user._id }), session);
      const freshUser = await lean(User.findById(user._id), session);
      if (!freshUser) fail(401, 'UNAUTHENTICATED', 'Authenticated user no longer exists.');
      const snapshot = await revalidateConfirmation(confirm, freshUser, cart, now, session);
      if (confirm.highValueApprovalRequired && !confirm.highValueApprovedAt) fail(409, 'HIGH_VALUE_APPROVAL_REQUIRED', 'Confirm this exact high-value preview in the separate approval step.');

      const claimed = await Confirmation.findOneAndUpdate(
        { _id: confirm._id, userId: user._id, consumedAt: null, expiresAt: { $gt: now },
          ...(confirm.highValueApprovalRequired ? { highValueApprovedAt: { $ne: null } } : {}) },
        { $set: { consumedAt: now } }, { new: true, session },
      );
      if (!claimed) fail(409, 'CONFIRMATION_CONSUMED', 'Confirmation has already been used or changed.');
      const cleared = await Cart.findOneAndUpdate(
        { _id: cart._id, userId: user._id, version: confirm.cartVersion },
        { $set: { items: [], restaurantId: null }, $inc: { version: 1 } }, { new: true, session, runValidators: true },
      );
      if (!cleared) fail(409, 'CONFIRMATION_STALE', 'Cart changed during placement; request a fresh preview.');
      const placedAt = now;
      const [order] = await Order.create([{
        userId: user._id, confirmationId: confirm.id, restaurantId: snapshot.restaurantId, restaurantName: snapshot.restaurantName,
        items: snapshot.items.map(({ prepMinutes, ...item }) => item), address: snapshot.address,
        totalPaise: snapshot.totalPaise, etaMinutes: snapshot.etaMinutes,
        estimatedDeliveryAt: new Date(placedAt.getTime() + snapshot.etaMinutes * 60_000), status: 'PLACED',
        statusSchedule: buildStatusSchedule(placedAt, snapshot.etaMinutes),
        statusHistory: [{ status: 'PLACED', at: placedAt }], placedAt,
      }], { session });
      placed = order;
    });
    return {
      order_id: String(placed._id),
      restaurant: { id: placed.restaurantId, name: placed.restaurantName },
      items: placed.items.map((item) => ({
        dish_id: item.dishId,
        name: item.name,
        quantity: item.quantity,
        unit_price: item.unitPricePaise / 100,
        line_total: item.lineTotalPaise / 100,
      })),
      status: placed.status,
      total: placed.totalPaise / 100,
      currency: 'INR',
      eta_minutes: placed.etaMinutes,
      estimated_delivery_at: placed.estimatedDeliveryAt.toISOString(),
      placed_at: placed.placedAt.toISOString(),
      status_history: placed.statusHistory.map(({ status, at }) => ({ status, at })),
      cancellation_eligible: ['PLACED', 'ACCEPTED', 'PREPARING'].includes(placed.status),
    };
  } finally {
    await session.endSession();
  }
}
