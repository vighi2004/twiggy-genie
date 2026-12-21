import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Cart from '../src/models/Cart.js';

assert.equal(Cart.schema.path('userId').options.unique, true);
assert.equal(Cart.schema.path('version').defaultValue, 0);
const valid = new Cart({ userId: new mongoose.Types.ObjectId(), restaurantId: 'R001', items: [{ dishId: 'D0001', quantity: 2 }] });
assert.equal(valid.validateSync(), undefined);
for (const quantity of [0, 1.2, 100]) {
  const cart = new Cart({ userId: new mongoose.Types.ObjectId(), restaurantId: 'R001', items: [{ dishId: 'D0001', quantity }] });
  assert.ok(cart.validateSync(), `quantity ${quantity} should be invalid`);
}
const invalidDish = new Cart({ userId: new mongoose.Types.ObjectId(), restaurantId: 'R001', items: [{ dishId: 'bad', quantity: 1 }] });
assert.ok(invalidDish.validateSync());
console.log('PASS: Cart schema owner uniqueness, default version, IDs, and bounded integer quantity');
