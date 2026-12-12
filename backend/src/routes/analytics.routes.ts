import { Router } from 'express';
import { analyticsController } from '../controllers/analytics.controller';
import { authMiddleware, requireRoles } from '../middlewares/auth.middleware';

const router = Router();

// Protect analytics routes with authentication + ADMIN/STAFF RBAC
router.use(authMiddleware);
router.use(requireRoles(['ADMIN', 'STAFF']));

/**
 * @route GET /api/v1/analytics/overview
 * @desc Get overview analytics metrics
 */
router.get('/overview', analyticsController.getOverview);

/**
 * @route GET /api/v1/analytics/dashboard
 * @desc Logistics control-tower dashboard payload
 */
router.get('/dashboard', analyticsController.getDashboard);

export default router;
