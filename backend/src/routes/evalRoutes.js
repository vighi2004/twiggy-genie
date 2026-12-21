import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import User, { USER_ALLERGENS, USER_CITIES, USER_DIETS } from '../models/User.js';
import { createAccessToken } from '../middleware/authenticate.js';

const router = Router();
const CITY_CENTRES = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};
const ALLERGEN_ALIASES = { peanuts: 'peanut', 'tree nuts': 'tree_nut', treenut: 'tree_nut' };

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = 'INVALID_INPUT';
  throw error;
}

function validateProfile(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('A profile object is required.');
  if (Object.keys(body).some((key) => !['diet', 'allergens', 'city', 'budget'].includes(key))) invalid('The profile contains unsupported fields.');
  if (!USER_DIETS.includes(body.diet)) invalid('Diet must be veg, jain, eggetarian, or nonveg.');
  if (!USER_CITIES.includes(body.city)) invalid('City is invalid.');
  const rawAllergens = body.allergens ?? [];
  if (!Array.isArray(rawAllergens)) invalid('Allergens must be an array.');
  const allergens = rawAllergens.map((value) => {
    if (typeof value !== 'string') invalid('Allergens must be supported allergen values.');
    return ALLERGEN_ALIASES[value.trim().toLowerCase()] ?? value.trim().toLowerCase();
  });
  if (allergens.some((value) => !USER_ALLERGENS.includes(value))) invalid('Allergens must be supported allergen values.');
  if (new Set(allergens).size !== allergens.length) invalid('Allergens must not contain duplicates.');
  const budget = body.budget ?? 500;
  if (!Number.isInteger(budget) || budget < 1 || budget > 100000) invalid('Budget must be an integer from 1 to 100000.');
  return { diet: body.diet, allergens, city: body.city, budget };
}

router.post('/token', async (request, response, next) => {
  try {
    const profile = validateProfile(request.body);
    const centre = CITY_CENTRES[profile.city];
    const email = `eval-${randomUUID()}@twiggy.invalid`;
    const passwordHash = await bcrypt.hash(randomBytes(32).toString('base64url'), 12);
    const address = {
      label: 'Evaluation default',
      line: 'City centre (synthetic evaluation location)',
      city: profile.city,
      ...centre,
      locationSource: 'city_default',
    };
    const user = new User({
      name: 'Evaluation User', email, passwordHash,
      dietaryPreference: profile.diet,
      allergens: profile.allergens,
      city: profile.city,
      defaultBudget: profile.budget,
      deliveryAddresses: [address],
      accountType: 'eval',
    });
    user.defaultAddressId = user.deliveryAddresses[0]._id;
    await user.save();
    return response.status(200).json({ token: createAccessToken(user._id) });
  } catch (error) {
    return next(error);
  }
});

export default router;
