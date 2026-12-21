import Restaurant, { RESTAURANT_CITIES, RESTAURANT_CUISINES } from '../models/Restaurant.js';
import Dish, { DISH_ALLERGENS } from '../models/Dish.js';
import { estimatedDeliveryMinutes, estimatedTravelMinutes, haversineDistanceKm, validCoordinates } from '../utils/geo.js';

const fail = (message) => { const error = new Error(message); error.status = 400; error.code = 'INVALID_FILTER'; throw error; };
const integer = (value, name, min, max) => {
  if (!/^\d+$/.test(String(value))) fail(`${name} must be an integer from ${min} to ${max}.`);
  const number = Number(value);
  if (number < min || number > max) fail(`${name} must be an integer from ${min} to ${max}.`);
  return number;
};
const rating = (value, name) => {
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(String(value))) fail(`${name} must be between 0 and 5.`);
  const number = Number(value);
  if (number < 0 || number > 5) fail(`${name} must be between 0 and 5.`);
  return number;
};
const bool = (value, name) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  fail(`${name} must be true or false.`);
};
const csv = (value, name, allowed) => {
  const values = String(value).split(',').map((item) => item.trim()).filter(Boolean);
  if (!values.length || values.some((item) => !allowed.includes(item))) fail(`${name} contains an unsupported value.`);
  return [...new Set(values)];
};
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const publicRestaurant = (restaurant) => ({
  id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine,
  description: restaurant.description, lat: restaurant.lat, lng: restaurant.lng,
  rating: restaurant.rating, open_hours: restaurant.open_hours, is_open: restaurant.is_open,
  price_band: restaurant.price_band,
});
const dietQuery = (diet) => {
  if (diet === 'veg') return { veg_type: 'veg' };
  if (diet === 'jain') return { veg_type: 'veg', jain_friendly: true };
  if (diet === 'eggetarian') return { veg_type: { $in: ['veg', 'egg'] } };
  return {};
};

export async function searchRestaurants(query, profile) {
  const allowed = new Set(['city', 'cuisine', 'price_band', 'min_rating', 'availability', 'name', 'page', 'limit', 'max_distance_km', 'max_eta_minutes', 'sort']);
  if (Object.keys(query).some((key) => !allowed.has(key))) fail('Unsupported restaurant filter.');
  const filter = { city: profile.city };
  if (query.city !== undefined) {
    if (!RESTAURANT_CITIES.includes(query.city)) fail('city is unsupported.');
    if (query.city !== profile.city) filter.city = query.city;
  }
  if (query.cuisine !== undefined) {
    if (!RESTAURANT_CUISINES.includes(query.cuisine)) fail('cuisine is unsupported.');
    filter.cuisine = query.cuisine;
  }
  if (query.price_band !== undefined) filter.price_band = integer(query.price_band, 'price_band', 1, 4);
  if (query.min_rating !== undefined) filter.rating = { $gte: rating(query.min_rating, 'min_rating') };
  if (query.availability !== undefined) filter.is_open = bool(query.availability, 'availability');
  if (query.name !== undefined) {
    if (typeof query.name !== 'string' || !query.name.trim() || query.name.trim().length > 100) fail('name must contain 1 to 100 characters.');
    filter.name = { $regex: escapeRegex(query.name.trim()), $options: 'i' };
  }
  // A restaurant is discoverable only when its catalog has at least one dish
  // permitted by the authenticated profile. Missing allergen tags are unknown.
  const page = query.page === undefined ? 1 : integer(query.page, 'page', 1, 100000);
  const limit = query.limit === undefined ? 20 : integer(query.limit, 'limit', 1, 100);
  const maxDistance = query.max_distance_km === undefined ? null : decimal(query.max_distance_km, 'max_distance_km', 0, 1000);
  const maxEta = query.max_eta_minutes === undefined ? null : integer(query.max_eta_minutes, 'max_eta_minutes', 0, 10000);
  const sort = query.sort ?? 'rating';
  if (!['rating', 'distance', 'eta'].includes(sort)) fail('sort must be rating, distance, or eta.');
  if (query.city !== undefined && query.city !== profile.city) return { items: [], page, limit, total: 0, pages: 0 };
  const address = profile.deliveryAddress;
  const hasLocation = validCoordinates(address);
  const candidates = await Restaurant.find(filter).lean();
  const candidateIds = candidates.map((restaurant) => restaurant.id);
  let eligibleDishes = [];
  if (candidateIds.length) {
    const dishFilter = { restaurant_id: { $in: candidateIds }, ...dietQuery(profile.dietaryPreference) };
    if (profile.allergens?.length) dishFilter.allergens = { $exists: true, $type: 'array', $nin: profile.allergens };
    eligibleDishes = await Dish.find(dishFilter).select('restaurant_id prep_minutes').lean();
  }
  const minPrepByRestaurant = new Map();
  for (const dish of eligibleDishes) {
    const previous = minPrepByRestaurant.get(dish.restaurant_id);
    if (previous === undefined || dish.prep_minutes < previous) minPrepByRestaurant.set(dish.restaurant_id, dish.prep_minutes);
  }
  const enriched = candidates.flatMap((restaurant) => {
    const prepMinutes = minPrepByRestaurant.get(restaurant.id);
    if (prepMinutes === undefined) return [];
    const distanceKm = hasLocation ? haversineDistanceKm(address, restaurant) : null;
    const travelMinutes = distanceKm === null ? null : estimatedTravelMinutes(distanceKm);
    const etaMinutes = distanceKm === null ? null : estimatedDeliveryMinutes(prepMinutes, distanceKm);
    if (maxDistance !== null && (distanceKm === null || distanceKm > maxDistance)) return [];
    if (maxEta !== null && (etaMinutes === null || etaMinutes > maxEta)) return [];
    return [{ ...publicRestaurant(restaurant), distanceKm, travelMinutes, prepMinutes, etaMinutes }];
  });
  const compareNullable = (a, b) => a === null ? (b === null ? 0 : 1) : b === null ? -1 : a - b;
  enriched.sort((a, b) => {
    if (sort === 'distance') return compareNullable(a.distanceKm, b.distanceKm) || a.id.localeCompare(b.id);
    if (sort === 'eta') return compareNullable(a.etaMinutes, b.etaMinutes) || a.id.localeCompare(b.id);
    return b.rating - a.rating || a.id.localeCompare(b.id);
  });
  const total = enriched.length;
  const items = enriched.slice((page - 1) * limit, page * limit);
  return { items, page, limit, total, pages: Math.ceil(total / limit) };
}

export async function getRestaurant(id) {
  const restaurant = await Restaurant.findOne({ id }).lean();
  return restaurant ? publicRestaurant(restaurant) : null;
}

export async function getMenu(id, query, profile) {
  const allowed = new Set(['veg_type', 'jain', 'allergens', 'min_price', 'max_price', 'min_rating']);
  if (Object.keys(query).some((key) => !allowed.has(key))) fail('Unsupported menu filter.');
  const restaurant = await Restaurant.findOne({ id }).lean();
  if (!restaurant) return null;
  const filter = { restaurant_id: id, ...dietQuery(profile.dietaryPreference) };
  if (query.veg_type !== undefined) {
    if (!['veg', 'egg', 'nonveg'].includes(query.veg_type)) fail('veg_type is unsupported.');
    if (filter.veg_type === 'veg' && query.veg_type !== 'veg') return { restaurant: publicRestaurant(restaurant), items: [] };
    if (filter.veg_type?.$in && !filter.veg_type.$in.includes(query.veg_type)) return { restaurant: publicRestaurant(restaurant), items: [] };
    filter.veg_type = query.veg_type;
  }
  if (query.jain !== undefined) {
    const jain = bool(query.jain, 'jain');
    if (jain) filter.jain_friendly = true;
    else if (profile.dietaryPreference === 'jain') return { restaurant: publicRestaurant(restaurant), items: [] };
    else filter.jain_friendly = false;
  }
  const denied = new Set(profile.allergens ?? []);
  if (query.allergens !== undefined) csv(query.allergens, 'allergens', DISH_ALLERGENS).forEach((item) => denied.add(item));
  if (denied.size) { filter.allergens = { $exists: true, $type: 'array', $nin: [...denied] }; }
  if (query.min_price !== undefined || query.max_price !== undefined) {
    filter.price = {};
    if (query.min_price !== undefined) filter.price.$gte = integer(query.min_price, 'min_price', 1, 100000);
    if (query.max_price !== undefined) filter.price.$lte = integer(query.max_price, 'max_price', 1, 100000);
    if (filter.price.$gte !== undefined && filter.price.$lte !== undefined && filter.price.$gte > filter.price.$lte) fail('min_price cannot exceed max_price.');
  }
  if (query.min_rating !== undefined) filter.rating = { $gte: rating(query.min_rating, 'min_rating') };
  const items = await Dish.find(filter).sort({ rating: -1, id: 1 }).lean();
  const distanceKm = validCoordinates(profile.deliveryAddress) ? haversineDistanceKm(profile.deliveryAddress, restaurant) : null;
  const travelMinutes = distanceKm === null ? null : estimatedTravelMinutes(distanceKm);
  return { restaurant: publicRestaurant(restaurant), items: items.map((dish) => ({
    id: dish.id, restaurant_id: dish.restaurant_id, name: dish.name, veg_type: dish.veg_type,
    jain_friendly: dish.jain_friendly, spice_level: dish.spice_level, allergens: dish.allergens,
    price: dish.price, prep_minutes: dish.prep_minutes, rating: dish.rating,
    distanceKm, travelMinutes, etaMinutes: estimatedDeliveryMinutes(dish.prep_minutes, distanceKm),
  })) };
}

function decimal(value, name, min, max) {
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(String(value))) fail(`${name} must be a number from ${min} to ${max}.`);
  const number = Number(value);
  if (number < min || number > max) fail(`${name} must be a number from ${min} to ${max}.`);
  return number;
}
