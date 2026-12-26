import Restaurant, { RESTAURANT_CITIES, RESTAURANT_CUISINES } from '../models/Restaurant.js';
import Dish, { DISH_ALLERGENS } from '../models/Dish.js';
import { estimatedDeliveryMinutes, estimatedTravelMinutes, haversineDistanceKm, validCoordinates } from '../utils/geo.js';
import { restaurantOpenAt } from './timeAwareRecommendationService.js';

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
const MAIN_COURSE_NAME_PATTERN = '(?:biryani|rice|curry|paneer|bhature|noodles|thali|khichdi|kathi roll|pav bhaji|manchurian|chicken|fish|prawn|crab|dal|rogan|salad|bowl|burger|wrap)';
const MEAL_NAME_PATTERNS = {
  breakfast: '(?:idli|dosa|poha|upma|paratha|toast|omelette|omelet|vada|uttapam|pancake|porridge|puri|sandwich|breakfast)',
  lunch: '(?:thali|biryani|rice|meal|curry|dal|roti|naan|paneer|bowl|chicken|fish|pulao|noodles|salad)',
  evening_snack: '(?:samosa|chaat|pakora|vada|roll|sandwich|fries|momo|cutlet|pav|tikki|spring roll|puff|snack|frankie|puri)',
  dinner: MAIN_COURSE_NAME_PATTERN,
  late_night: '(?:biryani|rice|roll|sandwich|burger|pizza|noodles|momo|meal|thali|fries)',
  main_course: MAIN_COURSE_NAME_PATTERN,
  dessert: '(?:gulab jamun|brownie|custard|rasmalai|ice cream|kheer|halwa|cake|sweet|dessert|laddu|jalebi)',
  beverage: '(?:tea|coffee|juice|shake|lassi|soda|water|drink|beverage|chai)',
};
const GENERIC_DISH_QUERIES = new Set(['food', 'meal', 'something', 'anything', 'eat', 'main course', 'main courses', 'main_course', 'maincourse']);
const DIVERSITY_CATEGORY_QUERIES = new Set(['biryani', 'rice', 'noodles', 'thali', 'dessert', 'snack', 'puri']);
const DISH_SPELLING_ALIASES = new Map([['daal', 'dal'], ['dhal', 'dal'], ['tadkaa', 'tadka'], ['tarka', 'tadka'], ['pani-puri', 'pani puri'], ['panipuri', 'pani puri'], ['jira', 'jeera'], ['biriyani', 'biryani'], ['tika', 'tikka']]);
function normalizedDishQuery(value) {
  return value.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, ' ')
    .split(' ').map((word) => DISH_SPELLING_ALIASES.get(word) ?? word).join(' ');
}
function editDistance(left, right) {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      current[column] = Math.min(current[column - 1] + 1, previous[column] + 1,
        previous[column - 1] + (left[row - 1] === right[column - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[right.length];
}
function highConfidenceNameMatch(query, name) {
  if (query.length < 5 || /\b(?:D\d{4}|R\d{3})\b/i.test(query)) return false;
  const wanted = query.split(' ');
  const words = normalizedDishQuery(name).split(' ');
  const maxDistance = query.length >= 9 ? 2 : 1;
  for (let start = 0; start <= words.length - wanted.length; start += 1) {
    const phrase = words.slice(start, start + wanted.length).join(' ');
    if (Math.abs(phrase.length - query.length) <= maxDistance && editDistance(query, phrase) <= maxDistance) return true;
  }
  return false;
}
function phoneticKey(value) {
  return normalizedDishQuery(value).replace(/[aeiou]/g, '').replace(/[^a-z0-9]/g, '');
}
function highConfidencePhoneticMatch(query, name) {
  const wanted = phoneticKey(query);
  if (wanted.length < 4 || normalizedDishQuery(query).replace(/\s/g, '').length < 8
      || /\b(?:D\d{4}|R\d{3})\b/i.test(query)) return false;
  const words = normalizedDishQuery(name).split(' ');
  for (let start = 0; start < words.length; start += 1) {
    for (let size = 1; size <= Math.min(5, words.length - start); size += 1) {
      const candidate = phoneticKey(words.slice(start, start + size).join(' '));
      if (candidate.length >= 4 && Math.abs(candidate.length - wanted.length) <= 1
          && editDistance(wanted, candidate) <= 1) return true;
    }
  }
  return false;
}
function dishFamily(name) {
  return String(name).replace(/\s*\([^)]*\)/g, '').replace(/\b(?:combo|regular|large|small|special|classic|premium)\b/ig, '')
    .replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}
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

export async function getMenu(id, query, profile, { now = new Date() } = {}) {
  const allowed = new Set(['veg_type', 'jain', 'allergens', 'min_price', 'max_price', 'min_rating']);
  if (Object.keys(query).some((key) => !allowed.has(key))) fail('Unsupported menu filter.');
  const restaurant = await Restaurant.findOne({ id }).lean();
  if (!restaurant) return null;
  if (profile.city && restaurant.city !== profile.city) {
    return { restaurant: publicRestaurant(restaurant), items: [] };
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const minuteOfDay = Number(parts.find((part) => part.type === 'hour')?.value) * 60
    + Number(parts.find((part) => part.type === 'minute')?.value);
  if (!restaurant.is_open || !restaurantOpenAt(restaurant.open_hours, minuteOfDay)) {
    return { restaurant: publicRestaurant(restaurant), items: [] };
  }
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
  const budget = Number.isInteger(profile.defaultBudget) ? profile.defaultBudget : 500;
  filter.price = { $lte: query.max_price === undefined ? budget : Math.min(
    integer(query.max_price, 'max_price', 1, 100000), budget,
  ) };
  if (query.min_price !== undefined) {
    filter.price.$gte = integer(query.min_price, 'min_price', 1, 100000);
  }
  if (query.min_price !== undefined || query.max_price !== undefined) {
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

export async function searchDishes(query, profile, { now = new Date() } = {}) {
  const allowed = new Set(['query', 'original_query', 'city', 'max_price', 'limit', 'offset', 'sort', 'meal_period']);
  if (Object.keys(query).some((key) => !allowed.has(key))) fail('Unsupported dish search filter.');
  if (typeof query.query !== 'string' || !query.query.trim() || query.query.trim().length > 100) fail('query must contain 1 to 100 characters.');
  if (query.original_query !== undefined && (typeof query.original_query !== 'string'
      || !query.original_query.trim() || query.original_query.trim().length > 100)) {
    fail('original_query must contain 1 to 100 characters.');
  }
  if (query.city !== undefined && !RESTAURANT_CITIES.includes(query.city)) fail('city is unsupported.');
  const limit = query.limit === undefined ? 10 : integer(query.limit, 'limit', 1, 20);
  const offset = query.offset === undefined ? 0 : integer(query.offset, 'offset', 0, 3000);
  const requestedMaxPrice = query.max_price === undefined ? null : integer(query.max_price, 'max_price', 1, 100000);
  const sort = query.sort ?? 'rating';
  if (!['price', 'rating', 'eta'].includes(sort)) fail('sort must be price, rating, or eta.');
  const mealPeriod = query.meal_period;
  if (mealPeriod !== undefined && !Object.hasOwn(MEAL_NAME_PATTERNS, mealPeriod)) fail('meal_period is unsupported.');
  const budget = Number.isInteger(profile.defaultBudget) ? profile.defaultBudget : 500;
  const maxPrice = requestedMaxPrice === null ? budget : Math.min(requestedMaxPrice, budget);
  if (query.city !== undefined && query.city !== profile.city) {
    return { query: query.query.trim(), city: query.city, max_price: maxPrice, matches: [], alternatives: [], total: 0, complete: true,
      message: `No results: delivery is restricted to the saved city ${profile.city}.` };
  }

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const minuteOfDay = Number(parts.find((part) => part.type === 'hour')?.value) * 60
    + Number(parts.find((part) => part.type === 'minute')?.value);
  const cityRestaurants = await Restaurant.find({ city: profile.city })
    .select('id name city cuisine rating is_open open_hours').lean();
  const restaurants = cityRestaurants.filter((restaurant) => restaurant.is_open
    && restaurantOpenAt(restaurant.open_hours, minuteOfDay));
  const restaurantById = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));
  const restaurantIds = [...restaurantById.keys()];
  const dishFilter = {
    restaurant_id: { $in: restaurantIds },
    ...dietQuery(profile.dietaryPreference),
    price: { $lte: maxPrice },
  };
  const originalQuery = typeof query.original_query === 'string' && query.original_query.trim()
    ? query.original_query.trim() : query.query.trim();
  const rawNormalizedQuery = normalizedDishQuery(query.query);
  const normalizedQuery = rawNormalizedQuery.split(' ').map((word) => DISH_SPELLING_ALIASES.get(word) ?? word).join(' ');
  const genericDishQuery = GENERIC_DISH_QUERIES.has(normalizedQuery);
  const diversifyCategory = DIVERSITY_CATEGORY_QUERIES.has(normalizedQuery);
  const useFamilyDiversity = (genericDishQuery || diversifyCategory) && !mealPeriod;
  const namedDishQuery = !genericDishQuery && (!mealPeriod || normalizedQuery !== mealPeriod);
  const categoryPattern = mealPeriod ? MEAL_NAME_PATTERNS[mealPeriod] : null;
  if (namedDishQuery && categoryPattern) {
    dishFilter.name = { $regex: `(?=.*${escapeRegex(normalizedQuery)})(?=.*${categoryPattern})`, $options: 'i' };
  } else if (namedDishQuery) {
    dishFilter.name = { $regex: escapeRegex(normalizedQuery), $options: 'i' };
  } else if (categoryPattern) {
    dishFilter.name = { $regex: categoryPattern, $options: 'i' };
  }
  if (profile.allergens?.length) dishFilter.allergens = { $exists: true, $type: 'array', $nin: profile.allergens };
  const mongoSort = sort === 'price' ? { price: 1, rating: -1, id: 1 }
    : sort === 'eta' ? { prep_minutes: 1, rating: -1, id: 1 } : { rating: -1, id: 1 };
  let [total, dishes] = await Promise.all([
    Dish.countDocuments(dishFilter), Dish.find(dishFilter).sort(mongoSort)
      .skip(useFamilyDiversity ? 0 : offset).limit(useFamilyDiversity ? 3000 : limit).lean(),
  ]);
  if (useFamilyDiversity && dishes.length > limit) {
    const familyOrdered = [];
    const seenFamilies = new Set();
    const selectedIds = new Set();
    for (const dish of dishes) {
      const family = dishFamily(dish.name);
      if (!seenFamilies.has(family)) { seenFamilies.add(family); selectedIds.add(dish.id); familyOrdered.push(dish); }
    }
    for (const dish of dishes) if (!selectedIds.has(dish.id)) familyOrdered.push(dish);
    dishes = familyOrdered.slice(offset, offset + limit);
  } else if (useFamilyDiversity && offset) {
    dishes = [];
  }
  let unresolvedNormalization = false;
  if (!total && namedDishQuery && !categoryPattern && normalizedQuery.length >= 5 && restaurantIds.length) {
    // Resolve phonetic Hindi/Hinglish spellings only against names in the authoritative catalog.
    // The subsequent search still applies this request's city, opening, diet, allergen and budget filters.
    const catalogNames = await Dish.find({}).select('name').lean();
    const phoneticMatches = catalogNames.filter((dish) => highConfidencePhoneticMatch(normalizedQuery, dish.name));
    const families = new Set(phoneticMatches.map((dish) => dishFamily(dish.name)));
    if (families.size === 1) {
      const resolvedNames = [...new Set(phoneticMatches.map((dish) => dish.name))];
      dishFilter.name = { $in: resolvedNames };
      [total, dishes] = await Promise.all([
        Dish.countDocuments(dishFilter), Dish.find(dishFilter).sort(mongoSort).skip(offset).limit(limit).lean(),
      ]);
    } else if (families.size > 1 || /[\u0900-\u097f]/u.test(originalQuery)) {
      unresolvedNormalization = true;
    }
  }
  if (!total && !unresolvedNormalization && namedDishQuery && !categoryPattern && normalizedQuery.length >= 5 && restaurantIds.length) {
    const safeCatalogFilter = { restaurant_id: { $in: restaurantIds }, ...dietQuery(profile.dietaryPreference), price: { $lte: maxPrice } };
    if (profile.allergens?.length) safeCatalogFilter.allergens = { $exists: true, $type: 'array', $nin: profile.allergens };
    const catalogCandidates = await Dish.find(safeCatalogFilter).sort(mongoSort).lean();
    const fuzzyCandidates = catalogCandidates.filter((dish) => highConfidenceNameMatch(normalizedQuery, dish.name));
    if (fuzzyCandidates.length) {
      total = fuzzyCandidates.length;
      dishes = fuzzyCandidates.slice(offset, offset + limit);
    }
  }
  const mapDish = (dish) => {
    const restaurant = restaurantById.get(dish.restaurant_id);
    if (!restaurant) return null;
    const distanceKm = validCoordinates(profile.deliveryAddress) ? haversineDistanceKm(profile.deliveryAddress, restaurant) : null;
    const travelMinutes = distanceKm === null ? null : estimatedTravelMinutes(distanceKm);
    return {
      id: dish.id, restaurant_id: dish.restaurant_id, name: dish.name, restaurant_name: restaurant.name,
      city: restaurant.city, cuisine: restaurant.cuisine, veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly, allergens: dish.allergens ?? [], price: dish.price,
      rating: dish.rating, eta_minutes: estimatedDeliveryMinutes(dish.prep_minutes, distanceKm),
      travel_minutes: travelMinutes,
    };
  };
  const matches = dishes.map(mapDish).filter(Boolean);
  let alternatives = [];
  if (!total && !namedDishQuery && restaurantIds.length) {
    const alternativeFilter = { restaurant_id: { $in: restaurantIds }, ...dietQuery(profile.dietaryPreference), price: { $lte: maxPrice } };
    if (categoryPattern) alternativeFilter.name = { $regex: categoryPattern, $options: 'i' };
    if (profile.allergens?.length) alternativeFilter.allergens = { $exists: true, $type: 'array', $nin: profile.allergens };
    const candidates = await Dish.find(alternativeFilter).sort({ rating: -1, id: 1 }).limit(3).lean();
    alternatives = candidates.map(mapDish).filter(Boolean);
  }
  let message = null;
  if (!total && unresolvedNormalization) {
    message = 'UNRESOLVED_QUERY_NORMALIZATION';
  } else if (!total && namedDishQuery) {
    const nameFilter = dishFilter.name ? { name: dishFilter.name } : {};
    const cityIds = cityRestaurants.map((restaurant) => restaurant.id);
    const openIds = restaurants.map((restaurant) => restaurant.id);
    const byRestaurant = (ids, extra = {}) => ({ restaurant_id: { $in: ids }, ...extra, ...nameFilter });
    const cityNameCount = cityIds.length ? await Dish.countDocuments(byRestaurant(cityIds)) : 0;
    const openNameCount = openIds.length ? await Dish.countDocuments(byRestaurant(openIds)) : 0;
    if (!cityNameCount) message = 'NO_CATALOG_NAME_MATCH';
    else if (!openNameCount) message = 'MATCHING_RESTAURANT_CLOSED';
    else {
      const dietCount = await Dish.countDocuments(byRestaurant(openIds, dietQuery(profile.dietaryPreference)));
      const allergenFilter = profile.allergens?.length
        ? { allergens: { $exists: true, $type: 'array', $nin: profile.allergens } } : {};
      const allergenCount = await Dish.countDocuments(byRestaurant(openIds, { ...dietQuery(profile.dietaryPreference), ...allergenFilter }));
      const savedBudgetCount = await Dish.countDocuments(byRestaurant(openIds, {
        ...dietQuery(profile.dietaryPreference), ...allergenFilter, price: { $lte: budget },
      }));
      if (!dietCount) message = 'DIETARY_PROFILE_EXCLUSION';
      else if (!allergenCount) message = 'ALLERGEN_PROFILE_EXCLUSION';
      else if (!savedBudgetCount) message = 'SAVED_BUDGET_EXCLUSION';
      else if (savedBudgetCount && maxPrice < budget) message = 'REQUESTED_BUDGET_EXCLUSION';
      else message = 'NO_CURRENTLY_ELIGIBLE_MATCH';
    }
  } else if (!total && mealPeriod) {
    message = 'NO_SUITABLE_MEAL_MATCH';
  }
  return { query: originalQuery, city: profile.city, max_price: maxPrice, offset, matches, alternatives, total, complete: true,
    message: total ? null : message ?? 'NO_CURRENTLY_ELIGIBLE_MATCH' };
}

function decimal(value, name, min, max) {
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(String(value))) fail(`${name} must be a number from ${min} to ${max}.`);
  const number = Number(value);
  if (number < min || number > max) fail(`${name} must be a number from ${min} to ${max}.`);
  return number;
}
