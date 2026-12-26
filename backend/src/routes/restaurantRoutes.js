import { Router } from 'express';
import { authenticate } from '../middleware/authenticate.js';
import { getMenu, getRestaurant, searchRestaurants } from '../services/catalogService.js';

const router = Router();
const ID = /^R\d{3}$/;
const selectedAddress = (user) => user.deliveryAddresses?.find((address) => String(address._id) === String(user.defaultAddressId)) ?? null;

router.use(authenticate);
router.get('/', async (request, response, next) => {
  try {
    return response.json(await searchRestaurants(request.query, {
      city: request.user.city,
      dietaryPreference: request.user.dietaryPreference,
      allergens: request.user.allergens ?? [],
      deliveryAddress: selectedAddress(request.user),
    }));
  } catch (error) { return next(error); }
});

router.get('/:id/menu', async (request, response, next) => {
  try {
    if (!ID.test(request.params.id)) return response.status(400).json({ error: { code: 'INVALID_RESTAURANT_ID', message: 'Restaurant id must use the original R### format.' } });
    const menu = await getMenu(request.params.id, request.query, {
      city: request.user.city,
      dietaryPreference: request.user.dietaryPreference,
      allergens: request.user.allergens ?? [],
      defaultBudget: request.user.defaultBudget,
      deliveryAddress: selectedAddress(request.user),
    });
    if (!menu) return response.status(404).json({ error: { code: 'RESTAURANT_NOT_FOUND', message: 'Restaurant was not found.' } });
    return response.json(menu);
  } catch (error) { return next(error); }
});

router.get('/:id', async (request, response, next) => {
  try {
    if (!ID.test(request.params.id)) return response.status(400).json({ error: { code: 'INVALID_RESTAURANT_ID', message: 'Restaurant id must use the original R### format.' } });
    const restaurant = await getRestaurant(request.params.id);
    if (!restaurant) return response.status(404).json({ error: { code: 'RESTAURANT_NOT_FOUND', message: 'Restaurant was not found.' } });
    return response.json({ restaurant });
  } catch (error) { return next(error); }
});

export default router;
