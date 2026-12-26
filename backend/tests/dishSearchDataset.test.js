import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Dish from '../src/models/Dish.js';
import Restaurant from '../src/models/Restaurant.js';
import { searchDishes } from '../src/services/catalogService.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const restaurants = JSON.parse(fs.readFileSync(path.join(root, 'dataset', 'restaurants.json'), 'utf8'));
const dishes = JSON.parse(fs.readFileSync(path.join(root, 'dataset', 'dishes.json'), 'utf8'));
const originalRestaurantFind = Restaurant.find;
const originalDishFind = Dish.find;
const originalDishCount = Dish.countDocuments;

function matches(dish, filter) {
  if (filter.restaurant_id?.$in && !filter.restaurant_id.$in.includes(dish.restaurant_id)) return false;
  if (typeof filter.restaurant_id === 'string' && filter.restaurant_id !== dish.restaurant_id) return false;
  if (filter.name?.$in && !filter.name.$in.includes(dish.name)) return false;
  if (filter.name?.$regex && !new RegExp(filter.name.$regex, filter.name.$options || '').test(dish.name)) return false;
  if (filter.price?.$lte !== undefined && dish.price > filter.price.$lte) return false;
  if (filter.price?.$gte !== undefined && dish.price < filter.price.$gte) return false;
  if (filter.veg_type === 'veg' && dish.veg_type !== 'veg') return false;
  if (filter.veg_type?.$in && !filter.veg_type.$in.includes(dish.veg_type)) return false;
  if (filter.jain_friendly === true && !dish.jain_friendly) return false;
  if (filter.allergens?.$nin && dish.allergens?.some((item) => filter.allergens.$nin.includes(item))) return false;
  return true;
}

Restaurant.find = (filter) => ({
  select: () => ({ lean: async () => restaurants.filter((item) => item.city === filter.city
    && (filter.is_open === undefined || item.is_open === filter.is_open)) }),
});
Dish.countDocuments = async (filter) => dishes.filter((item) => matches(item, filter)).length;
Dish.find = (filter) => {
  let values = dishes.filter((item) => matches(item, filter));
  let offset = 0;
  let limit = values.length;
  const chain = {
    select: () => chain,
    sort: (sort) => {
      const [[key, direction]] = Object.entries(sort);
      values = [...values].sort((left, right) => direction * (left[key] > right[key] ? 1 : left[key] < right[key] ? -1 : 0));
      return chain;
    },
    skip: (count) => { offset = count; return chain; },
    limit: (count) => { limit = count; return chain; },
    lean: async () => values.slice(offset, offset + limit),
  };
  return chain;
};

const fixedNight = new Date('2026-12-26T13:30:00Z'); // 19:00 IST
const profile = (city, allergens = []) => ({ city, dietaryPreference: 'veg', allergens, defaultBudget: 500, deliveryAddress: null });

try {
  const paneer = await searchDishes({ query: 'pnir biryani', original_query: 'पनीर बिरयानी', limit: 20 }, profile('Mumbai'), { now: fixedNight });
  assert.equal(paneer.total, 18);
  assert.ok(paneer.matches.some((item) => item.id === 'D2894' && item.price === 343));
  assert.ok(paneer.matches.some((item) => item.id === 'D2890' && item.price === 286));

  for (const allergen of ['dairy', 'tree_nut']) {
    const excluded = await searchDishes({ query: 'pnir biryani', original_query: 'पनीर बिरयानी', limit: 20 },
      profile('Mumbai', [allergen]), { now: fixedNight });
    assert.equal(excluded.total, 0);
    assert.equal(excluded.message, 'ALLERGEN_PROFILE_EXCLUSION');
  }

  const englishLemon = await searchDishes({ query: 'Lemon Rice', limit: 20 }, profile('Mumbai'), { now: fixedNight });
  const hindiLemon = await searchDishes({ query: 'lemon rice', original_query: 'नींबू चावल', limit: 20 }, profile('Mumbai'), { now: fixedNight });
  assert.ok(englishLemon.total > 0);
  assert.deepEqual(hindiLemon.matches.map((item) => item.id), englishLemon.matches.map((item) => item.id));

  const hindiJeeraPune = await searchDishes({ query: 'jira raisa', original_query: 'जीरा राइस', limit: 20 }, profile('Pune'), { now: fixedNight });
  assert.ok(hindiJeeraPune.total > 0);
  const absentJeeraMumbai = await searchDishes({ query: 'jira raisa', original_query: 'जीरा राइस', limit: 20 }, profile('Mumbai'), { now: fixedNight });
  assert.equal(absentJeeraMumbai.total, 0);
  assert.equal(absentJeeraMumbai.message, 'NO_CATALOG_NAME_MATCH');
  const absentGulabMumbai = await searchDishes({ query: 'gulab jamun', original_query: 'गुलाब जामुन', limit: 20 }, profile('Mumbai'), { now: fixedNight });
  assert.equal(absentGulabMumbai.total, 0);
  assert.equal(absentGulabMumbai.message, 'NO_CATALOG_NAME_MATCH');

  const snacks = await searchDishes({ query: 'pani puri', limit: 20 }, profile('Pune'), { now: fixedNight });
  const mains = await searchDishes({ query: 'Paneer Tikka', limit: 20 }, profile('Mumbai'), { now: fixedNight });
  const desserts = await searchDishes({ query: 'Gulab Jamun', limit: 20 }, profile('Pune'), { now: fixedNight });
  const beverages = await searchDishes({ query: 'Masala Chai', limit: 20 }, profile('Pune'), { now: fixedNight });
  for (const result of [snacks, mains, desserts]) assert.ok(result.total > 0);
  assert.equal(beverages.total, 0, 'the original dataset contains no beverage-name records');
  assert.equal(beverages.message, 'NO_CATALOG_NAME_MATCH');

  const first = await searchDishes({ query: 'biryani', limit: 3, offset: 0 }, profile('Mumbai'), { now: fixedNight });
  const second = await searchDishes({ query: 'biryani', limit: 3, offset: 3 }, profile('Mumbai'), { now: fixedNight });
  assert.equal(first.total, second.total);
  assert.equal(new Set([...first.matches, ...second.matches].map((item) => item.id)).size, 6);
  assert.equal(first.total, 37);
  const firstFamilies = first.matches.map((item) => item.name.replace(/\s*\([^)]*\)/g, '')
    .replace(/\b(?:combo|regular|large|small|special|classic|premium)\b/ig, '').replace(/\s+/g, ' ').trim().toLowerCase());
  assert.equal(new Set(firstFamilies).size, 2, 'the limited Mumbai catalog spans two families; variants follow when no third family exists');

  console.log('PASS: original dataset confirms catalog-aware Hindi resolution, city and allergen boundaries, exact low-rated variants, and stable bounded pages.');
} finally {
  Restaurant.find = originalRestaurantFind;
  Dish.find = originalDishFind;
  Dish.countDocuments = originalDishCount;
}
