import assert from 'node:assert/strict';
import Dish from '../src/models/Dish.js';
import Restaurant from '../src/models/Restaurant.js';
import { addDish } from '../src/services/cartService.js';

const originalDishFindOne = Dish.findOne;
const originalRestaurantFindOne = Restaurant.findOne;
const owner = { _id: 'owner', city: 'Pune', dietaryPreference: 'veg', allergens: ['peanut'], defaultBudget: 400 };

try {
  Dish.findOne = () => ({ lean: async () => ({
    id: 'D0001', restaurant_id: 'R001', name: 'Catalog item', veg_type: 'veg',
    jain_friendly: false, price: 100,
  }) });
  Restaurant.findOne = () => ({ lean: async () => ({ id: 'R001', city: 'Pune', is_open: true }) });

  await assert.rejects(
    addDish(owner, 'D0001', 1, 0),
    (error) => error.code === 'ALLERGEN_DATA_UNAVAILABLE' && error.status === 409,
  );

  Dish.findOne = () => ({ lean: async () => ({
    id: 'D0001', restaurant_id: 'R001', name: 'Catalog item', veg_type: 'veg',
    jain_friendly: false, allergens: ['peanut'], price: 100,
  }) });
  await assert.rejects(
    addDish(owner, 'D0001', 1, 0),
    (error) => error.code === 'ALLERGEN_VIOLATION' && error.status === 409,
  );

  console.log('PASS: cart additions fail closed for missing allergen metadata and reject an explicitly unsafe allergen.');
} finally {
  Dish.findOne = originalDishFindOne;
  Restaurant.findOne = originalRestaurantFindOne;
}
