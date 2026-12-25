import { Router } from 'express';
import { authenticate } from '../middleware/authenticate.js';
import {
  approveGroupOrder, createGroupOrder, getGroupOrder, joinGroupOrder, placeGroupOrder,
  listGroupOrders, previewGroupOrder, removeGroupContribution, setGroupContribution,
} from '../services/groupOrderService.js';

const router = Router();
router.use(authenticate);
const exactKeys = (body, keys) => body && typeof body === 'object' && !Array.isArray(body)
  && Object.keys(body).length === keys.length && Object.keys(body).every((key) => keys.includes(key));
const invalid = (message) => { const error = new Error(message); error.status = 400; error.code = 'INVALID_INPUT'; throw error; };

router.post('/', async (request, response, next) => {
  try {
    if (!exactKeys(request.body, ['restaurant_id'])) invalid('Only restaurant_id is accepted.');
    return response.status(201).json(await createGroupOrder(request.user, request.body.restaurant_id));
  } catch (error) { return next(error); }
});

router.post('/join', async (request, response, next) => {
  try {
    if (!exactKeys(request.body, ['invite_code'])) invalid('Only invite_code is accepted.');
    return response.json({ group: await joinGroupOrder(request.user, request.body.invite_code) });
  } catch (error) { return next(error); }
});

router.get('/', async (request, response, next) => {
  try { return response.json({ groups: await listGroupOrders(request.user) }); }
  catch (error) { return next(error); }
});

router.get('/:groupId', async (request, response, next) => {
  try { return response.json({ group: await getGroupOrder(request.user, request.params.groupId) }); }
  catch (error) { return next(error); }
});

router.put('/:groupId/contributions/:dishId', async (request, response, next) => {
  try {
    if (!exactKeys(request.body, ['quantity', 'version'])) invalid('Only quantity and version are accepted.');
    return response.json({ group: await setGroupContribution(request.user, request.params.groupId,
      request.params.dishId, request.body.quantity, request.body.version) });
  } catch (error) { return next(error); }
});

router.delete('/:groupId/contributions/:dishId', async (request, response, next) => {
  try {
    if (Object.keys(request.query).length !== 1 || request.query.version === undefined) invalid('Only a version query is accepted.');
    return response.json({ group: await removeGroupContribution(request.user, request.params.groupId,
      request.params.dishId, Number(request.query.version)) });
  } catch (error) { return next(error); }
});

router.post('/:groupId/preview', async (request, response, next) => {
  try {
    if (!exactKeys(request.body, ['version'])) invalid('Only version is accepted.');
    return response.json(await previewGroupOrder(request.user, request.params.groupId, request.body.version));
  } catch (error) { return next(error); }
});

router.post('/:groupId/approval', async (request, response, next) => {
  try {
    if (!exactKeys(request.body, ['confirmation_id', 'stage', 'decision'])) invalid('Only confirmation_id, stage, and decision are accepted.');
    return response.json(await approveGroupOrder(request.user, request.params.groupId,
      request.body.confirmation_id, request.body.stage, request.body.decision));
  } catch (error) { return next(error); }
});

router.post('/:groupId/place', async (request, response, next) => {
  try {
    if (!exactKeys(request.body, ['confirmation_id'])) invalid('Only confirmation_id is accepted.');
    return response.status(201).json(await placeGroupOrder(request.user, request.params.groupId, request.body.confirmation_id));
  } catch (error) { return next(error); }
});

export default router;
