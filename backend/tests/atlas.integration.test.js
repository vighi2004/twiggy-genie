import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import app from '../src/app.js';
import { connectDatabase } from '../src/config/database.js';
import User from '../src/models/User.js';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../.env'), quiet: true });

const createdUserIds = new Set();
let server;
let testSucceeded = false;

async function jsonRequest(baseUrl, route, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, data: await response.json() };
}

function rememberTokenUser(token) {
  const claims = jwt.decode(token);
  assert.ok(claims && typeof claims.sub === 'string', 'JWT must include a user subject');
  createdUserIds.add(claims.sub);
  return claims.sub;
}

try {
  const mongoUri = process.env.MONGODB_URI ?? '';
  assert.ok(mongoUri.startsWith('mongodb+srv://'), 'backend/.env must configure MongoDB Atlas (mongodb+srv)');
  assert.ok(process.env.JWT_SECRET && process.env.JWT_ISSUER && process.env.JWT_AUDIENCE && process.env.JWT_EXPIRES_IN,
    'JWT settings must be configured in backend/.env');

  await connectDatabase();
  server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const tag = randomUUID();
  const password = randomBytes(24).toString('base64url');
  const signupBody = {
    name: 'Twiggy Atlas Integration Test',
    email: `twiggy-atlas-${tag}@example.invalid`,
    password,
    dietaryPreference: 'jain',
    allergens: ['peanut'],
    city: 'Mumbai',
    defaultBudget: 725,
  };

  const signup = await jsonRequest(baseUrl, '/api/auth/signup', { method: 'POST', body: signupBody });
  assert.equal(signup.status, 201, 'signup should create a user');
  const userId = String(signup.data.user._id);
  createdUserIds.add(userId);
  assert.equal('passwordHash' in signup.data.user, false, 'signup must not expose password hash');
  const storedUser = await User.findById(userId).select('+passwordHash');
  assert.ok(storedUser, 'signup user must be persisted');
  assert.notEqual(storedUser.passwordHash, password, 'stored password must be hashed');
  assert.ok(await bcrypt.compare(password, storedUser.passwordHash), 'stored password hash must verify');
  console.log('PASS: signup persisted a bcrypt password hash');

  const duplicate = await jsonRequest(baseUrl, '/api/auth/signup', { method: 'POST', body: signupBody });
  assert.equal(duplicate.status, 409, 'duplicate signup should be rejected');
  const login = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST', body: { email: signupBody.email, password },
  });
  assert.equal(login.status, 200, 'login should succeed');
  const loginMe = await jsonRequest(baseUrl, '/api/auth/me', { token: login.data.token });
  assert.equal(loginMe.status, 200, 'login JWT should authenticate');
  const incorrectPassword = await jsonRequest(baseUrl, '/api/auth/login', {
    method: 'POST', body: { email: signupBody.email, password: `${password}-wrong` },
  });
  assert.equal(incorrectPassword.status, 401, 'incorrect password should be rejected');
  console.log('PASS: login JWT works; duplicate signup and incorrect password are rejected');

  const unauthenticated = await jsonRequest(baseUrl, '/api/profile');
  assert.equal(unauthenticated.status, 401, 'profile requires authentication');
  const profile = await jsonRequest(baseUrl, '/api/profile', { token: login.data.token });
  assert.equal(profile.status, 200);
  assert.equal(profile.data.user.city, 'Mumbai');
  const changedProfile = await jsonRequest(baseUrl, '/api/profile', {
    method: 'PATCH', token: login.data.token,
    body: { name: 'Twiggy Atlas Test Updated', city: 'Pune', dietaryPreference: 'eggetarian', allergens: ['soy'], defaultBudget: 900 },
  });
  assert.equal(changedProfile.status, 200, 'profile update should succeed');
  const persistedProfile = await User.findById(userId).lean();
  assert.equal(persistedProfile.city, 'Pune');
  assert.equal(persistedProfile.dietaryPreference, 'eggetarian');
  assert.deepEqual(persistedProfile.allergens, ['soy']);
  assert.equal(persistedProfile.defaultBudget, 900);
  console.log('PASS: protected profile retrieval and persisted update');

  const firstAddress = await jsonRequest(baseUrl, '/api/profile/addresses', {
    method: 'POST', token: login.data.token,
    body: { label: 'Integration Home', line: '1 Atlas Test Lane', city: 'Pune', lat: 18.52, lng: 73.85 },
  });
  assert.equal(firstAddress.status, 201, 'address creation should succeed');
  const firstAddressId = firstAddress.data.address._id;
  assert.equal(String(firstAddress.data.defaultAddressId), firstAddressId, 'first address should become default');
  const secondAddress = await jsonRequest(baseUrl, '/api/profile/addresses', {
    method: 'POST', token: login.data.token,
    body: { label: 'Integration Work', line: '2 Atlas Test Lane', city: 'Mumbai', lat: 19.07, lng: 72.87 },
  });
  assert.equal(secondAddress.status, 201);
  const secondAddressId = secondAddress.data.address._id;
  const editedAddress = await jsonRequest(baseUrl, `/api/profile/addresses/${firstAddressId}`, {
    method: 'PATCH', token: login.data.token,
    body: { line: '3 Atlas Test Lane', lat: 18.53, lng: 73.86 },
  });
  assert.equal(editedAddress.status, 200, 'address edit should succeed');
  assert.equal(editedAddress.data.address.lat, 18.53);
  const selectedAddress = await jsonRequest(baseUrl, `/api/profile/addresses/${secondAddressId}/default`, {
    method: 'PUT', token: login.data.token,
  });
  assert.equal(selectedAddress.status, 200, 'default address selection should succeed');
  assert.equal(String(selectedAddress.data.defaultAddressId), secondAddressId);
  console.log('PASS: address creation, editing, and default selection');

  const secondSignupBody = {
    name: 'Twiggy Atlas Second Test', email: `twiggy-atlas-second-${tag}@example.invalid`, password,
    city: 'Delhi',
  };
  const secondSignup = await jsonRequest(baseUrl, '/api/auth/signup', { method: 'POST', body: secondSignupBody });
  assert.equal(secondSignup.status, 201);
  const secondUserId = String(secondSignup.data.user._id);
  createdUserIds.add(secondUserId);
  const foreignAddress = await jsonRequest(baseUrl, `/api/profile/addresses/${firstAddressId}`, {
    token: secondSignup.data.token,
  });
  assert.equal(foreignAddress.status, 404, 'foreign address must not be visible');
  const foreignDefault = await jsonRequest(baseUrl, `/api/profile/addresses/${firstAddressId}/default`, {
    method: 'PUT', token: secondSignup.data.token,
  });
  assert.equal(foreignDefault.status, 404, 'foreign address must not be selectable');
  const deletedAddress = await jsonRequest(baseUrl, `/api/profile/addresses/${firstAddressId}`, {
    method: 'DELETE', token: login.data.token,
  });
  assert.equal(deletedAddress.status, 200, 'address deletion should succeed');
  assert.equal(String(deletedAddress.data.defaultAddressId), secondAddressId, 'deleting non-default keeps selected default');
  console.log('PASS: cross-user address isolation and address deletion');

  const evalInputOne = { diet: 'jain', allergens: ['peanut'], city: 'Mumbai', budget: 640 };
  const evalInputTwo = { diet: 'nonveg', allergens: ['soy'], city: 'Pune', budget: 1100 };
  const evalOne = await jsonRequest(baseUrl, '/api/eval/token', { method: 'POST', body: evalInputOne });
  assert.equal(evalOne.status, 200);
  assert.deepEqual(Object.keys(evalOne.data), ['token'], 'eval endpoint must return exactly the token field');
  const evalUserIdOne = rememberTokenUser(evalOne.data.token);
  const evalTwo = await jsonRequest(baseUrl, '/api/eval/token', { method: 'POST', body: evalInputTwo });
  assert.equal(evalTwo.status, 200);
  assert.deepEqual(Object.keys(evalTwo.data), ['token'], 'eval endpoint must return exactly the token field');
  const evalUserIdTwo = rememberTokenUser(evalTwo.data.token);
  assert.notEqual(evalUserIdOne, evalUserIdTwo, 'eval requests must create distinct users');
  const evalMeOne = await jsonRequest(baseUrl, '/api/auth/me', { token: evalOne.data.token });
  const evalMeTwo = await jsonRequest(baseUrl, '/api/auth/me', { token: evalTwo.data.token });
  assert.equal(evalMeOne.status, 200, 'first eval token should authenticate');
  assert.equal(evalMeTwo.status, 200, 'second eval token should authenticate');
  const [evalStoredOne, evalStoredTwo] = await Promise.all([
    User.findById(evalUserIdOne).lean(), User.findById(evalUserIdTwo).lean(),
  ]);
  assert.equal(evalStoredOne.dietaryPreference, 'jain');
  assert.deepEqual(evalStoredOne.allergens, ['peanut']);
  assert.equal(evalStoredOne.city, 'Mumbai');
  assert.equal(evalStoredOne.defaultBudget, 640);
  assert.equal(evalStoredOne.deliveryAddresses[0].locationSource, 'city_default');
  assert.equal(String(evalStoredOne.defaultAddressId), String(evalStoredOne.deliveryAddresses[0]._id));
  assert.equal(evalStoredTwo.dietaryPreference, 'nonveg');
  assert.deepEqual(evalStoredTwo.allergens, ['soy']);
  assert.equal(evalStoredTwo.city, 'Pune');
  assert.equal(evalStoredTwo.defaultBudget, 1100);
  assert.equal(evalStoredTwo.deliveryAddresses[0].locationSource, 'city_default');
  console.log('PASS: exact eval token response, distinct persisted users, preferences, defaults, and token authentication');
  testSucceeded = true;
} catch (error) {
  console.error(`FAIL: Atlas integration test (${error.name ?? 'Error'}). Details withheld to protect configuration and account data.`);
  process.exitCode = 1;
} finally {
  if (createdUserIds.size && mongoose.connection.readyState === 1) {
    try {
      await User.deleteMany({ _id: { $in: [...createdUserIds] } });
      console.log(`CLEANUP: removed ${createdUserIds.size} integration-test user account(s).`);
    } catch {
      console.error('CLEANUP FAILED: one or more tracked integration-test accounts may remain.');
      process.exitCode = 1;
    }
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  if (!testSucceeded) process.exitCode = 1;
}
