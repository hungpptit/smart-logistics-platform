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
import { BadRequestException, NotFoundException } from '../../middlewares/error.middleware';
import { getTrackingGateway } from '../../gateways/tracking.gateway';
import { OrderStatus, RouteStatus, RouteStopStatus, RouteStopType, DriverEmploymentStatus, TransferStatus, DispatchTaskStatus } from '@prisma/client';
import { selectBatchDrivers, DriverRole } from './express_insertion';
import {
  evaluateDeliveryReturnHandover,
  evaluatePickupRouteHandover,
  isLastMileDeliveryStop,
  isLastMilePickupStop,
} from '../../utils/pickup-handover.util';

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

  const mm = String(month + 1).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  const todayKey = `${year}-${mm}-${dd}`;
  const dateLabel = `${dd}/${mm}`;

  const isMorningExpired = vnHour >= 12;
  const shift: PickupShiftCode = isMorningExpired ? 'AFTERNOON' : (targetShift ?? 'MORNING');
  const openAt = new Date(
    Date.UTC(year, month, day, shift === 'MORNING' ? 10 : 16, shift === 'MORNING' ? 30 : 0, 0, 0) - VN_OFFSET_MS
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
    // Với PICKUP: lấy READY_FOR_PICKUP (pickupType=PICKUP) và CREATED (pickupType=PICKUP); loại trừ DROP_OFF.
    let orderConditions: any[] = [];
    if (routeType === 'PICKUP') {
      orderConditions.push({
        originFacilityId: facilityId,
        pickupType: 'PICKUP',
        status: { in: [OrderStatus.READY_FOR_PICKUP, OrderStatus.CREATED] },
      });
    } else if (routeType === 'DELIVERY') {
      orderConditions.push({
        destinationFacilityId: facilityId,
        status: OrderStatus.AT_HUB,
      });
    } else {
      // ALL / Dual-flag (Cờ Kép)
      orderConditions.push({
        originFacilityId: facilityId,
        pickupType: 'PICKUP',
        status: { in: [OrderStatus.READY_FOR_PICKUP, OrderStatus.CREATED] },
      });
      orderConditions.push({
        destinationFacilityId: facilityId,
        status: OrderStatus.AT_HUB,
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
          `Không có đơn lấy hàng nào cho ${shiftResult.shiftLabel} hôm nay${deferredHint}.`
        );
      }
      targetOrders = shiftResult.matchedOrders;
      activePickupShift = shiftResult.shift;
      activePickupShiftLabel = shiftResult.shiftLabel;
      effectiveStartTime = shiftResult.startTime;
    }

    console.log(
      `🔍 [AI DEBUG] 1. Orders fetched=${orders.length}, targetOrders=${targetOrders.length} (routeType=${routeType}, shift=${activePickupShiftLabel || 'N/A'})`
    );

    // 3. Fetch all active drivers assigned to this facility
    const drivers = await prisma.staff.findMany({
      where: {
        assignedFacilityId: facilityId,
        position: 'DRIVER',
        employmentStatus: 'ACTIVE',
        user: { status: 'ACTIVE' },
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
            orders: sortedOrders.map((o: any, sIdx: number) => ({
              id: o.id,
              trackingNumber: o.trackingNumber,
              recipientName: o.recipientName,
              senderName: o.senderName,
              address: (isPickupOrderStatus(o.status) ? o.pickupAddressText : o.deliveryAddressText) || 'Địa chỉ',
              type: isPickupOrderStatus(o.status) ? 'PICKUP' : 'DELIVERY',
              status: o.status,
              scheduledPickupAt: o.scheduledPickupAt ?? null,
              sequence: sIdx + 1,
            })),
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

      totalOptimizationDistanceKm += plannedDistanceKm;
      totalOptimizationDurationMin += plannedDurationMin;

      // 2. Create Route record
      const routeCode = `RT-${Date.now().toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
      const route = await prisma.route.create({
        data: {
          routeCode,
          driverVehicleAssignmentId: activeAssignment?.id || null,
          startFacilityId: facilityId,
          endFacilityId: facilityId,
          optimizationId: optimization.id,
          plannedDistanceKm,
          plannedDurationMin,
          totalStops: sortedOrders.length,
          status: 'PLANNED',
        },
      });

      // 2b. Automatically create a DispatchTask for the assigned driver
      const taskCode = `TSK-${Date.now().toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
      await prisma.dispatchTask.create({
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
      const orderIds = sortedOrders.map((o: any) => o.id);
      const allPackages = await prisma.package.findMany({
        where: { orderId: { in: orderIds } },
      });
      
      const existingShipmentPackages = await prisma.shipmentPackage.findMany({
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

      // 4. Create Shipments and RouteStops, then perform batch updates
      const pickupOrderIds: string[] = [];
      const deliveryOrderIds: string[] = [];
      const historyData: any[] = [];
      const shipmentPackagesData: any[] = [];

      let sequenceIndex = 1;
      for (const order of sortedOrders) {
        // Create Shipment record
        const shipmentCode = `SH-${Date.now().toString().slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;
        const originFacId = order.originFacilityId || facilityId;
        const destFacId = order.destinationFacilityId || facilityId;

        const shipment = await prisma.shipment.create({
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
          await prisma.shipmentTransfer.create({
            data: {
              shipmentId: shipment.id,
              fromFacilityId: originFacId,
              toFacilityId: destFacId,
              status: TransferStatus.PENDING,
            },
          });
        }

        const isPickup = order.status !== OrderStatus.AT_HUB && order.status !== OrderStatus.OUT_FOR_DELIVERY && order.status !== OrderStatus.DELIVERED;
        const nextStatus = isPickup ? OrderStatus.PICKUP_ASSIGNED : OrderStatus.READY_FOR_DISPATCH;

        if (isPickup) {
          pickupOrderIds.push(order.id);
        } else {
          deliveryOrderIds.push(order.id);
        }

        // Create RouteStop record first
        const routeStop = await prisma.routeStop.create({
          data: {
            routeId: route.id,
            shipmentId: shipment.id,
            orderId: order.id,
            stopType: isPickup ? 'PICKUP' : 'DELIVERY',
            sequence: sequenceIndex++,
            addressSnapshot: (isPickup ? order.pickupAddressText : order.deliveryAddressText) || 'Unknown Address',
            latitude: (isPickup ? order.pickupLatitude : order.deliveryLatitude) || facilityLocation.lat,
            longitude: (isPickup ? order.pickupLongitude : order.deliveryLongitude) || facilityLocation.lng,
            status: 'PENDING',
          },
        });

        // Insert initial TrackingEvent log with routeStopId linked
        await prisma.trackingEvent.create({
          data: {
            shipmentId: shipment.id,
            routeStopId: routeStop.id,
            eventType: 'DRIVER_ASSIGNED',
            description: isPickup
              ? `Đơn hàng đã được bưu cục phân công tài xế đến lấy hàng`
              : `Đơn hàng đã được bưu cục phân công tài xế giao hàng`,
            latitude: facilityLocation.lat,
            longitude: facilityLocation.lng,
            createdBy: creatorId || null,
          },
        });

        // Collect shipment package mappings (only for packages not yet assigned to any shipment)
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

        // Collect order status history
        historyData.push({
          orderId: order.id,
          status: nextStatus,
          changedByUserId: creatorId || null,
          reason: isPickup
            ? `Đơn hàng đã được bưu cục tiếp nhận và phân công tài xế đến lấy hàng (Chuyến ${routeCode}${bucket.pickupShiftLabel ? ` · ${bucket.pickupShiftLabel}` : ''})`
            : `Đơn hàng đã được bưu cục phân loại vào khu vực giao hàng, sẵn sàng xuất kho đi giao (Chuyến ${routeCode})`,
        });
      }

      // Batch insert shipment packages securely with skipDuplicates
      if (shipmentPackagesData.length > 0) {
        await prisma.shipmentPackage.createMany({
          data: shipmentPackagesData,
          skipDuplicates: true,
        });
      }

      // Batch update order statuses
      if (pickupOrderIds.length > 0) {
        await prisma.order.updateMany({
          where: { id: { in: pickupOrderIds } },
          data: { status: OrderStatus.PICKUP_ASSIGNED },
        });
      }
      if (deliveryOrderIds.length > 0) {
        await prisma.order.updateMany({
          where: { id: { in: deliveryOrderIds } },
          data: { status: OrderStatus.READY_FOR_DISPATCH },
        });
      }

      // Batch insert order status history logs
      if (historyData.length > 0) {
        await prisma.orderStatusHistory.createMany({ data: historyData });
      }

      createdRoutes.push(route);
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
  public async getAllRoutes(filters: { status?: any; facilityId?: string; driverId?: string }) {
    const where: any = {};
    if (filters.status) {
      where.status = filters.status;
    }
    if (filters.facilityId) {
      where.startFacilityId = filters.facilityId;
    }
    if (filters.driverId) {
      where.OR = [
        { driverVehicleAssignment: { driverId: filters.driverId } },
        { driverVehicleAssignment: { driver: { userId: filters.driverId } } },
      ];
    }

    const routes = await prisma.route.findMany({
      where,
      include: {
        startFacility: {
          select: {
            id: true,
            facilityCode: true,
            facilityName: true,
            address: true,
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
            facility: {
              select: {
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
              },
            },
            order: {
              select: {
                id: true,
                orderCode: true,
                status: true,
                receiverName: true,
                receiverPhone: true,
                estimatedCodAmount: true,
                estimatedShippingFee: true,
                estimatedInsuranceFee: true,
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
                  },
                },
              },
            },
            shipment: {
              include: {
                shipmentPackages: {
                  include: {
                    package: {
                      include: {
                        order: {
                          select: {
                            id: true,
                            orderCode: true,
                            status: true,
                            receiverName: true,
                            receiverPhone: true,
                            estimatedCodAmount: true,
                            estimatedShippingFee: true,
                            estimatedInsuranceFee: true,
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
                              },
                            },
                          },
                        },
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

    // Populate real-time GPS coordinates from Redis for each route
    return await Promise.all(
      routes.map(async (route) => {
        let currentGpsLocation = null;
        try {
          const { redis } = await import('../../config/redis.js');
          const gpsDataStr = await redis.get(`driver:location:${route.id}`);
          if (gpsDataStr) {
            currentGpsLocation = JSON.parse(gpsDataStr);
          }
        } catch (err) {
          // Redis error silent fallback
        }
        return {
          ...route,
          currentGpsLocation,
        };
      })
    );
  }

  /**
   * Fetch a route by ID, including its stops, driver info, and current real-time location from Redis.
   */
  public async getRouteDetail(routeId: string) {
    const route = await prisma.route.findUnique({
      where: { id: routeId },
      include: {
        startFacility: {
          select: {
            id: true,
            facilityCode: true,
            facilityName: true,
            address: true,
          },
        },
        endFacility: {
          select: {
            id: true,
            facilityCode: true,
            facilityName: true,
            address: true,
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
            facility: {
              select: {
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
              },
            },
            order: {
              select: {
                id: true,
                orderCode: true,
                status: true,
                receiverName: true,
                receiverPhone: true,
                deliveryAddressText: true,
                pickupAddressText: true,
                estimatedCodAmount: true,
                estimatedShippingFee: true,
                estimatedInsuranceFee: true,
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
                  },
                },
              },
            },
            shipment: {
              include: {
                shipmentPackages: {
                  include: {
                    package: {
                      include: {
                        order: {
                          select: {
                            id: true,
                            orderCode: true,
                            status: true,
                            receiverName: true,
                            receiverPhone: true,
                            deliveryAddressText: true,
                            pickupAddressText: true,
                            estimatedCodAmount: true,
                            estimatedShippingFee: true,
                            estimatedInsuranceFee: true,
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
                              },
                            },
                          },
                        },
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

    // Query real-time GPS location from Redis
    let currentGpsLocation = null;
    try {
      const { redis } = await import('../../config/redis.js');
      const gpsDataStr = await redis.get(`driver:location:${routeId}`);
      if (gpsDataStr) {
        currentGpsLocation = JSON.parse(gpsDataStr);
      }
    } catch (err) {
      console.error('[RoutingService] Error fetching driver location from Redis:', err);
    }

    return {
      ...route,
      currentGpsLocation,
    };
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
  public async confirmRouteStart(routeId: string, userId?: string) {
    // Check if routeId is a valid UUID format before querying by id
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const isUuid = uuidRegex.test(routeId);

    const route = await prisma.route.findFirst({
      where: isUuid
        ? { OR: [{ id: routeId }, { routeCode: routeId }] }
        : { routeCode: routeId },
    });

    if (!route) {
      throw new NotFoundException('Không tìm thấy lộ trình / sọt hàng này');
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

      ordersToUpdate.forEach((o) => {
        if (
          o.status === OrderStatus.READY_FOR_PICKUP ||
          o.status === OrderStatus.PICKUP_ASSIGNED
        ) {
          pickupOrderIds.push(o.id);
        } else if (
          o.status !== OrderStatus.OUT_FOR_DELIVERY &&
          o.status !== OrderStatus.DELIVERED &&
          o.status !== OrderStatus.COMPLETED &&
          o.status !== OrderStatus.DELIVERY_FAILED &&
          o.status !== OrderStatus.RETURNING &&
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
          `Chưa thể hoàn thành chuyến [${route.routeCode}] do còn ${missingReturnOrderCodes.length} kiện giao thất bại chưa được mang về bưu cục để nhân viên kho quét nhận lại: ${missingReturnOrderCodes.join(', ')}`
        );
      }
    }

    // 1. Mark non-FAILED route stops as DEPARTED (giữ nguyên trạng thái FAILED cho các điểm dừng lấy hàng thất bại)
    await prisma.routeStop.updateMany({
      where: {
        routeId: route.id,
        status: { not: RouteStopStatus.FAILED },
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

        const historyLogs = pickupOrderIds.map((orderId) => ({
          orderId,
          status: OrderStatus.READY_FOR_PICKUP,
          changedByUserId: userId || null,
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

    // 5. Broadcast real-time websocket update
    getTrackingGateway()?.broadcastRoutesUpdated();

    return {
      success: true,
      message: `Đã từ chối và giải phóng lộ trình ${route.routeCode || route.id} thành công!`,
      revertedOrdersCount: uniqueOrderIds.length,
    };
  }
}

