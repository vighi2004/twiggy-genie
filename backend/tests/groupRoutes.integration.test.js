import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import GroupOrder from '../src/models/GroupOrder.js';
import Restaurant from '../src/models/Restaurant.js';
import User from '../src/models/User.js';
import groupRoutes from '../src/routes/groupOrderRoutes.js';
import { createAccessToken } from '../src/middleware/authenticate.js';

process.env.JWT_SECRET = 'group-route-test-secret-which-is-at-least-32-bytes';
process.env.JWT_ISSUER = 'twiggy-group-test';
process.env.JWT_AUDIENCE = 'twiggy-group-client';
process.env.JWT_EXPIRES_IN = '1h';

const hostId = new mongoose.Types.ObjectId();
const guestId = new mongoose.Types.ObjectId();
const groupId = new mongoose.Types.ObjectId();
const inviteCode = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const guest = { _id: guestId, name: 'Guest', city: 'Pune', dietaryPreference: 'veg', allergens: [], defaultBudget: 500 };
const host = { _id: hostId, name: 'Host', city: 'Mumbai', dietaryPreference: 'veg', allergens: [], defaultBudget: 500 };
const group = { _id: groupId, hostUserId: hostId, restaurantId: 'R001', invitationHash: 'test-hash',
  invitationExpiresAt: new Date(Date.now() + 60_000), expiresAt: new Date(Date.now() + 60_000), status: 'OPEN',
  version: 0, members: [{ userId: hostId, joinedAt: new Date(), items: [] }] };
let persistedCity = guest.city;
let persistedMembers = group.members;

const originalUserById = User.findById;
const originalUserFind = User.find;
const originalRestaurantFind = Restaurant.findOne;
const originalGroupFind = GroupOrder.findOne;
const originalGroupUpdate = GroupOrder.findOneAndUpdate;
const originalGroupList = GroupOrder.find;
const query = (value) => ({ lean: async () => value, select() { return this; }, sort() { return this; }, limit() { return this; } });

User.findById = (id) => ({ select: async () => String(id) === String(guestId) ? { ...guest, city: persistedCity } : host });
User.find = () => ({ select() { return this; }, lean: async () => [{ _id: hostId, name: 'Host' }, { _id: guestId, name: 'Guest' }] });
Restaurant.findOne = () => query({ id: 'R001', name: 'Mumbai Kitchen', cuisine: 'North Indian', city: 'Mumbai', is_open: true });
GroupOrder.findOne = (filter) => query(filter.invitationHash ? { ...group, members: persistedMembers } : null);
GroupOrder.findOneAndUpdate = (_filter, update) => {
  persistedMembers = [...persistedMembers, update.$push.members];
  return query({ ...group, members: persistedMembers });
};
GroupOrder.find = () => query([{ ...group, members: persistedMembers }]);

const app = express();
app.use(express.json());
app.use('/api/groups', groupRoutes);
app.use((error, _request, response, _next) => response.status(error.status || 500).json({ error: { code: error.code || 'ERROR', message: error.message } }));
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/groups`;
const guestToken = createAccessToken(guestId);

try {
  const unauthenticated = await fetch(`${base}/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invite_code: inviteCode }) });
  assert.equal(unauthenticated.status, 401);
  const joined = await fetch(`${base}/join`, { method: 'POST', headers: { Authorization: `Bearer ${guestToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ invite_code: inviteCode }) });
  assert.equal(joined.status, 200, 'a Pune member can join a Mumbai host-city restaurant group');
  assert.equal((await joined.json()).group.restaurant.name, 'Mumbai Kitchen');
  assert.equal(persistedMembers.length, 2);
  assert.equal(persistedCity, 'Pune', 'joining does not update the guest profile city');

  const mine = await fetch(base, { headers: { Authorization: `Bearer ${guestToken}` } });
  assert.equal(mine.status, 200);
  assert.equal((await mine.json()).groups[0].group_id, String(groupId));
  assert.equal(persistedCity, 'Pune');
  console.log('PASS: authenticated invitation join and My Groups integration, cross-city membership without profile city mutation');
} finally {
  User.findById = originalUserById;
  User.find = originalUserFind;
  Restaurant.findOne = originalRestaurantFind;
  GroupOrder.findOne = originalGroupFind;
  GroupOrder.findOneAndUpdate = originalGroupUpdate;
  GroupOrder.find = originalGroupList;
  await new Promise((resolve) => server.close(resolve));
}
