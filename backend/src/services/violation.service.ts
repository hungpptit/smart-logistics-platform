import { prisma } from '../config/prisma';
import { getTrackingGateway } from '../gateways/tracking.gateway';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '../middlewares/error.middleware';

export const ALLOWED_VIOLATION_TYPES = [
  'OVERSPEED',
  'SPEED_CAMERA',
  'RED_LIGHT',
  'FORBIDDEN_ROAD',
  'OFF_ROUTE',
] as const;

export type AllowedViolationType = (typeof ALLOWED_VIOLATION_TYPES)[number];

export interface RecordViolationInput {
  routeId: string;
  cameraCode?: string | null;
  cameraId?: string | null;
  violationType: string;
  severity?: string;
  recordedSpeedKmh?: number | null;
  speedLimitKmh?: number | null;
  latitude: number;
  longitude: number;
  addressText?: string | null;
  description?: string | null;
  isSimulated?: boolean;
  occurredAt?: string | Date;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEDUP_WINDOW_MS = 15_000;

export class ViolationService {
  /**
   * Ghi nhận sự kiện vi phạm giao thông (thật hoặc mô phỏng) trên một lộ trình
   * và broadcast real-time lên màn hình giám sát Admin/Staff.
   */
  public async recordViolation(
    input: RecordViolationInput,
    callerUserId: string,
    callerRoles: string[]
  ) {
    const routeId = String(input.routeId || '').trim();
    if (!UUID_REGEX.test(routeId)) {
      throw new BadRequestException('routeId không hợp lệ.');
    }

    const violationType = String(input.violationType || '')
      .trim()
      .toUpperCase();
    if (!(ALLOWED_VIOLATION_TYPES as readonly string[]).includes(violationType)) {
      throw new BadRequestException(
        `Loại vi phạm không hợp lệ (${violationType}). Chấp nhận: ${ALLOWED_VIOLATION_TYPES.join(', ')}`
      );
    }

    const lat = Number(input.latitude);
    const lng = Number(input.longitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      throw new BadRequestException('Tọa độ vi phạm không hợp lệ.');
    }

    const severityRaw = String(input.severity || 'WARNING').trim().toUpperCase();
    const severity = severityRaw === 'CRITICAL' ? 'CRITICAL' : 'WARNING';

    const route = await prisma.route.findUnique({
      where: { id: routeId },
      include: {
        driverVehicleAssignment: {
          include: {
            driver: {
              select: { id: true, userId: true, fullName: true, employeeCode: true },
            },
          },
        },
      },
    });

    if (!route) {
      throw new NotFoundException('Không tìm thấy lộ trình để ghi nhận vi phạm.');
    }

    const assignedDriver = route.driverVehicleAssignment?.driver ?? null;
    const isPrivileged = callerRoles.some((r) => r === 'ADMIN' || r === 'STAFF');
    if (!isPrivileged && assignedDriver?.userId !== callerUserId) {
      throw new ForbiddenException('Bạn không phải tài xế phụ trách lộ trình này.');
    }

    let resolvedCamera: {
      id: string;
      code: string;
      name: string;
      cameraType: string;
      speedLimitKmh: number;
    } | null = null;

    if (input.cameraId && UUID_REGEX.test(input.cameraId.trim())) {
      resolvedCamera = await prisma.trafficCamera.findUnique({
        where: { id: input.cameraId.trim() },
        select: { id: true, code: true, name: true, cameraType: true, speedLimitKmh: true },
      });
    } else if (input.cameraCode && input.cameraCode.trim()) {
      resolvedCamera = await prisma.trafficCamera.findUnique({
        where: { code: input.cameraCode.trim() },
        select: { id: true, code: true, name: true, cameraType: true, speedLimitKmh: true },
      });
    }

    // Chống spam / double-submit cùng 1 loại vi phạm tại 1 chốt camera trong cửa sổ 15 giây
    const recentCutoff = new Date(Date.now() - DEDUP_WINDOW_MS);
    const duplicate = await prisma.driverViolation.findFirst({
      where: {
        routeId: route.id,
        violationType,
        ...(resolvedCamera ? { cameraId: resolvedCamera.id } : {}),
        occurredAt: { gte: recentCutoff },
      },
      orderBy: { occurredAt: 'desc' },
      include: {
        camera: {
          select: { id: true, code: true, name: true, cameraType: true, speedLimitKmh: true },
        },
        driver: {
          select: { id: true, employeeCode: true, fullName: true },
        },
      },
    });

    if (duplicate) {
      return { violation: duplicate, deduplicated: true };
    }

    const parsedOccurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
    const safeOccurredAt = Number.isNaN(parsedOccurredAt.getTime()) ? new Date() : parsedOccurredAt;

    const violation = await prisma.driverViolation.create({
      data: {
        routeId: route.id,
        driverId: assignedDriver?.id ?? null,
        cameraId: resolvedCamera?.id ?? null,
        violationType,
        severity,
        recordedSpeedKmh:
          input.recordedSpeedKmh != null && Number.isFinite(Number(input.recordedSpeedKmh))
            ? Number(Number(input.recordedSpeedKmh).toFixed(1))
            : null,
        speedLimitKmh:
          input.speedLimitKmh != null && Number.isFinite(Number(input.speedLimitKmh))
            ? Math.round(Number(input.speedLimitKmh))
            : resolvedCamera?.speedLimitKmh ?? null,
        latitude: lat,
        longitude: lng,
        addressText: input.addressText?.trim() || resolvedCamera?.name || null,
        description: input.description?.trim() || null,
        isSimulated: Boolean(input.isSimulated),
        occurredAt: safeOccurredAt,
      },
      include: {
        camera: {
          select: { id: true, code: true, name: true, cameraType: true, speedLimitKmh: true },
        },
        driver: {
          select: { id: true, employeeCode: true, fullName: true },
        },
      },
    });

    getTrackingGateway()?.emitDriverViolation(route.id, {
      id: violation.id,
      routeId: route.id,
      routeCode: route.routeCode,
      driverId: violation.driverId,
      driverName: violation.driver?.fullName || null,
      cameraId: violation.cameraId,
      cameraCode: violation.camera?.code || null,
      cameraName: violation.camera?.name || null,
      violationType: violation.violationType,
      severity: violation.severity,
      recordedSpeedKmh: violation.recordedSpeedKmh,
      speedLimitKmh: violation.speedLimitKmh,
      latitude: violation.latitude,
      longitude: violation.longitude,
      addressText: violation.addressText,
      description: violation.description,
      isSimulated: violation.isSimulated,
      occurredAt: violation.occurredAt.toISOString(),
    });

    return { violation, deduplicated: false };
  }

  public async getViolations(filters?: { routeId?: string; driverId?: string; limit?: number }) {
    const where: Record<string, any> = {};
    if (filters?.routeId && UUID_REGEX.test(filters.routeId.trim())) {
      where.routeId = filters.routeId.trim();
    }
    if (filters?.driverId && UUID_REGEX.test(filters.driverId.trim())) {
      where.driverId = filters.driverId.trim();
    }

    const take = Math.min(100, Math.max(1, Number(filters?.limit) || 50));

    return prisma.driverViolation.findMany({
      where,
      take,
      orderBy: { occurredAt: 'desc' },
      include: {
        camera: {
          select: { id: true, code: true, name: true, cameraType: true, speedLimitKmh: true },
        },
        driver: {
          select: { id: true, employeeCode: true, fullName: true },
        },
      },
    });
  }
}

export const violationService = new ViolationService();
