import { Router } from 'express';
import { authenticate } from '../middleware/authenticate.js';
import { USER_ALLERGENS, USER_CITIES, USER_DIETS } from '../models/User.js';

const router = Router();
router.use(authenticate);

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = 'INVALID_INPUT';
  throw error;
}

function validateAddress(body, partial = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) badRequest('An address object is required.');
  if (!Object.keys(body).length) badRequest('At least one address field is required.');
  const allowed = ['label', 'line', 'city', 'lat', 'lng'];
  if (Object.keys(body).some((key) => !allowed.includes(key))) badRequest('The address contains unsupported fields.');
  if (!partial || body.label !== undefined) {
    if (body.label !== undefined && (typeof body.label !== 'string' || body.label.trim().length > 40)) badRequest('Address label must be at most 40 characters.');
  }
  if (!partial || body.line !== undefined) {
    if (typeof body.line !== 'string' || body.line.trim().length < 3 || body.line.trim().length > 200) badRequest('Address line must contain 3 to 200 characters.');
  }
  if ((!partial || body.city !== undefined) && !USER_CITIES.includes(body.city)) badRequest('Address city is invalid.');
  if ((!partial || body.lat !== undefined) && (!Number.isFinite(body.lat) || body.lat < -90 || body.lat > 90)) badRequest('Latitude must be between -90 and 90.');
  if ((!partial || body.lng !== undefined) && (!Number.isFinite(body.lng) || body.lng < -180 || body.lng > 180)) badRequest('Longitude must be between -180 and 180.');
  return Object.fromEntries(Object.entries(body).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]));
}

function validateProfilePatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) badRequest('A profile object is required.');
  const allowed = ['name', 'city', 'dietaryPreference', 'allergens', 'defaultBudget'];
  if (!Object.keys(body).length || Object.keys(body).some((key) => !allowed.includes(key))) badRequest('The profile contains unsupported or no update fields.');
  const update = {};
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || body.name.trim().length < 1 || body.name.trim().length > 100) badRequest('Name must contain 1 to 100 characters.');
    update.name = body.name.trim();
  }
  if (body.city !== undefined) {
    if (!USER_CITIES.includes(body.city)) badRequest('City is invalid.');
    update.city = body.city;
  }
  if (body.dietaryPreference !== undefined) {
    if (!USER_DIETS.includes(body.dietaryPreference)) badRequest('Dietary preference is invalid.');
    update.dietaryPreference = body.dietaryPreference;
  }
  if (body.allergens !== undefined) {
    if (!Array.isArray(body.allergens) || body.allergens.some((allergen) => typeof allergen !== 'string' || !USER_ALLERGENS.includes(allergen))) badRequest('Allergens must be supported allergen values.');
    if (new Set(body.allergens).size !== body.allergens.length) badRequest('Allergens must not contain duplicates.');
    update.allergens = [...body.allergens];
  }
  if (body.defaultBudget !== undefined) {
    if (!Number.isInteger(body.defaultBudget) || body.defaultBudget < 1 || body.defaultBudget > 100000) badRequest('Default budget must be an integer from 1 to 100000.');
    update.defaultBudget = body.defaultBudget;
  }
  return update;
}

router.get('/', (request, response) => response.json({ user: request.user }));

router.patch('/', async (request, response, next) => {
  try {
    Object.assign(request.user, validateProfilePatch(request.body));
    request.user.profileVersion = (request.user.profileVersion ?? 0) + 1;
    await request.user.save();
    return response.json({ user: request.user });
  } catch (error) {
    return next(error);
  }
});

router.post('/addresses', async (request, response, next) => {
  try {
    const user = request.user;
    if (user.deliveryAddresses.length >= 10) badRequest('At most 10 delivery addresses are allowed.');
    const address = user.deliveryAddresses.create(validateAddress(request.body));
    user.deliveryAddresses.push(address);
    if (!user.defaultAddressId) user.defaultAddressId = address._id;
    user.profileVersion = (user.profileVersion ?? 0) + 1;
    await user.save();
    return response.status(201).json({ address, defaultAddressId: user.defaultAddressId });
  } catch (error) {
    return next(error);
  }
});

router.patch('/addresses/:addressId', async (request, response, next) => {
  try {
    const user = request.user;
    const address = user.deliveryAddresses.id(request.params.addressId);
    if (!address) return response.status(404).json({ error: { code: 'ADDRESS_NOT_FOUND', message: 'Delivery address was not found.' } });
    address.set(validateAddress(request.body, true));
    user.profileVersion = (user.profileVersion ?? 0) + 1;
    await user.save();
    return response.json({ address, defaultAddressId: user.defaultAddressId });
  } catch (error) {
    return next(error);
  }
});

router.delete('/addresses/:addressId', async (request, response, next) => {
  try {
    const user = request.user;
    const address = user.deliveryAddresses.id(request.params.addressId);
    if (!address) return response.status(404).json({ error: { code: 'ADDRESS_NOT_FOUND', message: 'Delivery address was not found.' } });
    user.deliveryAddresses.pull(address._id);
    if (String(user.defaultAddressId) === String(address._id)) user.defaultAddressId = user.deliveryAddresses[0]?._id ?? null;
    user.profileVersion = (user.profileVersion ?? 0) + 1;
    await user.save();
    return response.json({ defaultAddressId: user.defaultAddressId });
  } catch (error) {
    return next(error);
  }
});

router.put('/addresses/:addressId/default', async (request, response, next) => {
  try {
    const user = request.user;
    const address = user.deliveryAddresses.id(request.params.addressId);
    if (!address) return response.status(404).json({ error: { code: 'ADDRESS_NOT_FOUND', message: 'Delivery address was not found.' } });
    user.defaultAddressId = address._id;
    user.profileVersion = (user.profileVersion ?? 0) + 1;
    await user.save();
    return response.json({ defaultAddressId: user.defaultAddressId });
  } catch (error) {
    return next(error);
  }
});

export default router;
