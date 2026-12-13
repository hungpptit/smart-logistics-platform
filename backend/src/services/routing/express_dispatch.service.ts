import axios from 'axios';
import { fetchGoongJson, getGoongApiKeys } from '../../utils/goong-key-pool.util';
import {
  DispatchTaskStatus,
  DriverEmploymentStatus,
  OrderStatus,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShipmentStatus,
  TrackingEventType,
} from '@prisma/client';
import { prisma } from '../../config/prisma';
import { getTrackingGateway } from '../../gateways/tracking.gateway';
import {
  DEFAULT_INSERTION_CONFIG,
  DriverCandidate,
  DriverRole,
  expressDeadlineSec,
  InsertionConfig,
  InsertionResult,
  prescreenByPickup,
  rankDriversForExpress,
  RejectReason,
} from './express_insertion';
import { isDirectExpressRoute, isExpressReturnToSenderStop } from '../../utils/pickup-handover.util';
import {
  EXPRESS_HANDOFF_STOP_PREFIX,
  EXPRESS_RETURN_STOP_PREFIX,
  isExpressServiceCode,
} from '../../utils/delivery-recovery.util';

const URBAN_BIKE_ROAD_FACTOR = 1.32;
const URBAN_BIKE_SPEED_MPS = (28 * 1000) / 3600; // ~28 km/h trong đô thị

export interface Coords {
  lat: number;
  lng: number;
}

export interface ExpressDispatchOptions {
  actorUserId?: string | null;
  excludeDriverIds?: string[];
  /** Cho phép tự động nới bán kính lên 8km/22p (vẫn giữ trần SLA 2h) nếu bán kính 3km/15p chưa có xe */
  allowUrbanFallbackPass?: boolean;
  /** Chế độ Nhân viên Điều phối bấm gán cưỡng bức trên Web (tối đa 20km / 45p tiếp cận) */
  forceExtendRadius?: boolean;
  /** Bỏ qua lịch sử các tài xế đã từ chối trước đó khi Admin/Staff chủ động ép điều phối lại */
  ignorePreviousRejections?: boolean;
  /** Ghi đè cấu hình phục vụ test định lượng */
  configOverrides?: Partial<InsertionConfig>;
}

export interface ExpressDispatchOutcome {
  dispatched: boolean;
  alreadyAssigned?: boolean;
  allDriversRejected?: boolean;
  rejectedOnlineCount?: number;
  orderId: string;
  orderCode: string;
  routeId?: string;
  routeCode?: string;
  chainedIntoExistingExpressRoute?: boolean;
  driverId?: string;
  driverName?: string;
  pickupEtaSec?: number;
  dropoffEtaSec?: number;
  rejectedDrivers?: Array<{ driverId: string; reason: RejectReason | string }>;
  message: string;
}

function haversineMeters(a: Coords, b: Coords): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function estimateUrbanBikeLeg(from: Coords, to: Coords): {
  distanceM: number;
  durationSec: number;
} {
  const straightM = haversineMeters(from, to);
  if (straightM < 5) {
    return { distanceM: 0, durationSec: 0 };
  }
  const distanceM = Math.round(straightM * URBAN_BIKE_ROAD_FACTOR);
  const durationSec = Math.max(30, Math.round(distanceM / URBAN_BIKE_SPEED_MPS));
  return { distanceM, durationSec };
}

export class ExpressDispatchService {
  /**
   * Lưu tọa độ GPS trực tuyến của tài xế (kể cả khi đang rảnh chưa có routeId) vào Redis với TTL 30 phút.
   */
  public async recordDriverLiveLocation(params: {
    userId?: string | null;
    staffId?: string | null;
    latitude: number;
    longitude: number;
  }): Promise<void> {
    const { userId, staffId, latitude, longitude } = params;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    if (latitude === 0 && longitude === 0) return;

    try {
      const { redis } = await import('../../config/redis.js');
      if (!redis.isOpen) return;
      const payload = JSON.stringify({
        latitude,
        longitude,
        recordedAt: new Date().toISOString(),
      });
      const ttlSec = 30 * 60;
      const tasks: Promise<unknown>[] = [];
      if (userId) {
        tasks.push(redis.set(`driver:user_location:${userId}`, payload, { EX: ttlSec }));
      }
      if (staffId) {
        tasks.push(redis.set(`driver:staff_location:${staffId}`, payload, { EX: ttlSec }));
      }
      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
    } catch (err) {
      console.warn('[ExpressDispatchService] Không thể lưu GPS tài xế rảnh vào Redis:', err);
    }
  }

  private async resolveDriverGps(driver: {
    id: string;
    userId: string;
    activeRouteId: string | null;
    dbLocation: { latitude: number; longitude: number; recordedAt: Date } | null;
    facilityCoords: Coords | null;
  }): Promise<{ coords: Coords; gpsAgeSec: number } | null> {
    try {
      const { redis } = await import('../../config/redis.js');
      if (redis.isOpen) {
        const keysToTry = [
          ...(driver.activeRouteId ? [`driver:location:${driver.activeRouteId}`] : []),
          `driver:staff_location:${driver.id}`,
          `driver:user_location:${driver.userId}`,
        ];
        for (const key of keysToTry) {
          const raw = await redis.get(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          const lat = Number(parsed?.latitude);
          const lng = Number(parsed?.longitude);
          if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0) {
            const recordedMs = parsed?.recordedAt ? new Date(parsed.recordedAt).getTime() : Date.now();
            const ageSec = Number.isFinite(recordedMs)
              ? Math.max(0, Math.round((Date.now() - recordedMs) / 1000))
              : 0;
            if (ageSec <= DEFAULT_INSERTION_CONFIG.maxGpsAgeSec) {
              return { coords: { lat, lng }, gpsAgeSec: ageSec };
            }
          }
        }
      }
    } catch {
      // Bỏ qua lỗi Redis và dùng tọa độ DB / bưu cục quản lý của tài xế làm fallback an toàn
    }

    if (
      driver.dbLocation &&
      Number.isFinite(driver.dbLocation.latitude) &&
      Number.isFinite(driver.dbLocation.longitude) &&
      driver.dbLocation.latitude !== 0 &&
      driver.dbLocation.longitude !== 0
    ) {
      const ageSec = Math.max(
        0,
        Math.round((Date.now() - new Date(driver.dbLocation.recordedAt).getTime()) / 1000)
      );
      if (ageSec <= DEFAULT_INSERTION_CONFIG.maxGpsAgeSec) {
        return {
          coords: { lat: driver.dbLocation.latitude, lng: driver.dbLocation.longitude },
          gpsAgeSec: ageSec,
        };
      }
    }

    if (driver.facilityCoords) {
      return { coords: driver.facilityCoords, gpsAgeSec: 0 };
    }
    return null;
  }

  /**
   * Dựng ma trận khoảng cách (m) & thời gian (s) xe máy qua Goong Matrix API; tự động fallback sang Haversine đô thị
   * nếu không có API key hoặc mạng/quota Goong gián đoạn (đảm bảo điều phối Hỏa tốc không bao giờ treo/crash).
   */
  private async buildBikeMatrix(nodes: Coords[]): Promise<{
    distanceMatrix: number[][];
    durationMatrix: number[][];
  }> {
    const n = nodes.length;
    const distanceMatrix: number[][] = Array.from({ length: n }, () => Array(n).fill(0));
    const durationMatrix: number[][] = Array.from({ length: n }, () => Array(n).fill(0));

    // Khởi tạo trước bằng ước lượng đường bộ đô thị để mọi ô đều hợp lệ 100%
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const est = estimateUrbanBikeLeg(nodes[i], nodes[j]);
        distanceMatrix[i][j] = est.distanceM;
        durationMatrix[i][j] = est.durationSec;
      }
    }

    if (getGoongApiKeys().length === 0 || n > 10) {
      return { distanceMatrix, durationMatrix };
    }

    try {
      const coordParam = nodes.map((c) => `${c.lat},${c.lng}`).join('|');
      const goongRes = await fetchGoongJson(
        (apiKey) =>
          `https://rsapi.goong.io/DistanceMatrix?origins=${encodeURIComponent(
            coordParam
          )}&destinations=${encodeURIComponent(coordParam)}&vehicle=bike&api_key=${apiKey}`,
        { timeoutMs: 3000 }
      );
      const rows = goongRes.data?.rows;
      if (Array.isArray(rows) && rows.length === n) {
        for (let i = 0; i < n; i++) {
          const elements = rows[i]?.elements;
          if (!Array.isArray(elements) || elements.length !== n) continue;
          for (let j = 0; j < n; j++) {
            if (i === j) continue;
            const el = elements[j];
            if (
              el?.status === 'OK' &&
              typeof el.distance?.value === 'number' &&
              typeof el.duration?.value === 'number' &&
              Number.isFinite(el.distance.value) &&
              Number.isFinite(el.duration.value)
            ) {
              distanceMatrix[i][j] = Math.max(0, Math.round(el.distance.value));
              durationMatrix[i][j] = Math.max(0, Math.round(el.duration.value));
            }
          }
        }
      }
    } catch {
      // Fallback sang ma trận ước lượng đô thị đã tính sẵn
    }

    return { distanceMatrix, durationMatrix };
  }

  /**
   * Thu thập danh sách driverId (Staff.id) đã từng từ chối hoặc dừng sự cố đơn hàng này
   * dựa trên OrderStatusHistory.changedBy.staff.id (bền vững kể cả sau khi rejectRoute xóa Route cũ).
   */
  public async getPreviouslyRejectedDriverIdsForOrder(orderId: string): Promise<string[]> {
    const histories = await prisma.orderStatusHistory.findMany({
      where: {
        orderId,
        status: OrderStatus.READY_FOR_PICKUP,
        OR: [
          { reason: { contains: 'từ chối nhận lộ trình' } },
          { reason: { contains: 'dừng tuyến giữa đường' } },
        ],
      },
      select: {
        changedBy: {
          select: {
            staff: { select: { id: true } },
          },
        },
      },
    });
    const ids = histories
      .map((h) => h.changedBy?.staff?.id)
      .filter((id): id is string => Boolean(id));
    return Array.from(new Set(ids));
  }

  /**
   * Điều phối tức thời một đơn hàng HỎA TỐC (EXPRESS) ở trạng thái READY_FOR_PICKUP cho tài xế ON_DEMAND tối ưu nhất.
   * Cô lập hoàn toàn:
   * - Chỉ chạy với đơn có serviceCode === 'EXPRESS' và status === 'READY_FOR_PICKUP'.
   * - Tuyệt đối không động vào các chuyến gom/giao hàng theo ca của tài xế HUB_DELIVERY hay chuyến Linehaul.
   * - Tạo duy nhất 1 Shipment + 1 ShipmentPackage dùng chung cho 2 điểm dừng (PICKUP & DELIVERY) để bảo toàn @unique(package_id).
   */
  public async dispatchExpressOrder(
    orderIdOrCode: string,
    options: ExpressDispatchOptions = {}
  ): Promise<ExpressDispatchOutcome> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      orderIdOrCode
    );

    const order = await prisma.order.findFirst({
      where: isUuid ? { id: orderIdOrCode } : { orderCode: orderIdOrCode },
      include: {
        service: true,
        package: true,
        originFacility: {
          include: { address: true },
        },
        destinationFacility: {
          include: { address: true },
        },
        routeStops: {
          where: {
            status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
            route: {
              status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] },
            },
          },
          include: {
            route: {
              include: {
                driverVehicleAssignment: {
                  include: { driver: true },
                },
              },
            },
          },
        },
      },
    });

    if (!order) {
      return {
        dispatched: false,
        orderId: orderIdOrCode,
        orderCode: orderIdOrCode,
        message: 'Không tìm thấy đơn hàng Hỏa tốc cần điều phối.',
      };
    }

    if (order.service?.serviceCode?.toUpperCase() !== 'EXPRESS') {
      return {
        dispatched: false,
        orderId: order.id,
        orderCode: order.orderCode,
        message: `Đơn [${order.orderCode}] thuộc gói ${order.service?.serviceCode || 'thường'}, không phải gói Hỏa tốc (EXPRESS).`,
      };
    }

    if (order.routeStops.length > 0) {
      const activeRoute = order.routeStops[0].route;
      return {
        dispatched: true,
        alreadyAssigned: true,
        orderId: order.id,
        orderCode: order.orderCode,
        routeId: activeRoute.id,
        routeCode: activeRoute.routeCode,
        driverId: activeRoute.driverVehicleAssignment?.driverId,
        driverName: activeRoute.driverVehicleAssignment?.driver?.fullName,
        message: `Đơn Hỏa tốc [${order.orderCode}] đã được gán trên chuyến [${activeRoute.routeCode}].`,
      };
    }

    if (order.status !== OrderStatus.READY_FOR_PICKUP) {
      return {
        dispatched: false,
        orderId: order.id,
        orderCode: order.orderCode,
        message: `Đơn Hỏa tốc [${order.orderCode}] đang ở trạng thái [${order.status}], chỉ điều phối khi ở READY_FOR_PICKUP.`,
      };
    }

    const pickupCoords: Coords | null =
      order.pickupLatitude != null &&
      order.pickupLongitude != null &&
      Number.isFinite(Number(order.pickupLatitude)) &&
      Number.isFinite(Number(order.pickupLongitude))
        ? { lat: Number(order.pickupLatitude), lng: Number(order.pickupLongitude) }
        : order.originFacility?.address?.latitude != null &&
            order.originFacility?.address?.longitude != null
          ? {
              lat: Number(order.originFacility.address.latitude),
              lng: Number(order.originFacility.address.longitude),
            }
          : null;

    const deliveryCoords: Coords | null =
      order.deliveryLatitude != null &&
      order.deliveryLongitude != null &&
      Number.isFinite(Number(order.deliveryLatitude)) &&
      Number.isFinite(Number(order.deliveryLongitude))
        ? { lat: Number(order.deliveryLatitude), lng: Number(order.deliveryLongitude) }
        : order.destinationFacility?.address?.latitude != null &&
            order.destinationFacility?.address?.longitude != null
          ? {
              lat: Number(order.destinationFacility.address.latitude),
              lng: Number(order.destinationFacility.address.longitude),
            }
          : null;

    if (!pickupCoords || !deliveryCoords) {
      return {
        dispatched: false,
        orderId: order.id,
        orderCode: order.orderCode,
        message: `Đơn Hỏa tốc [${order.orderCode}] thiếu tọa độ lấy/giao để tính lộ trình trực tiếp.`,
      };
    }

    const autoExcluded = options.ignorePreviousRejections
      ? []
      : await this.getPreviouslyRejectedDriverIdsForOrder(order.id);
    const excludedSet = new Set<string>(
      options.ignorePreviousRejections
        ? []
        : [...(options.excludeDriverIds || []), ...autoExcluded]
    );

    // Truy vấn tất cả tài xế ON_DEMAND đang trực tuyến (ACTIVE) trên hệ thống
    const onDemandDrivers = await prisma.staff.findMany({
      where: {
        position: 'DRIVER',
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        driverTypes: { some: { driverType: 'ON_DEMAND' } },
        user: { status: 'ACTIVE' },
        ...(excludedSet.size > 0 ? { id: { notIn: Array.from(excludedSet) } } : {}),
      },
      include: {
        user: { select: { id: true, username: true } },
        driverTypes: true,
        location: true,
        assignedFacility: { include: { address: true } },
        assignments: {
          orderBy: { assignedFrom: 'desc' },
          include: {
            vehicle: {
              include: { vehicleType: true },
            },
            routes: {
              where: {
                status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] },
              },
              include: {
                adjustmentLogs: {
                  where: { adjustmentType: 'INCIDENT_STOP' },
                  take: 1,
                },
                stops: {
                  orderBy: { sequence: 'asc' },
                  include: {
                    order: {
                      select: {
                        id: true,
                        orderCode: true,
                        status: true,
                        createdAt: true,
                        package: { select: { weight: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (onDemandDrivers.length === 0) {
      if (excludedSet.size > 0 && !options.ignorePreviousRejections) {
        const totalOnlineIgnoringRejections = await prisma.staff.count({
          where: {
            position: 'DRIVER',
            employmentStatus: DriverEmploymentStatus.ACTIVE,
            driverTypes: { some: { driverType: 'ON_DEMAND' } },
            user: { status: 'ACTIVE' },
          },
        });
        if (totalOnlineIgnoringRejections > 0) {
          return {
            dispatched: false,
            allDriversRejected: true,
            rejectedOnlineCount: totalOnlineIgnoringRejections,
            orderId: order.id,
            orderCode: order.orderCode,
            message: `Tất cả ${totalOnlineIgnoringRejections} tài xế Hỏa tốc đang trực tuyến đều đã từ chối nhận đơn [${order.orderCode}] trước đó.`,
          };
        }
      }
      return {
        dispatched: false,
        orderId: order.id,
        orderCode: order.orderCode,
        message: 'Hiện chưa có tài xế Hỏa tốc (ON_DEMAND) nào đang bật trực tuyến sẵn sàng nhận chuyến.',
      };
    }

    // Phân loại ứng viên an toàn:
    // - Tier 1: Tài xế ON_DEMAND đang RẢNH 100% (0 chuyến active)
    // - Tier 2: Tài xế THUẦN ON_DEMAND (không kiêm HUB_DELIVERY) đang có đúng 1 chuyến Hỏa tốc trực tiếp (không bị INCIDENT_STOP)
    // Tuyệt đối KHÔNG chèn đơn Hỏa tốc vào bất kỳ chuyến gom/giao hàng theo ca nào của kho!
    interface PreparedDriverInfo {
      staffId: string;
      userId: string;
      fullName: string;
      phone: string | null;
      roles: DriverRole[];
      assignmentId: string | null;
      vehicleId: string | null;
      vehiclePlate: string | null;
      capacityKg: number;
      assignedFacilityId: string | null;
      coords: Coords;
      gpsAgeSec: number;
      activeExpressRoute: {
        id: string;
        routeCode: string;
        status: RouteStatus;
        openStops: Array<{
          id: string;
          sequence: number;
          coords: Coords;
          deadlineSec: number | null;
        }>;
        currentLoadKg: number;
      } | null;
    }

    const idlePool: PreparedDriverInfo[] = [];
    const chainableExpressPool: PreparedDriverInfo[] = [];

    for (const drv of onDemandDrivers) {
      const allActiveRoutes = drv.assignments.flatMap((a) => a.routes);
      // Bỏ qua tài xế đang kẹt bàn giao sự cố
      if (allActiveRoutes.some((r) => r.adjustmentLogs.length > 0)) {
        continue;
      }

      const activeAssignment =
        drv.assignments.find((a) => a.isActive) || drv.assignments[0] || null;
      const vehicle = activeAssignment?.vehicle || null;
      // Chỉ dùng phương tiện không đông lạnh phù hợp Hỏa tốc (tránh gán nhầm xe tải đông lạnh)
      if (vehicle && (vehicle.isRefrigerated || vehicle.vehicleType?.typeCode === 'REFRIGERATED_TRUCK')) {
        continue;
      }

      const facAddr = drv.assignedFacility?.address;
      const facilityCoords: Coords | null =
        facAddr?.latitude != null && facAddr?.longitude != null
          ? { lat: Number(facAddr.latitude), lng: Number(facAddr.longitude) }
          : null;

      const primaryActiveRoute = allActiveRoutes[0] || null;
      const gps = await this.resolveDriverGps({
        id: drv.id,
        userId: drv.userId,
        activeRouteId: primaryActiveRoute?.id || null,
        dbLocation: drv.location,
        facilityCoords,
      });
      if (!gps) continue;

      const roles = (drv.driverTypes || []).map((dt) => dt.driverType as DriverRole);
      const capacityKg = vehicle?.maxWeight ? Math.min(Number(vehicle.maxWeight), 50) : 30;

      if (allActiveRoutes.length === 0) {
        idlePool.push({
          staffId: drv.id,
          userId: drv.userId,
          fullName: drv.fullName,
          phone: drv.phone,
          roles,
          assignmentId: activeAssignment?.id || null,
          vehicleId: vehicle?.id || null,
          vehiclePlate: vehicle?.plateNumber || null,
          capacityKg,
          assignedFacilityId: drv.assignedFacilityId,
          coords: gps.coords,
          gpsAgeSec: gps.gpsAgeSec,
          activeExpressRoute: null,
        });
      } else if (
        allActiveRoutes.length === 1 &&
        !roles.includes('HUB_DELIVERY') &&
        !roles.includes('LINEHAUL_TRANSFER') &&
        isDirectExpressRoute(primaryActiveRoute.stops as any)
      ) {
        const openStopsRaw = primaryActiveRoute.stops.filter(
          (s) =>
            s.status === RouteStopStatus.PENDING || s.status === RouteStopStatus.ARRIVED
        );
        if (
          openStopsRaw.length > 0 &&
          openStopsRaw.length <= 4 &&
          !openStopsRaw.some((s) => isExpressReturnToSenderStop(s as any))
        ) {
          const seenOrders = new Set<string>();
          let currentLoadKg = 0;
          for (const st of openStopsRaw) {
            if (st.order?.id && !seenOrders.has(st.order.id)) {
              seenOrders.add(st.order.id);
              currentLoadKg += Number(st.order.package?.weight || 1);
            }
          }
          const openStops = openStopsRaw.map((s) => ({
            id: s.id,
            sequence: s.sequence,
            coords: {
              lat: Number(s.latitude ?? gps.coords.lat),
              lng: Number(s.longitude ?? gps.coords.lng),
            },
            // Bảo vệ hạn 2h từ thời điểm tạo của đơn Hỏa tốc đang chạy
            deadlineSec:
              s.stopType === RouteStopType.DELIVERY && s.order?.createdAt
                ? Math.max(
                    300,
                    Math.round(2 * 3600 - (Date.now() - new Date(s.order.createdAt).getTime()) / 1000)
                  )
                : null,
          }));

          chainableExpressPool.push({
            staffId: drv.id,
            userId: drv.userId,
            fullName: drv.fullName,
            phone: drv.phone,
            roles,
            assignmentId: activeAssignment?.id || null,
            vehicleId: vehicle?.id || null,
            vehiclePlate: vehicle?.plateNumber || null,
            capacityKg,
            assignedFacilityId: drv.assignedFacilityId,
            coords: gps.coords,
            gpsAgeSec: gps.gpsAgeSec,
            activeExpressRoute: {
              id: primaryActiveRoute.id,
              routeCode: primaryActiveRoute.routeCode,
              status: primaryActiveRoute.status,
              openStops,
              currentLoadKg,
            },
          });
        }
      }
    }

    // Tính thời gian chặng Lấy -> Giao để xác định hạn SLA Hỏa tốc
    const directMatrix = await this.buildBikeMatrix([pickupCoords, deliveryCoords]);
    const pickupToDropSec = directMatrix.durationMatrix[0][1];
    // Hạn SLA tính từ lúc đơn sẵn sàng lấy (hoặc tối소 trần 2 giờ = 7200s)
    const rawDeadlineSec = expressDeadlineSec(pickupToDropSec, 0, { maxSec: 2 * 3600 });
    const deadlineSec = Math.max(rawDeadlineSec, pickupToDropSec + 20 * 60);
    const weightKg = Math.max(0.1, Number(order.package?.weight || 1));

    const evaluatePool = async (
      pool: PreparedDriverInfo[],
      cfg: Partial<InsertionConfig>
    ): Promise<{
      winner: { info: PreparedDriverInfo; insertion: InsertionResult } | null;
      rejected: Array<{ driverId: string; reason: RejectReason | string }>;
    }> => {
      if (pool.length === 0) return { winner: null, rejected: [] };

      const mergedCfg: InsertionConfig = {
        ...DEFAULT_INSERTION_CONFIG,
        ...cfg,
        ...(options.configOverrides || {}),
      };

      // Bước 1: Lọc sơ bộ prescreenByPickup để tiết kiệm gọi Goong Matrix
      const prescreenInputs = pool.map((d) => {
        const est = estimateUrbanBikeLeg(d.coords, pickupCoords);
        return {
          driverId: d.staffId,
          // Nới nhẹ 15% ở bước lọc sơ bộ Haversine để không bỏ sót trước khi đo Goong thực
          durationSec: Math.round(est.durationSec * 0.85),
          distanceM: Math.round(est.distanceM * 0.85),
        };
      });

      const prescreened = prescreenByPickup(prescreenInputs, {
        maxPickupEtaSec: mergedCfg.maxPickupEtaSec,
        maxPickupDistM: mergedCfg.maxPickupDistM,
      });

      const rejected: Array<{ driverId: string; reason: RejectReason | string }> =
        prescreened.rejected.map((id) => ({ driverId: id, reason: 'PICKUP_TOO_FAR' }));

      const passedSet = new Set(prescreened.passed);
      const survivors = pool.filter((d) => passedSet.has(d.staffId));
      if (survivors.length === 0) {
        return { winner: null, rejected };
      }

      const candidates: DriverCandidate[] = [];
      const infoById = new Map<string, PreparedDriverInfo>();

      for (const drv of survivors) {
        infoById.set(drv.staffId, drv);
        const committed = drv.activeExpressRoute?.openStops || [];
        const nodes: Coords[] = [
          drv.coords,
          ...committed.map((s) => s.coords),
          pickupCoords,
          deliveryCoords,
        ];
        const { distanceMatrix, durationMatrix } = await this.buildBikeMatrix(nodes);
        candidates.push({
          driverId: drv.staffId,
          roles: drv.roles,
          gpsAgeSec: drv.gpsAgeSec,
          committedDeadlinesSec: committed.map((s) => s.deadlineSec),
          distanceMatrix,
          durationMatrix,
          loadKg: drv.activeExpressRoute?.currentLoadKg ?? 0,
          capacityKg: drv.capacityKg,
          lockFirstCommittedStop: drv.activeExpressRoute?.status === RouteStatus.IN_PROGRESS,
        });
      }

      const rankedRes = rankDriversForExpress(
        candidates,
        { deadlineSec, weightKg },
        mergedCfg
      );
      rejected.push(...rankedRes.rejected);

      for (const ins of rankedRes.ranked) {
        const info = infoById.get(ins.driverId)!;
        // Bảo vệ an toàn dẫn đường: nếu ghép vào chuyến IN_PROGRESS, điểm số 1 hiện tại của tài xế KHÔNG được bị chen ngang
        if (
          info.activeExpressRoute &&
          info.activeExpressRoute.status === RouteStatus.IN_PROGRESS &&
          info.activeExpressRoute.openStops.length > 0 &&
          ins.sequence[0] !== 1
        ) {
          rejected.push({ driverId: ins.driverId, reason: 'ACTIVE_STOP_LOCKED' });
          continue;
        }
        return { winner: { info, insertion: ins }, rejected };
      }

      return { winner: null, rejected };
    };

    const strictConfig: Partial<InsertionConfig> = options.forceExtendRadius
      ? { maxPickupDistM: 20000, maxPickupEtaSec: 45 * 60 }
      : {};

    const allowFallback =
      options.allowUrbanFallbackPass !== false &&
      !options.forceExtendRadius &&
      !options.configOverrides?.maxPickupDistM &&
      !options.configOverrides?.maxPickupEtaSec;

    // Ưu tiên 1: Tài xế ON_DEMAND rảnh (bán kính chuẩn 3km / 15p)
    let evalResult = await evaluatePool(idlePool, strictConfig);

    // Ưu tiên 2: Nếu bán kính 3km chưa có tài xế rảnh, thử ghép vào tài xế thuần ON_DEMAND đang chạy gần đó trong 3km
    if (!evalResult.winner && chainableExpressPool.length > 0) {
      const chainStrict = await evaluatePool(chainableExpressPool, strictConfig);
      if (chainStrict.winner) {
        evalResult = chainStrict;
      } else {
        evalResult.rejected.push(...chainStrict.rejected);
      }
    }

    // Ưu tiên 3 (Urban Fallback <= 8km / 22p, vẫn đảm bảo kịp hạn SLA 2h): ưu tiên tài xế ON_DEMAND rảnh trong cùng khu vực quận/thành phố
    if (!evalResult.winner && allowFallback) {
      const urbanCfg: Partial<InsertionConfig> = {
        maxPickupDistM: 8000,
        maxPickupEtaSec: 22 * 60,
      };
      const urbanIdle = await evaluatePool(idlePool, urbanCfg);
      if (urbanIdle.winner) {
        evalResult = urbanIdle;
      } else if (chainableExpressPool.length > 0) {
        const urbanChain = await evaluatePool(chainableExpressPool, urbanCfg);
        if (urbanChain.winner) {
          evalResult = urbanChain;
        }
      }
    }

    if (!evalResult.winner) {
      return {
        dispatched: false,
        orderId: order.id,
        orderCode: order.orderCode,
        rejectedDrivers: evalResult.rejected,
        message:
          'Chưa tìm thấy tài xế Hỏa tốc (ON_DEMAND) trong phạm vi đáp ứng SLA. Đơn được giữ ở trạng thái Sẵn sàng lấy hàng để điều phối ngay khi có xe gần đó.',
      };
    }

    const { info: chosenDriver, insertion } = evalResult.winner;

    // Ghi DB an toàn tuyệt đối dưới pg_advisory_xact_lock
    const txOutcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'express_order:' + order.id}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'express_driver:' + chosenDriver.staffId}))`;

      const freshOrder = await tx.order.findUnique({
        where: { id: order.id },
        include: {
          package: true,
          routeStops: {
            where: {
              status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
              route: {
                status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] },
              },
            },
            include: { route: true },
          },
        },
      });

      if (!freshOrder || freshOrder.status !== OrderStatus.READY_FOR_PICKUP) {
        return null;
      }
      if (freshOrder.routeStops.length > 0) {
        const existing = freshOrder.routeStops[0].route;
        return {
          alreadyAssigned: true,
          routeId: existing.id,
          routeCode: existing.routeCode,
          chained: false,
        };
      }

      // Đảm bảo tài xế có DriverVehicleAssignment active (ưu tiên xe máy đang hoạt động)
      let assignmentId = chosenDriver.assignmentId;
      let vehiclePlate = chosenDriver.vehiclePlate;
      if (!assignmentId) {
        const bike =
          (await tx.vehicle.findFirst({
            where: {
              operatingStatus: 'ACTIVE',
              isRefrigerated: false,
              vehicleType: { is: { typeCode: 'MOTORCYCLE' } },
            },
          })) ||
          (await tx.vehicle.findFirst({
            where: {
              operatingStatus: 'ACTIVE',
              isRefrigerated: false,
            },
          }));
        if (!bike) {
          return null;
        }
        const createdAssign = await tx.driverVehicleAssignment.create({
          data: {
            driverId: chosenDriver.staffId,
            vehicleId: bike.id,
            assignedFrom: new Date(),
            isActive: true,
          },
        });
        assignmentId = createdAssign.id;
        vehiclePlate = bike.plateNumber;
      }

      // Dọn các liên kết ShipmentPackage cũ nếu Shipment đã CANCELLED
      // HOẶC thuộc chuyến/stop cũ đã chết hết (vd: PICK_FAILED ở lần lấy trước) để không khóa @unique(package_id)
      if (freshOrder.package) {
        const existingSp = await tx.shipmentPackage.findUnique({
          where: { packageId: freshOrder.package.id },
          include: {
            shipment: {
              include: {
                shipmentPackages: { select: { id: true } },
                routeStops: {
                  select: {
                    status: true,
                    route: { select: { status: true } },
                  },
                },
              },
            },
          },
        });
        if (existingSp) {
          const hasLivingStopOnActiveRoute = existingSp.shipment.routeStops.some(
            (st) =>
              st.status !== RouteStopStatus.FAILED &&
              st.status !== RouteStopStatus.SKIPPED &&
              st.route &&
              (st.route.status === RouteStatus.PLANNED ||
                st.route.status === RouteStatus.ASSIGNED ||
                st.route.status === RouteStatus.IN_PROGRESS)
          );
          const canSafelyCleanStaleShipment =
            existingSp.shipment.status === ShipmentStatus.CANCELLED ||
            (!hasLivingStopOnActiveRoute && existingSp.shipment.shipmentPackages.length <= 1);

          if (canSafelyCleanStaleShipment) {
            if (existingSp.shipment.status !== ShipmentStatus.CANCELLED) {
              await tx.shipment.update({
                where: { id: existingSp.shipmentId },
                data: { status: ShipmentStatus.CANCELLED },
              });
            }
            await tx.shipmentPackage.delete({ where: { id: existingSp.id } });
          } else {
            // Đang gắn vào một shipment sống trên chuyến đang hoạt động -> dừng an toàn để không bao giờ crash @unique(package_id)
            return null;
          }
        }
      }

      const startFacilityId =
        freshOrder.originFacilityId ||
        chosenDriver.assignedFacilityId ||
        freshOrder.destinationFacilityId ||
        (await tx.facility.findFirst({ select: { id: true } }))?.id;
      const endFacilityId = freshOrder.destinationFacilityId || startFacilityId;

      if (!startFacilityId) {
        return null;
      }

      const shipmentCode = `SH-EXP-${Date.now().toString().slice(-5)}${Math.floor(100 + Math.random() * 900)}`;

      // Trường hợp A: Tạo chuyến Hỏa tốc độc lập 2 điểm dừng cho tài xế ON_DEMAND rảnh
      if (!chosenDriver.activeExpressRoute) {
        // Kiểm tra lại dưới lock rằng tài xế vẫn chưa nhận chuyến khác trong lúc tính ma trận
        const concurrentActiveRoute = await tx.route.findFirst({
          where: {
            status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] },
            driverVehicleAssignment: { driverId: chosenDriver.staffId },
          },
          select: { id: true },
        });
        if (concurrentActiveRoute) {
          return null;
        }

        const routeCode = `RTE-EXP-${Date.now().toString().slice(-5)}${Math.floor(10 + Math.random() * 90)}`;
        const totalDistKm = Number(
          ((insertion.pickupDistM + directMatrix.distanceMatrix[0][1]) / 1000).toFixed(2)
        );
        const totalDurMin = Math.max(5, Math.round(insertion.dropoffEtaSec / 60));

        const createdRoute = await tx.route.create({
          data: {
            routeCode,
            driverVehicleAssignmentId: assignmentId,
            startFacilityId,
            endFacilityId,
            status: RouteStatus.ASSIGNED,
            plannedDistanceKm: totalDistKm,
            plannedDurationMin: totalDurMin,
            totalStops: 2,
          },
        });

        const taskCode = `TSK-EXP-${Date.now().toString().slice(-5)}${Math.floor(10 + Math.random() * 90)}`;
        await tx.dispatchTask.create({
          data: {
            taskCode,
            routeId: createdRoute.id,
            assignedTo: chosenDriver.staffId,
            assignedBy: options.actorUserId || chosenDriver.userId,
            taskType: 'ASSIGN_ROUTE',
            priority: 1,
            status: DispatchTaskStatus.PENDING,
          },
        });

        // QUAN TRỌNG (R1): Chỉ tạo DUY NHẤT 1 Shipment + 1 ShipmentPackage cho cả 2 điểm dừng PICKUP & DELIVERY
        const shipment = await tx.shipment.create({
          data: {
            shipmentCode,
            status: ShipmentStatus.ASSIGNED,
            routeId: createdRoute.id,
            originFacilityId: startFacilityId,
            destinationFacilityId: endFacilityId || startFacilityId,
            createdBy: options.actorUserId || null,
          },
        });

        if (freshOrder.package) {
          await tx.shipmentPackage.create({
            data: {
              shipmentId: shipment.id,
              packageId: freshOrder.package.id,
            },
          });
        }

        const pickupStop = await tx.routeStop.create({
          data: {
            routeId: createdRoute.id,
            shipmentId: shipment.id,
            orderId: freshOrder.id,
            stopType: RouteStopType.PICKUP,
            sequence: 1,
            addressSnapshot: freshOrder.pickupAddressText || 'Điểm lấy hàng Hỏa tốc',
            latitude: pickupCoords.lat,
            longitude: pickupCoords.lng,
            status: RouteStopStatus.PENDING,
          },
        });

        await tx.routeStop.create({
          data: {
            routeId: createdRoute.id,
            shipmentId: shipment.id,
            orderId: freshOrder.id,
            stopType: RouteStopType.DELIVERY,
            sequence: 2,
            addressSnapshot: freshOrder.deliveryAddressText || 'Điểm giao hàng Hỏa tốc',
            latitude: deliveryCoords.lat,
            longitude: deliveryCoords.lng,
            status: RouteStopStatus.PENDING,
          },
        });

        await tx.trackingEvent.create({
          data: {
            shipmentId: shipment.id,
            routeStopId: pickupStop.id,
            eventType: TrackingEventType.DRIVER_ASSIGNED,
            description: `Đã phân công tài xế Hỏa tốc ${chosenDriver.fullName}${
              vehiclePlate ? ` [${vehiclePlate}]` : ''
            } đến lấy và giao thẳng trong 2 giờ`,
            latitude: chosenDriver.coords.lat,
            longitude: chosenDriver.coords.lng,
            createdBy: options.actorUserId || null,
          },
        });

        await tx.order.update({
          where: { id: freshOrder.id },
          data: {
            status: OrderStatus.PICKUP_ASSIGNED,
            updatedBy: options.actorUserId || undefined,
          },
        });

        const etaMin = Math.max(1, Math.round(insertion.pickupEtaSec / 60));
        await tx.orderStatusHistory.create({
          data: {
            orderId: freshOrder.id,
            status: OrderStatus.PICKUP_ASSIGNED,
            changedByUserId: options.actorUserId || null,
            reason: `Tài xế Hỏa tốc ${chosenDriver.fullName}${
              chosenDriver.phone ? ` (${chosenDriver.phone})` : ''
            }${vehiclePlate ? ` [${vehiclePlate}]` : ''} đã được phân công (dự kiến ~${etaMin} phút tới điểm lấy, giao thẳng không qua kho · Chuyến ${routeCode}).`,
          },
        });

        return {
          alreadyAssigned: false,
          routeId: createdRoute.id,
          routeCode: createdRoute.routeCode,
          chained: false,
        };
      }

      // Trường hợp B: Chèn 2 pha (+1000 rồi chuẩn hóa 1..N) vào chuyến Hỏa tốc đang chạy của tài xế thuần ON_DEMAND
      const targetRouteId = chosenDriver.activeExpressRoute.id;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'route:' + targetRouteId}))`;

      const liveRoute = await tx.route.findUnique({
        where: { id: targetRouteId },
        include: {
          stops: { orderBy: { sequence: 'asc' } },
        },
      });
      if (
        !liveRoute ||
        (liveRoute.status !== RouteStatus.ASSIGNED && liveRoute.status !== RouteStatus.IN_PROGRESS)
      ) {
        return null;
      }

      const closedStops = liveRoute.stops.filter(
        (s) => s.status !== RouteStopStatus.PENDING && s.status !== RouteStopStatus.ARRIVED
      );
      const openStops = liveRoute.stops.filter(
        (s) => s.status === RouteStopStatus.PENDING || s.status === RouteStopStatus.ARRIVED
      );
      const m = chosenDriver.activeExpressRoute.openStops.length;
      if (openStops.length !== m) {
        // Trạng thái chuyến vừa thay đổi trong lúc tính -> hủy chèn an toàn
        return null;
      }

      const shipment = await tx.shipment.create({
        data: {
          shipmentCode,
          status:
            liveRoute.status === RouteStatus.IN_PROGRESS
              ? ShipmentStatus.IN_TRANSIT
              : ShipmentStatus.ASSIGNED,
          routeId: liveRoute.id,
          originFacilityId: startFacilityId,
          destinationFacilityId: endFacilityId || startFacilityId,
          createdBy: options.actorUserId || null,
        },
      });

      if (freshOrder.package) {
        await tx.shipmentPackage.create({
          data: {
            shipmentId: shipment.id,
            packageId: freshOrder.package.id,
          },
        });
      }

      // Pha 1 dịch sequence (+1000) để không bao giờ chạm @@unique([routeId, sequence])
      for (const st of liveRoute.stops) {
        await tx.routeStop.update({
          where: { id: st.id },
          data: { sequence: st.sequence + 1000 },
        });
      }

      const stopStatusForInserted =
        liveRoute.status === RouteStatus.IN_PROGRESS
          ? RouteStopStatus.ARRIVED
          : RouteStopStatus.PENDING;

      const newPickupStop = await tx.routeStop.create({
        data: {
          routeId: liveRoute.id,
          shipmentId: shipment.id,
          orderId: freshOrder.id,
          stopType: RouteStopType.PICKUP,
          sequence: 9001,
          addressSnapshot: freshOrder.pickupAddressText || 'Điểm lấy hàng Hỏa tốc',
          latitude: pickupCoords.lat,
          longitude: pickupCoords.lng,
          status: stopStatusForInserted,
        },
      });

      const newDeliveryStop = await tx.routeStop.create({
        data: {
          routeId: liveRoute.id,
          shipmentId: shipment.id,
          orderId: freshOrder.id,
          stopType: RouteStopType.DELIVERY,
          sequence: 9002,
          addressSnapshot: freshOrder.deliveryAddressText || 'Điểm giao hàng Hỏa tốc',
          latitude: deliveryCoords.lat,
          longitude: deliveryCoords.lng,
          status: stopStatusForInserted,
        },
      });

      // Pha 2: chuẩn hóa sequence 1..N theo đúng thứ tự closedStops + insertion.sequence
      const P = m + 1;
      const D = m + 2;
      const orderedStopIds: string[] = [
        ...closedStops.map((s) => s.id),
        ...insertion.sequence.map((nodeIdx) => {
          if (nodeIdx === P) return newPickupStop.id;
          if (nodeIdx === D) return newDeliveryStop.id;
          return openStops[nodeIdx - 1].id;
        }),
      ];

      for (let idx = 0; idx < orderedStopIds.length; idx++) {
        await tx.routeStop.update({
          where: { id: orderedStopIds[idx] },
          data: { sequence: idx + 1 },
        });
      }

      const nextOrderStatus =
        liveRoute.status === RouteStatus.IN_PROGRESS
          ? OrderStatus.PICKING
          : OrderStatus.PICKUP_ASSIGNED;

      await tx.route.update({
        where: { id: liveRoute.id },
        data: {
          totalStops: orderedStopIds.length,
          plannedDistanceKm: Number(
            (Number(liveRoute.plannedDistanceKm || 0) + insertion.extraDistanceM / 1000).toFixed(2)
          ),
        },
      });

      await tx.trackingEvent.create({
        data: {
          shipmentId: shipment.id,
          routeStopId: newPickupStop.id,
          eventType: TrackingEventType.DRIVER_ASSIGNED,
          description: `Đã ghép đơn Hỏa tốc vào chuyến [${liveRoute.routeCode}] của tài xế ${chosenDriver.fullName}`,
          latitude: chosenDriver.coords.lat,
          longitude: chosenDriver.coords.lng,
          createdBy: options.actorUserId || null,
        },
      });

      await tx.order.update({
        where: { id: freshOrder.id },
        data: {
          status: nextOrderStatus,
          updatedBy: options.actorUserId || undefined,
        },
      });

      const etaMin = Math.max(1, Math.round(insertion.pickupEtaSec / 60));
      await tx.orderStatusHistory.create({
        data: {
          orderId: freshOrder.id,
          status: nextOrderStatus,
          changedByUserId: options.actorUserId || null,
          reason: `Tài xế Hỏa tốc ${chosenDriver.fullName}${
            chosenDriver.phone ? ` (${chosenDriver.phone})` : ''
          }${vehiclePlate ? ` [${vehiclePlate}]` : ''} đang trên đường đến lấy hàng (dự kiến ~${etaMin} phút · Chuyến ${liveRoute.routeCode}).`,
        },
      });

      return {
        alreadyAssigned: false,
        routeId: liveRoute.id,
        routeCode: liveRoute.routeCode,
        chained: true,
      };
    });

    if (!txOutcome) {
      return {
        dispatched: false,
        orderId: order.id,
        orderCode: order.orderCode,
        message: `Xung đột đồng thời khi gán tài xế cho đơn [${order.orderCode}]. Vui lòng bấm Điều phối lại.`,
      };
    }

    getTrackingGateway()?.broadcastRoutesUpdated();

    return {
      dispatched: true,
      alreadyAssigned: txOutcome.alreadyAssigned,
      orderId: order.id,
      orderCode: order.orderCode,
      routeId: txOutcome.routeId,
      routeCode: txOutcome.routeCode,
      chainedIntoExistingExpressRoute: txOutcome.chained,
      driverId: chosenDriver.staffId,
      driverName: chosenDriver.fullName,
      pickupEtaSec: insertion.pickupEtaSec,
      dropoffEtaSec: insertion.dropoffEtaSec,
      message: `Đã phân công tài xế Hỏa tốc ${chosenDriver.fullName} trên chuyến [${txOutcome.routeCode}]!`,
    };
  }

  /**
   * Điều phối bàn giao ngoài đường khi tài xế Hỏa tốc A gặp sự cố ở chặng giao (OUT_FOR_DELIVERY)
   * hoặc chặng hoàn Người gửi (RETURNING).
   * - Chỉ tìm tài xế ON_DEMAND (loại trừ A và tránh hoàn toàn HUB_DELIVERY).
   * - Tạo Route B với Stop 1 = [NHẬN BÀN GIAO TÀI XẾ] tại GPS của A, Stop 2 = điểm giao/hoàn tiếp theo.
   * - Chưa đụng vào ShipmentPackage (@unique) cho tới khi B quét QR nhận hàng từ A.
   */
  public async dispatchExpressIncidentHandoff(params: {
    orderId: string;
    fromRouteId: string;
    fromDriverId: string;
    fromDriverName: string;
    fromDriverPhone?: string | null;
    handoffCoords: Coords;
    isReturnLeg: boolean;
    searchRadiusKm?: number;
    actorUserId?: string | null;
  }): Promise<{
    dispatched: boolean;
    alreadyAssigned?: boolean;
    routeId?: string;
    routeCode?: string;
    driverId?: string;
    driverName?: string;
    message: string;
  }> {
    const order = await prisma.order.findUnique({
      where: { id: params.orderId },
      include: {
        service: { select: { serviceCode: true } },
        originFacility: { select: { id: true } },
        destinationFacility: { select: { id: true } },
      },
    });

    if (!order || !isExpressServiceCode(order.service?.serviceCode)) {
      return {
        dispatched: false,
        message: 'Chỉ hỗ trợ điều phối bàn giao ngoài đường cho đơn Hỏa tốc (EXPRESS).',
      };
    }

    if (order.status !== OrderStatus.OUT_FOR_DELIVERY && order.status !== OrderStatus.RETURNING) {
      return {
        dispatched: false,
        message: `Đơn [${order.orderCode}] đang ở trạng thái ${order.status}, không thuộc diện bàn giao ngoài đường.`,
      };
    }

    const existingHandoffRoute = await prisma.route.findFirst({
      where: {
        incidentHandoffFromRouteId: params.fromRouteId,
        status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] },
        stops: { some: { orderId: order.id } },
      },
      include: {
        driverVehicleAssignment: {
          include: { driver: { select: { id: true, fullName: true } } },
        },
      },
    });

    if (existingHandoffRoute) {
      return {
        dispatched: true,
        alreadyAssigned: true,
        routeId: existingHandoffRoute.id,
        routeCode: existingHandoffRoute.routeCode,
        driverId: existingHandoffRoute.driverVehicleAssignment?.driver?.id,
        driverName: existingHandoffRoute.driverVehicleAssignment?.driver?.fullName,
        message: `Đơn [${order.orderCode}] đã có chuyến bàn giao [${existingHandoffRoute.routeCode}].`,
      };
    }

    const deliveryCoords: Coords | null = params.isReturnLeg
      ? order.pickupLatitude != null && order.pickupLongitude != null
        ? { lat: order.pickupLatitude, lng: order.pickupLongitude }
        : null
      : order.deliveryLatitude != null && order.deliveryLongitude != null
        ? { lat: order.deliveryLatitude, lng: order.deliveryLongitude }
        : null;

    if (!deliveryCoords) {
      return {
        dispatched: false,
        message: `Đơn [${order.orderCode}] thiếu tọa độ điểm đến tiếp theo để bàn giao.`,
      };
    }

    const radiusMeters = Math.max(1000, Math.round((params.searchRadiusKm ?? 8) * 1000));
    const onDemandDrivers = await prisma.staff.findMany({
      where: {
        position: 'DRIVER',
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        driverTypes: { some: { driverType: 'ON_DEMAND' } },
        user: { status: 'ACTIVE' },
        id: { not: params.fromDriverId },
      },
      include: {
        user: { select: { id: true } },
        driverTypes: true,
        location: true,
        assignedFacility: { include: { address: true } },
        assignments: {
          where: { isActive: true },
          include: {
            vehicle: { include: { vehicleType: true } },
            routes: {
              where: { status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] } },
              select: { id: true },
            },
          },
        },
      },
    });

    const toRad = (d: number) => (d * Math.PI) / 180;
    const haversineM = (a: Coords, b: Coords): number => {
      const R = 6371000;
      const dLat = toRad(b.lat - a.lat);
      const dLng = toRad(b.lng - a.lng);
      const x =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
      return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
    };

    const candidates: Array<{
      staffId: string;
      userId: string;
      fullName: string;
      assignmentId: string;
      facilityId: string | null;
      coords: Coords;
      distM: number;
    }> = [];

    for (const drv of onDemandDrivers) {
      const activeAssignment = drv.assignments.find((a) => a.isActive) || drv.assignments[0];
      if (!activeAssignment) continue;
      // Chỉ chọn tài xế ON_DEMAND đang rảnh (0 chuyến active) để nhận bàn giao ngoài đường sạch sẽ
      const activeRoutesCount = drv.assignments.reduce((sum, a) => sum + a.routes.length, 0);
      if (activeRoutesCount > 0) continue;

      const coords: Coords | null =
        drv.location?.latitude != null && drv.location?.longitude != null
          ? { lat: drv.location.latitude, lng: drv.location.longitude }
          : drv.assignedFacility?.address?.latitude != null &&
              drv.assignedFacility?.address?.longitude != null
            ? {
                lat: drv.assignedFacility.address.latitude,
                lng: drv.assignedFacility.address.longitude,
              }
            : null;
      if (!coords) continue;

      const distM = haversineM(coords, params.handoffCoords);
      if (distM <= radiusMeters) {
        candidates.push({
          staffId: drv.id,
          userId: drv.userId,
          fullName: drv.fullName,
          assignmentId: activeAssignment.id,
          facilityId: drv.assignedFacilityId,
          coords,
          distM,
        });
      }
    }

    candidates.sort((a, b) => a.distM - b.distM);
    const chosen = candidates[0];
    if (!chosen) {
      return {
        dispatched: false,
        message: `Chưa tìm thấy tài xế Hỏa tốc rảnh trong bán kính ${Math.round(radiusMeters / 1000)} km.`,
      };
    }

    const startFacilityId =
      order.originFacilityId || chosen.facilityId || order.destinationFacilityId;
    if (!startFacilityId) {
      return {
        dispatched: false,
        message: `Thiếu bưu cục quản lý gốc để khởi tạo chuyến bàn giao cho đơn [${order.orderCode}].`,
      };
    }

    const legDistM = haversineM(params.handoffCoords, deliveryCoords);
    const totalDistKm = Number(((chosen.distM + legDistM) / 1000).toFixed(2));
    const totalDurMin = Math.max(5, Math.round((chosen.distM + legDistM) / URBAN_BIKE_SPEED_MPS / 60));

    const stop1Snapshot = `${EXPRESS_HANDOFF_STOP_PREFIX} Nhận từ ${params.fromDriverName}${
      params.fromDriverPhone ? ` (${params.fromDriverPhone})` : ''
    }`;
    const stop2Snapshot = params.isReturnLeg
      ? `${EXPRESS_RETURN_STOP_PREFIX} ${order.pickupAddressText || 'Địa chỉ Người gửi'}`
      : order.deliveryAddressText || 'Điểm giao hàng Hỏa tốc';

    const createdRoute = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'driver:' + chosen.staffId}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'order:' + order.id}))`;

      const concurrent = await tx.route.findFirst({
        where: {
          status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED, RouteStatus.IN_PROGRESS] },
          driverVehicleAssignment: { driverId: chosen.staffId },
        },
        select: { id: true },
      });
      if (concurrent) return null;

      const routeCode = `RTE-HND-${Date.now().toString().slice(-5)}${Math.floor(10 + Math.random() * 90)}`;
      const routeB = await tx.route.create({
        data: {
          routeCode,
          driverVehicleAssignmentId: chosen.assignmentId,
          startFacilityId,
          endFacilityId: order.destinationFacilityId || startFacilityId,
          status: RouteStatus.ASSIGNED,
          incidentHandoffFromRouteId: params.fromRouteId,
          plannedDistanceKm: totalDistKm,
          plannedDurationMin: totalDurMin,
          totalStops: 2,
          stops: {
            create: [
              {
                orderId: order.id,
                shipmentId: null,
                stopType: RouteStopType.PICKUP,
                sequence: 1,
                addressSnapshot: stop1Snapshot,
                latitude: params.handoffCoords.lat,
                longitude: params.handoffCoords.lng,
                status: RouteStopStatus.ARRIVED,
              },
              {
                orderId: order.id,
                shipmentId: null,
                stopType: RouteStopType.DELIVERY,
                sequence: 2,
                addressSnapshot: stop2Snapshot,
                latitude: deliveryCoords.lat,
                longitude: deliveryCoords.lng,
                status: RouteStopStatus.PENDING,
              },
            ],
          },
        },
      });

      await tx.dispatchTask.create({
        data: {
          taskCode: `TSK-HND-${Date.now().toString().slice(-5)}${Math.floor(10 + Math.random() * 90)}`,
          routeId: routeB.id,
          assignedTo: chosen.staffId,
          assignedBy: params.actorUserId || chosen.userId,
          taskType: 'ASSIGN_ROUTE',
          priority: 1,
          status: DispatchTaskStatus.PENDING,
        },
      });

      await tx.routeAdjustmentLog.create({
        data: {
          routeId: params.fromRouteId,
          adjustedByUserId: params.actorUserId || chosen.userId,
          oldDriverId: params.fromDriverId,
          newDriverId: chosen.staffId,
          adjustmentType: 'EXPRESS_HANDOFF_ASSIGNED',
          reason: `Đã bắn đơn ${order.orderCode} sang tài xế Hỏa tốc ${chosen.fullName} (chuyến ${routeCode}) chờ quét bàn giao ngoài đường.`,
          latitude: params.handoffCoords.lat,
          longitude: params.handoffCoords.lng,
        },
      });

      return routeB;
    });

    if (!createdRoute) {
      return {
        dispatched: false,
        message: 'Tài xế hỗ trợ vừa nhận chuyến khác, vui lòng thử lại.',
      };
    }

    getTrackingGateway()?.broadcastRoutesUpdated();

    return {
      dispatched: true,
      routeId: createdRoute.id,
      routeCode: createdRoute.routeCode,
      driverId: chosen.staffId,
      driverName: chosen.fullName,
      message: `Đã điều phối tài xế ${chosen.fullName} (${createdRoute.routeCode}) tới vị trí của bạn nhận bàn giao đơn ${order.orderCode}!`,
    };
  }
}

export const expressDispatchService = new ExpressDispatchService();
