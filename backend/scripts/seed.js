import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { connectDatabase } from '../src/config/database.js';
import Restaurant from '../src/models/Restaurant.js';
import Dish from '../src/models/Dish.js';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const datasetDir = path.resolve(backendDir, '..', 'dataset');

function readDataset(filename) {
  const filePath = path.join(datasetDir, filename);
  const records = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(records)) throw new Error(`${filename} must contain a JSON array.`);
  return records;
}

function validateRecords(Model, records, label) {
  const ids = new Set();
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error(`${label} contains a non-object record.`);
    }
    if (ids.has(record.id)) throw new Error(`${label} contains duplicate dataset ID ${record.id}.`);
    ids.add(record.id);
    const error = new Model(record).validateSync();
    if (error) throw new Error(`${label} record ${record.id ?? '(missing id)'} failed schema validation: ${error.message}`);
  }
  return ids;
}

function operations(records) {
  return records.map((record) => ({
    updateOne: {
      filter: { id: record.id },
      update: { $set: record },
      upsert: true,
    },
  }));
}

async function verifyPersistedCatalog(restaurants, dishes) {
  const restaurantIds = restaurants.map(({ id }) => id);
  const dishIds = dishes.map(({ id }) => id);
  const [storedRestaurants, storedDishes, menuCounts] = await Promise.all([
    Restaurant.find({ id: { $in: restaurantIds } }).select('id').lean(),
    Dish.find({ id: { $in: dishIds } }).select('id restaurant_id').lean(),
    Dish.aggregate([
      { $match: { restaurant_id: { $in: restaurantIds }, id: { $in: dishIds } } },
      { $group: { _id: '$restaurant_id', count: { $sum: 1 }, ids: { $addToSet: '$id' } } },
    ]),
  ]);

  if (storedRestaurants.length !== 120) throw new Error(`Expected 120 supplied restaurants; found ${storedRestaurants.length}.`);
  if (storedDishes.length !== 3000) throw new Error(`Expected 3000 supplied dishes; found ${storedDishes.length}.`);
  const suppliedRestaurantIds = new Set(restaurantIds);
  const dishIdSet = new Set(storedDishes.map(({ id }) => id));
  if (dishIdSet.size !== 3000) throw new Error('Supplied dish IDs are not unique in the database.');
  for (const dish of storedDishes) {
    if (!suppliedRestaurantIds.has(dish.restaurant_id)) {
      throw new Error(`Stored supplied dish ${dish.id} references missing supplied restaurant ${dish.restaurant_id}.`);
    }
  }
  const counts = new Map(menuCounts.map(({ _id, count, ids }) => [_id, { count, unique: ids.length }]));
  for (const restaurantId of restaurantIds) {
    const menu = counts.get(restaurantId);
    if (!menu || menu.count !== 25 || menu.unique !== 25) {
      throw new Error(`${restaurantId} has ${menu?.count ?? 0} supplied dishes (${menu?.unique ?? 0} unique), expected 25.`);
    }
  }
  console.log('Verified 120 supplied restaurants, 3,000 supplied dishes, 25 unique dishes per restaurant, and valid supplied restaurant references.');
}

let connected = false;
try {
  const restaurants = readDataset('restaurants.json');
  const dishes = readDataset('dishes.json');
  const restaurantIds = validateRecords(Restaurant, restaurants, 'restaurants.json');
  validateRecords(Dish, dishes, 'dishes.json');
  for (const dish of dishes) {
    if (!restaurantIds.has(dish.restaurant_id)) {
      throw new Error(`Dish ${dish.id} references missing dataset restaurant ${dish.restaurant_id}.`);
    }
  }
  if (restaurants.length !== 120 || dishes.length !== 3000) {
    throw new Error(`Unexpected dataset size: ${restaurants.length} restaurants and ${dishes.length} dishes.`);
  }

  await connectDatabase();
  connected = true;
  await Restaurant.bulkWrite(operations(restaurants), { ordered: true });
  await Dish.bulkWrite(operations(dishes), { ordered: true });
  await verifyPersistedCatalog(restaurants, dishes);
  console.log('Dataset seeding completed.');
} catch (error) {
  // Avoid printing connection errors because drivers may include connection details.
  const safeMessage = error?.name === 'ValidationError' ? error.message : error?.message;
  if (safeMessage && !/mongodb(?:\+srv)?:\/\/|password|credential/i.test(safeMessage)) {
    console.error(`Dataset seeding failed: ${safeMessage}`);
  } else {
    console.error('Dataset seeding failed. Check dataset files and MongoDB configuration privately.');
  }
  process.exitCode = 1;
} finally {
  if (connected || mongoose.connection.readyState !== 0) {
    await mongoose.disconnect().catch(() => {});
  }
}
