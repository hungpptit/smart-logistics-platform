import { Router, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma';
import { getTrackingGateway } from '../gateways/tracking.gateway';
import { RequestWithUser, requireRoles } from '../middlewares/auth.middleware';
import { BadRequestException, NotFoundException } from '../middlewares/error.middleware';
import {
  searchIntersectionPlacesViaGoong,
  snapCoordinateToRoadViaGoong,
} from '../utils/goong-road-snap.util';

/**
 * [TEMPORARY_ADMIN_CAMERA_SEED_TOOL]
 * Cụm endpoint TẠM THỜI chỉ dành riêng cho ADMIN dùng trong giai đoạn gom & chuẩn hóa
 * dữ liệu Camera phạt nguội trên Map Web bằng Goong API (`GOONG_API_KEY`).
 *
 * Sau khi đã nạp đủ dữ liệu vào `prisma/seed_cameras.ts`:
 * Xóa file này + bỏ dòng `router.use(cameraAdminSeedRouter)` trong `camera.routes.ts`
 * để đóng hoàn toàn mọi proxy gọi Goong và ghi/sửa camera từ bên ngoài.
 */

const ALLOWED_CAMERA_TYPES = new Set(['SPEED', 'RED_LIGHT', 'LANE', 'COMBINED']);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Rate limit trong bộ nhớ: tối đa 20 requests/phút cho mỗi userId trên nhóm API Admin Goong
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 20;
const adminToolRequestBuckets = new Map<string, number[]>();

function adminCameraToolRateLimit(req: RequestWithUser, res: Response, next: NextFunction): void {
  const key = req.user?.id || req.ip || 'anon';
  const now = Date.now();
  const recent = (adminToolRequestBuckets.get(key) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);

  if (recent.length >= RATE_LIMIT_MAX) {
    res.status(429).json({
      success: false,
      message: 'Vượt quá giới hạn gọi Goong Camera Seed Tool (tối đa 20 lượt/phút). Vui lòng thử lại sau.',
    });
    return;
  }

  recent.push(now);
  adminToolRequestBuckets.set(key, recent);
  next();
}

function normalizeCameraType(raw?: unknown): string {
  const upper = String(raw || 'COMBINED').trim().toUpperCase();
  return ALLOWED_CAMERA_TYPES.has(upper) ? upper : 'COMBINED';
}

function validateCoordinates(rawLat: unknown, rawLng: unknown): { lat: number; lng: number } {
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new BadRequestException('Tọa độ latitude/longitude không hợp lệ.');
  }
  return { lat, lng };
}

const router = Router();
router.use(requireRoles(['ADMIN']));
router.use(adminCameraToolRateLimit);

// GET /api/v1/cameras/snap-road?lat=...&lng=...
router.get('/snap-road', async (req: RequestWithUser, res: Response, next: NextFunction) => {
  try {
    const { lat, lng } = validateCoordinates(req.query.lat, req.query.lng);
    const snapResult = await snapCoordinateToRoadViaGoong(lat, lng);
    res.status(200).json({
      success: true,
      data: snapResult,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/cameras/search-places?input=...
router.get('/search-places', async (req: RequestWithUser, res: Response, next: NextFunction) => {
  try {
    const input = String(req.query.input || '').trim();
    if (!input) {
      throw new BadRequestException('Vui lòng nhập tên ngã tư hoặc tuyến đường cần tìm.');
    }
    const items = await searchIntersectionPlacesViaGoong(input);
    res.status(200).json({
      success: true,
      data: items,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/cameras
router.post('/', async (req: RequestWithUser, res: Response, next: NextFunction) => {
  try {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) {
      throw new BadRequestException('Vui lòng nhập tên camera phạt nguội.');
    }

    const { lat, lng } = validateCoordinates(body.latitude, body.longitude);
    const shouldSnapToRoad = body.snapToRoad !== false;
    const snapMeta = shouldSnapToRoad ? await snapCoordinateToRoadViaGoong(lat, lng) : null;

    const finalLat = snapMeta ? snapMeta.snappedLat : lat;
    const finalLng = snapMeta ? snapMeta.snappedLng : lng;
    const finalBearing =
      body.bearing != null && Number.isFinite(Number(body.bearing))
        ? Number(body.bearing)
        : snapMeta?.roadBearing ?? null;

    const warningDistanceRaw = Number(body.warningDistance ?? 350);
    const warningDistance = Number.isFinite(warningDistanceRaw)
      ? Math.min(2000, Math.max(50, Math.round(warningDistanceRaw)))
      : 350;

    const speedLimitRaw = Number(body.speedLimitKmh ?? 50);
    const speedLimitKmh = Number.isFinite(speedLimitRaw)
      ? Math.min(120, Math.max(20, Math.round(speedLimitRaw)))
      : 50;

    const code =
      typeof body.code === 'string' && body.code.trim()
        ? body.code.trim().toUpperCase().slice(0, 50)
        : `CAM_CUSTOM_${Date.now().toString().slice(-8)}`;

    const created = await prisma.trafficCamera.create({
      data: {
        code,
        name,
        address: String(body.address || '').trim() || snapMeta?.formattedAddress || null,
        latitude: finalLat,
        longitude: finalLng,
        warningDistance,
        bearing: finalBearing,
        district: String(body.district || '').trim() || snapMeta?.district || null,
        city: String(body.city || '').trim() || snapMeta?.city || 'Hồ Chí Minh',
        cameraType: normalizeCameraType(body.cameraType),
        speedLimitKmh,
        description: String(body.description || '').trim() || null,
        isActive: body.isActive !== false,
      },
    });

    getTrackingGateway()?.emitCamerasUpdated({ action: 'CREATED', cameraCode: created.code });

    res.status(201).json({
      success: true,
      message: 'Đã thêm camera phạt nguội mới và đồng bộ lên bản đồ.',
      data: created,
      roadSnapMeta: snapMeta,
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/cameras/:id
router.patch('/:id', async (req: RequestWithUser, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const existing = await prisma.trafficCamera.findFirst({
      where: UUID_REGEX.test(id) ? { id } : { code: id },
    });
    if (!existing) {
      throw new NotFoundException('Không tìm thấy camera để cập nhật.');
    }

    const body = req.body || {};
    const updateData: Record<string, any> = {};
    if (body.name !== undefined) updateData.name = String(body.name).trim() || existing.name;
    if (body.isActive !== undefined) updateData.isActive = Boolean(body.isActive);
    if (body.cameraType !== undefined) updateData.cameraType = normalizeCameraType(body.cameraType);
    if (body.speedLimitKmh !== undefined && Number.isFinite(Number(body.speedLimitKmh))) {
      updateData.speedLimitKmh = Math.min(120, Math.max(20, Math.round(Number(body.speedLimitKmh))));
    }
    if (body.warningDistance !== undefined && Number.isFinite(Number(body.warningDistance))) {
      updateData.warningDistance = Math.min(2000, Math.max(50, Math.round(Number(body.warningDistance))));
    }
    if (body.bearing !== undefined) {
      updateData.bearing =
        body.bearing === null || !Number.isFinite(Number(body.bearing))
          ? null
          : Number(body.bearing);
    }

    const updated = await prisma.trafficCamera.update({
      where: { id: existing.id },
      data: updateData,
    });

    getTrackingGateway()?.emitCamerasUpdated({ action: 'UPDATED', cameraCode: updated.code });

    res.status(200).json({
      success: true,
      data: updated,
    });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/cameras/:id
router.delete('/:id', async (req: RequestWithUser, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const existing = await prisma.trafficCamera.findFirst({
      where: UUID_REGEX.test(id) ? { id } : { code: id },
    });
    if (!existing) {
      throw new NotFoundException('Không tìm thấy camera để xóa.');
    }

    await prisma.trafficCamera.delete({ where: { id: existing.id } });
    getTrackingGateway()?.emitCamerasUpdated({ action: 'DELETED', cameraCode: existing.code });

    res.status(200).json({
      success: true,
      message: 'Đã xóa camera phạt nguội.',
    });
  } catch (error) {
    next(error);
  }
});

export default router;
