import { Router } from 'express';
import { authenticate } from '../middleware/authenticate.js';
import { addDish, addDishesBatch, clearCart, removeDish, replaceDish, updateQuantity, viewCart } from '../services/cartService.js';

const router = Router();
router.use(authenticate);
const validBody = (body, keys) => body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every((key) => keys.includes(key));
const respond = (handler) => async (request, response, next) => {
  try { return response.json({ cart: await handler(request) }); } catch (error) { return next(error); }
};

router.get('/', respond((request) => viewCart(request.user)));
router.post('/items', async (request, response, next) => {
  try {
    if (!validBody(request.body, ['dish_id', 'quantity', 'version'])) return response.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Only dish_id, quantity, and version are accepted.' } });
    return response.status(200).json({ cart: await addDish(request.user, request.body.dish_id, request.body.quantity, request.body.version) });
  } catch (error) { return next(error); }
});
router.post('/items/batch', async (request, response, next) => {
  try {
    if (!validBody(request.body, ['items', 'version', 'mutation_id'])) return response.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Only items, version, and mutation_id are accepted.' } });
    if (!Array.isArray(request.body.items) || request.body.items.some((item) => !validBody(item, ['dish_id', 'quantity']))) return response.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Each item must contain only dish_id and quantity.' } });
    return response.json({ cart: await addDishesBatch(request.user, request.body.items, request.body.version, request.body.mutation_id) });
  } catch (error) { return next(error); }
});
router.patch('/items/:dishId', async (request, response, next) => {
  try {
    if (!validBody(request.body, ['quantity', 'version'])) return response.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Only quantity and version are accepted.' } });
    return response.json({ cart: await updateQuantity(request.user, request.params.dishId, request.body.quantity, request.body.version) });
  } catch (error) { return next(error); }
});
router.post('/items/replace', async (request, response, next) => {
  try {
    if (!validBody(request.body, ['old_dish_id', 'new_dish_id', 'quantity', 'version'])) return response.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Only old_dish_id, new_dish_id, quantity, and version are accepted.' } });
    return response.json({ cart: await replaceDish(request.user, request.body.old_dish_id, request.body.new_dish_id, request.body.quantity, request.body.version) });
  } catch (error) { return next(error); }
});
router.delete('/items/:dishId', async (request, response, next) => {
  try {
    const version = Number(request.query.version);
    return response.json({ cart: await removeDish(request.user, request.params.dishId, version) });
  } catch (error) { return next(error); }
});
router.delete('/', async (request, response, next) => {
  try {
    if (!validBody(request.body, ['version'])) return response.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Only version is accepted.' } });
    return response.json({ cart: await clearCart(request.user, request.body.version) });
  } catch (error) { return next(error); }
});
export default router;
