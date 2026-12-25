import { Router } from 'express';
import { authenticate } from '../middleware/authenticate.js';
import { approveHighValueOrder, placeOrder, previewOrder } from '../services/orderPreviewService.js';
import { cancelOrder, getOrderDetail, getOrderHistory, getOrderPreferences, trackOrder } from '../services/orderLifecycleService.js';

const router = Router();
router.use(authenticate);
const terminalStatuses = new Set(['DELIVERED', 'CANCELLED']);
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
router.get('/preferences', async (request, response, next) => {
  try { return response.json(await getOrderPreferences(request.user)); } catch (error) { return next(error); }
});
router.get('/:orderId/track', async (request, response, next) => {
  try { return response.json({ tracking: await trackOrder(request.user, request.params.orderId) }); } catch (error) { return next(error); }
});
router.get('/:orderId/events', async (request, response, next) => {
  try {
    // Each snapshot is produced by the same persisted lifecycle service as REST tracking.
    const initial = await trackOrder(request.user, request.params.orderId);
    response.status(200);
    response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    response.flushHeaders?.();
    response.write(`data: ${JSON.stringify({ order: initial })}\n\n`);
    if (terminalStatuses.has(initial.status)) return response.end();
    let closed = false;
    let checking = false;
    const close = () => { closed = true; clearInterval(timer); };
    response.on('close', close);
    const timer = setInterval(async () => {
      if (closed || checking) return;
      checking = true;
      try {
        const order = await trackOrder(request.user, request.params.orderId);
        if (!response.writableEnded) response.write(`data: ${JSON.stringify({ order })}\n\n`);
        if (terminalStatuses.has(order.status)) { close(); response.end(); }
      } catch {
        close(); if (!response.writableEnded) response.end();
      } finally { checking = false; }
    }, 2000);
    const lifetime = setTimeout(() => { close(); if (!response.writableEnded) response.end(); }, 15 * 60 * 1000);
    response.on('close', () => clearTimeout(lifetime));
  } catch (error) { return next(error); }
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
