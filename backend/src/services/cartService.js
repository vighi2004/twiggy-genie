import Cart from '../models/Cart.js';
import Confirmation from '../models/Confirmation.js';
import Dish from '../models/Dish.js';
import Restaurant from '../models/Restaurant.js';
import { estimatedDeliveryMinutes, validCoordinates } from '../utils/geo.js';

const fail = (status, code, message) => { const error = new Error(message); error.status = status; error.code = code; throw error; };
const MAX_QUANTITY = 99;

function quantityValue(value) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_QUANTITY) fail(400, 'INVALID_QUANTITY', `quantity must be an integer from 1 to ${MAX_QUANTITY}.`);
  return value;
}

function profileOf(user) {
  return { diet: user.dietaryPreference, allergens: user.allergens ?? [], city: user.city, budget: user.defaultBudget };
}

function checkDish(dish, profile) {
  if (profile.diet === 'veg' && dish.veg_type !== 'veg') fail(409, 'DIET_VIOLATION', 'Dish does not meet the user’s vegetarian restriction.');
  if (profile.diet === 'jain' && (dish.veg_type !== 'veg' || dish.jain_friendly !== true)) fail(409, 'DIET_VIOLATION', 'Dish is not verified as Jain-friendly.');
  if (profile.diet === 'eggetarian' && !['veg', 'egg'].includes(dish.veg_type)) fail(409, 'DIET_VIOLATION', 'Dish does not meet the user’s eggetarian restriction.');
  if (!Array.isArray(dish.allergens)) fail(409, 'ALLERGEN_DATA_UNAVAILABLE', 'Dish allergen information is incomplete.');
  const allergens = new Set(dish.allergens);
  if (profile.allergens.some((allergen) => allergens.has(allergen))) fail(409, 'ALLERGEN_VIOLATION', 'Dish contains an allergen on the user’s profile.');
}

async function loadCanonical(cart, user) {
  const profile = profileOf(user);
  const restaurant = cart.restaurantId ? await Restaurant.findOne({ id: cart.restaurantId }).lean() : null;
  if (cart.items.length && restaurant && !restaurant.is_open) fail(409, 'RESTAURANT_CLOSED', 'Cart restaurant is now closed.');
  if (cart.items.length && restaurant && restaurant.city !== profile.city) fail(409, 'RESTAURANT_CITY_MISMATCH', 'Cart restaurant is outside the user’s delivery city.');
  const dishes = cart.items.length ? await Dish.find({ id: { $in: cart.items.map((item) => item.dishId) } }).lean() : [];
  const dishById = new Map(dishes.map((dish) => [dish.id, dish]));
  let total = 0;
  const items = cart.items.map((entry) => {
    const dish = dishById.get(entry.dishId);
    if (!dish || !restaurant || dish.restaurant_id !== restaurant.id) fail(409, 'CART_ITEM_INVALID', 'A cart dish is no longer available in its restaurant.');
    checkDish(dish, profile);
    total += dish.price * entry.quantity;
    return { dish_id: dish.id, name: dish.name, quantity: entry.quantity, unit_price: dish.price, line_total: dish.price * entry.quantity };
  });
  if (total > profile.budget) fail(409, 'BUDGET_EXCEEDED', `Cart total ₹${total} exceeds the profile budget ₹${profile.budget}.`);
  const prep = dishes.reduce((sum, dish) => sum + dish.prep_minutes, 0);
  const address = user.deliveryAddresses?.find((item) => String(item._id) === String(user.defaultAddressId));
  const etaMinutes = restaurant && validCoordinates(address) && validCoordinates(restaurant)
    ? estimatedDeliveryMinutes(prep, restaurant) : null;
  return { restaurant: restaurant ? { id: restaurant.id, name: restaurant.name } : null, items, total, currency: 'INR', version: cart.version, eta_minutes: etaMinutes };
}

async function getOrCreate(userId) {
  let cart = await Cart.findOne({ userId });
  if (!cart) {
    try { cart = await Cart.create({ userId, items: [], restaurantId: null, version: 0 }); }
    catch (error) {
      if (error.code !== 11000) throw error;
      cart = await Cart.findOne({ userId });
    }
  }
  return cart;
}

async function mutate(user, expectedVersion, update) {
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) fail(400, 'INVALID_VERSION', 'version must be a non-negative integer.');
  const cart = await getOrCreate(user._id);
  const changed = await Cart.findOneAndUpdate(
    { _id: cart._id, userId: user._id, version: expectedVersion },
    { ...update, $inc: { version: 1 } }, { new: true, runValidators: true },
  );
  if (!changed) fail(409, 'CART_VERSION_CONFLICT', 'Cart changed since it was read. Fetch the current cart and retry your edit.');
  await Confirmation.updateMany({ userId: user._id, cartId: changed._id, consumedAt: null }, { $set: { consumedAt: new Date() } });
  return loadCanonical(changed, user);
}

export async function addDishesBatch(user, requestedItems, expectedVersion, mutationId) {
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) fail(400, 'INVALID_VERSION', 'version must be a non-negative integer.');
  if (!Array.isArray(requestedItems) || requestedItems.length < 1 || requestedItems.length > 20) fail(400, 'INVALID_ITEMS', 'items must contain 1 to 20 dishes.');
  if (typeof mutationId !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(mutationId)) fail(400, 'INVALID_MUTATION_ID', 'mutation_id must be a unique request identifier.');
  const quantities = new Map();
  for (const item of requestedItems) {
    if (!item || typeof item.dish_id !== 'string' || !/^D\d{4}$/.test(item.dish_id)) fail(400, 'INVALID_DISH_ID', 'Every item needs a canonical dish ID.');
    quantityValue(item.quantity);
    quantities.set(item.dish_id, (quantities.get(item.dish_id) ?? 0) + item.quantity);
    if (quantities.get(item.dish_id) > MAX_QUANTITY) fail(400, 'INVALID_QUANTITY', `Combined quantity cannot exceed ${MAX_QUANTITY}.`);
  }
  const cart = await getOrCreate(user._id);
  if (cart.mutationIds?.includes(mutationId)) fail(409, 'DUPLICATE_MUTATION', 'This cart mutation was already executed.');
  if (cart.version !== expectedVersion) fail(409, 'CART_VERSION_CONFLICT', 'Cart changed since it was read. Fetch the current cart and retry your edit.');
  await loadCanonical(cart, user);
  const ids = [...quantities.keys()];
  const dishes = await Dish.find({ id: { $in: ids } }).lean();
  const dishById = new Map(dishes.map((dish) => [dish.id, dish]));
  if (dishById.size !== ids.length) fail(404, 'DISH_NOT_FOUND', 'One or more requested dishes were not found.');
  const restaurantIds = new Set(dishes.map((dish) => dish.restaurant_id));
  if (restaurantIds.size !== 1) fail(409, 'RESTAURANT_GROUPING_CONFLICT', 'All requested dishes must be from one restaurant.');
  const restaurant = await Restaurant.findOne({ id: [...restaurantIds][0] }).lean();
  if (!restaurant) fail(404, 'RESTAURANT_NOT_FOUND', 'Dish restaurant was not found.');
  if (!restaurant.is_open) fail(409, 'RESTAURANT_CLOSED', 'Dishes cannot be added from a closed restaurant.');
  if (restaurant.city !== user.city) fail(409, 'RESTAURANT_CITY_MISMATCH', 'Restaurant is outside the user’s delivery city.');
  const profile = profileOf(user);
  for (const dish of dishes) checkDish(dish, profile);
  if (cart.restaurantId && cart.restaurantId !== restaurant.id) fail(409, 'RESTAURANT_GROUPING_CONFLICT', 'Cart contains another restaurant. Clear it before switching restaurants.');
  const next = new Map(cart.items.map((item) => [item.dishId, item.quantity]));
  for (const [dishId, quantity] of quantities) {
    const totalQuantity = (next.get(dishId) ?? 0) + quantity;
    if (totalQuantity > MAX_QUANTITY) fail(400, 'INVALID_QUANTITY', `Combined quantity cannot exceed ${MAX_QUANTITY}.`);
    next.set(dishId, totalQuantity);
  }
  const priceById = new Map(dishes.map((dish) => [dish.id, dish.price]));
  const existingDishes = await Dish.find({ id: { $in: [...next.keys()] } }).lean();
  for (const dish of existingDishes) priceById.set(dish.id, dish.price);
  const projected = [...next].reduce((sum, [dishId, quantity]) => sum + (priceById.get(dishId) ?? 0) * quantity, 0);
  if (projected > profile.budget) fail(409, 'BUDGET_EXCEEDED', `Proposed cart total ₹${projected} exceeds the profile budget ₹${profile.budget}.`);
  const changed = await Cart.findOneAndUpdate(
    { _id: cart._id, userId: user._id, version: expectedVersion, mutationIds: { $ne: mutationId } },
    { $set: { items: [...next].map(([dishId, quantity]) => ({ dishId, quantity })), restaurantId: restaurant.id },
      $push: { mutationIds: { $each: [mutationId], $slice: -50 } }, $inc: { version: 1 } },
    { new: true, runValidators: true },
  );
  if (!changed) {
    const latest = await Cart.findOne({ userId: user._id }).lean();
    if (latest?.mutationIds?.includes(mutationId)) fail(409, 'DUPLICATE_MUTATION', 'This cart mutation was already executed.');
    fail(409, 'CART_VERSION_CONFLICT', 'Cart changed since it was read. Fetch the current cart and retry your edit.');
  }
  await Confirmation.updateMany({ userId: user._id, cartId: changed._id, consumedAt: null }, { $set: { consumedAt: new Date() } });
  return loadCanonical(changed, user);
}

export async function viewCart(user) {
  const cart = await getOrCreate(user._id);
  return loadCanonical(cart, user);
}

export async function addDish(user, dishId, quantity, expectedVersion) {
  if (typeof dishId !== 'string' || !/^D\d{4}$/.test(dishId)) fail(400, 'INVALID_DISH_ID', 'dish_id must be a valid catalog ID.');
  quantityValue(quantity);
  const dish = await Dish.findOne({ id: dishId }).lean();
  if (!dish) fail(404, 'DISH_NOT_FOUND', 'Dish was not found.');
  const restaurant = await Restaurant.findOne({ id: dish.restaurant_id }).lean();
  if (!restaurant) fail(404, 'RESTAURANT_NOT_FOUND', 'Dish restaurant was not found.');
  if (!restaurant.is_open) fail(409, 'RESTAURANT_CLOSED', 'Dishes cannot be added from a closed restaurant.');
  if (restaurant.city !== user.city) fail(409, 'RESTAURANT_CITY_MISMATCH', 'Restaurant is outside the user’s delivery city.');
  checkDish(dish, profileOf(user));
  const cart = await getOrCreate(user._id);
  if (cart.restaurantId && cart.restaurantId !== restaurant.id) fail(409, 'RESTAURANT_GROUPING_CONFLICT', 'Cart contains another restaurant. Clear it before switching restaurants.');
  const current = cart.items.find((item) => item.dishId === dishId)?.quantity ?? 0;
  if (current + quantity > MAX_QUANTITY) fail(400, 'INVALID_QUANTITY', `Combined quantity cannot exceed ${MAX_QUANTITY}.`);
  const projectedTotal = (await loadCanonical(cart, user)).total + dish.price * quantity;
  if (projectedTotal > user.defaultBudget) fail(409, 'BUDGET_EXCEEDED', `Proposed cart total ₹${projectedTotal} exceeds the profile budget ₹${user.defaultBudget}.`);
  const items = cart.items.map((item) => ({ dishId: item.dishId, quantity: item.dishId === dishId ? item.quantity + quantity : item.quantity }));
  if (!cart.items.some((item) => item.dishId === dishId)) items.push({ dishId, quantity });
  return mutate(user, expectedVersion, { $set: { items, restaurantId: restaurant.id } });
}

export async function updateQuantity(user, dishId, quantity, expectedVersion) {
  if (typeof dishId !== 'string' || !/^D\d{4}$/.test(dishId)) fail(400, 'INVALID_DISH_ID', 'dish_id must be a valid catalog ID.');
  quantityValue(quantity);
  const cart = await getOrCreate(user._id);
  if (!cart.items.some((item) => item.dishId === dishId)) fail(404, 'CART_ITEM_NOT_FOUND', 'Dish is not in this cart.');
  const dish = await Dish.findOne({ id: dishId }).lean();
  if (!dish) fail(409, 'CART_ITEM_INVALID', 'Dish is no longer available.');
  const total = (await loadCanonical(cart, user)).total - dish.price * cart.items.find((item) => item.dishId === dishId).quantity + dish.price * quantity;
  if (total > user.defaultBudget) fail(409, 'BUDGET_EXCEEDED', `Proposed cart total ₹${total} exceeds the profile budget ₹${user.defaultBudget}.`);
  const items = cart.items.map((item) => ({ dishId: item.dishId, quantity: item.dishId === dishId ? quantity : item.quantity }));
  return mutate(user, expectedVersion, { $set: { items } });
}

export async function removeDish(user, dishId, expectedVersion) {
  const cart = await getOrCreate(user._id);
  if (!cart.items.some((item) => item.dishId === dishId)) fail(404, 'CART_ITEM_NOT_FOUND', 'Dish is not in this cart.');
  const items = cart.items.filter((item) => item.dishId !== dishId).map((item) => ({ dishId: item.dishId, quantity: item.quantity }));
  return mutate(user, expectedVersion, { $set: { items, ...(items.length ? {} : { restaurantId: null }) } });
}

export async function clearCart(user, expectedVersion) {
  return mutate(user, expectedVersion, { $set: { items: [], restaurantId: null } });
}

export async function replaceDish(user, oldDishId, newDishId, quantity, expectedVersion) {
  if (!/^D\d{4}$/.test(oldDishId) || !/^D\d{4}$/.test(newDishId)) fail(400, 'INVALID_DISH_ID', 'Both dish IDs must be valid catalog IDs.');
  quantityValue(quantity);
  const cart = await getOrCreate(user._id);
  if (cart.version !== expectedVersion) fail(409, 'CART_VERSION_CONFLICT', 'Cart changed since it was read. Fetch the current cart and retry your edit.');
  await loadCanonical(cart, user);
  if (!cart.items.some((item) => item.dishId === oldDishId)) fail(404, 'CART_ITEM_NOT_FOUND', 'The item to replace is not in this cart.');
  const dish = await Dish.findOne({ id: newDishId }).lean();
  if (!dish) fail(404, 'DISH_NOT_FOUND', 'Replacement dish was not found.');
  const restaurant = await Restaurant.findOne({ id: dish.restaurant_id }).lean();
  if (!restaurant) fail(404, 'RESTAURANT_NOT_FOUND', 'Replacement restaurant was not found.');
  if (!restaurant.is_open) fail(409, 'RESTAURANT_CLOSED', 'Replacement restaurant is closed.');
  if (restaurant.city !== user.city) fail(409, 'RESTAURANT_CITY_MISMATCH', 'Replacement restaurant is outside the user’s delivery city.');
  checkDish(dish, profileOf(user));
  if (cart.restaurantId !== restaurant.id) fail(409, 'RESTAURANT_GROUPING_CONFLICT', 'Replacement must be from the cart restaurant.');
  const kept = cart.items.filter((item) => item.dishId !== oldDishId && item.dishId !== newDishId)
    .map((item) => ({ dishId: item.dishId, quantity: item.quantity }));
  const nextQuantity = quantity + (cart.items.find((item) => item.dishId === newDishId)?.quantity ?? 0);
  quantityValue(nextQuantity);
  const items = [...kept, { dishId: newDishId, quantity: nextQuantity }];
  const prices = new Map((await Dish.find({ id: { $in: items.map((item) => item.dishId) } }).lean())
    .map((item) => [item.id, item.price]));
  const projected = items.reduce((sum, item) => sum + item.quantity * (prices.get(item.dishId) ?? 0), 0);
  if (projected > user.defaultBudget) fail(409, 'BUDGET_EXCEEDED', 'Replacement would exceed the profile budget.');
  return mutate(user, expectedVersion, { $set: { items } });
}
