import { Router } from 'express';
import { authenticate } from '../middleware/authenticate.js';
import { searchDishes } from '../services/catalogService.js';

const router = Router();
const selectedAddress = (user) => user.deliveryAddresses?.find((address) => String(address._id) === String(user.defaultAddressId)) ?? null;

router.use(authenticate);
router.get('/search', async (request, response, next) => {
  try {
    return response.json(await searchDishes(request.query, {
      city: request.user.city,
      dietaryPreference: request.user.dietaryPreference,
      allergens: request.user.allergens ?? [],
      defaultBudget: request.user.defaultBudget,
      deliveryAddress: selectedAddress(request.user),
    }));
  } catch (error) { return next(error); }
});

export default router;
