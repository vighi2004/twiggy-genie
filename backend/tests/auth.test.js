import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import app from '../src/app.js';
import User from '../src/models/User.js';

process.env.JWT_SECRET = 'test-only-secret-that-is-longer-than-32-characters';
process.env.JWT_ISSUER = 'twiggy-auth-tests';
process.env.JWT_AUDIENCE = 'twiggy-test-client';
process.env.JWT_EXPIRES_IN = '1h';

const usersByEmail = new Map();
const usersById = new Map();
const originalSave = User.prototype.save;
const originalFindOne = User.findOne;
const originalFindById = User.findById;
const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

User.prototype.save = async function saveStub() {
  if (usersByEmail.has(this.email) && usersByEmail.get(this.email) !== this) {
    const error = new Error('duplicate');
    error.code = 11000;
    error.keyPattern = { email: 1 };
    throw error;
  }
  this._id = new mongoose.Types.ObjectId();
  usersByEmail.set(this.email, this);
  usersById.set(String(this._id), this);
  return this;
};
User.findOne = (query) => ({
  select: () => Promise.resolve(usersByEmail.get(query.email) ?? null),
});
User.findById = (id) => ({
  select: () => Promise.resolve(usersById.get(String(id)) ?? null),
});

async function request(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, data: await response.json() };
}

try {
  const input = {
    name: 'Auth Test', email: 'TEST@example.com', password: 'correct-horse-battery-123',
    dietaryPreference: 'jain', allergens: ['peanut'], city: 'Pune', defaultBudget: 850,
    deliveryAddresses: [{ label: 'Home', line: '42 Test Road', city: 'Pune', lat: 18.52, lng: 73.85 }],
  };
  const evalInput = { diet: 'veg', allergens: ['peanut'], city: 'Mumbai', budget: 500 };
  const evalTokenResponse = await request('/api/eval/token', { method: 'POST', body: evalInput });
  assert.equal(evalTokenResponse.status, 200);
  assert.deepEqual(Object.keys(evalTokenResponse.data), ['token']);
  const evalProfile = await request('/api/auth/me', { token: evalTokenResponse.data.token });
  assert.equal(evalProfile.status, 200);
  assert.equal(evalProfile.data.user.dietaryPreference, 'veg');
  assert.deepEqual(evalProfile.data.user.allergens, ['peanut']);
  assert.equal(evalProfile.data.user.city, 'Mumbai');
  assert.equal(evalProfile.data.user.defaultBudget, 500);
  assert.equal(evalProfile.data.user.accountType, 'eval');
  const evalAddress = evalProfile.data.user.deliveryAddresses[0];
  assert.equal(evalAddress.city, 'Mumbai');
  assert.equal(evalAddress.locationSource, 'city_default');
  assert.equal(String(evalProfile.data.user.defaultAddressId), evalAddress._id);
  assert.ok(Number.isFinite(evalAddress.lat) && Number.isFinite(evalAddress.lng));
  const firstEvalId = String(usersById.get(evalProfile.data.user._id)._id);
  const secondEvalResponse = await request('/api/eval/token', { method: 'POST', body: evalInput });
  const secondEvalProfile = await request('/api/auth/me', { token: secondEvalResponse.data.token });
  assert.equal(secondEvalResponse.status, 200);
  assert.notEqual(String(secondEvalProfile.data.user._id), firstEvalId);
  assert.notEqual(secondEvalResponse.data.token, evalTokenResponse.data.token);
  assert.equal(usersById.get(firstEvalId).dietaryPreference, 'veg');
  assert.equal(usersById.get(String(secondEvalProfile.data.user._id)).accountType, 'eval');
  for (const diet of ['jain', 'eggetarian', 'nonveg']) {
    const dietToken = await request('/api/eval/token', { method: 'POST', body: { ...evalInput, diet } });
    assert.equal(dietToken.status, 200);
    assert.equal((await request('/api/auth/me', { token: dietToken.data.token })).data.user.dietaryPreference, diet);
  }
  await request('/api/profile', { method: 'PATCH', token: evalTokenResponse.data.token, body: { city: 'Delhi', defaultBudget: 900 } });
  const isolatedSecondProfile = await request('/api/auth/me', { token: secondEvalResponse.data.token });
  assert.equal(isolatedSecondProfile.data.user.city, 'Mumbai');
  assert.equal(isolatedSecondProfile.data.user.defaultBudget, 500);
  for (const invalidProfile of [
    { ...evalInput, diet: 'vegan' },
    { ...evalInput, allergens: ['unknown'] },
    { ...evalInput, allergens: ['peanut', 'peanut'] },
    { ...evalInput, city: 'Atlantis' },
    { ...evalInput, budget: 0 },
    { ...evalInput, budget: 1.5 },
    { ...evalInput, role: 'admin' },
  ]) {
    assert.equal((await request('/api/eval/token', { method: 'POST', body: invalidProfile })).status, 400);
  }
  const invalidSignup = await request('/api/auth/signup', { method: 'POST', body: { ...input, role: 'admin' } });
  assert.equal(invalidSignup.status, 400);
  const signup = await request('/api/auth/signup', { method: 'POST', body: input });
  assert.equal(signup.status, 201);
  assert.equal(signup.data.user.email, 'test@example.com');
  assert.equal(signup.data.user.dietaryPreference, 'jain');
  assert.equal('passwordHash' in signup.data.user, false);
  assert.equal(usersByEmail.get('test@example.com').passwordHash.startsWith('$2'), true);

  const duplicate = await request('/api/auth/signup', { method: 'POST', body: { ...input, email: ' test@example.com ' } });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.error.code, 'EMAIL_IN_USE');

  const login = await request('/api/auth/login', { method: 'POST', body: { email: ' TEST@EXAMPLE.COM ', password: input.password } });
  assert.equal(login.status, 200);
  assert.ok(login.data.token);
  assert.equal('passwordHash' in login.data.user, false);
  const incorrectPassword = await request('/api/auth/login', { method: 'POST', body: { email: input.email, password: 'wrong-password-123' } });
  assert.equal(incorrectPassword.status, 401);

  assert.equal((await request('/api/auth/me', { token: signup.data.token })).status, 200);
  const profile = await request('/api/auth/me', { token: signup.data.token });
  assert.equal(profile.data.user.email, 'test@example.com');
  assert.equal('passwordHash' in profile.data.user, false);
  const updated = await request('/api/profile', {
    method: 'PATCH', token: signup.data.token,
    body: { city: 'Mumbai', dietaryPreference: 'eggetarian', allergens: ['soy', 'egg'], defaultBudget: 1200 },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.user.city, 'Mumbai');
  assert.equal(updated.data.user.dietaryPreference, 'eggetarian');
  assert.equal(updated.data.user.defaultBudget, 1200);
  assert.equal((await request('/api/profile', { method: 'PATCH', token: signup.data.token, body: { dietaryPreference: 'vegan' } })).status, 400);
  assert.equal((await request('/api/profile', { method: 'PATCH', token: signup.data.token, body: { allergens: ['made_up'] } })).status, 400);
  assert.equal((await request('/api/profile', { method: 'PATCH', token: signup.data.token, body: { defaultBudget: 0 } })).status, 400);
  assert.equal((await request('/api/profile', { method: 'PATCH', token: signup.data.token, body: { passwordHash: 'overwrite' } })).status, 400);

  const addedAddress = await request('/api/profile/addresses', {
    method: 'POST', token: signup.data.token,
    body: { label: 'Work', line: '8 Market Street', city: 'Mumbai', lat: 19.07, lng: 72.87 },
  });
  assert.equal(addedAddress.status, 201);
  const addressId = addedAddress.data.address._id;
  assert.notEqual(String(addedAddress.data.defaultAddressId), addressId);
  const selectedAddress = await request(`/api/profile/addresses/${addressId}/default`, { method: 'PUT', token: signup.data.token });
  assert.equal(selectedAddress.status, 200);
  assert.equal(String(selectedAddress.data.defaultAddressId), addressId);
  const editedAddress = await request(`/api/profile/addresses/${addressId}`, {
    method: 'PATCH', token: signup.data.token, body: { lat: 19.08, lng: 72.88 },
  });
  assert.equal(editedAddress.status, 200);
  assert.equal(editedAddress.data.address.lat, 19.08);
  assert.equal((await request(`/api/profile/addresses/${addressId}`, {
    method: 'PATCH', token: signup.data.token, body: { lat: 91 },
  })).status, 400);

  const otherSignup = await request('/api/auth/signup', {
    method: 'POST', body: { name: 'Other User', email: 'other@example.com', password: input.password, city: 'Pune' },
  });
  assert.equal(otherSignup.status, 201);
  assert.equal((await request(`/api/profile/addresses/${addressId}`, { token: otherSignup.data.token })).status, 404);
  assert.equal((await request(`/api/profile/addresses/${addressId}/default`, { method: 'PUT', token: otherSignup.data.token })).status, 404);
  assert.equal((await request(`/api/profile/addresses/${addressId}`, { method: 'DELETE', token: otherSignup.data.token })).status, 404);
  assert.equal((await request(`/api/profile/addresses/${addressId}`, { method: 'DELETE', token: signup.data.token })).status, 200);
  assert.equal((await request('/api/profile', { token: otherSignup.data.token })).data.user.city, 'Pune');
  assert.equal((await request('/api/auth/me')).status, 401);
  assert.equal((await request('/api/auth/me', { token: 'not.a.jwt' })).status, 401);
  console.log('PASS: signup/login, eval tokens, profile/address validation and updates, credential errors, cross-user isolation, and valid/invalid/missing bearer tokens.');
} finally {
  User.prototype.save = originalSave;
  User.findOne = originalFindOne;
  User.findById = originalFindById;
  await new Promise((resolve) => server.close(resolve));
}


