import { Router } from 'express';
import { SettingController } from '../controllers/setting.controller';
import { authMiddleware, requireRoles } from '../middlewares/auth.middleware';
import { validationMiddleware } from '../middlewares/validation.middleware';
import { UpdateSettingsDto } from '../dtos/setting.dto';

const router = Router();
const controller = new SettingController();

/**
 * @openapi
 * /settings/gps-interval:
 *   get:
 *     tags:
 *       - Settings
 *     summary: Lấy chu kỳ đồng bộ GPS của shipper
 *     description: "Trả về thời gian chu kỳ gửi tọa độ GPS từ mobile app lên server (đơn vị: giây)."
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Trả về chu kỳ giây thành công
 */
router.get('/gps-interval', authMiddleware, controller.getGPSInterval);

/**
 * @openapi
 * /settings:
 *   get:
 *     tags:
 *       - Settings
 *     summary: Lấy toàn bộ tham số cấu hình hệ thống đang kích hoạt (Chỉ ADMIN)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Trả về danh sách tham số cấu hình
 */
router.get('/', authMiddleware, requireRoles(['ADMIN']), controller.getAllSettings);

/**
 * @openapi
 * /settings:
 *   put:
 *     tags:
 *       - Settings
 *     summary: Cập nhật hàng loạt tham số cấu hình hệ thống (Chỉ ADMIN)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Cập nhật thành công
 */
router.put(
  '/',
  authMiddleware,
  requireRoles(['ADMIN']),
  validationMiddleware(UpdateSettingsDto),
  controller.updateSettings
);

router.patch(
  '/',
  authMiddleware,
  requireRoles(['ADMIN']),
  validationMiddleware(UpdateSettingsDto),
  controller.updateSettings
);

export default router;
