import { Router } from 'express';
import { authenticate } from '../middleware/authenticate.js';
import { approveHighValueOrder, placeOrder, previewOrder } from '../services/orderPreviewService.js';
import { cancelOrder, getOrderDetail, getOrderHistory, trackOrder } from '../services/orderLifecycleService.js';

const router = Router();
router.use(authenticate);
router.post('/preview', async (request, response, next) => {
  try {
    if (!request.body || Object.keys(request.body).length) {
      const error = new Error('Order preview accepts an empty JSON object only.'); error.status = 400; error.code = 'INVALID_INPUT'; throw error;
    }
    return response.status(200).json({ preview: await previewOrder(request.user) });
  } catch (error) { return next(error); }
});
router.post('/confirmations/:confirmationId/approve-high-value', async (request, response, next) => {
  try {
    if (!request.body || Object.keys(request.body).length) {
      const error = new Error('High-value approval is an explicit authenticated action and accepts no caller-supplied fields.'); error.status = 400; error.code = 'INVALID_INPUT'; throw error;
    }
    return response.json({ approval: await approveHighValueOrder(request.user, request.params.confirmationId) });
  } catch (error) { return next(error); }
});
router.post('/place', async (request, response, next) => {
  try {
    if (!request.body || Object.keys(request.body).length !== 1 || typeof request.body.confirmation_id !== 'string') {
      const error = new Error('Only confirmation_id is accepted; approval is recorded separately.'); error.status = 400; error.code = 'INVALID_INPUT'; throw error;
    }
    return response.status(201).json({ order: await placeOrder(request.user, request.body.confirmation_id) });
  } catch (error) { return next(error); }
});
router.get('/', async (request, response, next) => {
  try { return response.json({ orders: await getOrderHistory(request.user) }); } catch (error) { return next(error); }
});
router.get('/:orderId/track', async (request, response, next) => {
  try { return response.json({ tracking: await trackOrder(request.user, request.params.orderId) }); } catch (error) { return next(error); }
});
router.get('/:orderId', async (request, response, next) => {
  try { return response.json({ order: await getOrderDetail(request.user, request.params.orderId) }); } catch (error) { return next(error); }
});
router.post('/:orderId/cancel', async (request, response, next) => {
  try {
    if (!request.body || Object.keys(request.body).length) {
      const error = new Error('Order cancellation accepts an empty JSON object only.'); error.status = 400; error.code = 'INVALID_INPUT'; throw error;
    }
    return response.json({ order: await cancelOrder(request.user, request.params.orderId) });
  } catch (error) { return next(error); }
});
export default router;
