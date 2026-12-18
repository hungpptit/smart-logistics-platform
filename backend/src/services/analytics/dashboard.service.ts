import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import {
  DELIVERED_STATUSES,
  OPEN_STATUSES,
  PIPELINE_STAGES,
  buildBuckets,
  bucketKey,
  computeDeliveryKpis,
  percentChange,
  resolvePeriod,
  stageOf,
  vnWeekdayHour,
  type TimeRange,
} from './dashboard.metrics';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ONLINE_WINDOW_MS = 15 * 60 * 1000;
const STUCK_AFTER_MS = 48 * 60 * 60 * 1000;
const FAILURE_STATUSES = ['DELIVERY_FAILED', 'PICK_FAILED'] as const;

const num = (v: Prisma.Decimal | number | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/** Fields needed from each order to compute every period-scoped widget. */
const ORDER_SELECT = {
  id: true,
  status: true,
  createdAt: true,
  estimatedShippingFee: true,
  estimatedInsuranceFee: true,
  estimatedDeliveryDate: true,
  serviceId: true,
  originFacilityId: true,
  destinationFacilityId: true,
  payment: {
    select: {
      finalShippingFee: true,
      finalInsuranceFee: true,
      feePayer: true,
      expressReturnShippingFee: true,
      expressReturnShippingCollected: true,
      shippingPaymentStatus: true,
      shippingCollectionStatus: true,
      actualShippingCollected: true,
      expressReturnCollectionStatus: true,
      finalCodAmount: true,
      actualCodCollected: true,
      codCollectionStatus: true,
    },
  },
  statusHistory: {
    where: { status: { in: ['DELIVERED', 'COMPLETED'] } },
    select: { createdAt: true },
    orderBy: { createdAt: 'asc' },
    take: 1,
  },
} satisfies Prisma.OrderSelect;

type DashboardOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

const scopedFeeParts = (o: DashboardOrder, facilityUuid: string | null) => {
  if (o.status === 'CANCELLED') return { forwardFee: 0, returnFee: 0, total: 0 };
  const rawForward =
    num(o.payment?.finalShippingFee ?? o.estimatedShippingFee) +
    num(o.payment?.finalInsuranceFee ?? o.estimatedInsuranceFee);
  const rawReturn = num(o.payment?.expressReturnShippingCollected ?? o.payment?.expressReturnShippingFee);

  const forwardOwnerId = o.payment?.feePayer === 'RECEIVER' ? o.destinationFacilityId : o.originFacilityId;
  const returnOwnerId = o.originFacilityId;

  const forwardFee = !facilityUuid || forwardOwnerId === facilityUuid ? rawForward : 0;
  const returnFee = !facilityUuid || returnOwnerId === facilityUuid ? rawReturn : 0;
  return { forwardFee, returnFee, total: forwardFee + returnFee };
};

const DELIVERED_REVENUE_STATUSES = new Set(['DELIVERED', 'COMPLETED']);

/**
 * Realized / collected fee revenue scoped to a facility:
 * - Forward shipping + insurance counts only when collected/remitted, paid online (PAID), or order is DELIVERED/COMPLETED.
 * - Express return fee counts only when collected/remitted or order is RETURNED.
 */
const revenueOf = (o: DashboardOrder, facilityUuid: string | null = null) => {
  const { forwardFee, returnFee } = scopedFeeParts(o, facilityUuid);
  const p = o.payment;

  let realizedForward = 0;
  if (forwardFee > 0) {
    const isForwardCollected =
      p?.shippingCollectionStatus === 'COLLECTED' ||
      p?.shippingCollectionStatus === 'REMITTED' ||
      p?.shippingPaymentStatus === 'PAID' ||
      DELIVERED_REVENUE_STATUSES.has(o.status);
    if (isForwardCollected) {
      realizedForward = num(p?.actualShippingCollected ?? forwardFee);
    }
  }

  let realizedReturn = 0;
  if (returnFee > 0) {
    const isReturnCollected =
      p?.expressReturnCollectionStatus === 'COLLECTED' ||
      p?.expressReturnCollectionStatus === 'REMITTED' ||
      o.status === 'RETURNED';
    if (isReturnCollected) {
      realizedReturn = returnFee;
    }
  }

  return realizedForward + realizedReturn;
};

const toDeliveryInput = (o: DashboardOrder) => ({
  status: o.status,
  createdAt: o.createdAt,
  deliveredAt: o.statusHistory[0]?.createdAt ?? null,
  promisedAt: o.estimatedDeliveryDate,
});

/** Normalises free-text failure reasons so near-duplicates group together. */
function normaliseReason(reason: string | null): string {
  const text = (reason || '').trim().replace(/\s+/g, ' ');
  if (!text) return 'Không ghi lý do';
  const clean = text.replace(/^\[[^\]]*\]\s*/, '');
  return clean.length > 80 ? `${clean.slice(0, 77)}…` : clean;
}

export class DashboardService {
  private async resolveFacility(facilityId?: string) {
    if (!facilityId || facilityId === 'ALL') return null;
    if (UUID_RE.test(facilityId)) return facilityId;
    const found = await prisma.facility.findFirst({
      where: {
        OR: [
          { facilityCode: { equals: facilityId, mode: 'insensitive' } },
          { facilityName: { contains: facilityId, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
    });
    return found?.id ?? null;
  }

  public async getDashboard(query: { timeRange: TimeRange; facilityId?: string }) {
    const period = resolvePeriod(query.timeRange);
    const facilityUuid = await this.resolveFacility(query.facilityId);
    const now = period.end;

    const orderScope: Prisma.OrderWhereInput = facilityUuid
      ? { OR: [{ originFacilityId: facilityUuid }, { destinationFacilityId: facilityUuid }] }
      : {};
    const inPeriod = { gte: period.start, lte: period.end };

    const [
      orders,
      previousOrders,
      deliveryEvents,
      openOrders,
      overdueList,
      failureHistory,
      vehicleGroups,
      driverStaff,
      routes,
      services,
      facilities,
      backlogGroups,
      pendingRemittances,
    ] = await Promise.all([
      prisma.order.findMany({ where: { ...orderScope, createdAt: inPeriod }, select: ORDER_SELECT }),
      prisma.order.findMany({
        where: { ...orderScope, createdAt: { gte: period.previousStart, lt: period.previousEnd } },
        select: ORDER_SELECT,
      }),
      // Delivery / failure events that happened in the period, whenever the order was created.
      prisma.orderStatusHistory.findMany({
        where: {
          createdAt: inPeriod,
          status: { in: ['DELIVERED', 'COMPLETED', ...FAILURE_STATUSES] },
          order: orderScope,
        },
        select: { orderId: true, status: true, createdAt: true, changedByUserId: true, reason: true },
        orderBy: { createdAt: 'asc' },
      }),
      // Live snapshot of every order still moving through the network.
      prisma.order.findMany({
        where: { ...orderScope, status: { in: OPEN_STATUSES as any } },
        select: { id: true, status: true, updatedAt: true, estimatedDeliveryDate: true },
      }),
      prisma.order.findMany({
        where: {
          ...orderScope,
          status: { in: OPEN_STATUSES as any },
          estimatedDeliveryDate: { lt: now },
        },
        select: {
          orderCode: true,
          status: true,
          estimatedDeliveryDate: true,
          receiverName: true,
          deliveryAddressText: true,
          destinationFacility: { select: { facilityCode: true } },
        },
        orderBy: { estimatedDeliveryDate: 'asc' },
        take: 6,
      }),
      prisma.orderStatusHistory.groupBy({
        by: ['reason'],
        where: { createdAt: inPeriod, status: { in: [...FAILURE_STATUSES] }, order: orderScope },
        _count: { _all: true },
      }),
      prisma.vehicle.groupBy({
        by: ['operatingStatus'],
        where: facilityUuid ? { assignedFacilityId: facilityUuid } : {},
        _count: { _all: true },
      }),
      prisma.staff.findMany({
        where: {
          employmentStatus: { not: 'DISABLED' },
          OR: [{ position: 'DRIVER' }, { driverLicenseNumber: { not: null } }, { driverTypes: { some: {} } }],
          ...(facilityUuid ? { assignedFacilityId: facilityUuid } : {}),
        },
        select: {
          id: true,
          userId: true,
          fullName: true,
          employeeCode: true,
          employmentStatus: true,
          location: { select: { recordedAt: true } },
        },
      }),
      prisma.route.findMany({
        where: {
          createdAt: inPeriod,
          ...(facilityUuid ? { OR: [{ startFacilityId: facilityUuid }, { endFacilityId: facilityUuid }] } : {}),
        },
        select: {
          status: true,
          plannedDistanceKm: true,
          plannedDurationMin: true,
          totalStops: true,
          driverVehicleAssignment: { select: { driverId: true } },
        },
      }),
      prisma.service.findMany({ select: { id: true, serviceCode: true, serviceName: true } }),
      prisma.facility.findMany({
        where: facilityUuid ? { id: facilityUuid } : {},
        select: { id: true, facilityCode: true, facilityName: true, operatingStatus: true },
      }),
      prisma.package.groupBy({
        by: ['currentFacilityId'],
        where: {
          currentFacilityId: facilityUuid ? facilityUuid : { not: null },
          order: { status: { in: OPEN_STATUSES as any } },
        },
        _count: { _all: true },
      }),
      prisma.codRemittance.aggregate({
        where: { status: 'PENDING', ...(facilityUuid ? { facilityId: facilityUuid } : {}) },
        _sum: { expectedAmount: true },
        _count: { _all: true },
      }),
    ]);

    // ---------------- KPIs ----------------
    const current = computeDeliveryKpis(orders.map(toDeliveryInput));
    const previous = computeDeliveryKpis(previousOrders.map(toDeliveryInput));
    const revenue = sum(orders.map(o => revenueOf(o, facilityUuid)));
    const previousRevenue = sum(previousOrders.map(o => revenueOf(o, facilityUuid)));
    const revenueOrderCount = orders.filter(o => o.status !== 'CANCELLED' && revenueOf(o, facilityUuid) > 0).length;
    const prevRevenueOrderCount = previousOrders.filter(o => o.status !== 'CANCELLED' && revenueOf(o, facilityUuid) > 0).length;
    const cancelled = orders.filter(o => o.status === 'CANCELLED').length;
    const previousCancelled = previousOrders.filter(o => o.status === 'CANCELLED').length;

    const kpi = (value: number | null, prev: number | null) => ({
      value,
      previous: prev,
      changePercent: percentChange(value, prev),
    });

    // ---------------- Trend (volume vs delivered vs failed, revenue) ----------------
    const slots = buildBuckets(period);
    const trendMap = new Map(
      slots.map(s => [s.key, { key: s.key, label: s.label, created: 0, delivered: 0, failed: 0, revenue: 0 }])
    );
    for (const o of orders) {
      const row = trendMap.get(bucketKey(o.createdAt, period.bucket));
      if (row) {
        row.created++;
        row.revenue += revenueOf(o, facilityUuid);
      }
    }
    const countedDelivery = new Set<string>();
    for (const e of deliveryEvents) {
      const row = trendMap.get(bucketKey(e.createdAt, period.bucket));
      if (!row) continue;
      if (DELIVERED_STATUSES.includes(e.status)) {
        if (countedDelivery.has(e.orderId)) continue; // DELIVERED → COMPLETED counts once
        countedDelivery.add(e.orderId);
        row.delivered++;
      } else {
        row.failed++;
      }
    }

    // ---------------- Pipeline ----------------
    const stageCounts = new Map<string, number>(PIPELINE_STAGES.map(s => [s.key, 0]));
    for (const o of orders) stageCounts.set(stageOf(o.status), (stageCounts.get(stageOf(o.status)) || 0) + 1);
    const liveStageCounts = new Map<string, number>();
    for (const o of openOrders) liveStageCounts.set(stageOf(o.status), (liveStageCounts.get(stageOf(o.status)) || 0) + 1);

    // ---------------- Exceptions ----------------
    const overdueCount = openOrders.filter(o => o.estimatedDeliveryDate && o.estimatedDeliveryDate < now).length;
    const stuckCount = openOrders.filter(o => now.getTime() - o.updatedAt.getTime() > STUCK_AFTER_MS).length;
    const failureReasons = new Map<string, number>();
    for (const g of failureHistory) {
      const key = normaliseReason(g.reason);
      failureReasons.set(key, (failureReasons.get(key) || 0) + g._count._all);
    }

    // ---------------- Fleet & drivers ----------------
    const vehicles = { ACTIVE: 0, MAINTENANCE: 0, RETIRED: 0 } as Record<string, number>;
    for (const g of vehicleGroups) vehicles[g.operatingStatus] = g._count._all;

    const onlineCutoff = now.getTime() - ONLINE_WINDOW_MS;
    const activeDrivers = driverStaff.filter(d => d.employmentStatus === 'ACTIVE');
    const onlineDrivers = driverStaff.filter(
      d => d.employmentStatus === 'ACTIVE' || (d.location && d.location.recordedAt.getTime() >= onlineCutoff)
    );

    const routeStatus = { PLANNED: 0, ASSIGNED: 0, IN_PROGRESS: 0, COMPLETED: 0, CANCELLED: 0 } as Record<string, number>;
    for (const r of routes) routeStatus[r.status] = (routeStatus[r.status] || 0) + 1;
    const liveRoutes = routes.filter(r => r.status !== 'CANCELLED');
    const totalKm = sum(liveRoutes.map(r => num(r.plannedDistanceKm)));
    const totalStops = sum(liveRoutes.map(r => r.totalStops));
    const busyDriverIds = new Set(
      routes.filter(r => r.status === 'IN_PROGRESS').map(r => r.driverVehicleAssignment?.driverId).filter(Boolean)
    );

    // Driver leaderboard: who actually closed delivery stops in the period.
    const staffByUser = new Map(driverStaff.map(d => [d.userId, d]));
    const driverStats = new Map<string, { success: number; failed: number; km: number; routes: number }>();
    const statFor = (id: string) => {
      if (!driverStats.has(id)) driverStats.set(id, { success: 0, failed: 0, km: 0, routes: 0 });
      return driverStats.get(id)!;
    };
    const seenDriverDelivery = new Set<string>();
    for (const e of deliveryEvents) {
      const driver = e.changedByUserId ? staffByUser.get(e.changedByUserId) : undefined;
      if (!driver) continue;
      if (DELIVERED_STATUSES.includes(e.status)) {
        const k = `${driver.id}:${e.orderId}`;
        if (seenDriverDelivery.has(k)) continue;
        seenDriverDelivery.add(k);
        statFor(driver.id).success++;
      } else if (e.status === 'DELIVERY_FAILED') {
        statFor(driver.id).failed++;
      }
    }
    for (const r of liveRoutes) {
      const id = r.driverVehicleAssignment?.driverId;
      if (!id) continue;
      const s = statFor(id);
      s.routes++;
      s.km += num(r.plannedDistanceKm);
    }
    const staffById = new Map(driverStaff.map(d => [d.id, d]));
    const topDrivers = [...driverStats.entries()]
      .filter(([id]) => staffById.has(id))
      .map(([id, s]) => ({
        id,
        name: staffById.get(id)!.fullName,
        code: staffById.get(id)!.employeeCode,
        delivered: s.success,
        failed: s.failed,
        successRate: pct(s.success, s.success + s.failed),
        routes: s.routes,
        distanceKm: Math.round(s.km * 10) / 10,
        online: onlineDrivers.some(d => d.id === id),
      }))
      .sort((a, b) => b.delivered - a.delivered || b.distanceKm - a.distanceKm)
      .slice(0, 8);

    // ---------------- Service mix ----------------
    const serviceStats = new Map<string, { orders: number; revenue: number; delivered: number }>();
    for (const o of orders) {
      const s = serviceStats.get(o.serviceId) || { orders: 0, revenue: 0, delivered: 0 };
      s.orders++;
      s.revenue += revenueOf(o, facilityUuid);
      if (DELIVERED_STATUSES.includes(o.status)) s.delivered++;
      serviceStats.set(o.serviceId, s);
    }
    const serviceMix = services
      .map(s => ({ code: s.serviceCode, name: s.serviceName, ...(serviceStats.get(s.id) || { orders: 0, revenue: 0, delivered: 0 }) }))
      .filter(s => s.orders > 0)
      .sort((a, b) => b.orders - a.orders);

    // ---------------- Facility performance & lanes ----------------
    const facilityById = new Map(facilities.map(f => [f.id, f]));
    const facilityStats = new Map<string, { outbound: number; inbound: number; delivered: number; unsuccessful: number }>();
    const facStat = (id: string) => {
      if (!facilityStats.has(id)) facilityStats.set(id, { outbound: 0, inbound: 0, delivered: 0, unsuccessful: 0 });
      return facilityStats.get(id)!;
    };
    const laneStats = new Map<string, { from: string; to: string; orders: number; delivered: number; revenue: number }>();
    for (const o of orders) {
      if (o.originFacilityId) facStat(o.originFacilityId).outbound++;
      if (o.destinationFacilityId) {
        const s = facStat(o.destinationFacilityId);
        s.inbound++;
        if (DELIVERED_STATUSES.includes(o.status)) s.delivered++;
        if (['DELIVERY_FAILED', 'RETURNING', 'RETURNED'].includes(o.status)) s.unsuccessful++;
      }
      if (o.originFacilityId && o.destinationFacilityId) {
        const key = `${o.originFacilityId}>${o.destinationFacilityId}`;
        const lane = laneStats.get(key) || { from: o.originFacilityId, to: o.destinationFacilityId, orders: 0, delivered: 0, revenue: 0 };
        lane.orders++;
        lane.revenue += revenueOf(o, facilityUuid);
        if (DELIVERED_STATUSES.includes(o.status)) lane.delivered++;
        laneStats.set(key, lane);
      }
    }
    const backlogByFacility = new Map(backlogGroups.map(g => [g.currentFacilityId as string, g._count._all]));
    const facilityRows = facilities
      .map(f => {
        const s = facilityStats.get(f.id) || { outbound: 0, inbound: 0, delivered: 0, unsuccessful: 0 };
        return {
          id: f.id,
          code: f.facilityCode,
          name: f.facilityName,
          status: f.operatingStatus,
          outbound: s.outbound,
          inbound: s.inbound,
          backlog: backlogByFacility.get(f.id) || 0,
          successRate: pct(s.delivered, s.delivered + s.unsuccessful),
        };
      })
      .filter(f => f.outbound + f.inbound + f.backlog > 0)
      .sort((a, b) => b.outbound + b.inbound - (a.outbound + a.inbound))
      .slice(0, 8);

    const facilityLabel = (id: string) => facilityById.get(id)?.facilityCode || 'Ngoài phạm vi';
    const lanes = [...laneStats.values()]
      .sort((a, b) => b.orders - a.orders)
      .slice(0, 6)
      .map(l => ({
        from: facilityLabel(l.from),
        to: facilityLabel(l.to),
        orders: l.orders,
        revenue: l.revenue,
        successRate: pct(l.delivered, l.orders),
      }));

    // ---------------- Demand heatmap (weekday × hour, Vietnam time) ----------------
    const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
    for (const o of orders) {
      const { weekday, hour } = vnWeekdayHour(o.createdAt);
      heatmap[weekday][hour]++;
    }

    // ---------------- COD ----------------
    // Đơn đã hủy hoặc đang/đã hoàn trả sẽ không thu hộ COD từ người nhận (trừ khi đã thu trước đó)
    // COD chỉ tính cho bưu cục đích (nơi tài xế đi giao thu tiền hộ và nộp về bưu cục)
    const NON_COLLECTIBLE_COD_STATUSES = new Set(['CANCELLED', 'RETURNING', 'RETURNED']);
    let codTotal = 0, codCollected = 0, codRemitted = 0, codPending = 0, codOrders = 0;
    for (const o of orders) {
      const codOwnerId = o.destinationFacilityId ?? o.originFacilityId;
      if (facilityUuid && codOwnerId !== facilityUuid) continue;
      const p = o.payment;
      const amount = num(p?.finalCodAmount);
      const isAlreadyCollected = p?.codCollectionStatus === 'COLLECTED' || p?.codCollectionStatus === 'REMITTED';
      if (!p || amount <= 0 || (NON_COLLECTIBLE_COD_STATUSES.has(o.status) && !isAlreadyCollected)) continue;
      codOrders++;
      codTotal += amount;
      const collected = num(p.actualCodCollected ?? p.finalCodAmount);
      if (p.codCollectionStatus === 'REMITTED') {
        codRemitted += collected;
        codCollected += collected;
      } else if (p.codCollectionStatus === 'COLLECTED') {
        codCollected += collected;
      } else {
        codPending += amount;
      }
    }

    // ---------------- Shipping & Return Fee Cashflow ----------------
    let shipTotal = 0, shipRemitted = 0, shipHeldByDrivers = 0, shipPending = 0, shipOrders = 0;
    for (const o of orders) {
      if (o.status === 'CANCELLED') continue;
      const p = o.payment;
      const { forwardFee, returnFee, total: orderTotal } = scopedFeeParts(o, facilityUuid);
      if (orderTotal <= 0) continue;

      shipOrders++;
      shipTotal += orderTotal;

      // 1. Cước chiều đi + bảo hiểm
      if (forwardFee > 0) {
        const collectedForward = num(p?.actualShippingCollected ?? forwardFee);
        if (p?.shippingCollectionStatus === 'REMITTED') {
          shipRemitted += collectedForward;
        } else if (p?.shippingCollectionStatus === 'COLLECTED') {
          shipHeldByDrivers += collectedForward;
        } else if (p?.shippingPaymentStatus === 'PAID') {
          shipRemitted += forwardFee;
        } else {
          shipPending += forwardFee;
        }
      }

      // 2. Phí hoàn trả (nếu có)
      if (returnFee > 0) {
        if (p?.expressReturnCollectionStatus === 'REMITTED') {
          shipRemitted += returnFee;
        } else if (p?.expressReturnCollectionStatus === 'COLLECTED') {
          shipHeldByDrivers += returnFee;
        } else if (o.status === 'RETURNED' && p?.expressReturnCollectionStatus === 'NOT_APPLICABLE') {
          shipRemitted += returnFee;
        } else {
          shipPending += returnFee;
        }
      }
    }

    return {
      generatedAt: now.toISOString(),
      period: {
        timeRange: period.timeRange,
        bucket: period.bucket,
        start: period.start.toISOString(),
        end: period.end.toISOString(),
        previousStart: period.previousStart.toISOString(),
      },
      facilityId: facilityUuid ?? 'ALL',
      kpis: {
        orders: kpi(orders.length, previousOrders.length),
        revenue: kpi(revenue, previousRevenue),
        delivered: kpi(current.delivered, previous.delivered),
        successRate: kpi(current.successRate, previous.successRate),
        onTimeRate: { ...kpi(current.onTimeRate, previous.onTimeRate), measured: current.onTimeMeasured },
        avgLeadTimeHours: kpi(current.avgLeadTimeHours, previous.avgLeadTimeHours),
        cancelRate: kpi(pct(cancelled, orders.length), pct(previousCancelled, previousOrders.length)),
        avgRevenuePerOrder: kpi(
          revenueOrderCount > 0 ? Math.round(revenue / revenueOrderCount) : null,
          prevRevenueOrderCount > 0 ? Math.round(previousRevenue / prevRevenueOrderCount) : null
        ),
      },
      trend: [...trendMap.values()],
      pipeline: PIPELINE_STAGES.map(s => ({
        key: s.key,
        label: s.label,
        count: stageCounts.get(s.key) || 0,
        live: liveStageCounts.get(s.key) || 0,
      })),
      exceptions: {
        openOrders: openOrders.length,
        overdue: overdueCount,
        stuck48h: stuckCount,
        failedInPeriod: sum([...failureReasons.values()]),
        returning: orders.filter(o => o.status === 'RETURNING' || o.status === 'RETURNED').length,
        overdueOrders: overdueList.map(o => ({
          orderCode: o.orderCode,
          status: o.status,
          promisedAt: o.estimatedDeliveryDate?.toISOString() ?? null,
          hoursLate: o.estimatedDeliveryDate
            ? Math.round((now.getTime() - o.estimatedDeliveryDate.getTime()) / 3_600_000)
            : 0,
          destination: o.destinationFacility?.facilityCode ?? null,
          area: o.deliveryAddressText.split(',').slice(-2).join(',').trim(),
        })),
        failureReasons: [...failureReasons.entries()]
          .map(([reason, count]) => ({ reason, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 5),
      },
      fleet: {
        vehicles: {
          total: sum(Object.values(vehicles)),
          active: vehicles.ACTIVE,
          maintenance: vehicles.MAINTENANCE,
          retired: vehicles.RETIRED,
        },
        drivers: {
          total: driverStaff.length,
          active: activeDrivers.length,
          online: onlineDrivers.length,
          onRoute: busyDriverIds.size,
        },
        routes: { total: routes.length, ...routeStatus },
        totalKm: Math.round(totalKm * 10) / 10,
        avgKmPerRoute: liveRoutes.length ? Math.round((totalKm / liveRoutes.length) * 10) / 10 : null,
        avgStopsPerRoute: liveRoutes.length ? Math.round((totalStops / liveRoutes.length) * 10) / 10 : null,
        revenuePerKm: totalKm > 0 ? Math.round(revenue / totalKm) : null,
      },
      serviceMix,
      facilities: facilityRows,
      lanes,
      heatmap,
      cod: {
        orders: codOrders,
        total: codTotal,
        collected: codCollected,
        remitted: codRemitted,
        pendingCollection: codPending,
        heldByDrivers: codCollected - codRemitted,
        pendingRemittances: {
          count: pendingRemittances._count._all,
          amount: num(pendingRemittances._sum.expectedAmount),
        },
      },
      shippingCashflow: {
        orders: shipOrders,
        total: shipTotal,
        remitted: shipRemitted,
        heldByDrivers: shipHeldByDrivers,
        pendingCollection: shipPending,
      },
      topDrivers,
    };
  }
}

export const dashboardService = new DashboardService();
export type DashboardPayload = Awaited<ReturnType<DashboardService['getDashboard']>>;
