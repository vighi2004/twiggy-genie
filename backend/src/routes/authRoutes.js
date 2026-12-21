import { Router } from 'express';
import bcrypt from 'bcryptjs';
import User, { USER_ALLERGENS, USER_CITIES, USER_DIETS } from '../models/User.js';
import { authenticate, createAccessToken } from '../middleware/authenticate.js';

const router = Router();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BCRYPT_ROUNDS = 12;
const DUMMY_PASSWORD_HASH = await bcrypt.hash('constant-timing-placeholder-password', BCRYPT_ROUNDS);

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = 'INVALID_INPUT';
  throw error;
}

function validateSignup(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('A JSON object is required.');
  const allowed = ['name', 'email', 'password', 'dietaryPreference', 'allergens', 'city', 'deliveryAddresses', 'defaultBudget'];
  if (Object.keys(body).some((key) => !allowed.includes(key))) invalid('The request contains unsupported fields.');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (name.length < 1 || name.length > 100) invalid('Name must contain 1 to 100 characters.');
  if (email.length > 254 || !EMAIL.test(email)) invalid('A valid email address is required.');
  if (typeof body.password !== 'string' || body.password.length < 10 || body.password.length > 128) invalid('Password must contain 10 to 128 characters.');
  const dietaryPreference = body.dietaryPreference ?? 'veg';
  if (!USER_DIETS.includes(dietaryPreference)) invalid('Dietary preference is invalid.');
  const city = body.city;
  if (!USER_CITIES.includes(city)) invalid('City is invalid.');
  const allergens = body.allergens ?? [];
  if (!Array.isArray(allergens) || allergens.some((value) => typeof value !== 'string' || !USER_ALLERGENS.includes(value))) invalid('Allergens must be supported allergen values.');
  if (new Set(allergens).size !== allergens.length) invalid('Allergens must not contain duplicates.');
  const defaultBudget = body.defaultBudget ?? 500;
  if (!Number.isInteger(defaultBudget) || defaultBudget < 1 || defaultBudget > 100000) invalid('Default budget must be an integer from 1 to 100000.');
  const deliveryAddresses = body.deliveryAddresses ?? [];
  if (!Array.isArray(deliveryAddresses) || deliveryAddresses.length > 10) invalid('Delivery addresses must be an array with at most 10 entries.');
  for (const address of deliveryAddresses) {
    if (!address || typeof address !== 'object' || Array.isArray(address)
      || Object.keys(address).some((key) => !['label', 'line', 'city', 'lat', 'lng'].includes(key))) invalid('Each delivery address has unsupported fields.');
    if (typeof address.line !== 'string' || address.line.trim().length < 3 || address.line.trim().length > 200
      || !USER_CITIES.includes(address.city) || !Number.isFinite(address.lat) || address.lat < -90 || address.lat > 90
      || !Number.isFinite(address.lng) || address.lng < -180 || address.lng > 180) invalid('Each delivery address needs a line, supported city, and valid coordinates.');
    if (address.label !== undefined && (typeof address.label !== 'string' || address.label.trim().length > 40)) invalid('Address label must be at most 40 characters.');
  }
  return { name, email, password: body.password, dietaryPreference, allergens: [...new Set(allergens)], city, deliveryAddresses, defaultBudget };
}

router.post('/signup', async (request, response, next) => {
  try {
    const input = validateSignup(request.body);
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const { password, ...profile } = input;
    const user = new User({ ...profile, passwordHash });
    if (user.deliveryAddresses.length) user.defaultAddressId = user.deliveryAddresses[0]._id;
    try {
      await user.save();
    } catch (error) {
      if (error.code === 11000 && error.keyPattern?.email) {
        return response.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'An account with this email already exists.' } });
      }
      throw error;
    }
    const token = createAccessToken(user._id);
    return response.status(201).json({ token, user });
  } catch (error) {
    return next(error);
  }
});

router.post('/login', async (request, response, next) => {
  try {
    if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)
      || typeof request.body.email !== 'string' || typeof request.body.password !== 'string'
      || Object.keys(request.body).some((key) => !['email', 'password'].includes(key))) {
      invalid('Email and password are required.');
    }
    const email = request.body.email.trim().toLowerCase();
    if (!EMAIL.test(email) || request.body.password.length > 128) invalid('Email and password are invalid.');
    const user = await User.findOne({ email }).select('+passwordHash');
    const matches = await bcrypt.compare(request.body.password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !matches) return response.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } });
    user.passwordHash = undefined;
    return response.json({ token: createAccessToken(user._id), user });
  } catch (error) {
    return next(error);
  }
});

router.get('/me', authenticate, (request, response) => response.json({ user: request.user }));

export default router;
