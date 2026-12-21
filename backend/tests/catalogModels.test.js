import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Restaurant from '../src/models/Restaurant.js';
import Dish from '../src/models/Dish.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const datasetDir = path.resolve(here, '../../dataset');
const restaurants = JSON.parse(fs.readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf8'));
const dishes = JSON.parse(fs.readFileSync(path.join(datasetDir, 'dishes.json'), 'utf8'));
const restaurantIds = new Set(restaurants.map(({ id }) => id));

assert.equal(restaurants.length, 120);
assert.equal(dishes.length, 3000);
assert.equal(restaurantIds.size, restaurants.length, 'restaurant IDs must be unique');
assert.equal(new Set(dishes.map(({ id }) => id)).size, dishes.length, 'dish IDs must be unique');

for (const record of restaurants) {
  const error = new Restaurant(record).validateSync();
  assert.equal(error, undefined, `${record.id} failed: ${error?.message}`);
}
const dishesPerRestaurant = new Map();
for (const record of dishes) {
  const error = new Dish(record).validateSync();
  assert.equal(error, undefined, `${record.id} failed: ${error?.message}`);
  assert.ok(restaurantIds.has(record.restaurant_id), `${record.id} references missing ${record.restaurant_id}`);
  dishesPerRestaurant.set(record.restaurant_id, (dishesPerRestaurant.get(record.restaurant_id) ?? 0) + 1);
}
assert.equal(dishesPerRestaurant.size, restaurants.length);
for (const [restaurantId, count] of dishesPerRestaurant) {
  assert.equal(count, 25, `${restaurantId} has ${count} dishes instead of 25`);
}

assert.ok(new Restaurant({ ...restaurants[0], price_band: 5 }).validateSync());
assert.ok(new Dish({ ...dishes[0], veg_type: 'vegan' }).validateSync());
assert.ok(new Dish({ ...dishes[0], spice_level: 5.5 }).validateSync());
assert.ok(new Dish({ ...dishes[0], allergens: ['instruction'] }).validateSync());

assert.ok(Restaurant.schema.indexes().some(([fields]) => fields.city && fields.is_open));
assert.ok(Dish.schema.indexes().some(([fields]) => fields.restaurant_id && fields.veg_type && fields.price));
console.log('PASS: validated all 120 restaurant and 3,000 dish records, relationships, boundary failures, and catalog indexes.');
