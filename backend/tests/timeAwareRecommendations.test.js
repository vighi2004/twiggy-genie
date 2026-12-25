import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import Dish from '../src/models/Dish.js';
import Restaurant from '../src/models/Restaurant.js';
import Order from '../src/models/Order.js';
import User from '../src/models/User.js';
import recommendationRoutes from '../src/routes/recommendationRoutes.js';
import { createAccessToken } from '../src/middleware/authenticate.js';
import { getTimeAwareRecommendations, mealPeriodAt, restaurantOpenAt } from '../src/services/timeAwareRecommendationService.js';

const original = { dishFind: Dish.find, restaurantFind: Restaurant.find, orderFind: Order.find, userFind: User.findById };
const user = { _id: 'owner-a', city: 'Bengaluru', dietaryPreference: 'veg', allergens: ['peanut'], defaultBudget: 300 };
const restaurants = [
  { id: 'R001', name: 'Morning House', city: 'Bengaluru', cuisine: 'South Indian', rating: 4.8, open_hours: '05:00-23:00', is_open: true },
  { id: 'R002', name: 'Closed Place', city: 'Bengaluru', cuisine: 'North Indian', rating: 5, open_hours: '00:00-23:59', is_open: false },
  { id: 'R003', name: 'Overnight Kitchen', city: 'Bengaluru', cuisine: 'Street Food', rating: 4.5, open_hours: '22:00-03:00', is_open: true },
  { id: 'R004', name: 'Other City', city: 'Mumbai', cuisine: 'South Indian', rating: 5, open_hours: '00:00-23:59', is_open: true },
];
const dishes = [
  { id: 'D0001', restaurant_id: 'R001', name: 'Masala Dosa', veg_type: 'veg', jain_friendly: true, allergens: [], price: 180, rating: 4.7 },
  { id: 'D0002', restaurant_id: 'R001', name: 'Peanut Poha', veg_type: 'veg', jain_friendly: true, allergens: ['peanut'], price: 80, rating: 5 },
  { id: 'D0003', restaurant_id: 'R001', name: 'Chicken Biryani', veg_type: 'nonveg', jain_friendly: false, allergens: [], price: 220, rating: 5 },
  { id: 'D0004', restaurant_id: 'R001', name: 'Premium Dosa', veg_type: 'veg', jain_friendly: true, allergens: [], price: 450, rating: 5 },
  { id: 'D0005', restaurant_id: 'R001', name: 'Plain Bowl', veg_type: 'veg', jain_friendly: true, allergens: [], price: 200, rating: 4 },
  { id: 'D0006', restaurant_id: 'R003', name: 'Night Roll', veg_type: 'veg', jain_friendly: true, allergens: [], price: 150, rating: 4.2 },
];
Restaurant.find = (filter) => ({ select() { return this; }, lean: async () => restaurants.filter((item) => filter.city === item.city && filter.is_open === item.is_open) });
Dish.find = (filter) => ({ select() { return this; }, lean: async () => dishes.filter((item) => filter.restaurant_id.$in.includes(item.restaurant_id)) });
Order.find = () => ({ select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => [] });

try {
  // These input UTC timestamps correspond to the listed IST wall times after +05:30.
  const ist = (hour, minute) => new Date(Date.UTC(2026, 11, 25, hour, minute) - 330 * 60 * 1000);
  const boundaryCases = [[0, 29, 'late_night'], [0, 30, 'late_night'], [5, 59, 'late_night'], [6, 0, 'breakfast'],
    [10, 59, 'breakfast'], [11, 0, 'lunch'], [15, 59, 'lunch'], [16, 0, 'evening_snacks'],
    [18, 59, 'evening_snacks'], [19, 0, 'dinner'], [22, 59, 'dinner'], [23, 0, 'late_night']];
  for (const [hour, minute, expected] of boundaryCases) assert.equal(mealPeriodAt(ist(hour, minute)).key, expected, `${hour}:${minute}`);
  const envKeys = ['BREAKFAST', 'LUNCH', 'EVENING_SNACKS', 'DINNER', 'LATE_NIGHT'].map((key) => `TWIGGY_MEAL_${key}`);
  const oldPeriods = envKeys.map((key) => process.env[key]);
  try {
    ['05:00-10:00', '10:00-15:00', '15:00-18:00', '18:00-22:00', '22:00-05:00'].forEach((value, index) => { process.env[envKeys[index]] = value; });
    assert.equal(mealPeriodAt(ist(5, 30)).key, 'breakfast', 'valid contiguous period settings are configurable');
  } finally { envKeys.forEach((key, index) => oldPeriods[index] === undefined ? delete process.env[key] : process.env[key] = oldPeriods[index]); }
  assert.equal(restaurantOpenAt('22:00-03:00', 23 * 60), true);
  assert.equal(restaurantOpenAt('22:00-03:00', 2 * 60), true);
  assert.equal(restaurantOpenAt('22:00-03:00', 3 * 60), false);

  const breakfast = await getTimeAwareRecommendations(user, { now: ist(8, 0), personalizationEnabled: false });
  assert.equal(breakfast.meal_label, 'Breakfast');
  assert.deepEqual(breakfast.picks.map((item) => item.dish_id), ['D0001'], 'peanut, non-veg and over-budget dishes are excluded');
  assert.equal('preference_summary' in breakfast, false, 'opt-out removes order history from the response');
  const late = await getTimeAwareRecommendations(user, { now: ist(1, 30), personalizationEnabled: false });
  assert.equal(late.meal_label, 'Late-night meals');
  assert.deepEqual(late.picks.map((item) => item.dish_id), ['D0006']);
  const fallback = await getTimeAwareRecommendations(user, { now: ist(18, 0), personalizationEnabled: false });
  assert.equal(fallback.fallback, true);
  assert.ok(fallback.picks.length > 0, 'no semantic snack match falls back to safe open-menu dishes');
  user.city = 'Pune';
  const empty = await getTimeAwareRecommendations(user, { now: ist(18, 0), personalizationEnabled: false });
  assert.deepEqual(empty.picks, []);
  assert.match(empty.message, /No restaurants/);

  process.env.JWT_SECRET = 'time-aware-test-secret-which-is-at-least-32-bytes';
  process.env.JWT_ISSUER = 'twiggy-test'; process.env.JWT_AUDIENCE = 'twiggy-test-client'; process.env.JWT_EXPIRES_IN = '1h';
  const ownerId = new mongoose.Types.ObjectId();
  User.findById = (id) => ({ select: async () => String(id) === String(ownerId) ? { ...user, _id: ownerId, city: 'Bengaluru' } : null });
  const app = express(); app.use('/api/recommendations', recommendationRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/recommendations/time-aware?personalization_enabled=false`;
    assert.equal((await fetch(url)).status, 401, 'route requires authentication');
    const response = await fetch(url, { headers: { Authorization: `Bearer ${createAccessToken(ownerId)}` } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.meal_label);
    assert.equal('preference_summary' in body, false);
  } finally { await new Promise((resolve) => server.close(resolve)); }
  console.log('PASS: IST meal boundaries, midnight transition, overnight opening hours, profile filters, opt-out and empty/fallback behavior.');
} finally {
  Dish.find = original.dishFind; Restaurant.find = original.restaurantFind; Order.find = original.orderFind; User.findById = original.userFind;
}

