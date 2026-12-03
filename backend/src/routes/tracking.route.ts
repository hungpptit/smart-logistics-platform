import { Router } from 'express';
import { TrackingController } from '../controllers/tracking.controller';
import { rateLimiter } from '../middlewares/rateLimiter.middleware';

const router = Router();
const trackingController = new TrackingController();

// Public order tracking lookup. Rate-limited to slow down order-code enumeration.
router.get('/public/:code', rateLimiter(60, 60 * 1000), trackingController.trackOrder);

export default router;
