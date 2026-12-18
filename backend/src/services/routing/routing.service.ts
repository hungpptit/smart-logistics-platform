import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import { KMeansService } from './kmeans.service';
import { AssignmentService } from './assignment.service';
import {
  DISTANCE_RULE_VERSION,
  isPickupOrderStatus,
  PickupShiftCode,
  resolveClusterRouteFlags,
  resolvePickupShiftInfo,
  STOP_SERVICE_MINUTES,
  URBAN_AVG_SPEED_KMH,
  URBAN_ROAD_TORTUOSITY_FACTOR,
  VRPService,
} from './vrp.service';
import { BadRequestException, ForbiddenException, NotFoundException } from '../../middlewares/error.middleware';
import { getTrackingGateway } from '../../gateways/tracking.gateway';
import { OrderStatus, Prisma, RouteStatus, RouteStopStatus, RouteStopType, DriverEmploymentStatus, DriverType, TransferStatus, DispatchTaskStatus, ShipmentStatus, ToteStatus, TrackingEventType } from '@prisma/client';
import { selectBatchDrivers, DriverRole } from './express_insertion';
import {
  evaluateDeliveryReturnHandover,
  evaluatePickupRouteHandover,
  extractDirectExpressOrderIds,
  isDirectExpressRoute,
  isExpressDriverHandoffStop,
  isExpressReturnToSenderStop,
  isIncidentSkippedStop,
  isLastMileDeliveryStop,
  isLastMilePickupStop,
} from '../../utils/pickup-handover.util';
import {
  enrichRouteStopsWithContact,
  HandoffDriverContact,
  isRouteOwnerOrPrivileged,
  RouteRequester,
} from '../../utils/route-stop-contact.util';
import { expressDispatchService } from './express_dispatch.service';
import { SettingService } from '../setting.service';

/**
 * Xóa toàn bộ key GPS live trên Redis cho lộ trình đã kết thúc (dùng chung sau khi commit transaction).
 */
export async function clearRouteLiveGpsById(routeId: string): Promise<void> {
  try {
    const { redis } = await import('../../config/redis.js');
    if (!redis.isOpen) return;
    await Promise.all([
      redis.del(`driver:location:${routeId}`),
      redis.del(`driver:location_history:${routeId}`),
      redis.sRem('active_routes_location_tracking', routeId),
    ]);
  } catch (err) {
    console.warn('[RoutingService] Failed to clean Redis GPS for route:', routeId, err);
  }
}

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface FilteredShiftOrdersResult<T = any> {
  shift: PickupShiftCode;
  shiftLabel: string;
  todayKey: string;
  startTime: Date;
  matchedOrders: T[];
  deferredCount: number;
  missedMorningCount: number;
}

/**
 * Lọc đơn lấy hàng (PICKUP) theo quy tắc ca lấy hàng (UTC+7):
 * - READY_FOR_PICKUP (pickupType=PICKUP): khách đã báo sẵn sàng -> luôn gom ngay vào ca đang chạy (kể cả hẹn ca sau/ngày mai).
 * - CREATED (pickupType=PICKUP): chỉ gom khi đã tới/quá ca hẹn hôm nay (hoặc miss ca sáng sau 12:00 VN); đơn hẹn ca sau/ngày mai giữ ngoài kho.
 * - Loại trừ hoàn toàn đơn DROP_OFF (khách tự mang ra kho).
 * - Các đơn giao hàng (AT_HUB / OUT_FOR_DELIVERY / DELIVERED) không bị ảnh hưởng.
 */
export function filterPickupOrdersForShift<
  T extends { status?: string | null; pickupType?: string | null; scheduledPickupAt?: string | Date | null },
>(orders: T[], targetShift?: PickupShiftCode, now: Date = new Date()): FilteredShiftOrdersResult<T> {
  const vnNow = new Date(now.getTime() + VN_OFFSET_MS);
  const year = vnNow.getUTCFullYear();
  const month = vnNow.getUTCMonth();
  const day = vnNow.getUTCDate();
  const vnHour = vnNow.getUTCHours();

  const isAfterAfternoon = vnHour >= 18;
  const dayOffset = isAfterAfternoon ? 1 : 0;
  const targetVnDate = new Date(Date.UTC(year, month, day + dayOffset));
  const targetYear = targetVnDate.getUTCFullYear();
  const targetMonth = targetVnDate.getUTCMonth();
  const targetDay = targetVnDate.getUTCDate();

  const mm = String(targetMonth + 1).padStart(2, '0');
  const dd = String(targetDay).padStart(2, '0');
  const todayKey = `${targetYear}-${mm}-${dd}`;
  const dateLabel = `${dd}/${mm}`;

  const isMorningExpired = !isAfterAfternoon && vnHour >= 12;
  const shift: PickupShiftCode = isMorningExpired
    ? 'AFTERNOON'
    : (targetShift ?? 'MORNING');
  const openAt = new Date(
    Date.UTC(targetYear, targetMonth, targetDay, shift === 'MORNING' ? 10 : 16, shift === 'MORNING' ? 30 : 0, 0, 0) - VN_OFFSET_MS
  );
  const startTime = new Date(Math.max(now.getTime(), openAt.getTime()));
  const shortLabel = shift === 'MORNING' ? 'Ca Sáng (10:30 - 12:00)' : 'Ca Chiều (16:00 - 18:00)';

  const matchedOrders: T[] = [];
  let deferredCount = 0;
  let missedMorningCount = 0;

  for (const order of orders) {
    if (!isPickupOrderStatus(order.status)) {
      matchedOrders.push(order);
      continue;
    }

    if (order.pickupType === 'DROP_OFF') {
      deferredCount++;
      continue;
    }

    if (order.status === OrderStatus.READY_FOR_PICKUP) {
      matchedOrders.push(order);
      continue;
    }

    if (!order.scheduledPickupAt) {
      matchedOrders.push(order);
      continue;
    }

    const info = resolvePickupShiftInfo(order.scheduledPickupAt);
    if (!info) {
      matchedOrders.push(order);
      continue;
    }

    const isOverdueFromPastDays = info.dateKey < todayKey;
    const isTodayMatchingShift = info.dateKey === todayKey && info.shift === shift;
    const isTodayMissedMorning =
      isMorningExpired && shift === 'AFTERNOON' && info.dateKey === todayKey && info.shift === 'MORNING';

    if (isOverdueFromPastDays || isTodayMatchingShift || isTodayMissedMorning) {
      matchedOrders.push(order);
      if (isTodayMissedMorning) {
        missedMorningCount++;
      }
    } else {
      deferredCount++;
    }
  }

  const shiftLabel =
    missedMorningCount > 0
      ? `${shortLabel} · ${dateLabel} (+${missedMorningCount} đơn miss sáng)`
      : `${shortLabel} · ${dateLabel}`;

  return {
    shift,
    shiftLabel,
    todayKey,
    startTime,
    matchedOrders,
    deferredCount,
    missedMorningCount,
  };
}

const PICKUP_ALREADY_HANDLED_ORDER_STATUSES = new Set<string>([
  OrderStatus.PICKED_UP,
  OrderStatus.ARRIVED_ORIGIN_FACILITY,
  OrderStatus.AT_HUB,
  OrderStatus.READY_FOR_DISPATCH,
  OrderStatus.IN_TRANSIT,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.DELIVERED,
  OrderStatus.DELIVERY_FAILED,
  OrderStatus.RETURNING,
  OrderStatus.RETURNED,
  OrderStatus.COMPLETED,
]);

const DELIVERY_ALREADY_DONE_ORDER_STATUSES = new Set<string>([
  OrderStatus.DELIVERED,
  OrderStatus.COMPLETED,
]);

export interface IncidentStopClassification {
  staleDepartedStopIds: string[];
  staleFailedStopIds: string[];
  staleCancelledStopIds: string[];
  pairedUnpickedExpressStopIds: string[];
  pickupIncidentStops: Array<{ stopId: string; orderId: string | null; shipmentId: string | null; orderCode: string }>;
  deliveryIncidentStops: Array<{
    stopId: string;
    orderId: string | null;
    shipmentId: string | null;
    orderCode: string;
    orderStatus: OrderStatus;
  }>;
}

/**
 * Phân loại các stop chặng cuối đang mở (PENDING/ARRIVED) khi tài xế báo sự cố dừng tuyến:
 * đối chiếu kép cả trạng thái stop lẫn trạng thái đơn để không bao giờ đánh SKIPPED nhầm đơn đã lấy/giao.
 * Với tuyến Hỏa tốc trực tiếp (cùng orderId có cả PICKUP và DELIVERY): nếu chặng PICKUP chưa được lấy hàng,
 * chặng DELIVERY đi kèm sẽ được đóng SKIPPED theo chặng PICKUP (không sinh log mang hàng hoàn kho sai lệch).
 */
export function classifyOpenStopsForIncidentStop(stops: any[]): IncidentStopClassification {
  const result: IncidentStopClassification = {
    staleDepartedStopIds: [],
    staleFailedStopIds: [],
    staleCancelledStopIds: [],
    pairedUnpickedExpressStopIds: [],
    pickupIncidentStops: [],
    deliveryIncidentStops: [],
  };

  const directExpressOrderIds = extractDirectExpressOrderIds(stops);
  const unpickedExpressOrderIds = new Set<string>();
  if (directExpressOrderIds.size > 0) {
    for (const s of stops) {
      if (s?.facilityId || s?.stopType !== RouteStopType.PICKUP) continue;
      const ord = s.order ?? s.shipment?.shipmentPackages?.[0]?.package?.order ?? null;
      const oid = (ord?.id || s.orderId || null) as string | null;
      if (!oid || !directExpressOrderIds.has(oid)) continue;
      const stopStatus = String(s?.status || '').trim().toUpperCase();
      const orderStatus = String(ord?.status || '').trim().toUpperCase();
      if (
        stopStatus !== RouteStopStatus.DEPARTED &&
        stopStatus !== RouteStopStatus.FAILED &&
        !PICKUP_ALREADY_HANDLED_ORDER_STATUSES.has(orderStatus)
      ) {
        unpickedExpressOrderIds.add(oid);
      }
    }
  }

  for (const stop of stops) {
    if (stop?.facilityId) continue;
    const stopStatus = String(stop?.status || '').trim().toUpperCase();
    if (stopStatus !== RouteStopStatus.PENDING && stopStatus !== RouteStopStatus.ARRIVED) {
      continue;
    }

    const ord = stop.order ?? stop.shipment?.shipmentPackages?.[0]?.package?.order ?? null;
    const orderStatus = String(ord?.status || '').trim().toUpperCase();
    const orderId = (ord?.id || stop.orderId || null) as string | null;
    const shipmentId = (stop.shipmentId || null) as string | null;
    const orderCode = String(ord?.orderCode || orderId || stop.id);

    if (orderStatus === OrderStatus.CANCELLED) {
      result.staleCancelledStopIds.push(stop.id);
      continue;
    }

    if (stop.stopType === RouteStopType.PICKUP) {
      if (PICKUP_ALREADY_HANDLED_ORDER_STATUSES.has(orderStatus)) {
        result.staleDepartedStopIds.push(stop.id);
      } else if (orderStatus === OrderStatus.PICK_FAILED) {
        result.staleFailedStopIds.push(stop.id);
      } else {
        result.pickupIncidentStops.push({ stopId: stop.id, orderId, shipmentId, orderCode });
      }
      continue;
    }

    if (stop.stopType === RouteStopType.DELIVERY) {
      if (orderId && unpickedExpressOrderIds.has(orderId)) {
        result.pairedUnpickedExpressStopIds.push(stop.id);
        continue;
      }
      if (DELIVERY_ALREADY_DONE_ORDER_STATUSES.has(orderStatus)) {
        result.staleDepartedStopIds.push(stop.id);
      } else if (
        orderStatus === OrderStatus.RETURNING &&
        isExpressReturnToSenderStop(stop)
      ) {
        result.deliveryIncidentStops.push({
          stopId: stop.id,
          orderId,
          shipmentId,
          orderCode,
          orderStatus: OrderStatus.RETURNING,
        });
      } else if (orderStatus === OrderStatus.DELIVERY_FAILED || orderStatus === OrderStatus.RETURNING || orderStatus === OrderStatus.RETURNED) {
        result.staleFailedStopIds.push(stop.id);
      } else {
        result.deliveryIncidentStops.push({
          stopId: stop.id,
          orderId,
          shipmentId,
          orderCode,
          orderStatus: (orderStatus || OrderStatus.OUT_FOR_DELIVERY) as OrderStatus,
        });
      }
    }
  }

  return result;
}

export class RoutingService {
  private kmeansService = new KMeansService();
  private assignmentService = new AssignmentService();
  private vrpService = new VRPService();

  private computeFallbackRouteMetrics(
    sortedOrders: any[],
    facilityLocation: { lat: number; lng: number },
    routeType: string
  ): { plannedDistanceKm: number; plannedDurationMin: number; distanceRule: string } {
    const flags = resolveClusterRouteFlags(sortedOrders, routeType);
    if (sortedOrders.length === 0) {
      return { plannedDistanceKm: 0, plannedDurationMin: 0, distanceRule: flags.distanceRule };
    }

    const orderCoords = sortedOrders.map((order: any) => {
      const isPickup =
        order.status !== OrderStatus.AT_HUB &&
        order.status !== OrderStatus.OUT_FOR_DELIVERY &&
        order.status !== OrderStatus.DELIVERED;
      const rawLat = isPickup ? order.pickupLatitude : order.deliveryLatitude;
      const rawLng = isPickup ? order.pickupLongitude : order.deliveryLongitude;
      if (rawLat == null || rawLng == null) {
        console.warn(
          `[RoutingService] Đơn ${order.orderCode || order.id} thiếu tọa độ ${isPickup ? 'pickup' : 'delivery'}, fallback về Bưu cục.`
        );
      }
      return {
        lat: Number(rawLat ?? facilityLocation.lat),
        lng: Number(rawLng ?? facilityLocation.lng),
      };
    });

    let plannedDistanceMeters = 0;
    if (flags.includeStartFromHub) {
      plannedDistanceMeters +=
        this.kmeansService.haversineDistance(
          facilityLocation.lat,
          facilityLocation.lng,
          orderCoords[0].lat,
          orderCoords[0].lng
        ) *
        1000 *
        URBAN_ROAD_TORTUOSITY_FACTOR;
    }

    for (let i = 1; i < orderCoords.length; i++) {
      plannedDistanceMeters +=
        this.kmeansService.haversineDistance(
          orderCoords[i - 1].lat,
          orderCoords[i - 1].lng,
          orderCoords[i].lat,
          orderCoords[i].lng
        ) *
        1000 *
        URBAN_ROAD_TORTUOSITY_FACTOR;
    }

    if (flags.returnToHub) {
      const lastLoc = orderCoords[orderCoords.length - 1];
      plannedDistanceMeters +=
        this.kmeansService.haversineDistance(
          lastLoc.lat,
          lastLoc.lng,
          facilityLocation.lat,
          facilityLocation.lng
        ) *
        1000 *
        URBAN_ROAD_TORTUOSITY_FACTOR;
    }

    const plannedDistanceKm = Number((plannedDistanceMeters / 1000).toFixed(2));
    const plannedDurationMin = Math.round(
      (plannedDistanceKm / URBAN_AVG_SPEED_KMH) * 60 + sortedOrders.length * STOP_SERVICE_MINUTES
    );

    return {
      plannedDistanceKm,
      plannedDurationMin,
      distanceRule: flags.distanceRule,
    };
  }

  private resolveClusterDistanceAndDuration(
    cluster: any,
    sortedOrders: any[],
    facilityLocation: { lat: number; lng: number },
    routeType: string
  ): { plannedDistanceKm: number; plannedDurationMin: number; distanceRule: string } {
    const flags = resolveClusterRouteFlags(sortedOrders, routeType);
    let plannedDistanceKm = cluster.plannedDistanceKm;
    let plannedDurationMin = cluster.plannedDurationMin;

    if (plannedDistanceKm == null || plannedDurationMin == null) {
      const fallback = this.computeFallbackRouteMetrics(sortedOrders, facilityLocation, routeType);
      plannedDistanceKm = fallback.plannedDistanceKm;
      plannedDurationMin = fallback.plannedDurationMin;
    }

    if (isNaN(plannedDistanceKm)) plannedDistanceKm = 0;
    if (isNaN(plannedDurationMin)) plannedDurationMin = sortedOrders.length * STOP_SERVICE_MINUTES;

    return {
      plannedDistanceKm,
      plannedDurationMin,
      distanceRule: cluster.distanceRule || flags.distanceRule,
    };
  }

  private async computeClustersForBucket(
    bucketOrders: any[],
    facilityLocation: { lat: number; lng: number },
    driverLimit: number,
    routeType: string,
    startTime: Date
  ): Promise<any[]> {
    const K = Math.min(driverLimit, bucketOrders.length);
    if (K <= 0) return [];

    let clusters: any[] = [];
    const batchFlags = resolveClusterRouteFlags(bucketOrders, routeType);
    const aiServiceUrl = env.aiServiceUrl;

    try {
      const aiResponse = await fetch(`${aiServiceUrl}/api/v1/ai/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orders: bucketOrders,
          facilityLocation,
          k: K,
          routeType,
          returnToHub: batchFlags.returnToHub,
          includeStartFromHub: batchFlags.includeStartFromHub,
          startTime: startTime.toISOString(),
        }),
        signal: AbortSignal.timeout(30000),
      });

      if (aiResponse.ok) {
        const aiData = (await aiResponse.json()) as any;
        const returnedClusters = aiData?.data?.clusters;
        const versionOk = aiData?.data?.distanceRuleVersion === DISTANCE_RULE_VERSION;
        const flagsMatch =
          Array.isArray(returnedClusters) &&
          returnedClusters.every((c: any) => {
            const expected = resolveClusterRouteFlags(c?.orders || [], routeType);
            return (
              c?.appliedIncludeStartFromHub === expected.includeStartFromHub &&
              c?.appliedReturnToHub === expected.returnToHub
            );
          });

        if (aiData?.success && Array.isArray(returnedClusters) && versionOk && flagsMatch) {
          clusters = returnedClusters;
          console.log(
            `🤖 [Main Backend] Successfully delegated AI optimization to Standalone AI Microservice (${aiServiceUrl}, rule=${DISTANCE_RULE_VERSION})`
          );
        } else if (aiData?.success && Array.isArray(returnedClusters)) {
          console.warn(
            `⚠️ [Main Backend] AI Microservice lệch distanceRuleVersion/flags (${aiData?.data?.distanceRuleVersion || 'legacy'}). Tự động fallback sang VRPService nội bộ để bảo đảm quy tắc Cách 1!`
          );
        }
      }
    } catch (err) {
      console.warn(`⚠️ [Main Backend] Standalone AI Microservice unreachable, using local fallback:`, (err as Error).message);
    }

    if (clusters.length === 0) {
      const rawClusters = this.kmeansService.clusterOrders(bucketOrders, K);
      clusters = [];
      for (const c of rawClusters) {
        const clusterFlags = resolveClusterRouteFlags(c.orders, routeType);
        const res = await this.vrpService.optimizeRouteWithMetrics(
          c.orders,
          facilityLocation,
          startTime,
          clusterFlags.returnToHub,
          undefined,
          clusterFlags.includeStartFromHub
        );
        clusters.push({
          ...c,
          orders: res.orders,
          plannedDistanceKm: res.metrics.plannedDistanceKm,
          plannedDurationMin: res.metrics.plannedDurationMin,
          matrixSource: res.metrics.matrixSource,
          appliedIncludeStartFromHub: clusterFlags.includeStartFromHub,
          appliedReturnToHub: clusterFlags.returnToHub,
          distanceRule: clusterFlags.distanceRule,
        });
      }
    }

    return clusters;
  }

  /**
   * Triggers the AI routing optimization pipeline for a facility.
   */
  public async optimizeRoutesForFacility(
    facilityId: string,
    creatorId: string,
    routeType: string = 'ALL',
    preview: boolean = false,
    pickupShift?: PickupShiftCode
  ) {
    // 0. Automatically reset previous PLANNED routes for this facility if not in preview mode
    if (!preview) {
      await this.resetPlannedRoutesForFacility(facilityId, routeType);
    }

    // 1. Fetch the facility and its primary address
    const facility = await prisma.facility.findUnique({
      where: { id: facilityId, operatingStatus: { not: 'CLOSED' } },
      include: {
        address: true,
      },
    });

    if (!facility) {
      throw new NotFoundException('Không tìm thấy thông tin kho bãi');
    }

    const facilityLocation = {
      lat: facility.address?.latitude || 10.7728,
      lng: facility.address?.longitude || 106.6582,
    };

    // 2. Fetch all orders ready for AI routing at this facility based on routeType (PICKUP, DELIVERY, or ALL)
    // Với PICKUP: lấy READY_FOR_PICKUP (pickupType=PICKUP) và CREATED (pickupType=PICKUP); loại trừ DROP_OFF và gói Hỏa tốc EXPRESS (chạy điều phối tức thời Point-to-Point).
    let orderConditions: any[] = [];
    if (routeType === 'PICKUP') {
      orderConditions.push({
        originFacilityId: facilityId,
        pickupType: 'PICKUP',
        status: { in: [OrderStatus.READY_FOR_PICKUP, OrderStatus.CREATED] },
        NOT: { service: { is: { serviceCode: 'EXPRESS' } } },
      });
    } else if (routeType === 'DELIVERY') {
      orderConditions.push(
        {
          destinationFacilityId: facilityId,
          status: OrderStatus.AT_HUB,
          package: {
            is: {
              currentFacilityId: facilityId,
              NOT: {
                currentZone: {
                  is: { zoneType: 'RECEIVING' },
                },
              },
            },
          },
        },
        {
          // Đơn hoàn trả đã về tới đúng bưu cục gốc và đã quét vào khu hoàn (ZONE-*-RETURN)
          status: OrderStatus.RETURNING,
          originFacilityId: facilityId,
          NOT: { service: { is: { serviceCode: 'EXPRESS' } } },
          package: {
            is: {
              currentFacilityId: facilityId,
              currentZone: {
                is: { zoneType: 'RETURN' },
              },
            },
          },
          routeStops: {
            none: {
              stopType: RouteStopType.DELIVERY,
              facilityId: null,
              status: { in: [RouteStopStatus.PENDING, RouteStopStatus.ARRIVED] },
              route: {
                status: { in: [RouteStatus.PLANNED, RouteStatus.IN_PROGRESS] },
              },
            },
          },
        }
      );
    } else {
      // ALL / Dual-flag (Cờ Kép)
      orderConditions.push({
        originFacilityId: facilityId,
        pickupType: 'PICKUP',
        status: { in: [OrderStatus.READY_FOR_PICKUP, OrderStatus.CREATED] },
        NOT: { service: { is: { serviceCode: 'EXPRESS' } } },
      });
      orderConditions.push({
        destinationFacilityId: facilityId,
        status: OrderStatus.AT_HUB,
        package: {
          is: {
            currentFacilityId: facilityId,
            NOT: {
              currentZone: {
                is: { zoneType: 'RECEIVING' },
              },
            },
          },
        },
      });
    }

    const orders = await prisma.order.findMany({
      where: {
        OR: orderConditions,
      },
      include: {
        package: true,
      },
    });

    if (orders.length === 0) {
      const typeLabel = routeType === 'PICKUP' ? 'LẤY HÀNG (Sẵn sàng lấy / Đã tạo chờ lấy)' : routeType === 'DELIVERY' ? 'GIAO HÀNG (AT_HUB)' : 'Lấy hàng / Giao hàng';
      throw new BadRequestException(`Không có đơn hàng nào ở trạng thái "${typeLabel}" tại bưu cục này`);
    }

    // 2b. Nếu chạy lấy hàng (PICKUP / ALL), chỉ lọc đơn thuộc Ngày hôm nay + Ca đang chọn; đơn ca sau / ngày mai để yên ngoài kho
    let targetOrders = orders;
    let activePickupShift: PickupShiftCode | null = null;
    let activePickupShiftLabel: string | null = null;
    let effectiveStartTime = new Date();

    if (routeType !== 'DELIVERY') {
      const shiftResult = filterPickupOrdersForShift(orders, pickupShift, new Date());
      if (shiftResult.matchedOrders.length === 0) {
        const deferredHint =
          shiftResult.deferredCount > 0
            ? ` (hiện có ${shiftResult.deferredCount} đơn đang hẹn ở ca khác hoặc ngày mai chưa tới lượt gom)`
            : '';
        throw new BadRequestException(
          `Không có đơn lấy hàng nào cho ${shiftResult.shiftLabel}${deferredHint}.`
        );
      }
      targetOrders = shiftResult.matchedOrders;
      activePickupShift = shiftResult.shift;
      activePickupShiftLabel = shiftResult.shiftLabel;
      effectiveStartTime = shiftResult.startTime;
    } else {
      // Giới hạn tối đa 3 lần giao trả tận nhà cho đơn RETURNING; quá 3 lần giữ tại ZONE-W-RETURN chờ người gửi ra bưu cục nhận bằng OTP
      const returningIds = targetOrders
        .filter((o) => o.status === OrderStatus.RETURNING)
        .map((o) => o.id);
      if (returningIds.length > 0) {
        const failedReturnGroups = await prisma.routeStop.groupBy({
          by: ['orderId'],
          where: {
            orderId: { in: returningIds },
            stopType: RouteStopType.DELIVERY,
            facilityId: null,
            status: RouteStopStatus.FAILED,
            addressSnapshot: { startsWith: '[HOÀN TRẢ NGƯỜI GỬI]' },
          },
          _count: { _all: true },
        });
        const exhaustedReturnIds = new Set(
          failedReturnGroups
            .filter((g) => (g._count?._all ?? 0) >= 3 && g.orderId)
            .map((g) => g.orderId as string)
        );
        if (exhaustedReturnIds.size > 0) {
          targetOrders = targetOrders.filter((o) => !exhaustedReturnIds.has(o.id));
          if (targetOrders.length === 0) {
            throw new BadRequestException(
              'Không còn đơn đủ điều kiện giao hàng (đơn chuyển hoàn đã giao trả tận nhà thất bại 3 lần, giữ tại Khu Hoàn Hàng chờ người gửi ra bưu cục nhận bằng OTP).'
            );
          }
        }
      }
    }

    console.log(
      `🔍 [AI DEBUG] 1. Orders fetched=${orders.length}, targetOrders=${targetOrders.length} (routeType=${routeType}, shift=${activePickupShiftLabel || 'N/A'})`
    );

    // 3. Fetch all active drivers assigned to this facility
    // Loại trừ tài xế đang có chuyến IN_PROGRESS bị dừng sự cố chưa bàn giao xong về kho
    const drivers = await prisma.staff.findMany({
      where: {
        assignedFacilityId: facilityId,
        employmentStatus: 'ACTIVE',
        user: {
          status: 'ACTIVE',
          role: { roleCode: 'SHIPPER' },
        },
        driverTypes: {
          some: {
            driverType: DriverType.HUB_DELIVERY,
          },
        },
        assignments: {
          none: {
            routes: {
              some: {
                status: RouteStatus.IN_PROGRESS,
                adjustmentLogs: {
                  some: { adjustmentType: 'INCIDENT_STOP' },
                },
              },
            },
          },
        },
      },
      include: {
        location: true,
        driverTypes: true,
        assignments: {
          where: { isActive: true },
          include: {
            vehicle: true,
          },
        },
      },
    });

    if (drivers.length === 0) {
      throw new BadRequestException('Không có tài xế nào đang hoạt động tại bưu cục này');
    }

    // 3b. Chuẩn hóa & Phân loại tài xế qua selectBatchDrivers (Ưu tiên 2 - Giai đoạn 5.3)
    const mappedDrivers = drivers.map((d) => ({
      ...d,
      driverId: d.id,
      roles: (d.driverTypes || []).map((dt) => dt.driverType as DriverRole),
    }));

    const capableDrivers = mappedDrivers.filter((d) => d.roles.includes('HUB_DELIVERY'));
    if (capableDrivers.length === 0) {
      throw new BadRequestException(
        'Bưu cục không có tài xế nào đủ điều kiện chạy tuyến bưu cục (toàn bộ tài xế đều chỉ có vai trò ON_DEMAND hoặc thiếu vai trò HUB_DELIVERY). Vui lòng phân quyền lại vai trò tài xế tại bưu cục này.'
      );
    }

    // Van an toàn (Safety Valve): Tính số lượng tài xế cần thiết cho đợt giao sọt bưu cục (tối đa 25 đơn/tài xế)
    const TARGET_RESERVE_K = 1;
    const MAX_ORDERS_PER_BATCH_DRIVER = 25;
    const neededBatchDrivers = Math.ceil(targetOrders.length / MAX_ORDERS_PER_BATCH_DRIVER);

    // Nếu đơn quá tải khiến số tài xế còn lại không đủ, tự động giảm reserveK (thậm chí về 0) để cứu tải cho bưu cục
    const maxPossibleReserve = Math.max(0, capableDrivers.length - neededBatchDrivers);
    const effectiveReserveK = Math.min(TARGET_RESERVE_K, maxPossibleReserve);

    const { batch, reserved, excluded } = selectBatchDrivers(mappedDrivers, effectiveReserveK);

    console.log(
      `🔍 [AI BATCH SELECTION] Facility ${facilityId}: Tổng=${drivers.length}, Đủ điều kiện=${capableDrivers.length}, Cần cho tải=${neededBatchDrivers}, ReserveK=${effectiveReserveK} ` +
      `-> Batch=${batch.length} (${batch.map((d) => d.fullName).join(', ')}), Dự phòng=${reserved.length} (${reserved.map((d) => d.fullName).join(', ')}), Loại trừ=${excluded.length} (${excluded.map((d) => d.fullName).join(', ')})`
    );

    if (batch.length === 0) {
      throw new BadRequestException(
        'Không có đủ tài xế khả dụng để chia tuyến bưu cục sau khi phân loại vai trò.'
      );
    }

    const availableDrivers = batch;
    console.log(`🔍 [AI DEBUG] 2. Available Drivers for Batch: ${availableDrivers.length} (${availableDrivers.map((d) => d.fullName).join(', ')})`);

    // 4. Chạy AI gom cụm + VRP cho đúng tập đơn của ca đã lọc (hoặc toàn bộ đơn DELIVERY)
    const activeBucket = {
      key: activePickupShift || 'DELIVERY',
      pickupShift: activePickupShift,
      pickupShiftLabel: activePickupShiftLabel,
      startTime: effectiveStartTime,
      orders: targetOrders,
    };

    const clusters = await this.computeClustersForBucket(
      activeBucket.orders,
      facilityLocation,
      availableDrivers.length,
      routeType,
      activeBucket.startTime
    );

    console.log(
      `🔍 [AI DEBUG] 3. Bucket=${activeBucket.key} (${activeBucket.orders.length} orders) -> Clusters produced: ${clusters.length} (Counts: ${clusters.map((c: any) => c.orders.length).join(', ')})`
    );

    // 5. Assign drivers to clusters
    const assignments = await this.assignmentService.assignDriversToClusters(
      availableDrivers,
      clusters,
      facilityLocation
    );

    console.log(`🔍 [AI DEBUG] 4. Bucket=${activeBucket.key} -> Assignments produced: ${assignments.length}`, assignments);

    const bucketPlans = [{ bucket: activeBucket, clusters, assignments }];

    const totalAssignments = bucketPlans.reduce((sum, bp) => sum + bp.assignments.length, 0);
    if (totalAssignments === 0) {
      throw new BadRequestException('Không thể phân bổ tài xế cho các cụm đơn hàng');
    }

    // If preview mode is requested, return the calculated routes and assignments WITHOUT saving anything to DB
    if (preview) {
      const previewRoutes: any[] = [];
      let routeIndex = 1;

      for (const { bucket, clusters, assignments } of bucketPlans) {
        for (const assignment of assignments) {
          const driver = availableDrivers.find((d) => d.id === assignment.driverId);
          const cluster = clusters[assignment.clusterId] || clusters.find((c: any) => c.id === assignment.clusterId);
          if (!driver || !cluster || !cluster.orders || cluster.orders.length === 0) continue;

          const sortedOrders = cluster.orders;
          const matrixSource = cluster.matrixSource || 'haversine';
          const { plannedDistanceKm, plannedDurationMin, distanceRule } =
            this.resolveClusterDistanceAndDuration(cluster, sortedOrders, facilityLocation, routeType);

          previewRoutes.push({
            id: `preview-${routeIndex}`,
            routeCode: `AI-GỢI Ý TUYẾN ${routeIndex}`,
            pickupShift: bucket.pickupShift,
            pickupShiftLabel: bucket.pickupShiftLabel,
            driver: {
              id: driver.id,
              fullName: driver.fullName,
              phoneNumber: driver.phone,
              position: driver.position,
            },
            plannedDistanceKm,
            plannedDurationMin,
            matrixSource,
            distanceRule,
            totalStops: sortedOrders.length,
            orders: sortedOrders.map((o: any, sIdx: number) => {
              const isReturnDelivery = o.status === OrderStatus.RETURNING;
              const isPickup = !isReturnDelivery && isPickupOrderStatus(o.status);
              return {
                id: o.id,
                trackingNumber: o.trackingNumber,
                recipientName: isReturnDelivery ? o.senderName : o.recipientName,
                senderName: o.senderName,
                address: isReturnDelivery
                  ? `[HOÀN TRẢ NGƯỜI GỬI] ${o.pickupAddressText || 'Địa chỉ người gửi'}`
                  : (isPickup ? o.pickupAddressText : o.deliveryAddressText) || 'Địa chỉ',
                type: isPickup ? 'PICKUP' : 'DELIVERY',
                status: o.status,
                scheduledPickupAt: o.scheduledPickupAt ?? null,
                sequence: sIdx + 1,
              };
            }),
          });
          routeIndex++;
        }
      }

      const totalDistanceKm = Number(
        previewRoutes
          .reduce((acc: number, r: any) => acc + Number(r?.plannedDistanceKm || 0), 0)
          .toFixed(2)
      );
      const totalDurationMin = previewRoutes.reduce(
        (acc: number, r: any) => acc + Number(r?.plannedDurationMin || 0),
        0
      );

      return {
        isPreview: true,
        routes: previewRoutes,
        totalOrders: targetOrders.length,
        totalRoutes: previewRoutes.length,
        totalDistanceKm,
        totalDurationMin,
      };
    }

    const createdRoutes: any[] = [];
    let totalOptimizationDistanceKm = 0;
    let totalOptimizationDurationMin = 0;

    // 5b. Create a single RouteOptimization record for the entire AI Optimization session
    const optimization = await prisma.routeOptimization.create({
      data: {
        algorithmName: 'KMeans + Hungarian + GeneticAlgorithm',
        inputShipmentCount: targetOrders.length,
        outputRouteCount: 0,
        optimizationStatus: 'SUCCESS',
      },
    });

    // 6. Run the routing logic for each bucket, assigned driver and cluster
    for (const { bucket, clusters, assignments } of bucketPlans) {
      for (const assignment of assignments) {
      const driver = availableDrivers.find((d) => d.id === assignment.driverId);
      const cluster = clusters[assignment.clusterId] || clusters.find((c: any) => c.id === assignment.clusterId);

      if (!driver || !cluster || !cluster.orders || cluster.orders.length === 0) continue;

      let activeAssignment = driver.assignments?.find((a) => a.isActive);

      if (!activeAssignment) {
        let vehicle = await prisma.vehicle.findFirst({
          where: { assignedFacilityId: facilityId, operatingStatus: 'ACTIVE' },
        });
        if (!vehicle) {
          vehicle = await prisma.vehicle.findFirst({
            where: { operatingStatus: 'ACTIVE' },
          });
        }
        if (!vehicle) {
          vehicle = await prisma.vehicle.findFirst();
        }

        if (vehicle) {
          activeAssignment = (await prisma.driverVehicleAssignment.create({
            data: {
              driverId: driver.id,
              vehicleId: vehicle.id,
              assignedFrom: new Date(),
              isActive: true,
            },
            include: {
              driver: true,
              vehicle: true,
            },
          })) as any;
          if (activeAssignment) {
            driver.assignments = [...(driver.assignments || []), activeAssignment as any];
          }
        }
      }

      const sortedOrders = cluster.orders;

      // Lấy km và phút chuẩn hóa theo Cách 1 từ ma trận Goong/VRP (hoặc fallback helper)
      const { plannedDistanceKm, plannedDurationMin } = this.resolveClusterDistanceAndDuration(
        cluster,
        sortedOrders,
        facilityLocation,
        routeType
      );

      // Bảo vệ song song: khóa advisory theo orderId (theo thứ tự tăng dần tránh deadlock)
      // để đồng bộ với OrderService.updateOrder / cancelOrder / updateStatus trên đơn CREATED.
      const createdRoute = await prisma.$transaction(async (tx) => {
        const sortedLockIds: string[] = Array.from(
          new Set<string>(sortedOrders.map((o: any) => String(o.id)))
        ).sort();
        for (const oid of sortedLockIds) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${oid}))`;
        }

        const freshOrderRows = await tx.order.findMany({
          where: { id: { in: sortedLockIds } },
        });
        const freshOrderMap = new Map(freshOrderRows.map((fo) => [fo.id, fo]));

        const eligibleOrders = sortedOrders
          .map((o: any) => freshOrderMap.get(o.id))
          .filter((fo: any): fo is NonNullable<typeof fo> => {
            if (!fo) return false;
            const isValidDelivery =
              fo.status === OrderStatus.AT_HUB ||
              (routeType === 'DELIVERY' &&
                fo.status === OrderStatus.RETURNING &&
                fo.originFacilityId === facilityId);
            const isValidPickup =
              fo.pickupType === 'PICKUP' &&
              (fo.status === OrderStatus.CREATED || fo.status === OrderStatus.READY_FOR_PICKUP);
            return isValidDelivery || isValidPickup;
          });

        if (eligibleOrders.length === 0) {
          return null;
        }

        const routeCode = `RT-${Date.now().toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
        const route = await tx.route.create({
          data: {
            routeCode,
            driverVehicleAssignmentId: activeAssignment?.id || null,
            startFacilityId: facilityId,
            endFacilityId: facilityId,
            optimizationId: optimization.id,
            plannedDistanceKm,
            plannedDurationMin,
            totalStops: eligibleOrders.length,
            status: 'PLANNED',
          },
        });

        const taskCode = `TSK-${Date.now().toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
        await tx.dispatchTask.create({
          data: {
            taskCode,
            routeId: route.id,
            assignedBy: creatorId || driver.userId,
            assignedTo: driver.id,
            taskType: 'ASSIGN_ROUTE',
            priority: 1,
            status: 'PENDING',
          },
        });

        const orderIds: string[] = eligibleOrders.map((o: any) => String(o.id));
        const allPackages = await tx.package.findMany({
          where: { orderId: { in: orderIds } },
        });

        const existingShipmentPackages = await tx.shipmentPackage.findMany({
          where: { packageId: { in: allPackages.map((p) => p.id) } },
          select: { packageId: true },
        });
        const assignedPkgIds = new Set(existingShipmentPackages.map((sp) => sp.packageId));

        const packagesByOrderId = new Map<string, typeof allPackages>();
        for (const pkg of allPackages) {
          if (!packagesByOrderId.has(pkg.orderId)) {
            packagesByOrderId.set(pkg.orderId, []);
          }
          packagesByOrderId.get(pkg.orderId)!.push(pkg);
        }

        const pickupOrderIds: string[] = [];
        const deliveryOrderIds: string[] = [];
        const historyData: any[] = [];
        const shipmentPackagesData: any[] = [];

        let sequenceIndex = 1;
        for (const order of eligibleOrders) {
          const shipmentCode = `SH-${Date.now().toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
          const originFacId = order.originFacilityId || facilityId;
          const destFacId = order.destinationFacilityId || facilityId;

          const shipment = await tx.shipment.create({
            data: {
              shipmentCode,
              status: 'ASSIGNED',
              routeId: route.id,
              originFacilityId: originFacId,
              destinationFacilityId: destFacId,
              createdBy: creatorId || null,
            },
          });

          if (originFacId && destFacId && originFacId !== destFacId) {
            await tx.shipmentTransfer.create({
              data: {
                shipmentId: shipment.id,
                fromFacilityId: originFacId,
                toFacilityId: destFacId,
                status: TransferStatus.PENDING,
              },
            });
          }

          const isReturnDelivery = order.status === OrderStatus.RETURNING;
          const isPickup = !isReturnDelivery && order.status !== OrderStatus.AT_HUB;
          const nextStatus = isReturnDelivery
            ? OrderStatus.RETURNING
            : isPickup
              ? OrderStatus.PICKUP_ASSIGNED
              : OrderStatus.READY_FOR_DISPATCH;

          if (isPickup) {
            pickupOrderIds.push(order.id);
          } else if (!isReturnDelivery) {
            deliveryOrderIds.push(order.id);
          }

          const routeStop = await tx.routeStop.create({
            data: {
              routeId: route.id,
              shipmentId: shipment.id,
              orderId: order.id,
              stopType: isPickup ? 'PICKUP' : 'DELIVERY',
              sequence: sequenceIndex++,
              addressSnapshot: isReturnDelivery
                ? `[HOÀN TRẢ NGƯỜI GỬI] ${order.pickupAddressText || 'Địa chỉ người gửi'}`
                : (isPickup ? order.pickupAddressText : order.deliveryAddressText) || 'Unknown Address',
              latitude: ((isPickup || isReturnDelivery) ? order.pickupLatitude : order.deliveryLatitude) || facilityLocation.lat,
              longitude: ((isPickup || isReturnDelivery) ? order.pickupLongitude : order.deliveryLongitude) || facilityLocation.lng,
              status: 'PENDING',
            },
          });

          await tx.trackingEvent.create({
            data: {
              shipmentId: shipment.id,
              routeStopId: routeStop.id,
              eventType: 'DRIVER_ASSIGNED',
              description: isPickup
                ? `Đơn hàng đã được bưu cục phân công tài xế đến lấy hàng`
                : isReturnDelivery
                  ? `Đơn hàng hoàn trả đã được bưu cục phân công tài xế giao trả về người gửi`
                  : `Đơn hàng đã được bưu cục phân công tài xế giao hàng`,
              latitude: facilityLocation.lat,
              longitude: facilityLocation.lng,
              createdBy: creatorId || null,
            },
          });

          const orderPkgs = packagesByOrderId.get(order.id) || [];
          for (const pkg of orderPkgs) {
            if (!assignedPkgIds.has(pkg.id)) {
              shipmentPackagesData.push({
                shipmentId: shipment.id,
                packageId: pkg.id,
              });
              assignedPkgIds.add(pkg.id);
            }
          }

          historyData.push({
            orderId: order.id,
            status: nextStatus,
            changedByUserId: creatorId || null,
            reason: isPickup
              ? `Đơn hàng đã được bưu cục tiếp nhận và phân công tài xế đến lấy hàng (Chuyến ${routeCode}${bucket.pickupShiftLabel ? ` · ${bucket.pickupShiftLabel}` : ''})`
              : isReturnDelivery
                ? `Đơn hàng hoàn trả đã được phân công tài xế giao trả tận nơi cho người gửi (Chuyến ${routeCode})`
                : `Đơn hàng đã được bưu cục phân loại vào khu vực giao hàng, sẵn sàng xuất kho đi giao (Chuyến ${routeCode})`,
          });
        }

        if (shipmentPackagesData.length > 0) {
          await tx.shipmentPackage.createMany({
            data: shipmentPackagesData,
            skipDuplicates: true,
          });
        }

        if (pickupOrderIds.length > 0) {
          await tx.order.updateMany({
            where: {
              id: { in: pickupOrderIds },
              status: { in: [OrderStatus.CREATED, OrderStatus.READY_FOR_PICKUP] },
              pickupType: 'PICKUP',
            },
            data: { status: OrderStatus.PICKUP_ASSIGNED },
          });
        }
        if (deliveryOrderIds.length > 0) {
          await tx.order.updateMany({
            where: {
              id: { in: deliveryOrderIds },
              status: OrderStatus.AT_HUB,
            },
            data: { status: OrderStatus.READY_FOR_DISPATCH },
          });
        }

        if (historyData.length > 0) {
          await tx.orderStatusHistory.createMany({ data: historyData });
        }

        return route;
      });

      if (createdRoute) {
        totalOptimizationDistanceKm += plannedDistanceKm;
        totalOptimizationDurationMin += plannedDurationMin;
        createdRoutes.push(createdRoute);
      }
      }
    }

    // 7. Update the RouteOptimization log with final output route count
    await prisma.routeOptimization.update({
      where: { id: optimization.id },
      data: {
        outputRouteCount: createdRoutes.length,
      },
    });

    getTrackingGateway()?.broadcastRoutesUpdated();
    return createdRoutes;
  }

  /**
   * Fetch all routes based on optional filters.
   */
  private async readRouteLiveGps(routeId: string, routeStatus: RouteStatus | string) {
    if (routeStatus !== RouteStatus.IN_PROGRESS && routeStatus !== RouteStatus.ASSIGNED) {
      return null;
    }
    try {
      const { redis } = await import('../../config/redis.js');
      if (!redis.isOpen) return null;
      const gpsDataStr = await redis.get(`driver:location:${routeId}`);
      return gpsDataStr ? JSON.parse(gpsDataStr) : null;
    } catch {
      return null;
    }
  }

  private async clearRouteLiveGps(routeId: string): Promise<void> {
    await clearRouteLiveGpsById(routeId);
  }

  /**
   * Populate real-time GPS coordinates only for active/assigned routes
   */
  public async getAllRoutes(filters: { status?: any; facilityId?: string; driverId?: string }) {
    const expiredHandoffCount = await prisma.route.count({
      where: {
        status: RouteStatus.IN_PROGRESS,
        incidentFallbackDeadlineAt: { lte: new Date() },
      },
    });
    if (expiredHandoffCount > 0) {
      await this.processExpiredExpressIncidentFallbacks().catch((err) => {
        console.warn('[RoutingService] processExpiredExpressIncidentFallbacks error:', err);
      });
    }

    const facilitySelect = {
      id: true,
      facilityCode: true,
      facilityName: true,
      address: {
        select: {
          addressLine1: true,
          latitude: true,
          longitude: true,
        },
      },
    } as const;
    const stopOrderSelect = {
      id: true,
      customerId: true,
      orderCode: true,
      status: true,
      receiverName: true,
      receiverPhone: true,
      estimatedCodAmount: true,
      estimatedShippingFee: true,
      estimatedInsuranceFee: true,
      service: { select: { serviceCode: true } },
      customer: { select: { fullName: true, phone: true, companyName: true } },
      pickupAddress: {
        select: {
          customerAddresses: {
            select: {
              customerId: true,
              contactName: true,
              contactPhone: true,
            },
          },
        },
      },
      originFacility: { select: facilitySelect },
      destinationFacility: { select: facilitySelect },
      payment: {
        select: {
          feePayer: true,
          shippingPaymentTiming: true,
          paymentMethod: true,
          paymentStatus: true,
          shippingPaymentStatus: true,
          codCollectionStatus: true,
          shippingCollectionStatus: true,
          finalShippingFee: true,
          finalInsuranceFee: true,
          finalCodAmount: true,
          actualCodCollected: true,
          actualShippingCollected: true,
          expressReturnShippingFee: true,
          expressReturnShippingCollected: true,
          expressReturnCollectionStatus: true,
        },
      },
    } as const;

    const andFilters: any[] = [];
    if (filters.status) {
      andFilters.push({ status: filters.status });
    }
    if (filters.facilityId) {
      andFilters.push({
        OR: [
          { startFacilityId: filters.facilityId },
          { endFacilityId: filters.facilityId },
        ],
      });
    }
    if (filters.driverId) {
      andFilters.push({
        OR: [
          { driverVehicleAssignment: { driverId: filters.driverId } },
          { driverVehicleAssignment: { driver: { userId: filters.driverId } } },
        ],
      });
    }
    const where: any = andFilters.length > 0 ? { AND: andFilters } : {};

    const routes = await prisma.route.findMany({
      where,
      include: {
        startFacility: { select: facilitySelect },
        endFacility: { select: facilitySelect },
        adjustmentLogs: {
          orderBy: { adjustedAt: 'desc' },
          select: {
            id: true,
            adjustmentType: true,
            reason: true,
            adjustedAt: true,
            oldDriverId: true,
          },
        },
        driverVehicleAssignment: {
          include: {
            driver: {
              select: {
                id: true,
                employeeCode: true,
                fullName: true,
                phone: true,
              },
            },
            vehicle: {
              select: {
                id: true,
                vehicleCode: true,
                plateNumber: true,
              },
            },
          },
        },
        stops: {
          include: {
            facility: { select: facilitySelect },
            order: { select: stopOrderSelect },
            shipment: {
              include: {
                shipmentPackages: {
                  include: {
                    package: {
                      include: {
                        order: { select: stopOrderSelect },
                      },
                    },
                  },
                },
                warehouseScans: {
                  include: {
                    toteBag: {
                      select: {
                        id: true,
                        toteCode: true,
                        zoneCode: true,
                        status: true,
                      },
                    },
                  },
                },
                shipmentTransfers: true,
              },
            },
          },
          orderBy: {
            sequence: 'asc',
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    // Load Driver A contact for Express street incident handoff routes (no extra query for normal routes)
    const handoffContacts = await this.loadHandoffDriverContactsByRouteIds(
      routes.map((r) => r.incidentHandoffFromRouteId)
    );

    // Populate real-time GPS coordinates from Redis only for active/assigned routes
    return await Promise.all(
      routes.map(async (route) => {
        const currentGpsLocation = await this.readRouteLiveGps(route.id, route.status);
        const handoffContact = route.incidentHandoffFromRouteId
          ? handoffContacts.get(route.incidentHandoffFromRouteId) ?? null
          : null;
        return enrichRouteStopsWithContact(
          {
            ...route,
            currentGpsLocation,
          },
          handoffContact
        );
      })
    );
  }

  private async loadHandoffDriverContactsByRouteIds(
    sourceRouteIds: Array<string | null | undefined>
  ): Promise<Map<string, HandoffDriverContact>> {
    const uniqueIds = Array.from(
      new Set(sourceRouteIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
    );
    const result = new Map<string, HandoffDriverContact>();
    if (uniqueIds.length === 0) return result;

    const sourceRoutes = await prisma.route.findMany({
      where: { id: { in: uniqueIds } },
      select: {
        id: true,
        driverVehicleAssignment: {
          select: {
            driver: {
              select: {
                fullName: true,
                phone: true,
              },
            },
          },
        },
      },
    });

    for (const sr of sourceRoutes) {
      const driver = sr.driverVehicleAssignment?.driver;
      if (driver) {
        result.set(sr.id, {
          name: driver.fullName,
          phone: driver.phone,
        });
      }
    }
    return result;
  }

  /**
   * Fetch a route by ID, including its stops, driver info, and current real-time location from Redis.
   */
  public async getRouteDetail(routeId: string, requester?: RouteRequester) {
    const facilitySelect = {
      id: true,
      facilityCode: true,
      facilityName: true,
      address: {
        select: {
          addressLine1: true,
          latitude: true,
          longitude: true,
        },
      },
    } as const;
    const stopOrderSelect = {
      id: true,
      customerId: true,
      orderCode: true,
      status: true,
      receiverName: true,
      receiverPhone: true,
      deliveryAddressText: true,
      pickupAddressText: true,
      estimatedCodAmount: true,
      estimatedShippingFee: true,
      estimatedInsuranceFee: true,
      service: { select: { serviceCode: true } },
      customer: { select: { fullName: true, phone: true, companyName: true } },
      pickupAddress: {
        select: {
          customerAddresses: {
            select: {
              customerId: true,
              contactName: true,
              contactPhone: true,
            },
          },
        },
      },
      originFacility: { select: facilitySelect },
      destinationFacility: { select: facilitySelect },
      payment: {
        select: {
          feePayer: true,
          shippingPaymentTiming: true,
          paymentMethod: true,
          paymentStatus: true,
          shippingPaymentStatus: true,
          codCollectionStatus: true,
          shippingCollectionStatus: true,
          finalShippingFee: true,
          finalInsuranceFee: true,
          finalCodAmount: true,
          actualCodCollected: true,
          actualShippingCollected: true,
          expressReturnShippingFee: true,
          expressReturnShippingCollected: true,
          expressReturnCollectionStatus: true,
        },
      },
    } as const;

    const route = await prisma.route.findUnique({
      where: { id: routeId },
      include: {
        startFacility: { select: facilitySelect },
        endFacility: { select: facilitySelect },
        adjustmentLogs: {
          orderBy: { adjustedAt: 'desc' },
          select: {
            id: true,
            adjustmentType: true,
            reason: true,
            adjustedAt: true,
            oldDriverId: true,
          },
        },
        driverVehicleAssignment: {
          include: {
            driver: {
              select: {
                id: true,
                userId: true,
                employeeCode: true,
                fullName: true,
                phone: true,
              },
            },
            vehicle: {
              select: {
                id: true,
                vehicleCode: true,
                plateNumber: true,
              },
            },
          },
        },
        stops: {
          include: {
            facility: { select: facilitySelect },
            order: { select: stopOrderSelect },
            shipment: {
              include: {
                shipmentPackages: {
                  include: {
                    package: {
                      include: {
                        order: { select: stopOrderSelect },
                      },
                    },
                  },
                },
                warehouseScans: {
                  include: {
                    toteBag: {
                      select: {
                        id: true,
                        toteCode: true,
                        zoneCode: true,
                        status: true,
                      },
                    },
                  },
                },
                shipmentTransfers: true,
              },
            },
          },
          orderBy: {
            sequence: 'asc',
          },
        },
      },
    });

    if (!route) {
      throw new NotFoundException('Không tìm thấy thông tin lộ trình');
    }

    if (requester && !isRouteOwnerOrPrivileged(route, requester)) {
      throw new ForbiddenException('Bạn không có quyền xem lộ trình của tài xế khác');
    }

    const currentGpsLocation = await this.readRouteLiveGps(routeId, route.status);
    const handoffContacts = await this.loadHandoffDriverContactsByRouteIds([
      route.incidentHandoffFromRouteId,
    ]);
    const handoffContact = route.incidentHandoffFromRouteId
      ? handoffContacts.get(route.incidentHandoffFromRouteId) ?? null
      : null;

    return enrichRouteStopsWithContact(
      {
        ...route,
        currentGpsLocation,
      },
      handoffContact
    );
  }

  /**
   * Xóa sạch các tuyến đường theo danh sách routeIds theo đúng thứ tự khóa ngoại (bao gồm DeliveryProof).
   */
  private async cleanupRoutesByIds(routeIds: string[]) {
    if (routeIds.length === 0) return;

    await prisma.deliveryProof.deleteMany({
      where: {
        routeStop: {
          routeId: { in: routeIds },
        },
      },
    });
    await prisma.dispatchTask.deleteMany({ where: { routeId: { in: routeIds } } });
    await prisma.routeAdjustmentLog.deleteMany({ where: { routeId: { in: routeIds } } });
    await prisma.routeStop.deleteMany({ where: { routeId: { in: routeIds } } });

    const shipments = await prisma.shipment.findMany({
      where: { routeId: { in: routeIds } },
      select: { id: true },
    });
    const shipmentIds = shipments.map((s) => s.id);
    if (shipmentIds.length > 0) {
      await prisma.deliveryProof.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
      await prisma.shipmentPackage.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
      await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
      await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
      await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
    }

    await prisma.route.deleteMany({ where: { id: { in: routeIds } } });
  }

  /**
   * Chỉ reset các tuyến đang ở trạng thái PLANNED (chưa tài xế nào chạy) trước khi áp dụng phương án AI mới,
   * tuyệt đối giữ nguyên các tuyến IN_PROGRESS / COMPLETED cùng ảnh minh chứng (DeliveryProof) và lịch sử đơn.
   */
  private async resetPlannedRoutesForFacility(facilityId: string, routeType: string = 'ALL') {
    const validFacilityId = facilityId?.trim();
    if (!validFacilityId) return;

    const targetStopTypes: RouteStopType[] =
      routeType === 'PICKUP'
        ? [RouteStopType.PICKUP]
        : routeType === 'DELIVERY'
        ? [RouteStopType.DELIVERY]
        : [RouteStopType.PICKUP, RouteStopType.DELIVERY];

    const plannedRoutes = await prisma.route.findMany({
      where: {
        startFacilityId: validFacilityId,
        status: RouteStatus.PLANNED,
        routeCode: { notIn: ['RTE_1000', 'RTE_1001', 'RTE_1002', 'RTE_1003', 'RTE_1004'] },
        NOT: { routeCode: { startsWith: 'RTE-EXP-' } },
        stops: {
          some: {
            stopType: { in: targetStopTypes },
          },
        },
      },
      select: {
        id: true,
        stops: {
          select: {
            orderId: true,
            stopType: true,
          },
        },
      },
    });

    if (plannedRoutes.length === 0) return;

    const plannedPickupOrderIds: string[] = [];
    const plannedDeliveryOrderIds: string[] = [];
    for (const r of plannedRoutes) {
      for (const s of r.stops) {
        if (!s.orderId) continue;
        if (s.stopType === RouteStopType.PICKUP) plannedPickupOrderIds.push(s.orderId);
        if (s.stopType === RouteStopType.DELIVERY) plannedDeliveryOrderIds.push(s.orderId);
      }
    }

    if (plannedPickupOrderIds.length > 0) {
      await prisma.order.updateMany({
        where: {
          id: { in: Array.from(new Set(plannedPickupOrderIds)) },
          status: OrderStatus.PICKUP_ASSIGNED,
        },
        data: { status: OrderStatus.READY_FOR_PICKUP },
      });
    }

    if (plannedDeliveryOrderIds.length > 0) {
      await prisma.order.updateMany({
        where: {
          id: { in: Array.from(new Set(plannedDeliveryOrderIds)) },
          status: OrderStatus.READY_FOR_DISPATCH,
        },
        data: { status: OrderStatus.AT_HUB },
      });
    }

    await this.cleanupRoutesByIds(plannedRoutes.map((r) => r.id));
  }

  /**
   * DEV UTILITY: Resets AI route optimization test data for a facility, restoring original order statuses.
   */
  public async resetFacilityAi(facilityId?: string) {
    // 1. Reset test orders back to original state
    const validFacilityId = facilityId && typeof facilityId === 'string' && facilityId.trim().length > 0 ? facilityId.trim() : null;

    // 1. Reset status of orders accurately based on whether they are Pickup or Delivery orders
    if (validFacilityId) {
      // Delivery orders waiting for last-mile delivery at destination facility -> Reset to AT_HUB
      await prisma.order.updateMany({
        where: {
          destinationFacilityId: validFacilityId,
          status: { in: [OrderStatus.READY_FOR_DISPATCH, OrderStatus.PICKUP_ASSIGNED, OrderStatus.PICKING, OrderStatus.PICKED_UP, OrderStatus.IN_TRANSIT, OrderStatus.OUT_FOR_DELIVERY] },
        },
        data: { status: OrderStatus.AT_HUB },
      });

      // Pickup orders waiting for pickup at origin facility -> Reset to READY_FOR_PICKUP
      await prisma.order.updateMany({
        where: {
          originFacilityId: validFacilityId,
          destinationFacilityId: { not: validFacilityId },
          status: { in: [OrderStatus.READY_FOR_DISPATCH, OrderStatus.PICKUP_ASSIGNED, OrderStatus.PICKING, OrderStatus.PICKED_UP, OrderStatus.IN_TRANSIT, OrderStatus.OUT_FOR_DELIVERY] },
        },
        data: { status: OrderStatus.READY_FOR_PICKUP },
      });
    } else {
      // Global reset fallback: reset all delivery orders in-transit back to AT_HUB
      await prisma.order.updateMany({
        where: {
          status: { in: [OrderStatus.READY_FOR_DISPATCH, OrderStatus.PICKUP_ASSIGNED, OrderStatus.PICKING, OrderStatus.PICKED_UP, OrderStatus.IN_TRANSIT, OrderStatus.OUT_FOR_DELIVERY] },
        },
        data: { status: OrderStatus.AT_HUB },
      });
    }

    // 2. Find routes created for this facility (excluding base seed routes RTE_1000 to RTE_1004)
    const routeWhere: any = validFacilityId
      ? { startFacilityId: validFacilityId }
      : {};

    const routesToDelete = await prisma.route.findMany({
      where: {
        ...routeWhere,
        routeCode: { notIn: ['RTE_1000', 'RTE_1001', 'RTE_1002', 'RTE_1003', 'RTE_1004'] },
      },
      select: { id: true },
    });

    const routeIds = routesToDelete.map((r) => r.id);

    if (routeIds.length > 0) {
      await this.cleanupRoutesByIds(routeIds);
    }

    // Clean up RouteOptimization records
    await prisma.routeOptimization.deleteMany({});

    // Clean up order status history entries generated by AI routing or transit/delivery statuses
    await prisma.orderStatusHistory.deleteMany({
      where: {
        OR: [
          {
            status: {
              in: [
                OrderStatus.READY_FOR_DISPATCH,
                OrderStatus.PICKUP_ASSIGNED,
                OrderStatus.PICKING,
                OrderStatus.PICKED_UP,
                OrderStatus.IN_TRANSIT,
                OrderStatus.OUT_FOR_DELIVERY,
              ],
            },
          },
          { reason: { contains: 'Đơn hàng được AI phân bổ' } },
          { reason: { contains: 'bưu cục tiếp nhận và phân công tài xế' } },
          { reason: { contains: 'bưu cục phân loại vào khu vực giao hàng' } },
          { reason: { contains: 'Tài xế' } },
        ],
      },
    });

    getTrackingGateway()?.broadcastRoutesUpdated();

    return {
      resetOrdersCount: 80,
      deletedRoutesCount: routeIds.length,
    };
  }

  /**
   * Confirm Tote Scan & Start Route Execution (Transition Route -> IN_PROGRESS and Orders -> OUT_FOR_DELIVERY)
   */
  public async confirmRouteStart(
    routeId: string,
    userId?: string,
    options?: { isAdminOrStaff?: boolean }
  ) {
    // Check if routeId is a valid UUID format before querying by id
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const isUuid = uuidRegex.test(routeId);

    const route = await prisma.route.findFirst({
      where: isUuid
        ? { OR: [{ id: routeId }, { routeCode: routeId }] }
        : { routeCode: routeId },
      include: {
        driverVehicleAssignment: {
          select: {
            driver: {
              select: { userId: true },
            },
          },
        },
      },
    });

    if (!route) {
      throw new NotFoundException('Không tìm thấy lộ trình / sọt hàng này');
    }

    const assignedDriverUserId = route.driverVehicleAssignment?.driver?.userId;
    if (!options?.isAdminOrStaff && userId && assignedDriverUserId && assignedDriverUserId !== userId) {
      throw new ForbiddenException(
        'Chuyến xe này được phân công cho tài xế khác. Bạn không thể quét nhận chuyến hoặc sọt của tài xế khác.'
      );
    }

    // Collect order IDs linked to shipments and stops of this route
    const stops = await prisma.routeStop.findMany({
      where: { routeId: route.id },
      select: {
        orderId: true,
        shipment: {
          include: {
            shipmentPackages: {
              include: {
                package: {
                  select: { orderId: true },
                },
              },
            },
          },
        },
      },
    });

    const orderIds: string[] = [];
    for (const stop of stops) {
      if (stop.orderId) {
        orderIds.push(stop.orderId);
      }
      if (stop.shipment?.shipmentPackages) {
        for (const sp of stop.shipment.shipmentPackages) {
          if (sp.package?.orderId) {
            orderIds.push(sp.package.orderId);
          }
        }
      }
    }

    // Fallback: If orderIds is empty, match orders by originFacilityId or packages currentFacilityId
    if (orderIds.length === 0 && route.startFacilityId) {
      const facilityOrders = await prisma.order.findMany({
        where: {
          OR: [
            { originFacilityId: route.startFacilityId },
            { package: { currentFacilityId: route.startFacilityId } },
          ],
          status: { in: [OrderStatus.READY_FOR_DISPATCH, OrderStatus.PICKUP_ASSIGNED] },
        },
        select: { id: true },
        take: route.totalStops || 50,
      });
      facilityOrders.forEach(o => orderIds.push(o.id));
    }


    // Always assign/re-assign driverVehicleAssignment to the driver who scanned and started this route
    let assignmentId = route.driverVehicleAssignmentId;
    if (userId) {
      const staff = await prisma.staff.findFirst({ where: { userId } });
      if (staff) {
        let assignment = await prisma.driverVehicleAssignment.findFirst({
          where: { driverId: staff.id, isActive: true },
        });
        if (!assignment) {
          const vehicle = (await prisma.vehicle.findFirst({ where: { operatingStatus: 'ACTIVE' } }))
            || (await prisma.vehicle.findFirst());
          if (vehicle) {
            assignment = await prisma.driverVehicleAssignment.create({
              data: {
                driverId: staff.id,
                vehicleId: vehicle.id,
                assignedFrom: new Date(),
                isActive: true,
              },
            });
          }
        }
        if (assignment) {
          assignmentId = assignment.id;
        }
      }
    }


    // Update Route status to IN_PROGRESS
    const updatedRoute = await prisma.route.update({
      where: { id: route.id },
      data: {
        status: 'IN_PROGRESS',
        actualStartAt: new Date(),
        ...(assignmentId ? { driverVehicleAssignmentId: assignmentId } : {}),
      },
    });


    await prisma.routeStop.updateMany({
      where: { routeId: route.id, status: 'PENDING' },
      data: { status: RouteStopStatus.ARRIVED },
    });

    // Update related orders status: PICKING for pickup orders, OUT_FOR_DELIVERY for delivery orders


    if (orderIds.length > 0) {
      const uniqueOrderIds = Array.from(new Set(orderIds));
      const ordersToUpdate = await prisma.order.findMany({
        where: { id: { in: uniqueOrderIds } },
        select: { id: true, status: true },
      });

      const pickupOrderIds: string[] = [];
      const deliveryOrderIds: string[] = [];
      const returningDeliveryOrderIds: string[] = [];

      ordersToUpdate.forEach((o) => {
        if (
          o.status === OrderStatus.READY_FOR_PICKUP ||
          o.status === OrderStatus.PICKUP_ASSIGNED
        ) {
          pickupOrderIds.push(o.id);
        } else if (o.status === OrderStatus.RETURNING) {
          returningDeliveryOrderIds.push(o.id);
        } else if (
          o.status !== OrderStatus.OUT_FOR_DELIVERY &&
          o.status !== OrderStatus.DELIVERED &&
          o.status !== OrderStatus.COMPLETED &&
          o.status !== OrderStatus.DELIVERY_FAILED &&
          o.status !== OrderStatus.RETURNED &&
          o.status !== OrderStatus.PICK_FAILED &&
          o.status !== OrderStatus.CANCELLED
        ) {
          deliveryOrderIds.push(o.id);
        }
      });

      const historyLogs: any[] = [];

      // Lấy thông tin tài xế và phương tiện giao hàng
      const routeWithDriver = await prisma.route.findUnique({
        where: { id: route.id },
        include: {
          driverVehicleAssignment: {
            include: {
              driver: { include: { user: true } },
              vehicle: true,
            },
          },
        },
      });

      const driverStaff = routeWithDriver?.driverVehicleAssignment?.driver;
      const driverVehicle = routeWithDriver?.driverVehicleAssignment?.vehicle;
      const driverName = driverStaff?.fullName || driverStaff?.user?.username || 'giao hàng';
      const driverPhone = driverStaff?.phone || '';
      const driverPhoneStr = driverPhone ? ` (${driverPhone})` : '';
      const vehiclePlateStr = driverVehicle?.plateNumber ? ` [${driverVehicle.plateNumber}]` : '';

      // Update Pickup Orders to OrderStatus.PICKING ("SHIPPER ĐANG ĐẾN LẤY HÀNG")
      if (pickupOrderIds.length > 0) {
        await prisma.order.updateMany({
          where: { id: { in: pickupOrderIds } },
          data: { status: OrderStatus.PICKING },
        });

        pickupOrderIds.forEach((orderId) => {
          historyLogs.push({
            orderId,
            status: OrderStatus.PICKING,
            changedByUserId: userId || null,
            reason: `Shipper ${driverName}${driverPhoneStr}${vehiclePlateStr} đang di chuyển đến địa chỉ người gửi để lấy hàng. Vui lòng chú ý điện thoại!`,
          });
        });
      }

      // Update Delivery Orders to OrderStatus.OUT_FOR_DELIVERY ("ĐANG GIAO HÀNG ĐẾN BẠN")
      if (deliveryOrderIds.length > 0) {
        await prisma.order.updateMany({
          where: { id: { in: deliveryOrderIds } },
          data: { status: OrderStatus.OUT_FOR_DELIVERY },
        });

        deliveryOrderIds.forEach((orderId) => {
          historyLogs.push({
            orderId,
            status: OrderStatus.OUT_FOR_DELIVERY,
            changedByUserId: userId || null,
            reason: `Shipper ${driverName}${driverPhoneStr}${vehiclePlateStr} đang trên đường giao hàng đến bạn. Vui lòng chú ý điện thoại để nhận hàng!`,
          });
        });
      }

      if (returningDeliveryOrderIds.length > 0) {
        returningDeliveryOrderIds.forEach((orderId) => {
          historyLogs.push({
            orderId,
            status: OrderStatus.RETURNING,
            changedByUserId: userId || null,
            reason: `Shipper ${driverName}${driverPhoneStr}${vehiclePlateStr} đang trên đường giao trả hàng hoàn về người gửi.`,
          });
        });
      }

      const dispatchedOrderIds = [...deliveryOrderIds, ...returningDeliveryOrderIds];
      if (dispatchedOrderIds.length > 0) {
        // Giải phóng zone khỏi kiện hàng đang đi giao / giao trả hoàn & chuyển sọt SEALED/OPEN sang LOADED nếu toàn bộ kiện trong sọt đã rời kho
        const deliveryPackages = await prisma.package.findMany({
          where: { orderId: { in: dispatchedOrderIds } },
          select: { id: true },
        });
        const deliveryPackageIds = deliveryPackages.map((p) => p.id);

        if (deliveryPackageIds.length > 0) {
          await prisma.package.updateMany({
            where: { id: { in: deliveryPackageIds } },
            data: { currentZoneId: null },
          });

          const relatedScans = await prisma.warehouseScan.findMany({
            where: {
              packageId: { in: deliveryPackageIds },
              toteBagId: { not: null },
              ...(route.startFacilityId ? { facilityId: route.startFacilityId } : {}),
              toteBag: {
                status: { in: [ToteStatus.SEALED, ToteStatus.OPEN] },
                ...(route.startFacilityId ? { facilityId: route.startFacilityId } : {}),
              },
            },
            select: { toteBagId: true },
          });

          const candidateToteIds = Array.from(
            new Set(relatedScans.map((s) => s.toteBagId).filter((id): id is string => Boolean(id)))
          );

          const DEPARTED_DELIVERY_STATUSES = new Set<OrderStatus>([
            OrderStatus.OUT_FOR_DELIVERY,
            OrderStatus.DELIVERED,
            OrderStatus.COMPLETED,
            OrderStatus.RETURNING,
            OrderStatus.RETURNED,
            OrderStatus.CANCELLED,
          ]);

          for (const toteId of candidateToteIds) {
            const toteScans = await prisma.warehouseScan.findMany({
              where: { toteBagId: toteId },
              select: {
                package: {
                  select: {
                    currentZoneId: true,
                    order: { select: { status: true } },
                  },
                },
              },
            });
            const hasRemainingInWarehouse = toteScans.some((ts) => {
              const ordStatus = ts.package?.order?.status;
              if (ordStatus && DEPARTED_DELIVERY_STATUSES.has(ordStatus)) {
                return false;
              }
              return ts.package?.currentZoneId !== null;
            });
            if (!hasRemainingInWarehouse) {
              await prisma.toteBag.updateMany({
                where: {
                  id: toteId,
                  status: { in: [ToteStatus.SEALED, ToteStatus.OPEN] },
                },
                data: { status: ToteStatus.LOADED },
              });
            }
          }
        }
      }

      if (historyLogs.length > 0) {
        await prisma.orderStatusHistory.createMany({ data: historyLogs as any });
      }
    }

    getTrackingGateway()?.broadcastRoutesUpdated();

    return updatedRoute;
  }

  /**
   * Confirm Route Complete & Liberate Driver for Next Assignment (POST /routes/:id/complete)
   */
  public async confirmRouteComplete(routeId: string, userId?: string) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const isUuid = uuidRegex.test(routeId);

    const route = await prisma.route.findFirst({
      where: isUuid
        ? { OR: [{ id: routeId }, { routeCode: routeId }] }
        : { routeCode: routeId },
      include: {
        stops: {
          include: {
            order: {
              select: {
                id: true,
                orderCode: true,
                status: true,
              },
            },
            shipment: {
              include: {
                shipmentPackages: {
                  include: {
                    package: {
                      select: {
                        order: {
                          select: {
                            id: true,
                            orderCode: true,
                            status: true,
                          },
                        },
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

    if (!route) {
      throw new NotFoundException('Không tìm thấy lộ trình / chuyến đi này');
    }

    // Chuyến Lấy hàng chặng cuối (PICKUP): bắt buộc xử lý xong tất cả điểm dừng và kho quét đủ các kiện lấy thành công (miễn đơn PICK_FAILED / stop FAILED)
    const hasLastMilePickupStops = route.stops.some(isLastMilePickupStop);
    if (hasLastMilePickupStops) {
      const { unfinishedOrderCodes, missingOrderCodes } = evaluatePickupRouteHandover(route.stops);
      if (unfinishedOrderCodes.length > 0) {
        throw new BadRequestException(
          `Chưa thể hoàn thành chuyến [${route.routeCode}] do còn ${unfinishedOrderCodes.length} điểm lấy hàng chưa xử lý xong: ${unfinishedOrderCodes.join(', ')}`
        );
      }
      if (missingOrderCodes.length > 0) {
        throw new BadRequestException(
          `Chưa thể hoàn thành chuyến [${route.routeCode}] do còn ${missingOrderCodes.length} đơn chưa được nhân viên kho quét nhập kho & phân loại: ${missingOrderCodes.join(', ')}`
        );
      }
    }

    // Chuyến Giao hàng chặng cuối (DELIVERY): bắt buộc xử lý hết các điểm dừng và mang các kiện DELIVERY_FAILED về bưu cục để kho quét nhận lại
    const hasLastMileDeliveryStops = route.stops.some(isLastMileDeliveryStop);
    if (hasLastMileDeliveryStops) {
      const { unfinishedOrderCodes, missingReturnOrderCodes } = evaluateDeliveryReturnHandover(route.stops);
      if (unfinishedOrderCodes.length > 0) {
        throw new BadRequestException(
          `Chưa thể hoàn thành chuyến [${route.routeCode}] do còn ${unfinishedOrderCodes.length} điểm giao hàng chưa hoàn tất: ${unfinishedOrderCodes.join(', ')}`
        );
      }
      if (missingReturnOrderCodes.length > 0) {
        throw new BadRequestException(
          `Chưa thể hoàn thành chuyến [${route.routeCode}] do còn ${missingReturnOrderCodes.length} kiện chưa được mang về bưu cục để nhân viên kho quét nhận lại: ${missingReturnOrderCodes.join(', ')}`
        );
      }
    }

    // 1. Mark active route stops as DEPARTED (giữ nguyên trạng thái FAILED và SKIPPED)
    await prisma.routeStop.updateMany({
      where: {
        routeId: route.id,
        status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
      },
      data: { status: RouteStopStatus.DEPARTED },
    });

    // 2. Mark Route status as COMPLETED
    const updatedRoute = await prisma.route.update({
      where: { id: route.id },
      data: {
        status: RouteStatus.COMPLETED,
        completedAt: new Date(),
      },
    });

    // 2b. Clear stale real-time GPS keys for this completed route (safe for other active routes)
    await this.clearRouteLiveGps(route.id);

    // 3. Liberate Driver Vehicle Assignment (set isActive = true)
    if (route.driverVehicleAssignmentId) {
      await prisma.driverVehicleAssignment.update({
        where: { id: route.driverVehicleAssignmentId },
        data: { isActive: true },
      });
    }

    // 4. Update Staff driver employmentStatus to ACTIVE if applicable
    if (userId) {
      const staffProfile = await prisma.staff.findFirst({ where: { userId } });
      if (staffProfile) {
        await prisma.staff.update({
          where: { id: staffProfile.id },
          data: { employmentStatus: DriverEmploymentStatus.ACTIVE },
        });
      }
    }

    getTrackingGateway()?.broadcastRoutesUpdated();

    return updatedRoute;
  }

  /**
   * Báo sự cố dừng tuyến giữa đường (POST /routes/:id/incident-stop).
   * - Case 1 (PICKUP): Trả các đơn chưa lấy về READY_FOR_PICKUP (không ghi PICK_FAILED), giữ đơn đã lấy chờ kho quét.
   *   Nếu chưa lấy được kiện nào (0 PICKED_UP), tự chốt COMPLETED + dọn GPS + giải phóng tài xế ngay.
   * - Case 2 (DELIVERY): Giữ nguyên OUT_FOR_DELIVERY (không tăng deliveryFailedCount), đánh dấu stop SKIPPED để kho
   *   quét nhận lại toàn bộ kiện trên xe (cả DELIVERY_FAILED lẫn kiện sự cố).
   */
  public async reportRouteIncidentStop(
    routeId: string,
    userId?: string,
    userRoles: string[] = [],
    reason?: string,
    dbClient: typeof prisma = prisma
  ) {
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      throw new BadRequestException('Vui lòng chọn hoặc nhập lý do sự cố trước khi dừng tuyến.');
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const isUuid = uuidRegex.test(routeId);

    const initialRoute = await dbClient.route.findFirst({
      where: isUuid
        ? { OR: [{ id: routeId }, { routeCode: routeId }] }
        : { routeCode: routeId },
      select: { id: true },
    });

    if (!initialRoute) {
      throw new NotFoundException('Không tìm thấy lộ trình / chuyến đi này');
    }

    const isAdminOrStaff = userRoles.includes('ADMIN') || userRoles.includes('STAFF');

    const txResult = await dbClient.$transaction(
      async (tx) => {
        // Khóa giao dịch theo route để tuần tự hóa gọi lặp / song song với thao tác quét kho
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'route:' + initialRoute.id}))`;

        const route = await tx.route.findUnique({
          where: { id: initialRoute.id },
          include: {
            adjustmentLogs: {
              where: { adjustmentType: 'INCIDENT_STOP' },
              orderBy: { adjustedAt: 'desc' },
              take: 5,
            },
            driverVehicleAssignment: {
              include: {
                driver: {
                  select: {
                    id: true,
                    userId: true,
                    fullName: true,
                    phone: true,
                    location: { select: { latitude: true, longitude: true } },
                  },
                },
              },
            },
            stops: {
              include: {
                order: { select: { id: true, orderCode: true, status: true } },
                shipment: {
                  include: {
                    shipmentPackages: {
                      include: {
                        package: {
                          select: { order: { select: { id: true, orderCode: true, status: true } } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        });

        if (!route) {
          throw new NotFoundException('Không tìm thấy lộ trình / chuyến đi này');
        }

        if (
          !isAdminOrStaff &&
          userId &&
          route.driverVehicleAssignment?.driver?.userId !== userId
        ) {
          throw new ForbiddenException('Bạn không phải tài xế đang phụ trách chuyến đi này');
        }

        const isLinehaulRoute = route.stops.some(
          (s) => s.stopType === RouteStopType.HUB || Boolean(s.facilityId)
        );
        if (isLinehaulRoute) {
          throw new BadRequestException(
            'Chưa hỗ trợ dừng sự cố giữa tuyến cho chuyến xe tải trung chuyển (Linehaul).'
          );
        }

        const hasExistingIncidentStop = route.adjustmentLogs.length > 0;
        const openLastMileStops = route.stops.filter(
          (s) =>
            !s.facilityId &&
            (s.status === RouteStopStatus.PENDING || s.status === RouteStopStatus.ARRIVED)
        );

        // Idempotent response khi app tài xế retry do mất mạng hoặc gửi song song 2 request
        if (
          hasExistingIncidentStop &&
          openLastMileStops.length === 0 &&
          (route.status === RouteStatus.IN_PROGRESS || route.status === RouteStatus.COMPLETED)
        ) {
          const evalDeliveryIdem = evaluateDeliveryReturnHandover(route.stops);
          const isDeliveryMode =
            (route.stops.some(isLastMileDeliveryStop) && !route.stops.some(isLastMilePickupStop)) ||
            evalDeliveryIdem.requiredReturnStops.length > 0;
          const summary = isDeliveryMode
            ? evalDeliveryIdem
            : evaluatePickupRouteHandover(route.stops);
          const skippedCount = route.stops.filter((s) => {
            const ord = s.order ?? s.shipment?.shipmentPackages?.[0]?.package?.order;
            return isIncidentSkippedStop(s.status, ord?.status);
          }).length;

          return {
            routeId: route.id,
            shouldClearGps: false,
            shouldBroadcast: false,
            response: {
              success: true,
              idempotent: true,
              routeId: route.id,
              routeCode: route.routeCode,
              mode: isDeliveryMode ? 'DELIVERY_RETURN' : 'PICKUP',
              skippedCount,
              autoCompleted: route.status === RouteStatus.COMPLETED,
              requiredHandoverCount: isDeliveryMode
                ? (summary as ReturnType<typeof evaluateDeliveryReturnHandover>).requiredReturnStops.length
                : (summary as ReturnType<typeof evaluatePickupRouteHandover>).requiredStops.length,
              handedOverCount: isDeliveryMode
                ? (summary as ReturnType<typeof evaluateDeliveryReturnHandover>).returnedStops.length
                : (summary as ReturnType<typeof evaluatePickupRouteHandover>).handedOverStops.length,
              message:
                route.status === RouteStatus.COMPLETED
                  ? `Chuyến [${route.routeCode}] đã dừng sự cố và hoàn tất giải phóng tài xế trước đó.`
                  : `Đã ghi nhận dừng sự cố chuyến [${route.routeCode}]. Vui lòng về bưu cục quét QR bàn giao hàng trên xe.`,
            },
          };
        }

        if (route.status !== RouteStatus.IN_PROGRESS) {
          throw new BadRequestException(
            `Chỉ có thể báo sự cố dừng tuyến khi chuyến đang thực hiện (trạng thái hiện tại: ${route.status}).`
          );
        }

        const classified = classifyOpenStopsForIncidentStop(route.stops);
        if (classified.staleDepartedStopIds.length > 0) {
          await tx.routeStop.updateMany({
            where: { id: { in: classified.staleDepartedStopIds } },
            data: { status: RouteStopStatus.DEPARTED },
          });
        }
        if (classified.staleFailedStopIds.length > 0) {
          await tx.routeStop.updateMany({
            where: { id: { in: classified.staleFailedStopIds } },
            data: { status: RouteStopStatus.FAILED },
          });
        }
        if (classified.staleCancelledStopIds.length > 0) {
          await tx.routeStop.updateMany({
            where: { id: { in: classified.staleCancelledStopIds } },
            data: { status: RouteStopStatus.SKIPPED },
          });
        }

        const incidentTargets = [
          ...classified.pickupIncidentStops,
          ...classified.deliveryIncidentStops,
        ];
        if (incidentTargets.length === 0) {
          throw new BadRequestException(
            'Tất cả điểm dừng trên chuyến đã hoàn tất hoặc báo thất bại, không còn điểm nào chưa xử lý để dừng sự cố.'
          );
        }

        const incidentStopIds = incidentTargets.map((item) => item.stopId);
        const allSkippedStopIds = [
          ...incidentStopIds,
          ...classified.pairedUnpickedExpressStopIds,
        ];
        await tx.routeStop.updateMany({
          where: { id: { in: allSkippedStopIds } },
          data: { status: RouteStopStatus.SKIPPED },
        });

        const driverName = route.driverVehicleAssignment?.driver?.fullName || 'Tài xế';
        const actorUserId =
          userId || route.driverVehicleAssignment?.driver?.userId || null;

        // 1. Xử lý Case 1 (PICKUP): hoàn trả đơn chưa lấy về READY_FOR_PICKUP + gỡ ShipmentPackage cũ
        if (classified.pickupIncidentStops.length > 0) {
          const pickupOrderIds = Array.from(
            new Set(
              classified.pickupIncidentStops
                .map((i) => i.orderId)
                .filter((id): id is string => Boolean(id))
            )
          );
          const pickupShipmentIds = Array.from(
            new Set(
              classified.pickupIncidentStops
                .map((i) => i.shipmentId)
                .filter((id): id is string => Boolean(id))
            )
          );

          if (pickupOrderIds.length > 0) {
            await tx.order.updateMany({
              where: {
                id: { in: pickupOrderIds },
                status: {
                  in: [
                    OrderStatus.PICKUP_ASSIGNED,
                    OrderStatus.PICKING,
                    OrderStatus.CREATED,
                    OrderStatus.READY_FOR_PICKUP,
                  ],
                },
              },
              data: {
                status: OrderStatus.READY_FOR_PICKUP,
                updatedBy: actorUserId || undefined,
              },
            });

            await tx.orderStatusHistory.createMany({
              data: pickupOrderIds.map((orderId) => ({
                orderId,
                status: OrderStatus.READY_FOR_PICKUP,
                changedByUserId: actorUserId,
                reason: `Tài xế ${driverName} dừng tuyến giữa đường (${cleanReason}). Đơn quay lại trạng thái Sẵn sàng lấy hàng để điều phối tài xế khác.`,
              })),
            });
          }

          if (pickupShipmentIds.length > 0) {
            await tx.shipmentPackage.deleteMany({
              where: { shipmentId: { in: pickupShipmentIds } },
            });
            await tx.shipment.updateMany({
              where: { id: { in: pickupShipmentIds } },
              data: {
                status: ShipmentStatus.CANCELLED,
                updatedBy: actorUserId || undefined,
              },
            });
            await tx.trackingEvent.createMany({
              data: classified.pickupIncidentStops
                .filter((item) => Boolean(item.shipmentId))
                .map((item) => ({
                  shipmentId: item.shipmentId!,
                  routeStopId: item.stopId,
                  eventType: TrackingEventType.EXCEPTION_OCCURRED,
                  description: `Tài xế dừng tuyến lấy hàng do sự cố (${cleanReason}); đơn được trả về kho điều phối lại.`,
                  createdBy: actorUserId,
                })),
            });
          }
        }

        // 2. Xử lý Case 2 (DELIVERY): giữ nguyên OUT_FOR_DELIVERY (tuyệt đối không tăng deliveryFailedCount)
        if (classified.deliveryIncidentStops.length > 0) {
          const deliveryOrderMap = new Map<string, OrderStatus>();
          for (const item of classified.deliveryIncidentStops) {
            if (item.orderId) deliveryOrderMap.set(item.orderId, item.orderStatus);
          }

          if (deliveryOrderMap.size > 0) {
            await tx.orderStatusHistory.createMany({
              data: Array.from(deliveryOrderMap.entries()).map(([orderId, curStatus]) => ({
                orderId,
                status: curStatus,
                changedByUserId: actorUserId,
                reason: `Tài xế ${driverName} gặp sự cố giữa tuyến (${cleanReason}). Hàng đang được mang về bưu cục để điều phối giao lại.`,
              })),
            });
          }

          const deliveryEvents = classified.deliveryIncidentStops
            .filter((item) => Boolean(item.shipmentId))
            .map((item) => ({
              shipmentId: item.shipmentId!,
              routeStopId: item.stopId,
              eventType: TrackingEventType.EXCEPTION_OCCURRED,
              description: `Tài xế dừng tuyến giao hàng do sự cố (${cleanReason}); bưu kiện chờ bàn giao về lại bưu cục.`,
              createdBy: actorUserId,
            }));
          if (deliveryEvents.length > 0) {
            await tx.trackingEvent.createMany({ data: deliveryEvents });
          }
        }

        // 3. Lưu audit log sự cố
        const fallbackUserId =
          actorUserId || (await tx.user.findFirst({ select: { id: true } }))?.id || route.id;
        await tx.routeAdjustmentLog.create({
          data: {
            routeId: route.id,
            adjustedByUserId: fallbackUserId,
            oldDriverId: route.driverVehicleAssignment?.driverId || null,
            newDriverId: null,
            adjustmentType: 'INCIDENT_STOP',
            reason: cleanReason,
          },
        });

        // 4. Tính lại snapshot sau khi cập nhật để kiểm tra case biên (0 kiện PICKED_UP -> auto-complete)
        const incidentIdSet = new Set(allSkippedStopIds);
        const departedIdSet = new Set(classified.staleDepartedStopIds);
        const failedIdSet = new Set(classified.staleFailedStopIds);
        const cancelledIdSet = new Set(classified.staleCancelledStopIds);
        const revertedPickupIdSet = new Set(
          classified.pickupIncidentStops.map((i) => i.stopId)
        );
        const revertedPickupOrderIdSet = new Set(
          classified.pickupIncidentStops
            .map((i) => i.orderId)
            .filter((id): id is string => Boolean(id))
        );

        const simulatedStops = route.stops.map((s) => {
          const nextStop = { ...s };
          if (incidentIdSet.has(s.id) || cancelledIdSet.has(s.id)) {
            nextStop.status = RouteStopStatus.SKIPPED;
          } else if (departedIdSet.has(s.id)) {
            nextStop.status = RouteStopStatus.DEPARTED;
          } else if (failedIdSet.has(s.id)) {
            nextStop.status = RouteStopStatus.FAILED;
          }

          if (
            (revertedPickupIdSet.has(s.id) ||
              (s.orderId && revertedPickupOrderIdSet.has(s.orderId))) &&
            nextStop.order
          ) {
            nextStop.order = { ...nextStop.order, status: OrderStatus.READY_FOR_PICKUP };
          }
          return nextStop;
        });

        const evalDeliverySnapshot = evaluateDeliveryReturnHandover(simulatedStops);
        const isDeliveryMode =
          (route.stops.some(isLastMileDeliveryStop) && !route.stops.some(isLastMilePickupStop)) ||
          evalDeliverySnapshot.requiredReturnStops.length > 0;

        let autoCompleted = false;
        let shouldClearGps = false;
        let requiredHandoverCount = 0;
        let handedOverCount = 0;

        if (isDeliveryMode) {
          requiredHandoverCount = evalDeliverySnapshot.requiredReturnStops.length;
          handedOverCount = evalDeliverySnapshot.returnedStops.length;
        } else {
          const evalPickup = evaluatePickupRouteHandover(simulatedStops);
          requiredHandoverCount = evalPickup.requiredStops.length;
          handedOverCount = evalPickup.handedOverStops.length;

          if (evalPickup.allHandedOver) {
            await tx.routeStop.updateMany({
              where: {
                routeId: route.id,
                status: { notIn: [RouteStopStatus.FAILED, RouteStopStatus.SKIPPED] },
              },
              data: { status: RouteStopStatus.DEPARTED },
            });
            await tx.route.update({
              where: { id: route.id },
              data: {
                status: RouteStatus.COMPLETED,
                completedAt: new Date(),
              },
            });
            if (route.driverVehicleAssignmentId) {
              await tx.driverVehicleAssignment.update({
                where: { id: route.driverVehicleAssignmentId },
                data: { isActive: true },
              });
            }
            if (route.driverVehicleAssignment?.driverId) {
              await tx.staff.update({
                where: { id: route.driverVehicleAssignment.driverId },
                data: { employmentStatus: DriverEmploymentStatus.ACTIVE },
              });
            }
            autoCompleted = true;
            shouldClearGps = true;
          }
        }

        const isDirectExpress = isDirectExpressRoute(route.stops as any);
        const expressDeliveryTargets = isDirectExpress
          ? classified.deliveryIncidentStops.filter((item) => Boolean(item.orderId))
          : [];
        const expressWaitMin = 5;
        const fallbackDeadline =
          expressDeliveryTargets.length > 0
            ? new Date(Date.now() + expressWaitMin * 60_000)
            : null;

        if (fallbackDeadline) {
          await tx.route.update({
            where: { id: route.id },
            data: { incidentFallbackDeadlineAt: fallbackDeadline },
          });
        }

        const driverGpsLat = route.driverVehicleAssignment?.driver?.location?.latitude ?? null;
        const driverGpsLng = route.driverVehicleAssignment?.driver?.location?.longitude ?? null;
        const expressDeliveryHandoffs = expressDeliveryTargets.map((item) => {
          const stopObj = route.stops.find((s) => s.id === item.stopId);
          return {
            orderId: item.orderId!,
            isReturnLeg: item.orderStatus === OrderStatus.RETURNING,
            lat: driverGpsLat ?? stopObj?.latitude ?? null,
            lng: driverGpsLng ?? stopObj?.longitude ?? null,
          };
        });

        return {
          routeId: route.id,
          oldDriverId: route.driverVehicleAssignment?.driverId || null,
          oldDriverName: route.driverVehicleAssignment?.driver?.fullName || 'Tài xế Hỏa tốc',
          oldDriverPhone: route.driverVehicleAssignment?.driver?.phone || null,
          revertedPickupOrderIds: Array.from(revertedPickupOrderIdSet),
          expressDeliveryHandoffs,
          fallbackDeadline,
          shouldClearGps,
          shouldBroadcast: true,
          response: {
            success: true,
            idempotent: false,
            routeId: route.id,
            routeCode: route.routeCode,
            mode: isDeliveryMode ? 'DELIVERY_RETURN' : 'PICKUP',
            skippedCount: incidentTargets.length,
            autoCompleted,
            requiredHandoverCount,
            handedOverCount,
            incidentFallbackDeadlineAt: fallbackDeadline,
            message: autoCompleted
              ? `Đã ghi nhận dừng sự cố chuyến [${route.routeCode}]. Không có kiện nào trên xe nên chuyến đã được chốt hoàn thành và trả ${incidentTargets.length} đơn về kho điều phối lại.`
              : expressDeliveryHandoffs.length > 0
                ? `Đã ghi nhận sự cố chuyến [${route.routeCode}]. Hệ thống đang tìm tài xế Hỏa tốc khác tới nhận bàn giao ngoài đường (tối đa ${expressWaitMin} phút).`
                : `Đã ghi nhận dừng sự cố chuyến [${route.routeCode}] (${incidentTargets.length} điểm dừng lại). Vui lòng mở mã QR chuyến để kho quét đủ ${requiredHandoverCount} kiện trên xe.`,
          },
        };
      },
      { timeout: 10000 }
    );

    if (txResult.shouldClearGps) {
      await clearRouteLiveGpsById(txResult.routeId);
    }
    if (txResult.shouldBroadcast) {
      getTrackingGateway()?.broadcastRoutesUpdated();
    }

    // Bắn sang tài xế Hỏa tốc B ngoài đường (chỉ cho EXPRESS đang đi giao hoặc đang hoàn)
    let expressHandoffResults: Array<Record<string, any>> = [];
    if (txResult.expressDeliveryHandoffs && txResult.expressDeliveryHandoffs.length > 0 && txResult.oldDriverId) {
      const expressCfg = await new SettingService().getExpressIncidentConfig();
      if (expressCfg.waitMinutes !== 5) {
        await dbClient.route.update({
          where: { id: txResult.routeId },
          data: {
            incidentFallbackDeadlineAt: new Date(Date.now() + expressCfg.waitMinutes * 60_000),
          },
        });
      }
      for (const h of txResult.expressDeliveryHandoffs) {
        if (h.lat == null || h.lng == null) continue;
        try {
          const res = await expressDispatchService.dispatchExpressIncidentHandoff({
            orderId: h.orderId,
            fromRouteId: txResult.routeId,
            fromDriverId: txResult.oldDriverId,
            fromDriverName: txResult.oldDriverName,
            fromDriverPhone: txResult.oldDriverPhone,
            handoffCoords: { lat: h.lat, lng: h.lng },
            isReturnLeg: h.isReturnLeg,
            searchRadiusKm: expressCfg.searchRadiusKm,
            actorUserId: userId,
          });
          expressHandoffResults.push({ orderId: h.orderId, ...res });
        } catch (err) {
          console.warn('[RoutingService] dispatchExpressIncidentHandoff error:', err);
        }
      }
    }

    // Tự động tái điều phối tức thời cho các đơn Hỏa tốc (EXPRESS) chưa lấy vừa quay lại READY_FOR_PICKUP
    if (txResult.revertedPickupOrderIds && txResult.revertedPickupOrderIds.length > 0) {
      try {
        const expressOrders = await dbClient.order.findMany({
          where: {
            id: { in: txResult.revertedPickupOrderIds },
            status: OrderStatus.READY_FOR_PICKUP,
            service: { is: { serviceCode: 'EXPRESS' } },
          },
          select: { id: true },
        });
        for (const expOrd of expressOrders) {
          await expressDispatchService.dispatchExpressOrder(expOrd.id, {
            excludeDriverIds: txResult.oldDriverId ? [txResult.oldDriverId] : [],
          });
        }
      } catch (err) {
        console.warn('[RoutingService] Tái điều phối EXPRESS sau incident-stop thất bại nhẹ:', err);
      }
    }

    return {
      ...txResult.response,
      ...(expressHandoffResults.length > 0 ? { expressHandoffs: expressHandoffResults } : {}),
    };
  }

  /**
   * Reject Route by Driver (POST /routes/:id/reject)
   */
  public async rejectRoute(routeId: string, userId?: string, reason?: string) {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const isUuid = uuidRegex.test(routeId);

    const route = await prisma.route.findFirst({
      where: isUuid
        ? { OR: [{ id: routeId }, { routeCode: routeId }] }
        : { routeCode: routeId },
      include: {
        stops: true,
        shipments: {
          include: {
            shipmentPackages: true,
          },
        },
        driverVehicleAssignment: {
          include: {
            driver: true,
          },
        },
      },
    });

    if (!route) {
      throw new NotFoundException('Không tìm thấy lộ trình / chuyến đi này');
    }

    const driverStaff = userId
      ? await prisma.staff.findFirst({ where: { userId } })
      : route.driverVehicleAssignment?.driver;

    const rejectionReason = reason || 'Tài xế từ chối nhận lộ trình gom lấy hàng';

    // 1. Create RouteAdjustmentLog for audit
    const fallbackUser = await prisma.user.findFirst();
    await prisma.routeAdjustmentLog.create({
      data: {
        routeId: route.id,
        adjustedByUserId: userId || route.driverVehicleAssignment?.driver?.userId || fallbackUser?.id || route.id,
        oldDriverId: driverStaff?.id || null,
        newDriverId: null,
        adjustmentType: 'DRIVER_REJECTED',
        reason: rejectionReason,
      },
    });

    // 2. Update DispatchTask status to REJECTED if any
    await prisma.dispatchTask.updateMany({
      where: { routeId: route.id },
      data: {
        status: DispatchTaskStatus.REJECTED,
        completedAt: new Date(),
      },
    });

    // 3. Find all orders in this route to revert their status
    const orderIds: string[] = [];
    route.stops.forEach((s) => {
      if (s.orderId) orderIds.push(s.orderId);
    });

    const revertedPickupOrderIds: string[] = [];
    const uniqueOrderIds = Array.from(new Set(orderIds));
    if (uniqueOrderIds.length > 0) {
      const orders = await prisma.order.findMany({
        where: { id: { in: uniqueOrderIds } },
      });

      const pickupOrderIds: string[] = [];
      const deliveryOrderIds: string[] = [];

      orders.forEach((o) => {
        if (
          o.status === OrderStatus.PICKUP_ASSIGNED ||
          o.status === OrderStatus.PICKING ||
          o.status === OrderStatus.READY_FOR_PICKUP
        ) {
          pickupOrderIds.push(o.id);
          revertedPickupOrderIds.push(o.id);
        } else {
          deliveryOrderIds.push(o.id);
        }
      });

      // Revert Pickup orders to READY_FOR_PICKUP
      if (pickupOrderIds.length > 0) {
        await prisma.order.updateMany({
          where: { id: { in: pickupOrderIds } },
          data: { status: OrderStatus.READY_FOR_PICKUP },
        });

        const historyActorUserId =
          userId || driverStaff?.userId || route.driverVehicleAssignment?.driver?.userId || null;
        const historyLogs = pickupOrderIds.map((orderId) => ({
          orderId,
          status: OrderStatus.READY_FOR_PICKUP,
          changedByUserId: historyActorUserId,
          reason: `Tài xế ${driverStaff?.fullName || 'Tài xế'} đã từ chối nhận lộ trình. Lý do: ${rejectionReason}. Đơn hàng đã quay lại trạng thái Chờ lấy hàng để điều phối lại.`,
        }));
        await prisma.orderStatusHistory.createMany({ data: historyLogs as any });
      }

      // Revert Delivery orders to AT_HUB if any
      if (deliveryOrderIds.length > 0) {
        await prisma.order.updateMany({
          where: { id: { in: deliveryOrderIds } },
          data: { status: OrderStatus.AT_HUB },
        });

        const historyLogs = deliveryOrderIds.map((orderId) => ({
          orderId,
          status: OrderStatus.AT_HUB,
          changedByUserId: userId || null,
          reason: `Tài xế ${driverStaff?.fullName || 'Tài xế'} đã từ chối nhận lộ trình. Lý do: ${rejectionReason}. Đơn hàng đã quay lại trạng thái Tại Bưu cục để điều phối lại.`,
        }));
        await prisma.orderStatusHistory.createMany({ data: historyLogs as any });
      }
    }

    // 4. Delete TrackingEvents, RouteStops, ShipmentPackages, Shipments, and Route itself so it cleanly unassigns
    const shipmentIds = route.shipments.map((s) => s.id);
    await prisma.trackingEvent.deleteMany({ where: { routeStop: { routeId: route.id } } });
    if (shipmentIds.length > 0) {
      await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
      await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
      await prisma.shipmentPackage.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
      await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
    }
    await prisma.routeStop.deleteMany({ where: { routeId: route.id } });
    await prisma.dispatchTask.deleteMany({ where: { routeId: route.id } });
    await prisma.route.delete({ where: { id: route.id } });
    await this.clearRouteLiveGps(route.id);

    // 5. Broadcast real-time websocket update
    getTrackingGateway()?.broadcastRoutesUpdated();

    // 6. Tự động tái điều phối tức thời cho đơn Hỏa tốc (EXPRESS) sang tài xế ON_DEMAND kế tiếp (loại trừ tài xế vừa từ chối)
    if (revertedPickupOrderIds.length > 0) {
      try {
        const expressOrders = await prisma.order.findMany({
          where: {
            id: { in: revertedPickupOrderIds },
            status: OrderStatus.READY_FOR_PICKUP,
            service: { is: { serviceCode: 'EXPRESS' } },
          },
          select: { id: true },
        });
        for (const expOrd of expressOrders) {
          await expressDispatchService.dispatchExpressOrder(expOrd.id, {
            excludeDriverIds: driverStaff?.id ? [driverStaff.id] : [],
          });
        }
      } catch (err) {
        console.warn('[RoutingService] Tái điều phối EXPRESS sau rejectRoute thất bại nhẹ:', err);
      }
    }

    return {
      success: true,
      message: `Đã từ chối và giải phóng lộ trình ${route.routeCode || route.id} thành công!`,
      revertedOrdersCount: uniqueOrderIds.length,
    };
  }

  /**
   * Tài xế B quét mã đơn/kiện để nhận bàn giao ngoài đường từ tài xế A bị sự cố (EXPRESS).
   * - Trong 1 transaction có lock:
   *   1. Chuyển ShipmentPackage (tôn trọng @unique(packageId)) sang Shipment mới của chuyến B.
   *   2. Đóng Stop 1 [NHẬN BÀN GIAO TÀI XẾ] -> DEPARTED, kích hoạt Stop 2 -> ARRIVED, chuyến B -> IN_PROGRESS.
   *   3. Đóng chuyến sự cố của A -> COMPLETED, xóa incidentFallbackDeadlineAt.
   *   4. Ghi RouteAdjustmentLog (EXPRESS_HANDOFF kèm GPS) & TrackingEvent.
   */
  public async confirmExpressIncidentHandoffScan(
    routeIdOrCode: string,
    scannedCodeRaw: string,
    userId: string,
    userRoles: string[] = [],
    coords?: { latitude?: number; longitude?: number }
  ) {
    const cleanCode = String(scannedCodeRaw || '').trim().toUpperCase();
    if (!cleanCode) {
      throw new BadRequestException('Vui lòng quét hoặc nhập mã đơn/kiện hàng cần nhận bàn giao.');
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const isUuid = uuidRegex.test(routeIdOrCode);
    const routeMeta = await prisma.route.findFirst({
      where: isUuid ? { OR: [{ id: routeIdOrCode }, { routeCode: routeIdOrCode }] } : { routeCode: routeIdOrCode },
      select: { id: true, incidentHandoffFromRouteId: true },
    });
    if (!routeMeta) {
      throw new NotFoundException('Không tìm thấy chuyến bàn giao này.');
    }

    const isAdminOrStaff = userRoles.includes('ADMIN') || userRoles.includes('STAFF');

    const txResult = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'route:' + routeMeta.id}))`;
      if (routeMeta.incidentHandoffFromRouteId) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'route:' + routeMeta.incidentHandoffFromRouteId}))`;
      }

      const routeB = await tx.route.findUnique({
        where: { id: routeMeta.id },
        include: {
          driverVehicleAssignment: {
            include: { driver: { select: { id: true, userId: true, fullName: true } } },
          },
          stops: {
            orderBy: { sequence: 'asc' },
            include: {
              order: {
                include: {
                  package: true,
                  service: { select: { serviceCode: true } },
                },
              },
            },
          },
        },
      });
      if (!routeB) {
        throw new NotFoundException('Không tìm thấy chuyến bàn giao.');
      }

      if (
        !isAdminOrStaff &&
        routeB.driverVehicleAssignment?.driver?.userId !== userId
      ) {
        throw new ForbiddenException('Bạn không phải tài xế phụ trách chuyến bàn giao này.');
      }

      if (
        routeB.status !== RouteStatus.ASSIGNED &&
        routeB.status !== RouteStatus.IN_PROGRESS &&
        routeB.status !== RouteStatus.PLANNED
      ) {
        throw new BadRequestException(`Chuyến [${routeB.routeCode}] không còn ở trạng thái hoạt động (${routeB.status}).`);
      }

      const handoffStop = routeB.stops.find((s) => {
        if (!isExpressDriverHandoffStop(s)) return false;
        const ordCode = String(s.order?.orderCode || '').trim().toUpperCase();
        const pkgCode = String(s.order?.package?.packageCode || '').trim().toUpperCase();
        return ordCode === cleanCode || pkgCode === cleanCode;
      });

      if (!handoffStop || !handoffStop.order) {
        throw new BadRequestException(
          `Mã [${cleanCode}] không khớp với đơn bàn giao trên chuyến [${routeB.routeCode}].`
        );
      }

      const ord = handoffStop.order;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'order:' + ord.id}))`;

      if (handoffStop.status === RouteStopStatus.DEPARTED) {
        throw new BadRequestException(`Đơn [${ord.orderCode}] đã được quét nhận bàn giao trước đó.`);
      }
      if (
        ord.status !== OrderStatus.OUT_FOR_DELIVERY &&
        ord.status !== OrderStatus.RETURNING
      ) {
        throw new BadRequestException(
          `Đơn [${ord.orderCode}] đang ở trạng thái ${ord.status}, không thể nhận bàn giao ngoài đường.`
        );
      }

      const now = new Date();
      let shipmentBId = handoffStop.shipmentId;

      if (!shipmentBId) {
        const shipmentB = await tx.shipment.create({
          data: {
            shipmentCode: `SH-HND-${Date.now().toString().slice(-5)}${Math.floor(100 + Math.random() * 900)}`,
            status:
              ord.status === OrderStatus.RETURNING
                ? ShipmentStatus.RETURNING
                : ShipmentStatus.OUT_FOR_DELIVERY,
            routeId: routeB.id,
            originFacilityId: ord.originFacilityId || routeB.startFacilityId,
            destinationFacilityId: ord.destinationFacilityId || routeB.endFacilityId || routeB.startFacilityId,
            createdBy: userId,
          },
        });
        shipmentBId = shipmentB.id;
      }

      if (ord.package) {
        await tx.shipmentPackage.deleteMany({
          where: { packageId: ord.package.id },
        });
        await tx.shipmentPackage.create({
          data: {
            shipmentId: shipmentBId,
            packageId: ord.package.id,
          },
        });
      }

      await tx.routeStop.update({
        where: { id: handoffStop.id },
        data: {
          status: RouteStopStatus.DEPARTED,
          departedAt: now,
          shipmentId: shipmentBId,
        },
      });

      const nextStop = routeB.stops.find(
        (s) => s.orderId === ord.id && s.stopType === RouteStopType.DELIVERY && s.id !== handoffStop.id
      );
      if (nextStop) {
        await tx.routeStop.update({
          where: { id: nextStop.id },
          data: {
            status: RouteStopStatus.ARRIVED,
            arrivedAt: now,
            shipmentId: shipmentBId,
          },
        });
      }

      await tx.route.update({
        where: { id: routeB.id },
        data: {
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: routeB.actualStartAt || now,
        },
      });

      let driverAId: string | null = null;
      let driverAName = 'Tài xế A';
      let closedRouteAId: string | null = null;

      if (routeB.incidentHandoffFromRouteId) {
        const routeA = await tx.route.findUnique({
          where: { id: routeB.incidentHandoffFromRouteId },
          include: {
            driverVehicleAssignment: {
              include: { driver: { select: { id: true, fullName: true } } },
            },
            stops: true,
          },
        });

        if (routeA) {
          driverAId = routeA.driverVehicleAssignment?.driver?.id ?? null;
          driverAName = routeA.driverVehicleAssignment?.driver?.fullName || driverAName;

          const hasOtherOpenStopsOnA = routeA.stops.some(
            (s) =>
              s.status === RouteStopStatus.PENDING ||
              s.status === RouteStopStatus.ARRIVED
          );

          if (!hasOtherOpenStopsOnA && routeA.status !== RouteStatus.COMPLETED) {
            await tx.route.update({
              where: { id: routeA.id },
              data: {
                status: RouteStatus.COMPLETED,
                completedAt: now,
                incidentFallbackDeadlineAt: null,
              },
            });
            closedRouteAId = routeA.id;
          } else {
            await tx.route.update({
              where: { id: routeA.id },
              data: { incidentFallbackDeadlineAt: null },
            });
          }
        }
      }

      const handoffLat = coords?.latitude ?? handoffStop.latitude;
      const handoffLng = coords?.longitude ?? handoffStop.longitude;
      const driverBName = routeB.driverVehicleAssignment?.driver?.fullName || 'Tài xế B';

      await tx.routeAdjustmentLog.create({
        data: {
          routeId: routeB.incidentHandoffFromRouteId || routeB.id,
          adjustedByUserId: userId,
          oldDriverId: driverAId,
          newDriverId: routeB.driverVehicleAssignment?.driver?.id || null,
          adjustmentType: 'EXPRESS_HANDOFF',
          reason: `Bàn giao thành công đơn ${ord.orderCode} từ ${driverAName} sang ${driverBName} ngoài đường.`,
          latitude: handoffLat,
          longitude: handoffLng,
        },
      });

      await tx.trackingEvent.create({
        data: {
          shipmentId: shipmentBId,
          routeStopId: handoffStop.id,
          eventType: TrackingEventType.DRIVER_ASSIGNED,
          description: `Tài xế ${driverBName} đã quét mã nhận bàn giao đơn ${ord.orderCode} từ ${driverAName} ngoài đường.`,
          latitude: handoffLat,
          longitude: handoffLng,
          createdBy: userId,
        },
      });

      return {
        orderId: ord.id,
        orderCode: ord.orderCode,
        routeBId: routeB.id,
        routeBCode: routeB.routeCode,
        closedRouteAId,
      };
    });

    if (txResult.closedRouteAId) {
      await clearRouteLiveGpsById(txResult.closedRouteAId);
    }
    getTrackingGateway()?.broadcastRoutesUpdated();

    return {
      success: true,
      ...txResult,
      message: `Đã nhận bàn giao đơn ${txResult.orderCode} thành công! Bạn có thể tiếp tục chạy chặng kế tiếp.`,
    };
  }

  /**
   * Quét và hủy các chuyến chờ bàn giao A -> B đã quá hạn timeout (mặc định 5 phút),
   * giữ nguyên trạng thái đơn (OUT_FOR_DELIVERY hoặc RETURNING) để A mang về bưu cục / Admin gán tay.
   */
  public async processExpiredExpressIncidentFallbacks(now: Date = new Date()) {
    const expiredRoutes = await prisma.route.findMany({
      where: {
        status: RouteStatus.IN_PROGRESS,
        incidentFallbackDeadlineAt: { lte: now },
      },
      select: { id: true, routeCode: true },
    });

    const timedOutRouteIds: string[] = [];

    for (const routeMeta of expiredRoutes) {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'route:' + routeMeta.id}))`;
        const routeA = await tx.route.findUnique({
          where: { id: routeMeta.id },
          include: {
            driverVehicleAssignment: { select: { driverId: true, driver: { select: { userId: true } } } },
          },
        });
        if (!routeA || !routeA.incidentFallbackDeadlineAt || routeA.incidentFallbackDeadlineAt > now) {
          return;
        }

        const pendingHandoffRoutes = await tx.route.findMany({
          where: {
            incidentHandoffFromRouteId: routeA.id,
            status: { in: [RouteStatus.PLANNED, RouteStatus.ASSIGNED] },
          },
          include: { stops: true },
        });

        let cancelledAny = false;
        for (const rb of pendingHandoffRoutes) {
          const alreadyScanned = rb.stops.some(
            (s) => isExpressDriverHandoffStop(s) && s.status === RouteStopStatus.DEPARTED
          );
          if (alreadyScanned) continue;

          await tx.route.update({
            where: { id: rb.id },
            data: { status: RouteStatus.CANCELLED, completedAt: now },
          });
          await tx.dispatchTask.updateMany({
            where: { routeId: rb.id, status: DispatchTaskStatus.PENDING },
            data: { status: DispatchTaskStatus.CANCELLED },
          });
          cancelledAny = true;
        }

        await tx.route.update({
          where: { id: routeA.id },
          data: { incidentFallbackDeadlineAt: null },
        });

        const actorId =
          routeA.driverVehicleAssignment?.driver?.userId ||
          (await tx.user.findFirst({ select: { id: true } }))?.id ||
          routeA.id;

        await tx.routeAdjustmentLog.create({
          data: {
            routeId: routeA.id,
            adjustedByUserId: actorId,
            oldDriverId: routeA.driverVehicleAssignment?.driverId || null,
            newDriverId: null,
            adjustmentType: 'EXPRESS_HANDOFF_TIMEOUT',
            reason: cancelledAny
              ? 'Hết thời gian chờ bàn giao ngoài đường; đã hủy chuyến chờ và chuyển về luồng mang hàng về bưu cục / Admin gán tay.'
              : 'Hết thời gian chờ tìm tài xế Hỏa tốc hỗ trợ; tài xế A mang hàng về bưu cục hoặc chờ Admin gán tay.',
          },
        });

        timedOutRouteIds.push(routeA.id);
      });
    }

    if (timedOutRouteIds.length > 0) {
      getTrackingGateway()?.broadcastRoutesUpdated();
    }

    return { processedCount: timedOutRouteIds.length, timedOutRouteIds };
  }
}

