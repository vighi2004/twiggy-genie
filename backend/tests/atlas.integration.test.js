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
import Cart from '../src/models/Cart.js';
import Restaurant from '../src/models/Restaurant.js';
import Dish from '../src/models/Dish.js';
import Confirmation from '../src/models/Confirmation.js';
import Order from '../src/models/Order.js';
import { placeOrder } from '../src/services/orderPreviewService.js';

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
  let baseUrl = `http://127.0.0.1:${server.address().port}`;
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

  const selectPuneAddress = await jsonRequest(baseUrl, `/api/profile/addresses/${firstAddressId}/default`, {
    method: 'PUT', token: login.data.token,
  });
  assert.equal(selectPuneAddress.status, 200);
  const catalog = await jsonRequest(baseUrl, '/api/restaurants?availability=true&max_distance_km=1000&max_eta_minutes=10000&sort=eta&limit=100', {
    token: login.data.token,
  });
  assert.equal(catalog.status, 200, 'Atlas-backed restaurant discovery should run');
  assert.ok(catalog.data.items.length > 0, 'Pune catalog should have eligible restaurants');
  for (let index = 0; index < catalog.data.items.length; index += 1) {
    const item = catalog.data.items[index];
    assert.match(item.id, /^R\d{3}$/);
    assert.equal(item.is_open, true);
    assert.ok(Number.isFinite(item.distanceKm) && Number.isInteger(item.travelMinutes) && Number.isInteger(item.etaMinutes));
    assert.ok(item.etaMinutes >= item.prepMinutes);
    if (index > 0) assert.ok(catalog.data.items[index - 1].etaMinutes <= item.etaMinutes, 'ETA sort should be ascending');
  }
  const nearRestaurants = await jsonRequest(baseUrl, '/api/restaurants?max_distance_km=0&limit=100', { token: login.data.token });
  assert.equal(nearRestaurants.status, 200);
  assert.equal(nearRestaurants.data.total, 0, 'distance filter should be applied before results are returned');
  const catalogMenu = await jsonRequest(baseUrl, `/api/restaurants/${catalog.data.items[0].id}/menu`, { token: login.data.token });
  assert.equal(catalogMenu.status, 200, 'Atlas-backed menu retrieval should run');
  for (const dish of catalogMenu.data.items) {
    assert.ok(['veg', 'egg'].includes(dish.veg_type));
    assert.ok(!dish.allergens?.includes('soy'));
    assert.ok(Number.isInteger(dish.etaMinutes));
  }
  console.log('PASS: Atlas-backed restaurant filters, profile-safe menus, distance, preparation aggregation, ETA and sorting');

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
  const openRestaurants = await Restaurant.find({ city: 'Pune', is_open: true }).lean();
  let openRestaurant; let eligibleDish;
  for (const candidate of openRestaurants) {
    eligibleDish = await Dish.findOne({ restaurant_id: candidate.id, veg_type: { $in: ['veg', 'egg'] }, allergens: { $nin: ['soy'] } }).lean();
    if (eligibleDish) { openRestaurant = candidate; break; }
  }
  assert.ok(openRestaurant && eligibleDish, 'Atlas needs an open Pune restaurant with an eggetarian soy-free dish');
  const batchCandidate = await Dish.findOne({ restaurant_id: openRestaurant.id, id: { $ne: eligibleDish.id }, veg_type: { $in: ['veg', 'egg'] }, allergens: { $nin: ['soy'] } }).lean();
  assert.ok(batchCandidate, 'Atlas needs a second eligible dish in the same restaurant for batch coverage');
  const batchAccount = await jsonRequest(baseUrl, '/api/eval/token', { method: 'POST', body: { diet: 'eggetarian', allergens: ['soy'], city: 'Pune', budget: 100000 } });
  assert.equal(batchAccount.status, 200); const batchUserId = rememberTokenUser(batchAccount.data.token);
  const batchStart = (await jsonRequest(baseUrl, '/api/cart', { token: batchAccount.data.token })).data.cart;
  const batchMutationId = randomUUID().replaceAll('-', '');
  const batch = await jsonRequest(baseUrl, '/api/cart/items/batch', { method: 'POST', token: batchAccount.data.token, body: {
    items: [{ dish_id: eligibleDish.id, quantity: 2 }, { dish_id: batchCandidate.id, quantity: 1 }], version: batchStart.version, mutation_id: batchMutationId,
  } });
  assert.equal(batch.status, 200); assert.equal(batch.data.cart.items.length, 2); assert.equal(batch.data.cart.version, batchStart.version + 1);
  assert.equal(batch.data.cart.total, eligibleDish.price * 2 + batchCandidate.price);
  const batchPreview = await jsonRequest(baseUrl, '/api/orders/preview', { method: 'POST', token: batchAccount.data.token, body: {} });
  assert.equal(batchPreview.status, 200);
  const followupBatch = await jsonRequest(baseUrl, '/api/cart/items/batch', { method: 'POST', token: batchAccount.data.token, body: {
    items: [{ dish_id: eligibleDish.id, quantity: 1 }], version: batch.data.cart.version, mutation_id: randomUUID().replaceAll('-', ''),
  } });
  assert.equal(followupBatch.status, 200);
  assert.ok((await Confirmation.findOne({ id: batchPreview.data.preview.confirmation_id, userId: batchUserId })).consumedAt);
  const replay = await jsonRequest(baseUrl, '/api/cart/items/batch', { method: 'POST', token: batchAccount.data.token, body: {
    items: [{ dish_id: eligibleDish.id, quantity: 2 }, { dish_id: batchCandidate.id, quantity: 1 }], version: batchStart.version, mutation_id: batchMutationId,
  } });
  assert.equal(replay.status, 409); assert.equal(replay.data.error.code, 'DUPLICATE_MUTATION');
  const mixedFailure = await jsonRequest(baseUrl, '/api/cart/items/batch', { method: 'POST', token: batchAccount.data.token, body: {
    items: [{ dish_id: eligibleDish.id, quantity: 1 }, { dish_id: 'D9999', quantity: 1 }], version: followupBatch.data.cart.version, mutation_id: randomUUID().replaceAll('-', ''),
  } });
  assert.equal(mixedFailure.status, 404);
  const batchUnchanged = (await jsonRequest(baseUrl, '/api/cart', { token: batchAccount.data.token })).data.cart;
  assert.equal(batchUnchanged.version, followupBatch.data.cart.version); assert.deepEqual(batchUnchanged.items, followupBatch.data.cart.items);
  const staleBatch = await jsonRequest(baseUrl, '/api/cart/items/batch', { method: 'POST', token: batchAccount.data.token, body: {
    items: [{ dish_id: eligibleDish.id, quantity: 1 }], version: batchStart.version, mutation_id: randomUUID().replaceAll('-', ''),
  } });
  assert.equal(staleBatch.status, 409); assert.equal(staleBatch.data.error.code, 'CART_VERSION_CONFLICT');
  const foreignBatch = await jsonRequest(baseUrl, '/api/cart/items/batch', { method: 'POST', token: secondSignup.data.token, body: {
    items: [{ dish_id: eligibleDish.id, quantity: 1 }], version: followupBatch.data.cart.version, mutation_id: randomUUID().replaceAll('-', ''),
  } });
  assert.notEqual(foreignBatch.status, 200);
  const budgetUser = await User.findById(batchUserId); budgetUser.defaultBudget = 1; await budgetUser.save();
  const budgetBatch = await jsonRequest(baseUrl, '/api/cart/items/batch', { method: 'POST', token: batchAccount.data.token, body: {
    items: [{ dish_id: eligibleDish.id, quantity: 1 }], version: followupBatch.data.cart.version, mutation_id: randomUUID().replaceAll('-', ''),
  } });
  assert.equal(budgetBatch.status, 409); assert.equal(budgetBatch.data.error.code, 'BUDGET_EXCEEDED');
  const stillUnchanged = await Cart.findOne({ userId: batchUserId }).lean();
  assert.equal(stillUnchanged.version, followupBatch.data.cart.version);
  assert.deepEqual(stillUnchanged.items.map((item) => ({ dishId: item.dishId, quantity: item.quantity })),
    followupBatch.data.cart.items.map((item) => ({ dishId: item.dish_id, quantity: item.quantity })));
  const cartRead = await jsonRequest(baseUrl, '/api/cart', { token: login.data.token });
  assert.equal(cartRead.status, 200); assert.equal(cartRead.data.cart.version, 0);
  const add = await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: login.data.token, body: { dish_id: eligibleDish.id, quantity: 2, version: 0 } });
  assert.equal(add.status, 200); assert.equal(add.data.cart.total, eligibleDish.price * 2); assert.equal(add.data.cart.version, 1);
  const priceAttempt = await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: login.data.token, body: { dish_id: eligibleDish.id, quantity: 1, version: 1, price: 1 } });
  assert.equal(priceAttempt.status, 400);
  const invalidQuantity = await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: login.data.token, body: { dish_id: eligibleDish.id, quantity: 1.5, version: 1 } });
  assert.equal(invalidQuantity.status, 400);
  const updated = await jsonRequest(baseUrl, `/api/cart/items/${eligibleDish.id}`, { method: 'PATCH', token: login.data.token, body: { quantity: 3, version: 1 } });
  assert.equal(updated.status, 200); assert.equal(updated.data.cart.total, eligibleDish.price * 3);
  const decreased = await jsonRequest(baseUrl, `/api/cart/items/${eligibleDish.id}`, { method: 'PATCH', token: login.data.token, body: { quantity: 1, version: 2 } });
  assert.equal(decreased.status, 200); assert.equal(decreased.data.cart.total, eligibleDish.price);
  const staleEdit = await jsonRequest(baseUrl, `/api/cart/items/${eligibleDish.id}`, { method: 'PATCH', token: login.data.token, body: { quantity: 4, version: 1 } });
  assert.equal(staleEdit.status, 409);
  const replacementDish = await Dish.findOne({ restaurant_id: openRestaurant.id, id: { $ne: eligibleDish.id }, veg_type: { $in: ['veg', 'egg'] }, allergens: { $nin: ['soy'] } }).lean();
  let activeCartDishId = eligibleDish.id;
  if (replacementDish) {
    const replace = await jsonRequest(baseUrl, '/api/cart/items/replace', { method: 'POST', token: login.data.token,
      body: { old_dish_id: eligibleDish.id, new_dish_id: replacementDish.id, quantity: 1, version: 3 } });
    assert.equal(replace.status, 200); assert.deepEqual(replace.data.cart.items.map((item) => item.dish_id), [replacementDish.id]);
    assert.equal(replace.data.cart.items[0].quantity, 1); activeCartDishId = replacementDish.id;
    const failedReplace = await jsonRequest(baseUrl, '/api/cart/items/replace', { method: 'POST', token: login.data.token,
      body: { old_dish_id: replacementDish.id, new_dish_id: 'D9999', quantity: 1, version: 4 } });
    assert.equal(failedReplace.status, 404);
    const afterFailure = await jsonRequest(baseUrl, '/api/cart', { token: login.data.token });
    assert.deepEqual(afterFailure.data.cart.items.map((item) => item.dish_id), [replacementDish.id]);
    const staleReplace = await jsonRequest(baseUrl, '/api/cart/items/replace', { method: 'POST', token: login.data.token,
      body: { old_dish_id: replacementDish.id, new_dish_id: eligibleDish.id, quantity: 1, version: 3 } });
    assert.equal(staleReplace.status, 409);
  }
  const foreignCart = await jsonRequest(baseUrl, '/api/cart', { token: secondSignup.data.token });
  assert.equal(foreignCart.data.cart.items.length, 0);
  const closedRestaurant = await Restaurant.findOne({ city: 'Pune', is_open: false }).lean();
  if (closedRestaurant) {
    const secondUser = await User.findById(secondUserId); secondUser.city = 'Pune'; await secondUser.save();
    const closedDish = await Dish.findOne({ restaurant_id: closedRestaurant.id }).lean();
    if (closedDish) assert.equal((await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: secondSignup.data.token, body: { dish_id: closedDish.id, quantity: 1, version: 0 } })).status, 409);
  }
  const allergyUser = await User.findById(evalUserIdOne); allergyUser.city = 'Pune'; await allergyUser.save();
  const allergyDish = await Dish.findOne({ restaurant_id: openRestaurant.id, allergens: { $in: ['peanut'] } }).lean();
  if (allergyDish) assert.equal((await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: evalOne.data.token, body: { dish_id: allergyDish.id, quantity: 1, version: 0 } })).status, 409);
  const jainUser = await User.findById(evalUserIdOne);
  jainUser.city = 'Pune'; jainUser.defaultBudget = 1; await jainUser.save();
  const budgetDish = await Dish.findOne({ restaurant_id: openRestaurant.id, veg_type: 'veg', jain_friendly: true, allergens: { $nin: ['peanut'] } }).lean();
  if (budgetDish) {
    const overBudget = await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: evalOne.data.token, body: { dish_id: budgetDish.id, quantity: 1, version: 0 } });
    assert.equal(overBudget.status, 409); assert.equal(overBudget.data.error.code, 'BUDGET_EXCEEDED');
    jainUser.defaultBudget = 1000; await jainUser.save();
    const dietDish = await Dish.findOne({ restaurant_id: openRestaurant.id, veg_type: 'nonveg' }).lean();
    if (dietDish) { const unsafe = await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: evalOne.data.token, body: { dish_id: dietDish.id, quantity: 1, version: 0 } }); assert.equal(unsafe.status, 409); assert.equal(unsafe.data.error.code, 'DIET_VIOLATION'); }
  }
  const remove = await jsonRequest(baseUrl, `/api/cart/items/${activeCartDishId}?version=${replacementDish ? 4 : 3}`, { method: 'DELETE', token: login.data.token });
  assert.equal(remove.status, 200); assert.equal(remove.data.cart.items.length, 0);
  const clear = await jsonRequest(baseUrl, '/api/cart', { method: 'DELETE', token: login.data.token, body: { version: replacementDish ? 5 : 4 } });
  assert.equal(clear.status, 200);
  await Promise.all([Confirmation.init(), Order.init()]);
  const confirmationIndexes = await Confirmation.collection.indexes();
  const orderIndexes = await Order.collection.indexes();
  assert.ok(confirmationIndexes.some((index) => index.key.id === 1 && index.unique), 'confirmation ID index must be unique');
  assert.ok(confirmationIndexes.some((index) => index.key.expiresAt === 1 && index.expireAfterSeconds === 0), 'confirmation TTL index must exist');
  assert.ok(orderIndexes.some((index) => index.key.confirmationId === 1 && index.unique), 'order confirmation ID index must be unique');

  const checkoutUser = await jsonRequest(baseUrl, '/api/eval/token', { method: 'POST', body: { diet: 'nonveg', allergens: [], city: 'Mumbai', budget: 100000 } });
  assert.equal(checkoutUser.status, 200); const checkoutUserId = rememberTokenUser(checkoutUser.data.token);
  const foreignCheckout = await jsonRequest(baseUrl, '/api/eval/token', { method: 'POST', body: { diet: 'nonveg', allergens: [], city: 'Mumbai', budget: 100000 } });
  assert.equal(foreignCheckout.status, 200); rememberTokenUser(foreignCheckout.data.token);
  const checkoutRestaurant = await Restaurant.findOne({ city: 'Mumbai', is_open: true }).lean();
  const checkoutDish = await Dish.findOne({ restaurant_id: checkoutRestaurant.id, price: { $gte: 30, $lte: 1000 } }).lean();
  assert.ok(checkoutDish, 'Atlas must contain a reasonably priced dish for placement integration coverage');
  let checkoutCart = (await jsonRequest(baseUrl, '/api/cart', { token: checkoutUser.data.token })).data.cart;
  const checkoutAdd = await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: checkoutUser.data.token, body: { dish_id: checkoutDish.id, quantity: 1, version: checkoutCart.version } });
  assert.equal(checkoutAdd.status, 200);
  const preview = await jsonRequest(baseUrl, '/api/orders/preview', { method: 'POST', token: checkoutUser.data.token, body: {} });
  assert.equal(preview.status, 200); const confirmationId = preview.data.preview.confirmation_id;
  const persistedConfirmation = await Confirmation.findOne({ id: confirmationId, userId: checkoutUserId }).lean();
  assert.ok(persistedConfirmation); assert.equal(persistedConfirmation.snapshotHash.length, 64);
  const foreignPreview = await jsonRequest(baseUrl, '/api/orders/place', { method: 'POST', token: foreignCheckout.data.token, body: { confirmation_id: confirmationId } });
  assert.equal(foreignPreview.status, 404); assert.equal(foreignPreview.data.error.code, 'CONFIRMATION_NOT_FOUND');
  const concurrentPlaces = await Promise.all([
    jsonRequest(baseUrl, '/api/orders/place', { method: 'POST', token: checkoutUser.data.token, body: { confirmation_id: confirmationId } }),
    jsonRequest(baseUrl, '/api/orders/place', { method: 'POST', token: checkoutUser.data.token, body: { confirmation_id: confirmationId } }),
  ]);
  assert.equal(concurrentPlaces.filter((result) => result.status === 201).length, 1, 'only one concurrent placement should succeed');
  assert.equal(concurrentPlaces.filter((result) => result.status === 409).length, 1, 'concurrent replay should conflict');
  assert.equal(await Order.countDocuments({ confirmationId }), 1); assert.ok((await Confirmation.findOne({ id: confirmationId })).consumedAt);
  const firstOrderId = concurrentPlaces.find((result) => result.status === 201).data.order.order_id;
  const ownerHistory = await jsonRequest(baseUrl, '/api/orders', { token: checkoutUser.data.token });
  assert.equal(ownerHistory.status, 200); assert.ok(ownerHistory.data.orders.some((order) => order.order_id === firstOrderId));
  const foreignDetail = await jsonRequest(baseUrl, `/api/orders/${firstOrderId}`, { token: foreignCheckout.data.token });
  assert.equal(foreignDetail.status, 404); assert.equal(foreignDetail.data.error.code, 'ORDER_NOT_FOUND');
  const ownerDetail = await jsonRequest(baseUrl, `/api/orders/${firstOrderId}`, { token: checkoutUser.data.token });
  assert.equal(ownerDetail.status, 200); assert.equal(ownerDetail.data.order.items[0].unit_price, checkoutDish.price);
  const initialTracking = await jsonRequest(baseUrl, `/api/orders/${firstOrderId}/track`, { token: checkoutUser.data.token });
  assert.equal(initialTracking.status, 200); assert.equal(initialTracking.data.tracking.simulated_delivery, true);
  const earlyCancel = await jsonRequest(baseUrl, `/api/orders/${firstOrderId}/cancel`, { method: 'POST', token: checkoutUser.data.token, body: {} });
  assert.equal(earlyCancel.status, 200); assert.equal(earlyCancel.data.order.status, 'CANCELLED');
  const repeatedCancel = await jsonRequest(baseUrl, `/api/orders/${firstOrderId}/cancel`, { method: 'POST', token: checkoutUser.data.token, body: {} });
  assert.equal(repeatedCancel.status, 409); assert.equal(repeatedCancel.data.error.code, 'ORDER_TERMINAL');
  checkoutCart = (await jsonRequest(baseUrl, '/api/cart', { token: checkoutUser.data.token })).data.cart; assert.equal(checkoutCart.items.length, 0);

  const highAdd = await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: checkoutUser.data.token, body: { dish_id: checkoutDish.id, quantity: 99, version: checkoutCart.version } }); assert.equal(highAdd.status, 200);
  const highPreview = await jsonRequest(baseUrl, '/api/orders/preview', { method: 'POST', token: checkoutUser.data.token, body: {} });
  assert.equal(highPreview.status, 200); assert.equal(highPreview.data.preview.additional_approval_required, true);
  const highId = highPreview.data.preview.confirmation_id;
  const blockedHigh = await jsonRequest(baseUrl, '/api/orders/place', { method: 'POST', token: checkoutUser.data.token, body: { confirmation_id: highId } });
  assert.equal(blockedHigh.status, 409); assert.equal(blockedHigh.data.error.code, 'HIGH_VALUE_APPROVAL_REQUIRED');
  const approvedHigh = await jsonRequest(baseUrl, `/api/orders/confirmations/${highId}/approve-high-value`, { method: 'POST', token: checkoutUser.data.token, body: {} });
  assert.equal(approvedHigh.status, 200); assert.ok((await Confirmation.findOne({ id: highId })).highValueApprovedAt);
  const placedHigh = await jsonRequest(baseUrl, '/api/orders/place', { method: 'POST', token: checkoutUser.data.token, body: { confirmation_id: highId } });
  assert.equal(placedHigh.status, 201); assert.equal(placedHigh.data.order.total, checkoutDish.price * 99);
  const deliveredId = placedHigh.data.order.order_id;
  await Order.collection.updateOne({ _id: new mongoose.Types.ObjectId(deliveredId), userId: new mongoose.Types.ObjectId(checkoutUserId) }, { $set: { 'statusSchedule.acceptedAt': new Date(0), 'statusSchedule.preparingAt': new Date(1), 'statusSchedule.outForDeliveryAt': new Date(2), 'statusSchedule.deliveredAt': new Date(3) } });
  await new Promise((resolve) => server.close(resolve));
  server = app.listen(0); await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const deliveredTracking = await jsonRequest(baseUrl, `/api/orders/${deliveredId}/track`, { token: checkoutUser.data.token });
  assert.equal(deliveredTracking.status, 200); assert.equal(deliveredTracking.data.tracking.status, 'DELIVERED');
  const persistedDelivered = await Order.findById(deliveredId).lean();
  assert.deepEqual(persistedDelivered.statusHistory.map((event) => event.status), ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  assert.equal((await jsonRequest(baseUrl, `/api/orders/${deliveredId}/cancel`, { method: 'POST', token: checkoutUser.data.token, body: {} })).data.error.code, 'ORDER_TERMINAL');
  // A second request observes the persisted terminal state, independent of in-memory timers.
  assert.equal((await jsonRequest(baseUrl, `/api/orders/${deliveredId}/track`, { token: checkoutUser.data.token })).data.tracking.status, 'DELIVERED');

  checkoutCart = (await jsonRequest(baseUrl, '/api/cart', { token: checkoutUser.data.token })).data.cart;
  assert.equal((await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: checkoutUser.data.token, body: { dish_id: checkoutDish.id, quantity: 1, version: checkoutCart.version } })).status, 200);
  const dispatchPreview = await jsonRequest(baseUrl, '/api/orders/preview', { method: 'POST', token: checkoutUser.data.token, body: {} });
  assert.equal(dispatchPreview.status, 200);
  const dispatchPlace = await jsonRequest(baseUrl, '/api/orders/place', { method: 'POST', token: checkoutUser.data.token, body: { confirmation_id: dispatchPreview.data.preview.confirmation_id } });
  assert.equal(dispatchPlace.status, 201);
  const dispatchId = dispatchPlace.data.order.order_id;
  await Order.collection.updateOne({ _id: new mongoose.Types.ObjectId(dispatchId), userId: new mongoose.Types.ObjectId(checkoutUserId) }, { $set: { 'statusSchedule.acceptedAt': new Date(0), 'statusSchedule.preparingAt': new Date(1), 'statusSchedule.outForDeliveryAt': new Date(2), 'statusSchedule.deliveredAt': new Date(Date.now() + 60000) } });
  const concurrentLifecycle = await Promise.all([
    jsonRequest(baseUrl, `/api/orders/${dispatchId}/track`, { token: checkoutUser.data.token }),
    jsonRequest(baseUrl, `/api/orders/${dispatchId}/cancel`, { method: 'POST', token: checkoutUser.data.token, body: {} }),
  ]);
  const dispatchState = await Order.findById(dispatchId).lean();
  assert.equal(dispatchState.status, 'OUT_FOR_DELIVERY');
  assert.equal(dispatchState.statusHistory.filter((entry) => entry.status === 'OUT_FOR_DELIVERY').length, 1, 'race cannot duplicate a lifecycle transition');
  assert.equal(concurrentLifecycle.some((result) => result.status === 200), true);
  assert.equal(concurrentLifecycle.some((result) => result.status === 409), true, 'cancellation racing dispatch must be denied');

  checkoutCart = (await jsonRequest(baseUrl, '/api/cart', { token: checkoutUser.data.token })).data.cart;
  assert.equal((await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: checkoutUser.data.token, body: { dish_id: checkoutDish.id, quantity: 1, version: checkoutCart.version } })).status, 200);
  const stalePreview = await jsonRequest(baseUrl, '/api/orders/preview', { method: 'POST', token: checkoutUser.data.token, body: {} }); assert.equal(stalePreview.status, 200);
  const changedCart = (await jsonRequest(baseUrl, '/api/cart', { token: checkoutUser.data.token })).data.cart;
  assert.equal((await jsonRequest(baseUrl, `/api/cart/items/${checkoutDish.id}`, { method: 'PATCH', token: checkoutUser.data.token, body: { quantity: 2, version: changedCart.version } })).status, 200);
  const stalePlace = await jsonRequest(baseUrl, '/api/orders/place', { method: 'POST', token: checkoutUser.data.token, body: { confirmation_id: stalePreview.data.preview.confirmation_id } });
  assert.equal(stalePlace.status, 409); assert.equal(stalePlace.data.error.code, 'CONFIRMATION_CONSUMED');

  checkoutCart = (await jsonRequest(baseUrl, '/api/cart', { token: checkoutUser.data.token })).data.cart;
  assert.equal((await jsonRequest(baseUrl, '/api/cart/items', { method: 'POST', token: checkoutUser.data.token, body: { dish_id: checkoutDish.id, quantity: 1, version: checkoutCart.version } })).status, 200);
  const rollbackPreview = await jsonRequest(baseUrl, '/api/orders/preview', { method: 'POST', token: checkoutUser.data.token, body: {} }); assert.equal(rollbackPreview.status, 200);
  const rollbackId = rollbackPreview.data.preview.confirmation_id; const rollbackVersion = rollbackPreview.data.preview.cart_version;
  const realOrderCreate = Order.create; Order.create = async () => { throw new Error('test order insert failure'); };
  const rollbackResult = await jsonRequest(baseUrl, '/api/orders/place', { method: 'POST', token: checkoutUser.data.token, body: { confirmation_id: rollbackId } });
  Order.create = realOrderCreate;
  assert.equal(rollbackResult.status, 500); assert.equal((await Confirmation.findOne({ id: rollbackId })).consumedAt, null);
  const rollbackCart = (await jsonRequest(baseUrl, '/api/cart', { token: checkoutUser.data.token })).data.cart;
  assert.equal(rollbackCart.version, rollbackVersion); assert.equal(rollbackCart.items.length, 1);
  const expirationClock = new Date(Date.now() + 6 * 60 * 1000);
  await assert.rejects(placeOrder(await User.findById(checkoutUserId), rollbackId, expirationClock), (error) => error.code === 'CONFIRMATION_EXPIRED');
  console.log('PASS: Atlas preview indexes/persistence, concurrent placement, ownership, high-value approval, stale/expired rejection and rollback');
  await Order.deleteMany({ userId: { $in: [...createdUserIds] } });
  await Confirmation.deleteMany({ userId: { $in: [...createdUserIds] } });
  await Cart.deleteMany({ userId: { $in: [...createdUserIds] } });
  console.log('PASS: Atlas cart operations, authoritative pricing, budget/diet/allergen/closed guards, stale versions, and user isolation');
  testSucceeded = true;
} catch (error) {
  console.error(`FAIL: Atlas integration test (${error.name ?? 'Error'}): ${error.message ?? 'No details available.'}`);
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  if (createdUserIds.size && mongoose.connection.readyState === 1) {
    try {
      await Order.deleteMany({ userId: { $in: [...createdUserIds] } });
      await Confirmation.deleteMany({ userId: { $in: [...createdUserIds] } });
      await Cart.deleteMany({ userId: { $in: [...createdUserIds] } });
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
