import assert from 'node:assert/strict';
import Dish from '../src/models/Dish.js';
import Restaurant from '../src/models/Restaurant.js';
import { getMenu, searchDishes } from '../src/services/catalogService.js';

const originalRestaurantFind = Restaurant.find;
const originalRestaurantFindOne = Restaurant.findOne;
const originalDishFind = Dish.find;
const originalDishCount = Dish.countDocuments;
const restaurants = [
  { id: 'R001', name: 'City Cafe', city: 'Mumbai', cuisine: 'Street Food', rating: 4.5, is_open: true, open_hours: '00:00-23:59', lat: 19.07, lng: 72.87 },
  { id: 'R002', name: 'Closed Cafe', city: 'Mumbai', cuisine: 'Street Food', rating: 4.9, is_open: true, open_hours: '09:00-10:00', lat: 19.07, lng: 72.87 },
  { id: 'R003', name: 'Pune Cafe', city: 'Pune', cuisine: 'Street Food', rating: 5, is_open: true, open_hours: '00:00-23:59', lat: 18.52, lng: 73.85 },
  { id: 'R004', name: 'Quiet Menu Cafe', city: 'Mumbai', cuisine: 'North Indian', rating: 2.1, is_open: true, open_hours: '00:00-23:59', lat: 19.08, lng: 72.88 },
  { id: 'R005', name: 'Bengaluru Cafe', city: 'Bengaluru', cuisine: 'North Indian', rating: 4.1, is_open: true, open_hours: '00:00-23:59', lat: 12.97, lng: 77.59 },
];
const dishes = [
  { id: 'D0001', restaurant_id: 'R001', name: 'Veg Burger', veg_type: 'veg', jain_friendly: true, allergens: [], price: 80, prep_minutes: 12, rating: 4.4 },
  { id: 'D0002', restaurant_id: 'R001', name: 'Peanut Burger', veg_type: 'veg', jain_friendly: true, allergens: ['peanut'], price: 50, prep_minutes: 10, rating: 5 },
  { id: 'D0003', restaurant_id: 'R001', name: 'Chicken Burger', veg_type: 'nonveg', jain_friendly: false, allergens: [], price: 90, prep_minutes: 14, rating: 4.8 },
  { id: 'D0004', restaurant_id: 'R001', name: 'Premium Burger', veg_type: 'veg', jain_friendly: true, allergens: [], price: 160, prep_minutes: 15, rating: 4.7 },
  { id: 'D0005', restaurant_id: 'R001', name: 'Idli', veg_type: 'veg', jain_friendly: true, allergens: [], price: 60, prep_minutes: 8, rating: 4.2 },
  { id: 'D0006', restaurant_id: 'R001', name: 'Gulab Jamun', veg_type: 'veg', jain_friendly: true, allergens: [], price: 40, prep_minutes: 5, rating: 5 },
  { id: 'D0007', restaurant_id: 'R001', name: 'Jeera Rice', veg_type: 'veg', jain_friendly: true, allergens: [], price: 110, prep_minutes: 12, rating: 4.7 },
  { id: 'D0008', restaurant_id: 'R001', name: 'Pani Puri', veg_type: 'veg', jain_friendly: false, allergens: ['gluten'], price: 90, prep_minutes: 10, rating: 4.6 },
  { id: 'D0009', restaurant_id: 'R001', name: 'Dal Tadka', veg_type: 'veg', jain_friendly: true, allergens: [], price: 100, prep_minutes: 12, rating: 4.6 },
  { id: 'D0010', restaurant_id: 'R004', name: 'Jeera Rice', veg_type: 'veg', jain_friendly: true, allergens: [], price: 95, prep_minutes: 12, rating: 4.1 },
  { id: 'D0011', restaurant_id: 'R002', name: 'Dum Biryani', veg_type: 'veg', jain_friendly: true, allergens: [], price: 200, prep_minutes: 20, rating: 4.9 },
  { id: 'D0012', restaurant_id: 'R001', name: 'Paneer Biryani (Special)', veg_type: 'veg', jain_friendly: false, allergens: ['dairy', 'tree_nut'], price: 343, prep_minutes: 20, rating: 3.9 },
  { id: 'D0013', restaurant_id: 'R004', name: 'Paneer Biryani (Special)', veg_type: 'veg', jain_friendly: false, allergens: ['dairy', 'tree_nut'], price: 286, prep_minutes: 18, rating: 3.5 },
];

const matches = (dish, filter) => {
  if (filter.restaurant_id?.$in && !filter.restaurant_id.$in.includes(dish.restaurant_id)) return false;
  if (typeof filter.restaurant_id === 'string' && filter.restaurant_id !== dish.restaurant_id) return false;
  if (filter.name?.$in && !filter.name.$in.includes(dish.name)) return false;
  if (filter.name?.$regex && !new RegExp(filter.name.$regex, 'i').test(dish.name)) return false;
  if (filter.price?.$lte !== undefined && dish.price > filter.price.$lte) return false;
  if (filter.veg_type === 'veg' && dish.veg_type !== 'veg') return false;
  if (filter.jain_friendly === true && !dish.jain_friendly) return false;
  return !filter.allergens || Array.isArray(dish.allergens) && !dish.allergens.some((value) => filter.allergens.$nin.includes(value));
};

Restaurant.find = (filter) => ({
  select: () => ({ lean: async () => restaurants.filter((item) => item.city === filter.city
    && (filter.is_open === undefined || item.is_open === filter.is_open)) }),
});
Restaurant.findOne = ({ id }) => ({ lean: async () => restaurants.find((item) => item.id === id) ?? null });
Dish.countDocuments = async (filter) => dishes.filter((item) => matches(item, filter)).length;
Dish.find = (filter) => {
  const result = dishes.filter((item) => matches(item, filter));
  let offset = 0;
  let limit = result.length;
  const chain = {
    select: () => chain,
    sort: () => chain,
    skip: (count) => { offset = count; return chain; },
    limit: (count) => { limit = count; return chain; },
    lean: async () => result.slice(offset, offset + limit),
  };
  return chain;
};

try {
  const profile = { city: 'Mumbai', dietaryPreference: 'veg', allergens: ['peanut'], defaultBudget: 120,
    deliveryAddress: { lat: 19.07, lng: 72.87 } };
  const found = await searchDishes({ query: 'burger', max_price: '100', sort: 'price' }, profile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.equal(found.complete, true);
  assert.equal(found.total, 1);
  assert.deepEqual(found.matches.map((item) => item.id), ['D0001']);
  assert.equal(found.matches[0].restaurant_name, 'City Cafe');
  assert.equal(found.matches[0].price, 80);
  assert.equal(found.matches[0].eta_minutes, 12);
  assert.equal(found.max_price, 100);

  const menuProfile = { ...profile, defaultBudget: 120 };
  const currentMenu = await getMenu('R001', {}, menuProfile, { now: new Date('2026-12-25T12:00:00Z') });
  const jeeraFromAgent = await searchDishes({ query: 'jeera rice' }, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.deepEqual(currentMenu.items.filter((item) => /jeera rice/i.test(item.name)).map((item) => item.id),
    jeeraFromAgent.matches.filter((item) => item.restaurant_id === 'R001').map((item) => item.id), 'menu and Genie expose identical eligible named dishes for the same restaurant');
  assert.ok(jeeraFromAgent.matches.some((item) => item.id === 'D0010' && item.restaurant_id === 'R004'),
    'named dish search includes a lower-rated restaurant outside the leading recommendation candidates');
  const fuzzyJeera = await searchDishes({ query: 'Jeera Rixe' }, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.ok(fuzzyJeera.matches.some((item) => item.id === 'D0010'), 'high-confidence fuzzy matching searches catalog candidates after exact lookup fails');
  assert.ok(currentMenu.items.every((item) => item.price <= menuProfile.defaultBudget));
  const paniPuri = await searchDishes({ query: 'pani puri' }, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.deepEqual(paniPuri.matches.map((item) => item.id), ['D0008']);
  const HindiTransliteration = await searchDishes({ query: 'daal tadkaa' }, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.deepEqual(HindiTransliteration.matches.map((item) => item.id), ['D0009'], 'Hinglish spellings resolve to the real catalog record');
  const broad = await searchDishes({ query: 'food', max_price: '500' }, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.ok(broad.total > 1, 'generic food requests return a useful catalog-backed set');
  const mainCourses = await searchDishes({ query: 'main_course', meal_period: 'main_course' }, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.ok(mainCourses.total > 0);
  assert.ok(mainCourses.matches.every((item) => !/gulab jamun/i.test(item.name)));
  const glutenRestricted = { ...menuProfile, allergens: ['gluten'] };
  const allergenExcluded = await searchDishes({ query: 'pani puri' }, glutenRestricted,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.equal(allergenExcluded.total, 0, 'allergen restrictions remain authoritative');
  assert.equal(allergenExcluded.message, 'ALLERGEN_PROFILE_EXCLUSION');
  assert.equal((await getMenu('R001', {}, glutenRestricted,
    { now: new Date('2026-12-25T12:00:00Z') })).items.some((item) => /pani puri/i.test(item.name)), false);
  assert.equal((await getMenu('R002', {}, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') })).items.length, 0, 'closed restaurants have no menu discovery results');

  const noMatch = await searchDishes({ query: 'rare dish', max_price: '100' }, profile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.equal(noMatch.total, 0);
  assert.equal(noMatch.complete, true);
  assert.equal(noMatch.message, 'NO_CATALOG_NAME_MATCH');
  assert.deepEqual(noMatch.alternatives, [], 'a missing named dish never receives unrelated generic alternatives');
  assert.equal((await searchDishes({ query: 'Dum Biryani' }, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') })).message, 'MATCHING_RESTAURANT_CLOSED');
  assert.equal((await searchDishes({ query: 'Chicken Burger' }, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') })).message, 'DIETARY_PROFILE_EXCLUSION');
  assert.equal((await searchDishes({ query: 'Premium Burger' }, menuProfile,
    { now: new Date('2026-12-25T12:00:00Z') })).message, 'SAVED_BUDGET_EXCLUSION');
  const breakfast = await searchDishes({ query: 'breakfast', meal_period: 'breakfast' }, menuProfile,
    { now: new Date('2026-12-25T02:00:00Z') });
  assert.ok(breakfast.matches.length > 0);
  assert.ok(breakfast.matches.every((item) => /idli|dosa|poha|upma|paratha|toast|omelette|vada|uttapam|pancake|porridge|puri|sandwich|breakfast/i.test(item.name)),
    'explicit breakfast remains relevant even when the fixed UTC clock is morning IST');
  const breakfastAtDinner = await searchDishes({ query: 'breakfast', meal_period: 'breakfast' }, menuProfile,
    { now: new Date('2026-12-25T14:00:00Z') });
  assert.deepEqual(breakfastAtDinner.matches.map((item) => item.id), breakfast.matches.map((item) => item.id),
    'explicit meal discovery is independent of current IST period');
  const dessert = await searchDishes({ query: 'dessert', meal_period: 'dessert' }, menuProfile,
    { now: new Date('2026-12-25T02:00:00Z') });
  assert.ok(dessert.matches.some((item) => /gulab jamun/i.test(item.name)));
  const typo = await searchDishes({ query: 'jira rice' }, menuProfile,
    { now: new Date('2026-12-25T02:00:00Z') });
  assert.ok(typo.matches.some((item) => item.id === 'D0007'), 'catalog-backed spelling alias resolves Jeera Rice');
  const hindiPaneer = await searchDishes({ query: 'pnir biryani', original_query: 'मुझे पनीर बिरयानी चाहिए' },
    { ...menuProfile, defaultBudget: 500 },
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.equal(hindiPaneer.query, 'मुझे पनीर बिरयानी चाहिए');
  assert.deepEqual(hindiPaneer.matches.map((item) => item.id), ['D0012', 'D0013']);
  const hindiJeera = await searchDishes({ query: 'jira raisa', original_query: 'मुझे जीरा राइस चाहिए' },
    { ...menuProfile, defaultBudget: 500 },
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.deepEqual(hindiJeera.matches.map((item) => item.id), ['D0007', 'D0010']);
  const hinglishRice = await searchDishes({ query: 'jeera raisa', original_query: 'jeera raisa chahiye' },
    { ...menuProfile, defaultBudget: 500 },
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.deepEqual(hinglishRice.matches.map((item) => item.id), ['D0007', 'D0010']);
  const paneerPage = await searchDishes({ query: 'Paneer Biryani', limit: 1, offset: 1 }, { ...menuProfile, defaultBudget: 500 },
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.equal(paneerPage.total, 2);
  assert.equal(paneerPage.offset, 1);
  assert.deepEqual(paneerPage.matches.map((item) => item.id), ['D0013']);
  const absentCityJeera = await searchDishes({ query: 'jira raisa', original_query: 'जीरा राइस', city: 'Bengaluru' },
    { ...menuProfile, city: 'Bengaluru' }, { now: new Date('2026-12-25T12:00:00Z') });
  assert.equal(absentCityJeera.total, 0);
  assert.equal(absentCityJeera.message, 'NO_CATALOG_NAME_MATCH', 'catalog resolution must not leak cross-city dishes into results');

  const savedBudgetCapsExplicitRequest = await searchDishes({ query: 'burger', max_price: '500' }, profile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.equal(savedBudgetCapsExplicitRequest.max_price, 120);
  const dinner = await searchDishes({ query: 'dinner', meal_period: 'dinner', max_price: '100' }, profile,
    { now: new Date('2026-12-25T12:00:00Z') });
  assert.equal(dinner.complete, true);
  assert.ok(dinner.matches.length > 0, 'meal-period searches return current eligible main-course dishes');
  assert.ok(dinner.matches.every((item) => item.price <= 100 && !/gulab jamun|brownie|custard|rasmalai|idli|dosa|sambar/i.test(item.name)),
    'dinner recommendations preserve budget and exclude dessert and breakfast-only dishes');
  assert.ok(dinner.matches.every((item) => /biryani|rice|curry|paneer|bhature|noodles|thali|khichdi|roll|pav bhaji|manchurian|chicken|fish|prawn|crab|dal|rogan|salad|bowl|burger|wrap/i.test(item.name)),
    'broad dinner intent filters meal relevance before the result limit');
  await assert.rejects(() => searchDishes({ query: 'dinner', meal_period: 'brunch' }, profile), /meal_period is unsupported/);
  const differentCity = await searchDishes({ query: 'burger', city: 'Pune' }, profile);
  assert.equal(differentCity.total, 0);
  assert.match(differentCity.message, /saved city Mumbai/);
  await assert.rejects(() => searchDishes({ query: 'burger', original_query: ' ' }, profile), /original_query must contain/);

  console.log('PASS: dish discovery uses saved city, diet/allergens/budget, current IST restaurant hours, authoritative prices and complete no-match alternatives.');
} finally {
  Restaurant.find = originalRestaurantFind;
  Restaurant.findOne = originalRestaurantFindOne;
  Dish.find = originalDishFind;
  Dish.countDocuments = originalDishCount;
}
