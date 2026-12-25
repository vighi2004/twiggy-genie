import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import Dish from '../models/Dish.js';
import GroupConfirmation from '../models/GroupConfirmation.js';
import GroupOrder from '../models/GroupOrder.js';
import Order from '../models/Order.js';
import Restaurant from '../models/Restaurant.js';
import User from '../models/User.js';
import { buildCurrentSnapshot, buildStatusSchedule, snapshotDigest, validateContributionItems } from './orderPreviewService.js';

const fail = (status, code, message) => { const error = new Error(message); error.status = status; error.code = code; throw error; };
const groupLifetimeMs = 24 * 60 * 60 * 1000;
const previewLifetimeMs = 5 * 60 * 1000;
const invitationHash = (code) => createHash('sha256').update(code).digest('hex');
const withSession = (query, session) => session ? query.session(session) : query;
const lean = (query, session) => withSession(query, session).lean();

function parseGroupId(value) {
  if (!mongoose.isValidObjectId(value)) fail(400, 'INVALID_GROUP_ID', 'A valid group ID is required.');
  return new mongoose.Types.ObjectId(value);
}

async function ownedGroup(user, groupId, { hostOnly = false, session } = {}) {
  const _id = parseGroupId(groupId);
  const filter = hostOnly ? { _id, hostUserId: user._id } : { _id, 'members.userId': user._id };
  const group = await lean(GroupOrder.findOne(filter), session);
  if (!group) fail(404, 'GROUP_NOT_FOUND', 'Group order was not found for this user.');
  return group;
}

function statusFor(group, now) {
  return group.status !== 'PLACED' && group.status !== 'CANCELLED' && group.expiresAt <= now ? 'EXPIRED' : group.status;
}

function assertEditable(group, now) {
  const status = statusFor(group, now);
  if (status === 'EXPIRED') fail(410, 'GROUP_EXPIRED', 'This group order has expired.');
  if (!['OPEN', 'PREVIEWED'].includes(status)) fail(409, 'GROUP_NOT_EDITABLE', 'This group order is no longer accepting contributions.');
}

function serializePreview(confirmation) {
  const snapshot = confirmation.snapshot;
  return {
    confirmation_id: confirmation.id,
    group_version: confirmation.groupVersion,
    restaurant: { id: snapshot.restaurantId, name: snapshot.restaurantName },
    items: snapshot.items.map((item) => ({ dish_id: item.dishId, name: item.name, quantity: item.quantity,
      unit_price: item.unitPricePaise / 100, line_total: item.lineTotalPaise / 100 })),
    address: snapshot.address,
    total: snapshot.totalPaise / 100,
    currency: 'INR',
    eta_minutes: snapshot.etaMinutes,
    expires_at: confirmation.expiresAt,
    high_value: confirmation.highValue,
    primary_approved: Boolean(confirmation.primaryApprovedAt),
    high_value_approved: Boolean(confirmation.highValueApprovedAt),
    placed: false,
  };
}

async function viewGroup(user, group, now = new Date()) {
  const restaurant = await Restaurant.findOne({ id: group.restaurantId }).select('id name cuisine city is_open').lean();
  const ids = group.members.map((member) => member.userId);
  const people = await User.find({ _id: { $in: ids } }).select('name').lean();
  const names = new Map(people.map((person) => [String(person._id), person.name]));
  const dishIds = [...new Set(group.members.flatMap((member) => member.items.map((item) => item.dishId)))];
  const dishes = dishIds.length ? await Dish.find({ id: { $in: dishIds } }).lean() : [];
  const menu = new Map(dishes.filter((dish) => dish.restaurant_id === group.restaurantId).map((dish) => [dish.id, dish]));
  let combinedTotal = 0;
  const members = group.members.map((member) => {
    let subtotal = 0;
    const items = member.items.map(({ dishId, quantity }) => {
      const dish = menu.get(dishId);
      if (!dish) return { dish_id: dishId, name: 'Dish unavailable', quantity, unit_price: null, line_total: null, available: false };
      const lineTotal = dish.price * quantity;
      subtotal += lineTotal;
      return { dish_id: dishId, name: dish.name, quantity, unit_price: dish.price, line_total: lineTotal, available: Boolean(restaurant?.is_open) };
    });
    combinedTotal += subtotal;
    const memberKey = createHash('sha256').update(`${group._id}:${member.userId}`).digest('hex').slice(0, 20);
    return { member_key: memberKey, name: names.get(String(member.userId)) || 'Group member', is_host: String(member.userId) === String(group.hostUserId),
      is_you: String(member.userId) === String(user._id), items, subtotal };
  });
  const isHost = String(group.hostUserId) === String(user._id);
  const response = {
    group_id: String(group._id), restaurant: restaurant ? { id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine, is_open: restaurant.is_open } : null,
    status: statusFor(group, now), version: group.version, expires_at: group.expiresAt,
    members, combined_total: combinedTotal, currency: 'INR',
    is_host: isHost,
    order_id: String(group.orderId || '') || null,
  };
  if (isHost && group.status === 'PREVIEWED' && group.confirmationId) {
    const confirmation = await GroupConfirmation.findOne({ id: group.confirmationId, groupId: group._id, hostUserId: user._id }).lean();
    if (confirmation && !confirmation.consumedAt && confirmation.expiresAt > now) response.active_preview = serializePreview(confirmation);
  }
  return response;
}

export async function createGroupOrder(host, restaurantId, now = new Date()) {
  if (typeof restaurantId !== 'string' || !/^R\d{3}$/.test(restaurantId)) fail(400, 'INVALID_RESTAURANT_ID', 'A canonical restaurant ID is required.');
  const restaurant = await Restaurant.findOne({ id: restaurantId }).lean();
  if (!restaurant) fail(404, 'RESTAURANT_NOT_FOUND', 'Restaurant was not found.');
  if (!restaurant.is_open) fail(409, 'RESTAURANT_CLOSED', 'A group order cannot start while the restaurant is closed.');
  if (restaurant.city !== host.city) fail(409, 'RESTAURANT_CITY_MISMATCH', 'Restaurant is outside the host delivery city.');
  const inviteCode = randomBytes(32).toString('base64url');
  const group = await GroupOrder.create({
    hostUserId: host._id, restaurantId, invitationHash: invitationHash(inviteCode),
    invitationExpiresAt: new Date(now.getTime() + groupLifetimeMs), expiresAt: new Date(now.getTime() + groupLifetimeMs),
    status: 'OPEN', version: 0, members: [{ userId: host._id, joinedAt: now, items: [] }],
  });
  return { group_id: String(group._id), invite_code: inviteCode, expires_at: group.expiresAt, version: group.version };
}

export async function joinGroupOrder(user, inviteCode, now = new Date()) {
  if (typeof inviteCode !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(inviteCode)) fail(400, 'INVALID_INVITATION', 'The group invitation is invalid or expired.');
  const hash = invitationHash(inviteCode);
  const group = await GroupOrder.findOne({ invitationHash: hash }).select('+invitationHash').lean();
  if (!group || group.invitationExpiresAt <= now || group.expiresAt <= now || !['OPEN', 'PREVIEWED'].includes(group.status)) {
    fail(404, 'INVITATION_NOT_FOUND', 'The group invitation is invalid or expired.');
  }
  if (group.members.some((member) => String(member.userId) === String(user._id))) return viewGroup(user, group, now);
  const restaurant = await Restaurant.findOne({ id: group.restaurantId }).lean();
  if (!restaurant || !restaurant.is_open) fail(409, 'RESTAURANT_CLOSED', 'The selected restaurant is not currently accepting contributions.');
  if (group.members.length >= 20) fail(409, 'GROUP_FULL', 'This group order has reached its participant limit.');
  const changed = await GroupOrder.findOneAndUpdate(
    { _id: group._id, invitationHash: hash, invitationExpiresAt: { $gt: now }, expiresAt: { $gt: now },
      status: { $in: ['OPEN', 'PREVIEWED'] }, 'members.userId': { $ne: user._id },
      $expr: { $lt: [{ $size: '$members' }, 20] } },
    { $push: { members: { userId: user._id, joinedAt: now, items: [] } },
      $set: { status: 'OPEN', confirmationId: null }, $inc: { version: 1 } },
    { new: true, runValidators: true },
  ).lean();
  if (!changed) {
    const latest = await GroupOrder.findOne({ _id: group._id }).lean();
    if (latest?.members.some((member) => String(member.userId) === String(user._id))) return viewGroup(user, latest, now);
    fail(409, 'GROUP_VERSION_CONFLICT', 'The group changed while you joined. Open the invitation again.');
  }
  return viewGroup(user, changed, now);
}

export async function getGroupOrder(user, groupId, now = new Date()) {
  return viewGroup(user, await ownedGroup(user, groupId), now);
}

export async function listGroupOrders(user, now = new Date()) {
  const groups = await GroupOrder.find({ 'members.userId': user._id, status: { $in: ['OPEN', 'PREVIEWED'] }, expiresAt: { $gt: now } })
    .sort({ updatedAt: -1 }).limit(50).lean();
  return Promise.all(groups.map((group) => viewGroup(user, group, now)));
}

async function memberContribution(user, group, nextItems) {
  return validateContributionItems(user, group.restaurantId, nextItems, undefined, { enforceMemberCity: false });
}

async function updateContribution(user, groupId, dishId, quantity, expectedVersion, remove = false) {
  if (typeof dishId !== 'string' || !/^D\d{4}$/.test(dishId)) fail(400, 'INVALID_DISH_ID', 'A canonical dish ID is required.');
  if (!remove && (!Number.isInteger(quantity) || quantity < 1 || quantity > 99)) fail(400, 'INVALID_QUANTITY', 'Quantity must be an integer from 1 to 99.');
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) fail(400, 'INVALID_VERSION', 'A non-negative group version is required.');
  const group = await ownedGroup(user, groupId);
  assertEditable(group, new Date());
  if (group.version !== expectedVersion) fail(409, 'GROUP_VERSION_CONFLICT', 'Group contributions changed. Refresh before editing.');
  const member = group.members.find((item) => String(item.userId) === String(user._id));
  if (!member) fail(404, 'GROUP_NOT_FOUND', 'Group order was not found for this user.');
  const nextItems = member.items.filter((item) => item.dishId !== dishId).map((item) => ({ dishId: item.dishId, quantity: item.quantity }));
  if (!remove) nextItems.push({ dishId, quantity });
  await memberContribution(user, group, nextItems);
  const changed = await GroupOrder.findOneAndUpdate(
    { _id: group._id, version: expectedVersion, status: { $in: ['OPEN', 'PREVIEWED'] }, expiresAt: { $gt: new Date() }, 'members.userId': user._id },
    { $set: { 'members.$[member].items': nextItems, status: 'OPEN', confirmationId: null }, $inc: { version: 1 } },
    { new: true, runValidators: true, arrayFilters: [{ 'member.userId': user._id }] },
  ).lean();
  if (!changed) fail(409, 'GROUP_VERSION_CONFLICT', 'Group contributions changed. Refresh before editing.');
  return viewGroup(user, changed);
}

export function setGroupContribution(user, groupId, dishId, quantity, expectedVersion) {
  return updateContribution(user, groupId, dishId, quantity, expectedVersion, false);
}

export function removeGroupContribution(user, groupId, dishId, expectedVersion) {
  return updateContribution(user, groupId, dishId, 0, expectedVersion, true);
}

async function validateAllMembers(group, session) {
  const users = await lean(User.find({ _id: { $in: group.members.map((member) => member.userId) } }), session);
  const byId = new Map(users.map((user) => [String(user._id), user]));
  if (users.length !== group.members.length) fail(409, 'GROUP_MEMBER_UNAVAILABLE', 'A group member is no longer available.');
  const aggregate = new Map();
  for (const member of group.members) {
    const user = byId.get(String(member.userId));
    await validateContributionItems(user, group.restaurantId, member.items, session, { enforceMemberCity: false });
    for (const item of member.items) {
      const quantity = (aggregate.get(item.dishId) ?? 0) + item.quantity;
      if (quantity > 99) fail(409, 'INVALID_QUANTITY', 'Combined dish quantity cannot exceed 99.');
      aggregate.set(item.dishId, quantity);
    }
  }
  return [...aggregate].map(([dishId, quantity]) => ({ dishId, quantity }));
}

export async function previewGroupOrder(host, groupId, expectedVersion, now = new Date()) {
  const group = await ownedGroup(host, groupId, { hostOnly: true });
  assertEditable(group, now);
  if (!Number.isInteger(expectedVersion) || group.version !== expectedVersion) fail(409, 'GROUP_VERSION_CONFLICT', 'Group contributions changed. Refresh before previewing.');
  const aggregate = await validateAllMembers(group);
  if (!aggregate.length) fail(409, 'EMPTY_GROUP_ORDER', 'At least one member must contribute a dish before checkout.');
  const snapshot = await buildCurrentSnapshot(host, { restaurantId: group.restaurantId, items: aggregate });
  const highValue = snapshot.totalPaise > 200000;
  const id = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + previewLifetimeMs);
  const confirmation = await GroupConfirmation.create({
    id, groupId: group._id, hostUserId: host._id, groupVersion: group.version,
    profileVersion: host.profileVersion ?? 0, snapshotHash: snapshotDigest(snapshot), snapshot,
    expiresAt, primaryApprovedAt: null, highValue, highValueApprovedAt: null, consumedAt: null,
  });
  const changed = await GroupOrder.findOneAndUpdate(
    { _id: group._id, hostUserId: host._id, version: group.version, status: { $in: ['OPEN', 'PREVIEWED'] }, expiresAt: { $gt: now } },
    { $set: { status: 'PREVIEWED', confirmationId: id } }, { new: true },
  );
  if (!changed) {
    await GroupConfirmation.deleteOne({ _id: confirmation._id, hostUserId: host._id, consumedAt: null });
    fail(409, 'GROUP_VERSION_CONFLICT', 'Group contributions changed. Refresh before previewing.');
  }
  return { preview: serializePreview(confirmation), status: 'previewed' };
}

async function currentGroupConfirmation(host, groupId, confirmationId, session) {
  const group = await ownedGroup(host, groupId, { hostOnly: true, session });
  if (group.expiresAt <= new Date()) fail(410, 'GROUP_EXPIRED', 'This group order has expired.');
  if (group.status !== 'PREVIEWED' || group.confirmationId !== confirmationId) fail(409, 'GROUP_PREVIEW_STALE', 'Group contributions changed. Create a fresh preview.');
  const confirmation = await lean(GroupConfirmation.findOne({ id: confirmationId, groupId: group._id, hostUserId: host._id }), session);
  if (!confirmation || confirmation.consumedAt || confirmation.expiresAt <= new Date()) fail(409, 'GROUP_PREVIEW_EXPIRED', 'This group preview expired. Create a fresh preview.');
  const currentHost = await lean(User.findById(host._id), session);
  if (!currentHost || group.version !== confirmation.groupVersion
      || (currentHost.profileVersion ?? 0) !== confirmation.profileVersion) {
    fail(409, 'GROUP_PREVIEW_STALE', 'Group or host restrictions changed. Create a fresh preview.');
  }
  const aggregate = await validateAllMembers(group, session);
  const snapshot = await buildCurrentSnapshot(currentHost, { restaurantId: group.restaurantId, items: aggregate }, session);
  if (snapshotDigest(snapshot) !== confirmation.snapshotHash) fail(409, 'GROUP_PREVIEW_STALE', 'Menu, address, or group totals changed. Create a fresh preview.');
  return { group, confirmation, snapshot, currentHost };
}

export async function approveGroupOrder(host, groupId, confirmationId, stage, decision) {
  if (!['primary', 'high_value'].includes(stage) || !['approve', 'reject'].includes(decision)) fail(400, 'INVALID_APPROVAL', 'A valid approval stage and decision are required.');
  const { group, confirmation } = await currentGroupConfirmation(host, groupId, confirmationId);
  const now = new Date();
  if (decision === 'reject') {
    await GroupConfirmation.findOneAndUpdate({ _id: confirmation._id, consumedAt: null }, { $set: { consumedAt: now } });
    const reopened = await GroupOrder.findOneAndUpdate({ _id: group._id, hostUserId: host._id, version: group.version, confirmationId },
      { $set: { status: 'OPEN', confirmationId: null }, $inc: { version: 1 } });
    if (!reopened) fail(409, 'GROUP_VERSION_CONFLICT', 'The group changed before the preview could be rejected.');
    return { status: 'rejected', assistant_message: 'Group preview rejected. Nothing was placed.' };
  }
  if (stage === 'primary') {
    const approved = await GroupConfirmation.findOneAndUpdate(
      { _id: confirmation._id, groupId: group._id, hostUserId: host._id, consumedAt: null,
        expiresAt: { $gt: now }, ...(confirmation.primaryApprovedAt ? {} : { primaryApprovedAt: null }) },
      { $set: { primaryApprovedAt: confirmation.primaryApprovedAt || now } }, { new: true },
    );
    if (!approved) fail(409, 'GROUP_PREVIEW_STALE', 'The group preview changed. Create a fresh preview.');
    return { status: confirmation.highValue ? 'high_value_approval_required' : 'approved',
      assistant_message: confirmation.highValue ? 'Primary approval recorded. A separate high-value approval is still required.' : 'Group preview approved. Confirm placement when ready.' };
  }
  if (!confirmation.highValue || !confirmation.primaryApprovedAt) fail(409, 'HIGH_VALUE_APPROVAL_REQUIRED', 'Approve the current group preview first.');
  const approved = await GroupConfirmation.findOneAndUpdate(
    { _id: confirmation._id, groupId: group._id, hostUserId: host._id, consumedAt: null,
      expiresAt: { $gt: now }, primaryApprovedAt: { $ne: null }, highValueApprovedAt: null },
    { $set: { highValueApprovedAt: now } }, { new: true },
  );
  if (!approved) fail(409, 'GROUP_PREVIEW_STALE', 'The high-value approval could not be recorded. Refresh the preview.');
  return { status: 'approved', assistant_message: 'Separate high-value approval recorded. Confirm placement when ready.' };
}

export async function placeGroupOrder(host, groupId, confirmationId) {
  const session = await mongoose.startSession();
  let placed;
  try {
    await session.withTransaction(async () => {
      const { group, confirmation, snapshot } = await currentGroupConfirmation(host, groupId, confirmationId, session);
      if (!confirmation.primaryApprovedAt) fail(409, 'GROUP_APPROVAL_REQUIRED', 'Approve the exact group preview before placement.');
      if (confirmation.highValue && !confirmation.highValueApprovedAt) fail(409, 'HIGH_VALUE_APPROVAL_REQUIRED', 'A separate high-value approval is required.');
      const now = new Date();
      const claimed = await GroupConfirmation.findOneAndUpdate(
        { _id: confirmation._id, hostUserId: host._id, consumedAt: null, expiresAt: { $gt: now },
          primaryApprovedAt: { $ne: null }, ...(confirmation.highValue ? { highValueApprovedAt: { $ne: null } } : {}) },
        { $set: { consumedAt: now } }, { new: true, session },
      );
      if (!claimed) fail(409, 'GROUP_CONFIRMATION_CONSUMED', 'This group preview was already used or expired.');
      const orderId = new mongoose.Types.ObjectId();
      const [order] = await Order.create([{
        _id: orderId, userId: host._id, confirmationId, groupOrderId: group._id,
        restaurantId: snapshot.restaurantId, restaurantName: snapshot.restaurantName,
        items: snapshot.items.map(({ prepMinutes, ...item }) => item), address: snapshot.address,
        totalPaise: snapshot.totalPaise, etaMinutes: snapshot.etaMinutes,
        estimatedDeliveryAt: new Date(now.getTime() + snapshot.etaMinutes * 60_000), status: 'PLACED',
        statusSchedule: buildStatusSchedule(now, snapshot.etaMinutes),
        statusHistory: [{ status: 'PLACED', at: now }], placedAt: now,
      }], { session });
      const changed = await GroupOrder.findOneAndUpdate(
        { _id: group._id, hostUserId: host._id, version: group.version, status: 'PREVIEWED', confirmationId },
        { $set: { status: 'PLACED', orderId }, $inc: { version: 1 } }, { new: true, session },
      );
      if (!changed) fail(409, 'GROUP_VERSION_CONFLICT', 'The group changed during checkout. No order was placed.');
      placed = order;
    });
  } finally { await session.endSession(); }
  return { order: {
    order_id: String(placed._id), restaurant: { id: placed.restaurantId, name: placed.restaurantName },
    items: placed.items.map((item) => ({ dish_id: item.dishId, name: item.name, quantity: item.quantity,
      unit_price: item.unitPricePaise / 100, line_total: item.lineTotalPaise / 100 })),
    status: placed.status, total: placed.totalPaise / 100, currency: 'INR', eta_minutes: placed.etaMinutes,
    estimated_delivery_at: placed.estimatedDeliveryAt.toISOString(), placed_at: placed.placedAt.toISOString(),
    status_history: placed.statusHistory.map(({ status, at }) => ({ status, at })),
    cancellation_eligible: ['PLACED', 'ACCEPTED', 'PREPARING'].includes(placed.status),
  } };
}
