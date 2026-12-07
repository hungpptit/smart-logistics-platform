import { Router } from 'express';
import { cameraController } from '../controllers/camera.controller';
import cameraAdminSeedRouter from './camera-admin-seed.routes';
import { authMiddleware, requireRoles } from '../middlewares/auth.middleware';

const router = Router();

// Bắt buộc đăng nhập JWT cho toàn bộ module camera & vi phạm
router.use(authMiddleware);

// Đường dẫn /violations đặt trước /:idOrCode để Express không bắt nhầm
router.get(
  '/violations',
  requireRoles(['ADMIN', 'STAFF', 'SHIPPER', 'DRIVER']),
  cameraController.getViolations
);
router.post(
  '/violations',
  requireRoles(['SHIPPER', 'DRIVER', 'ADMIN']),
  cameraController.recordViolation
);

// [TEMPORARY_ADMIN_CAMERA_SEED_TOOL] Gỡ dòng này khi đã nạp xong seed_cameras.ts
router.use(cameraAdminSeedRouter);

// GET /api/v1/cameras - Lấy danh sách camera (cho phép cả STAFF điều phối xem trên Map)
router.get(
  '/',
  requireRoles(['ADMIN', 'STAFF', 'SHIPPER', 'DRIVER']),
  cameraController.getCameras
);

// GET /api/v1/cameras/:idOrCode - Lấy chi tiết camera
router.get(
  '/:idOrCode',
  requireRoles(['ADMIN', 'STAFF', 'SHIPPER', 'DRIVER']),
  cameraController.getCameraDetail
);

export default router;
