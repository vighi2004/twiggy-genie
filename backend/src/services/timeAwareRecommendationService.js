import Dish from '../models/Dish.js';
import Restaurant from '../models/Restaurant.js';
import { getOrderPreferences } from './orderLifecycleService.js';

const DEFAULT_MEAL_PERIODS = [
  { key: 'breakfast', label: 'Breakfast', start: 360, end: 660 },
  { key: 'lunch', label: 'Lunch', start: 660, end: 960 },
  { key: 'evening_snacks', label: 'Evening snacks', start: 960, end: 1140 },
  { key: 'dinner', label: 'Dinner', start: 1140, end: 1380 },
  { key: 'late_night', label: 'Late-night meals', start: 1380, end: 360 },
];
const PERIOD_CONFIG_KEYS = ['breakfast', 'lunch', 'evening_snacks', 'dinner', 'late_night'];

function configuredMealPeriods() {
  const periods = DEFAULT_MEAL_PERIODS.map((period) => {
    const configured = process.env[`TWIGGY_MEAL_${period.key.toUpperCase()}`];
    if (!configured) return period;
    const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(configured);
    if (!match) return null;
    const [, startHour, startMinute, endHour, endMinute] = match;
    const start = Number(startHour) * 60 + Number(startMinute);
    const end = Number(endHour) * 60 + Number(endMinute);
    if (Number(startHour) > 23 || Number(startMinute) > 59 || Number(endHour) > 23 || Number(endMinute) > 59 || start === end) return null;
    return { ...period, start, end };
  });
  const valid = periods.length === PERIOD_CONFIG_KEYS.length && periods.every(Boolean)
    && periods.every((period, index) => index === periods.length - 1
      ? period.end === periods[0].start
      : period.end === periods[index + 1].start)
    && periods.slice(0, -1).every((period) => period.start < period.end)
    && periods.at(-1).start > periods.at(-1).end;
  return valid ? periods : DEFAULT_MEAL_PERIODS;
}

const FIT_TERMS = {
  breakfast: /\b(idli|dosa|poha|upma|paratha|toast|omelette|omelet|vada|uttapam|pancake|porridge|puri|sandwich|breakfast)\b/i,
  lunch: /\b(thali|biryani|rice|meal|curry|dal|roti|naan|paneer|bowl|chicken|fish|pulao|noodles)\b/i,
  evening_snacks: /\b(samosa|chaat|pakora|vada|roll|sandwich|fries|momo|cutlet|pav|tikki|spring roll|puff|snack|frankie)\b/i,
  dinner: /\b(thali|biryani|rice|meal|curry|dal|roti|naan|paneer|bowl|chicken|fish|pulao|noodles|pizza)\b/i,
  late_night: /\b(biryani|rice|roll|sandwich|burger|pizza|noodles|momo|meal|thali|fries)\b/i,
  dessert: /\b(gulab jamun|brownie|custard|rasmalai|ice cream|kheer|halwa|cake|sweet|dessert|laddu|jalebi)\b/i,
  beverage: /\b(tea|coffee|juice|shake|lassi|soda|water|drink|beverage|chai)\b/i,
};

export function mealPeriodAt(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value);
  const current = hour * 60 + minute;
  return configuredMealPeriods().find((period) => period.start < period.end
    ? current >= period.start && current < period.end
    : current >= period.start || current < period.end);
}

export function restaurantOpenAt(openHours, minuteOfDay) {
  if (typeof openHours !== 'string' || !/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(openHours)) return false;
  const toMinutes = (clock) => {
    const [hour, minute] = clock.split(':').map(Number);
    return hour < 24 && minute < 60 ? hour * 60 + minute : NaN;
  };
  const [opens, closes] = openHours.split('-').map(toMinutes);
  if (!Number.isFinite(opens) || !Number.isFinite(closes) || opens === closes) return false;
  return opens < closes ? minuteOfDay >= opens && minuteOfDay < closes
    : minuteOfDay >= opens || minuteOfDay < closes;
}

function dietAllowed(dish, diet) {
  if (diet === 'jain') return dish.veg_type === 'veg' && dish.jain_friendly === true;
  if (diet === 'veg') return dish.veg_type === 'veg';
  if (diet === 'eggetarian') return dish.veg_type !== 'nonveg';
  return ['veg', 'egg', 'nonveg'].includes(dish.veg_type);
}

function publicPick(dish, restaurant) {
  return {
    dish_id: dish.id, name: dish.name, price: dish.price, rating: dish.rating,
    restaurant_id: restaurant.id, restaurant_name: restaurant.name, cuisine: restaurant.cuisine,
  };
}

export async function getTimeAwareRecommendations(user, { now = new Date(), personalizationEnabled = true } = {}) {
  const period = mealPeriodAt(now);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const minuteOfDay = Number(parts.find((part) => part.type === 'hour')?.value) * 60
    + Number(parts.find((part) => part.type === 'minute')?.value);
  const restaurants = await Restaurant.find({ city: user.city, is_open: true }).select('id name cuisine rating open_hours').lean();
  const openRestaurants = restaurants.filter((restaurant) => restaurantOpenAt(restaurant.open_hours, minuteOfDay));
  const restaurantById = new Map(openRestaurants.map((restaurant) => [restaurant.id, restaurant]));
  const ids = [...restaurantById.keys()];
  let preferenceSummary = null;
  if (personalizationEnabled) preferenceSummary = await getOrderPreferences(user);

  if (!ids.length) return {
    meal_period: period.key, meal_label: period.label, picks: [], fallback: false,
    message: 'No restaurants in your city are open right now. Try again during their listed hours.',
    ...(personalizationEnabled ? { preference_summary: preferenceSummary } : {}),
  };

  const dishes = await Dish.find({ restaurant_id: { $in: ids } })
    .select('id restaurant_id name veg_type jain_friendly allergens price rating').lean();
  const deniedAllergens = new Set(Array.isArray(user.allergens) ? user.allergens : []);
  const budget = Number.isFinite(user.defaultBudget) && user.defaultBudget > 0 ? user.defaultBudget : 500;
  const safeDishes = dishes.filter((dish) => restaurantById.has(dish.restaurant_id)
    && dietAllowed(dish, user.dietaryPreference)
    && Number.isInteger(dish.price) && dish.price > 0 && dish.price <= budget
    && Array.isArray(dish.allergens)
    && !dish.allergens.some((allergen) => deniedAllergens.has(allergen)));
  const matching = safeDishes.filter((dish) => FIT_TERMS[period.key].test(dish.name));
  const fallback = matching.length === 0;
  const candidates = fallback ? safeDishes : matching;
  const preferredDishIds = new Set(preferenceSummary?.dishes?.map((item) => item.dish_id) ?? []);
  const preferredRestaurantIds = new Set(preferenceSummary?.restaurants?.map((item) => item.restaurant_id) ?? []);
  const preferredCuisines = new Set(preferenceSummary?.cuisines?.map((item) => item.name) ?? []);
  candidates.sort((left, right) => {
    const score = (dish) => (preferredDishIds.has(dish.id) ? 100 : 0)
      + (preferredRestaurantIds.has(dish.restaurant_id) ? 20 : 0)
      + (preferredCuisines.has(restaurantById.get(dish.restaurant_id).cuisine) ? 10 : 0)
      + Number(dish.rating || 0);
    return score(right) - score(left) || left.id.localeCompare(right.id);
  });
  const family = (name) => String(name).replace(/\s*\([^)]*\)/g, '').replace(/\b(?:combo|regular|large|small|special|classic|premium)\b/ig, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  const varied = [];
  const seenFamilies = new Set();
  for (const dish of candidates) {
    const key = family(dish.name);
    if (!seenFamilies.has(key)) { seenFamilies.add(key); varied.push(dish); }
    if (varied.length === 4) break;
  }
  for (const dish of candidates) if (varied.length < 4 && !varied.includes(dish)) varied.push(dish);
  const picks = varied.map((dish) => publicPick(dish, restaurantById.get(dish.restaurant_id)));
  return {
    meal_period: period.key, meal_label: period.label, picks, fallback,
    message: picks.length ? (fallback ? 'No dishes clearly matched this meal period, so these safe open-menu picks are shown.' : null)
      : 'No dishes currently match your city, diet, allergens and budget at open restaurants.',
    ...(personalizationEnabled ? { preference_summary: preferenceSummary } : {}),
  };
}

