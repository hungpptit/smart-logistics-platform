import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DriverEmploymentStatus,
  OrderStatus,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShipmentStatus,
} from '@prisma/client';
import {
  classifyOpenStopsForIncidentStop,
  RoutingService,
} from '../../src/services/routing/routing.service';
import { isDriverAssignedToOrder } from '../../src/utils/order-access.util';

test('classifyOpenStopsForIncidentStop guards against stale ARRIVED stops that are already PICKED_UP/DELIVERED/CANCELLED', () => {
  const classified = classifyOpenStopsForIncidentStop([
    {
      id: 'st-picked-arrived',
      stopType: RouteStopType.PICKUP,
      status: RouteStopStatus.ARRIVED,
      facilityId: null,
      orderId: 'o1',
      shipmentId: 'sh1',
      order: { id: 'o1', orderCode: 'ORD-1', status: OrderStatus.PICKED_UP },
    },
    {
      id: 'st-unpicked-arrived',
      stopType: RouteStopType.PICKUP,
      status: RouteStopStatus.ARRIVED,
      facilityId: null,
      orderId: 'o2',
      shipmentId: 'sh2',
      order: { id: 'o2', orderCode: 'ORD-2', status: OrderStatus.PICKING },
    },
    {
      id: 'st-delivered-arrived',
      stopType: RouteStopType.DELIVERY,
      status: RouteStopStatus.ARRIVED,
      facilityId: null,
      orderId: 'o3',
      shipmentId: 'sh3',
      order: { id: 'o3', orderCode: 'ORD-3', status: OrderStatus.DELIVERED },
    },
    {
      id: 'st-cancelled-pending',
      stopType: RouteStopType.DELIVERY,
      status: RouteStopStatus.PENDING,
      facilityId: null,
      orderId: 'o4',
      shipmentId: 'sh4',
      order: { id: 'o4', orderCode: 'ORD-4', status: OrderStatus.CANCELLED },
    },
    {
      id: 'st-broken-truck',
      stopType: RouteStopType.DELIVERY,
      status: RouteStopStatus.ARRIVED,
      facilityId: null,
      orderId: 'o5',
      shipmentId: 'sh5',
      order: { id: 'o5', orderCode: 'ORD-5', status: OrderStatus.OUT_FOR_DELIVERY },
    },
    {
      id: 'st-linehaul',
      stopType: RouteStopType.HUB,
      status: RouteStopStatus.PENDING,
      facilityId: 'fac-1',
      orderId: null,
      shipmentId: 'sh6',
    },
  ]);

  assert.deepEqual(classified.staleDepartedStopIds, ['st-picked-arrived', 'st-delivered-arrived']);
  assert.deepEqual(classified.staleCancelledStopIds, ['st-cancelled-pending']);
  assert.deepEqual(classified.pickupIncidentStops.map((s) => s.stopId), ['st-unpicked-arrived']);
  assert.deepEqual(classified.deliveryIncidentStops.map((s) => s.stopId), ['st-broken-truck']);
});

interface MockRouteState {
  route: any;
  orderUpdates: Array<{ where: any; data: any }>;
  shipmentUpdates: Array<{ where: any; data: any }>;
  deletedShipmentPackages: Array<any>;
  orderHistories: Array<any>;
  trackingEvents: Array<any>;
  dvaUpdates: Array<any>;
  staffUpdates: Array<any>;
}

function createInMemoryRouteHarness(initialState: any) {
  const state: MockRouteState = {
    route: structuredClone(initialState),
    orderUpdates: [],
    shipmentUpdates: [],
    deletedShipmentPackages: [],
    orderHistories: [],
    trackingEvents: [],
    dvaUpdates: [],
    staffUpdates: [],
  };

  let lockTail = Promise.resolve();

  const applyStopStatusUpdate = (ids: string[], nextStatus: RouteStopStatus) => {
    const idSet = new Set(ids);
    for (const s of state.route.stops) {
      if (idSet.has(s.id)) {
        s.status = nextStatus;
      }
    }
  };

  const fakeTx: any = {
    $executeRaw: async () => 1,
    route: {
      findUnique: async () => structuredClone(state.route),
      update: async ({ data }: any) => {
        Object.assign(state.route, data);
        return structuredClone(state.route);
      },
    },
    routeStop: {
      updateMany: async ({ where, data }: any) => {
        if (where?.id?.in) {
          applyStopStatusUpdate(where.id.in, data.status);
        } else if (where?.status?.notIn) {
          const blocked = new Set(where.status.notIn);
          for (const s of state.route.stops) {
            if (!blocked.has(s.status)) s.status = data.status;
          }
        }
        return { count: 1 };
      },
    },
    order: {
      updateMany: async ({ where, data }: any) => {
        state.orderUpdates.push({ where, data });
        const ids = new Set<string>(where?.id?.in || []);
        const allowed = where?.status?.in ? new Set<string>(where.status.in) : null;
        for (const s of state.route.stops) {
          if (s.order && ids.has(s.order.id) && (!allowed || allowed.has(s.order.status))) {
            s.order.status = data.status;
          }
        }
        return { count: ids.size };
      },
    },
    orderStatusHistory: {
      createMany: async ({ data }: any) => {
        state.orderHistories.push(...data);
        return { count: data.length };
      },
    },
    shipmentPackage: {
      deleteMany: async ({ where }: any) => {
        state.deletedShipmentPackages.push(where);
        return { count: 1 };
      },
    },
    shipment: {
      updateMany: async ({ where, data }: any) => {
        state.shipmentUpdates.push({ where, data });
        return { count: where?.id?.in?.length || 0 };
      },
    },
    trackingEvent: {
      createMany: async ({ data }: any) => {
        state.trackingEvents.push(...data);
        return { count: data.length };
      },
    },
    user: {
      findFirst: async () => ({ id: 'user-fallback' }),
    },
    routeAdjustmentLog: {
      create: async ({ data }: any) => {
        const log = { id: `adj-${state.route.adjustmentLogs.length + 1}`, adjustedAt: new Date(), ...data };
        state.route.adjustmentLogs.unshift(log);
        return log;
      },
    },
    driverVehicleAssignment: {
      update: async (args: any) => {
        state.dvaUpdates.push(args);
        return {};
      },
    },
    staff: {
      update: async (args: any) => {
        state.staffUpdates.push(args);
        return {};
      },
    },
  };

  return {
    state,
    mockDb: {
      route: { findFirst: async () => ({ id: state.route.id }) },
      $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
        // Simulate pg_advisory_xact_lock serializing parallel transactions on same routeId
        const prev = lockTail;
        let release!: () => void;
        lockTail = new Promise<void>((resolve) => {
          release = resolve;
        });
        await prev;
        try {
          await new Promise((r) => setTimeout(r, 10));
          return await fn(fakeTx);
        } finally {
          release();
        }
      },
    } as any,
  };
}

test('RoutingService.reportRouteIncidentStop handles Case 1 (10 pickup orders) + parallel Promise.all idempotency race', async () => {
  const initialRoute = {
    id: '11111111-1111-4111-8111-111111111111',
    routeCode: 'RT-PICK-10',
    status: RouteStatus.IN_PROGRESS,
    driverVehicleAssignmentId: 'dva-1',
    driverVehicleAssignment: {
      driverId: 'drv-1',
      driver: { id: 'drv-1', userId: 'usr-drv-1', fullName: 'Tài xế A' },
    },
    adjustmentLogs: [],
    stops: [
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `stp-p-${i + 1}`,
        stopType: RouteStopType.PICKUP,
        status: RouteStopStatus.DEPARTED,
        facilityId: null,
        orderId: `ord-p-${i + 1}`,
        shipmentId: `sh-p-${i + 1}`,
        order: { id: `ord-p-${i + 1}`, orderCode: `ORD-P-${i + 1}`, status: OrderStatus.PICKED_UP },
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        id: `stp-f-${i + 1}`,
        stopType: RouteStopType.PICKUP,
        status: RouteStopStatus.FAILED,
        facilityId: null,
        orderId: `ord-f-${i + 1}`,
        shipmentId: `sh-f-${i + 1}`,
        order: { id: `ord-f-${i + 1}`, orderCode: `ORD-F-${i + 1}`, status: OrderStatus.PICK_FAILED },
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        id: `stp-s-${i + 1}`,
        stopType: RouteStopType.PICKUP,
        status: RouteStopStatus.ARRIVED,
        facilityId: null,
        orderId: `ord-s-${i + 1}`,
        shipmentId: `sh-s-${i + 1}`,
        order: { id: `ord-s-${i + 1}`, orderCode: `ORD-S-${i + 1}`, status: OrderStatus.PICKING },
      })),
    ],
  };

  const harness = createInMemoryRouteHarness(initialRoute);
  const svc = new RoutingService();
  // Race: fire 2 concurrent incident-stop requests in parallel
  const [r1, r2] = await Promise.all([
    svc.reportRouteIncidentStop(initialRoute.id, 'usr-drv-1', ['DRIVER'], 'Tài xế mệt giữa ca', harness.mockDb),
    svc.reportRouteIncidentStop(initialRoute.id, 'usr-drv-1', ['DRIVER'], 'Tài xế mệt giữa ca', harness.mockDb),
  ]);

  assert.equal(r1.idempotent, false);
  assert.equal(r2.idempotent, true);
  assert.equal(r1.autoCompleted, false);
  assert.equal(r1.skippedCount, 3);
  assert.equal(r1.requiredHandoverCount, 5);
  assert.equal(r2.requiredHandoverCount, 5);

  // Chỉ tạo đúng 1 RouteAdjustmentLog dù chạy song song 2 request
  assert.equal(harness.state.route.adjustmentLogs.length, 1);
  assert.equal(harness.state.route.adjustmentLogs[0].adjustmentType, 'INCIDENT_STOP');

  // 3 đơn chưa lấy quay về READY_FOR_PICKUP và hủy đúng 3 shipment riêng của chúng
  assert.equal(harness.state.orderUpdates[0].data.status, OrderStatus.READY_FOR_PICKUP);
  assert.deepEqual(harness.state.orderUpdates[0].where.id.in, ['ord-s-1', 'ord-s-2', 'ord-s-3']);
  assert.equal(harness.state.shipmentUpdates[0].data.status, ShipmentStatus.CANCELLED);
  assert.deepEqual(harness.state.shipmentUpdates[0].where.id.in, ['sh-s-1', 'sh-s-2', 'sh-s-3']);
  assert.deepEqual(harness.state.deletedShipmentPackages[0], {
    shipmentId: { in: ['sh-s-1', 'sh-s-2', 'sh-s-3'] },
  });
});

test('RoutingService.reportRouteIncidentStop Case 1 edge (0 PICKED_UP) auto-completes + liberates driver + idempotent retry', async () => {
  const initialRoute = {
    id: '22222222-2222-4222-8222-222222222222',
    routeCode: 'RT-PICK-0',
    status: RouteStatus.IN_PROGRESS,
    driverVehicleAssignmentId: 'dva-2',
    driverVehicleAssignment: {
      driverId: 'drv-2',
      driver: { id: 'drv-2', userId: 'usr-drv-2', fullName: 'Tài xế B' },
    },
    adjustmentLogs: [],
    stops: [
      {
        id: 'stp-f-1',
        stopType: RouteStopType.PICKUP,
        status: RouteStopStatus.FAILED,
        facilityId: null,
        orderId: 'ord-f-1',
        shipmentId: 'sh-f-1',
        order: { id: 'ord-f-1', orderCode: 'ORD-F-1', status: OrderStatus.PICK_FAILED },
      },
      {
        id: 'stp-s-1',
        stopType: RouteStopType.PICKUP,
        status: RouteStopStatus.ARRIVED,
        facilityId: null,
        orderId: 'ord-s-1',
        shipmentId: 'sh-s-1',
        order: { id: 'ord-s-1', orderCode: 'ORD-S-1', status: OrderStatus.PICKING },
      },
    ],
  };

  const harness = createInMemoryRouteHarness(initialRoute);
  const svc = new RoutingService();
  const first = await svc.reportRouteIncidentStop(initialRoute.id, 'usr-drv-2', ['SHIPPER'], 'Hư xe sớm', harness.mockDb);
  assert.equal(first.autoCompleted, true);
  assert.equal(first.idempotent, false);
  assert.equal(first.requiredHandoverCount, 0);
  assert.equal(harness.state.route.status, RouteStatus.COMPLETED);
  assert.equal(harness.state.dvaUpdates.length, 1);
  assert.equal(harness.state.staffUpdates[0].data.employmentStatus, DriverEmploymentStatus.ACTIVE);

  // Sequential retry on already auto-completed route must succeed idempotently
  const second = await svc.reportRouteIncidentStop(initialRoute.id, 'usr-drv-2', ['SHIPPER'], 'Hư xe sớm', harness.mockDb);
  assert.equal(second.idempotent, true);
  assert.equal(second.autoCompleted, true);
  assert.equal(harness.state.route.adjustmentLogs.length, 1);
});

test('RoutingService.reportRouteIncidentStop Case 2 (10 delivery orders) keeps OUT_FOR_DELIVERY & marks 3 SKIPPED without touching deliveryFailedCount', async () => {
  const initialRoute = {
    id: '33333333-3333-4333-8333-333333333333',
    routeCode: 'RT-DEL-10',
    status: RouteStatus.IN_PROGRESS,
    driverVehicleAssignmentId: 'dva-3',
    driverVehicleAssignment: {
      driverId: 'drv-3',
      driver: { id: 'drv-3', userId: 'usr-drv-3', fullName: 'Tài xế C' },
    },
    adjustmentLogs: [],
    stops: [
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `stp-d-${i + 1}`,
        stopType: RouteStopType.DELIVERY,
        status: RouteStopStatus.DEPARTED,
        facilityId: null,
        orderId: `ord-d-${i + 1}`,
        shipmentId: `sh-d-${i + 1}`,
        order: { id: `ord-d-${i + 1}`, orderCode: `ORD-D-${i + 1}`, status: OrderStatus.DELIVERED },
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        id: `stp-df-${i + 1}`,
        stopType: RouteStopType.DELIVERY,
        status: RouteStopStatus.FAILED,
        facilityId: null,
        orderId: `ord-df-${i + 1}`,
        shipmentId: `sh-df-${i + 1}`,
        order: { id: `ord-df-${i + 1}`, orderCode: `ORD-DF-${i + 1}`, status: OrderStatus.DELIVERY_FAILED },
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        id: `stp-ds-${i + 1}`,
        stopType: RouteStopType.DELIVERY,
        status: RouteStopStatus.ARRIVED,
        facilityId: null,
        orderId: `ord-ds-${i + 1}`,
        shipmentId: `sh-ds-${i + 1}`,
        order: { id: `ord-ds-${i + 1}`, orderCode: `ORD-DS-${i + 1}`, status: OrderStatus.OUT_FOR_DELIVERY },
      })),
    ],
  };

  const harness = createInMemoryRouteHarness(initialRoute);
  const svc = new RoutingService();
  const res = await svc.reportRouteIncidentStop(initialRoute.id, 'usr-drv-3', ['DRIVER'], 'Sự cố xe / Thủng lốp', harness.mockDb);
  assert.equal(res.mode, 'DELIVERY_RETURN');
  assert.equal(res.skippedCount, 3);
  assert.equal(res.autoCompleted, false);
  assert.equal(res.requiredHandoverCount, 5); // 2 DELIVERY_FAILED + 3 incident stops
  assert.equal(res.handedOverCount, 0);
  // Tuyệt đối không đổi trạng thái order & không xóa ShipmentPackage khi chưa về kho
  assert.equal(harness.state.orderUpdates.length, 0);
  assert.equal(harness.state.deletedShipmentPackages.length, 0);
});

test('isDriverAssignedToOrder excludes SKIPPED stops so driver cannot mutate stopped stops', async () => {
  let capturedWhere: any = null;
  const fakeDb: any = {
    routeStop: {
      findFirst: async ({ where }: any) => {
        capturedWhere = where;
        return null;
      },
    },
  };

  const assigned = await isDriverAssignedToOrder(fakeDb, 'ord-1', 'drv-1', RouteStopType.DELIVERY);
  assert.equal(assigned, false);
  assert.deepEqual(capturedWhere.status, { not: RouteStopStatus.SKIPPED });
});
