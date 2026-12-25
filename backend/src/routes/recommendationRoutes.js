import { Router } from 'express';
import { authenticate } from '../middleware/authenticate.js';
import { getTimeAwareRecommendations } from '../services/timeAwareRecommendationService.js';

const router = Router();
router.use(authenticate);
router.get('/time-aware', async (request, response, next) => {
  try {
    const value = request.query.personalization_enabled;
    if (value !== undefined && value !== 'true' && value !== 'false') {
      const error = new Error('personalization_enabled must be true or false.'); error.status = 400; error.code = 'INVALID_INPUT'; throw error;
    }
    return response.json(await getTimeAwareRecommendations(request.user, { personalizationEnabled: value !== 'false' }));
  } catch (error) { return next(error); }
});
export default router;
