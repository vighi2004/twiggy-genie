import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import GroupConfirmation from '../src/models/GroupConfirmation.js';
import GroupOrder from '../src/models/GroupOrder.js';
import Restaurant from '../src/models/Restaurant.js';
import { createGroupOrder, getGroupOrder, removeGroupContribution, setGroupContribution } from '../src/services/groupOrderService.js';
import Dish from '../src/models/Dish.js';
import User from '../src/models/User.js';

function query(value) {
  return { lean: async () => value, select() { return this; }, session() { return this; } };
}

const originalFind = Restaurant.findOne;
const originalCreate = GroupOrder.create;
const originalGroupFind = GroupOrder.findOne;
const originalGroupUpdate = GroupOrder.findOneAndUpdate;
const originalDishFind = Dish.find;
const originalUserFind = User.find;
const host = { _id: new mongoose.Types.ObjectId(), city: 'Mumbai', dietaryPreference: 'veg', allergens: [], defaultBudget: 1000 };

try {
  assert.equal(GroupOrder.schema.path('invitationHash').options.select, false);
  assert.equal(GroupOrder.schema.options.strict, 'throw');
  assert.equal(GroupConfirmation.schema.options.strict, 'throw');
  assert.ok(GroupOrder.schema.path('members').options.validate);
  assert.throws(() => new GroupOrder({ hostUserId: host._id, restaurantId: 'R001', invitationHash: 'short',
    invitationExpiresAt: new Date(), expiresAt: new Date(), members: [{ userId: host._id, joinedAt: new Date(), items: [] }],
    hostEmail: 'private@example.test' }), /hostEmail/);

  let stored;
  Restaurant.findOne = () => query({ id: 'R001', is_open: true, city: 'Mumbai' });
  GroupOrder.create = async (value) => {
    stored = value;
    return { ...value, _id: new mongoose.Types.ObjectId(), version: 0 };
  };
  const created = await createGroupOrder(host, 'R001');
  assert.match(created.invite_code, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(stored.invitationHash, created.invite_code);
  assert.equal(stored.invitationHash.length, 64);
  assert.equal(created.expires_at.getTime() - stored.invitationExpiresAt.getTime(), 0);
  assert.equal(stored.members.length, 1);
  assert.equal(stored.members[0].userId, host._id);
  await assert.rejects(createGroupOrder({ ...host, city: 'Pune' }, 'R001'), (error) => error.code === 'RESTAURANT_CITY_MISMATCH');
  GroupOrder.findOne = () => query(null);
  await assert.rejects(getGroupOrder({ _id: new mongoose.Types.ObjectId() }, String(new mongoose.Types.ObjectId())),
    (error) => error.status === 404 && error.code === 'GROUP_NOT_FOUND');

  const groupId = new mongoose.Types.ObjectId();
  const guestId = new mongoose.Types.ObjectId();
  const guest = { _id: guestId, city: 'Pune', dietaryPreference: 'veg', allergens: [], defaultBudget: 500 };
  let version = 0;
  let members = [
    { userId: host._id, joinedAt: new Date(), items: [] },
    { userId: guestId, joinedAt: new Date(), items: [{ dishId: 'D0001', quantity: 3 }] },
  ];
  GroupOrder.findOne = () => query({ _id: groupId, hostUserId: host._id, restaurantId: 'R001',
    status: 'OPEN', expiresAt: new Date(Date.now() + 60_000), version,
    members: members.map((member) => ({ ...member, items: member.items.map((item) => ({ ...item })) })) });
  GroupOrder.findOneAndUpdate = (filter, update, options) => {
    if (filter.version !== version) return query(null);
    assert.deepEqual(options.arrayFilters, [{ 'member.userId': filter['members.userId'] }], 'array selector binds the exact authenticated member');
    version += 1;
    const targetId = options.arrayFilters[0]['member.userId'];
    members = members.map((member) => String(member.userId) === String(targetId)
      ? { ...member, items: update.$set['members.$[member].items'] } : member);
    return query({ _id: groupId, hostUserId: host._id, restaurantId: 'R001', status: 'OPEN',
      expiresAt: new Date(Date.now() + 60_000), version,
      members: members.map((member) => ({ ...member, items: member.items.map((item) => ({ ...item })) })) });
  };
  Dish.find = () => query([
    { id: 'D0001', restaurant_id: 'R001', name: 'Samosa', price: 100, veg_type: 'veg', jain_friendly: true, allergens: [] },
    { id: 'D0002', restaurant_id: 'R001', name: 'Samosa', price: 150, veg_type: 'veg', jain_friendly: true, allergens: [] },
  ]);
  User.find = () => ({ select() { return this; }, lean: async () => [{ _id: host._id, name: 'Asha' }, { _id: guestId, name: 'Asha' }] });
  const edits = await Promise.allSettled([
    setGroupContribution(host, String(groupId), 'D0001', 1, 0),
    setGroupContribution(host, String(groupId), 'D0002', 1, 0),
  ]);
  assert.equal(edits.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(edits.filter((result) => result.status === 'rejected' && result.reason.code === 'GROUP_VERSION_CONFLICT').length, 1);
  assert.equal(version, 1, 'optimistic version checks accept exactly one concurrent contribution edit');
  const hostItems = () => members.find((member) => String(member.userId) === String(host._id)).items;
  for (const dishId of ['D0001', 'D0002']) {
    if (!hostItems().some((item) => item.dishId === dishId)) await setGroupContribution(host, String(groupId), dishId, 1, version);
  }
  const sameNameDishes = await setGroupContribution(host, String(groupId), 'D0002', 2, version);
  assert.equal(hostItems().find((item) => item.dishId === 'D0002').quantity, 2, 'same-name dishes remain isolated by canonical ID');
  assert.equal(sameNameDishes.members.filter((member) => member.name === 'Asha').length, 2);
  assert.equal(new Set(sameNameDishes.members.map((member) => member.member_key)).size, 2, 'duplicate display names have stable opaque render keys');
  await setGroupContribution(host, String(groupId), 'D0001', 4, version);
  const totals = await getGroupOrder(host, String(groupId));
  assert.equal(totals.combined_total, 1000, 'current catalog prices are used for individual and combined totals');
  assert.equal(totals.members.find((member) => member.is_you).subtotal, 700);
  await removeGroupContribution(host, String(groupId), 'D0001', version);
  assert.equal(hostItems().some((item) => item.dishId === 'D0001'), false, 'explicit removal removes the selected host dish');
  assert.equal(members.find((member) => String(member.userId) === String(guestId)).items.find((item) => item.dishId === 'D0001').quantity, 3,
    'host edits do not overwrite the other member contribution for the same dish');
  await removeGroupContribution(host, String(groupId), 'D0002', version);
  assert.equal(hostItems().length, 0, 'quantity-one item can be removed');
  console.log('PASS: canonical dish targeting, duplicate names, same dish across members, quantity updates/removal, member-scoped atomic selectors and stale version conflicts');
} finally {
  Restaurant.findOne = originalFind;
  GroupOrder.create = originalCreate;
  GroupOrder.findOne = originalGroupFind;
  GroupOrder.findOneAndUpdate = originalGroupUpdate;
  Dish.find = originalDishFind;
  User.find = originalUserFind;
}
