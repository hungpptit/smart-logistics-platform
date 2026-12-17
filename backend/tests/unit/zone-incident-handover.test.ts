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
import { OrderService } from '../../src/services/order.service';
import { BadRequestException } from '../../src/middlewares/error.middleware';

function createZoneScanHarness(params: {
  orderStatus: OrderStatus;
  stops: Array<{
    id: string;
    orderId: string;
    shipmentId: string | null;
    stopType: RouteStopType;
    status: RouteStopStatus;
  }>;
  routeCode?: string;
  routeId?: string;
}) {
  const routeId = params.routeId || 'route-del-1';
  const routeCode = params.routeCode || 'RT-DEL-001';
  const events: string[] = [];

  const routeState: any = {
    id: routeId,
    routeCode,
    status: RouteStatus.IN_PROGRESS,
    startFacilityId: 'fac-1',
    driverVehicleAssignmentId: 'dva-1',
    startFacility: { id: 'fac-1', facilityName: 'Kho Test' },
    driverVehicleAssignment: {
      driverId: 'drv-1',
      driver: { fullName: 'Tài xế Test', employeeCode: 'DRV001' },
    },
    stops: params.stops.map((s) => ({
      ...s,
      facilityId: null,
      order: {
        id: s.orderId,
        orderCode: `ORD-${s.orderId}`,
        status: s.orderId === 'ord-1' ? params.orderStatus : OrderStatus.DELIVERED,
      },
      shipment: null,
    })),
  };

  const orderState: any = {
    id: 'ord-1',
    orderCode: 'ORD-ord-1',
    status: params.orderStatus,
    pickupType: 'PICKUP',
    originFacilityId: 'fac-1',
    destinationFacilityId: 'fac-1',
    customerId: 'cust-1',
    deliveryFailedCount: 1,
    package: {
      id: 'pkg-1',
      packageCode: 'PKG-ord-1',
      weight: 2,
      length: 20,
      width: 15,
      height: 10,
      isFragile: false,
      temperatureRequirement: null,
      storageType: null,
      keepUpright: false,
      placeOnTop: false,
      shipmentPackages: [{ shipmentId: 'sh-1' }],
    },
  };

  const orderUpdates: any[] = [];
  const shipmentUpdates: any[] = [];
  const deletedShipmentPackages: any[] = [];
  const staffUpdates: any[] = [];
  let lockCalledWithRoute: string | null = null;

  const tx: any = {
    $executeRaw: async (strings: TemplateStringsArray, ...values: any[]) => {
      const lockKey = String(values[0] || '');
      events.push(`lock:${lockKey}`);
      if (lockKey.startsWith('route:')) {
        lockCalledWithRoute = lockKey;
      }
      return 1;
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('tote_code_counters')) {
        return [{ last_seq: 1 }];
      }
      return [];
    },
    route: {
      findFirst: async () => ({
        ...routeState,
        stops: routeState.stops.map((s: any) => ({ ...s })),
      }),
      findMany: async () => [
        {
          ...routeState,
          stops: routeState.stops.map((s: any) => ({
            ...s,
            order: {
              ...s.order,
              status: s.orderId === 'ord-1' ? orderState.status : s.order.status,
            },
          })),
        },
      ],
      updateMany: async ({ data }: any) => {
        events.push(`route.updateMany:${data.status}`);
        routeState.status = data.status;
        return { count: 1 };
      },
    },
    routeStop: {
      findMany: async () => [
        {
          ...routeState.stops[0],
          route: routeState,
        },
      ],
      findFirst: async () => ({ routeId }),
      updateMany: async ({ where, data }: any) => {
        events.push(`routeStop.updateMany:${data.status}`);
        if (where?.id?.in) {
          const idSet = new Set(where.id.in);
          for (const s of routeState.stops) {
            if (idSet.has(s.id)) s.status = data.status;
          }
        } else if (where?.status?.notIn) {
          const blocked = new Set(where.status.notIn);
          for (const s of routeState.stops) {
            if (!blocked.has(s.status)) s.status = data.status;
          }
        }
        return { count: 1 };
      },
    },
    order: {
      findUniqueOrThrow: async () => structuredClone(orderState),
      update: async ({ data }: any) => {
        events.push(`order.update:${data.status || 'KEEP'}`);
        orderUpdates.push(data);
        if (data.status) orderState.status = data.status;
        return structuredClone(orderState);
      },
    },
    package: {
      update: async () => ({}),
    },
    toteBag: {
      upsert: async () => ({ id: 'tote-1' }),
      findMany: async () => [],
      create: async ({ data }: any) => ({ id: 'tote-1', ...data }),
      update: async ({ data }: any) => ({ id: 'tote-1', ...data }),
    },
    warehouseScan: {
      findMany: async () => [],
      deleteMany: async () => ({ count: 0 }),
      findFirst: async () => null,
      updateMany: async () => ({ count: 0 }),
      create: async () => {
        events.push('warehouseScan.create');
        return {};
      },
    },
    shipment: {
      update: async ({ data }: any) => {
        events.push(`shipment.update:${data.status}`);
        shipmentUpdates.push(data);
        return {};
      },
    },
    orderStatusHistory: {
      create: async () => ({}),
    },
    shipmentPackage: {
      deleteMany: async ({ where }: any) => {
        events.push('shipmentPackage.deleteMany');
        deletedShipmentPackages.push(where);
        return { count: 1 };
      },
    },
    driverVehicleAssignment: {
      update: async () => ({}),
    },
    staff: {
      update: async (args: any) => {
        staffUpdates.push(args);
        return {};
      },
    },
  };

  const mockDb: any = {
    systemSetting: {
      findMany: async () => [],
    },
    order: {
      findFirst: async () => structuredClone(orderState),
    },
    facilityZone: {
      findUnique: async () => ({
        id: 'zone-1',
        zoneCode: 'ZONE-W-LOCAL-DELIVERY',
        zoneName: 'Khu vực giao hàng tại kho',
        facilityId: 'fac-1',
        facility: { id: 'fac-1', facilityName: 'Kho Test' },
      }),
    },
    $transaction: async <T>(fn: (txArg: any) => Promise<T>): Promise<T> => await fn(tx),
  };

  return {
    mockDb,
    events,
    orderState,
    routeState,
    orderUpdates,
    shipmentUpdates,
    deletedShipmentPackages,
    staffUpdates,
    getLockKey: () => lockCalledWithRoute,
  };
}

test('assignPackageToZone blocks unlocked scan of OUT_FOR_DELIVERY package on incident-stopped SKIPPED delivery stop', async () => {
  const h = createZoneScanHarness({
    orderStatus: OrderStatus.OUT_FOR_DELIVERY,
    stops: [
      {
        id: 'stop-1',
        orderId: 'ord-1',
        shipmentId: 'sh-1',
        stopType: RouteStopType.DELIVERY,
        status: RouteStopStatus.SKIPPED,
      },
    ],
  });

  const svc = new OrderService();
  await assert.rejects(
    () => svc.assignPackageToZone('ORD-ord-1', 'zone-1', 'staff-1', undefined, undefined, h.mockDb),
    (err: any) => err instanceof BadRequestException && String(err.message).includes('RT-DEL-001')
  );
});

test('assignPackageToZone Case 2 incident return transitions Order -> AT_HUB (no deliveryFailedCount++), preserves strict order before deleting ShipmentPackage, and completes route', async () => {
  const h = createZoneScanHarness({
    orderStatus: OrderStatus.OUT_FOR_DELIVERY,
    stops: [
      {
        id: 'stop-1',
        orderId: 'ord-1',
        shipmentId: 'sh-1',
        stopType: RouteStopType.DELIVERY,
        status: RouteStopStatus.SKIPPED,
      },
    ],
  });

  const svc = new OrderService();
  const res = await svc.assignPackageToZone('ORD-ord-1', 'zone-1', 'staff-1', undefined, 'RT-DEL-001', h.mockDb);

  assert.equal(h.getLockKey(), 'route:route-del-1');
  assert.equal(h.orderState.status, OrderStatus.AT_HUB);
  assert.equal(h.orderUpdates[0].deliveryFailedCount, undefined);
  assert.equal(h.shipmentUpdates[0].status, ShipmentStatus.AT_HUB);
  assert.deepEqual(h.deletedShipmentPackages[0], { packageId: 'pkg-1' });
  assert.equal(res.pickupHandover?.routeCompleted, true);
  assert.equal(h.routeState.status, RouteStatus.COMPLETED);
  assert.equal(h.staffUpdates[0].data.employmentStatus, DriverEmploymentStatus.ACTIVE);

  // Strict sequence inside transaction: lock -> warehouseScan -> order.AT_HUB -> routeStop.DEPARTED -> shipmentPackage.deleteMany
  const idxScan = h.events.indexOf('warehouseScan.create');
  const idxOrder = h.events.indexOf('order.update:AT_HUB');
  const idxStop = h.events.indexOf('routeStop.updateMany:DEPARTED');
  const idxDelPkg = h.events.indexOf('shipmentPackage.deleteMany');
  assert.ok(idxScan >= 0 && idxScan < idxOrder && idxOrder < idxStop && idxStop < idxDelPkg);
});

test('assignPackageToZone Case 2 DELIVERY_FAILED return auto-transitions Order -> AT_HUB (for <3 fails) and does NOT delete ShipmentPackage', async () => {
  const h = createZoneScanHarness({
    orderStatus: OrderStatus.DELIVERY_FAILED,
    stops: [
      {
        id: 'stop-1',
        orderId: 'ord-1',
        shipmentId: 'sh-1',
        stopType: RouteStopType.DELIVERY,
        status: RouteStopStatus.FAILED,
      },
    ],
  });

  const svc = new OrderService();
  const res = await svc.assignPackageToZone('ORD-ord-1', 'zone-1', 'staff-1', undefined, 'RT-DEL-001', h.mockDb);

  assert.equal(h.orderState.status, OrderStatus.AT_HUB);
  assert.equal(h.orderUpdates[0].status, OrderStatus.AT_HUB);
  assert.equal(h.deletedShipmentPackages.length, 0);
  assert.equal(res.pickupHandover?.routeCompleted, true);
  assert.equal(h.routeState.status, RouteStatus.COMPLETED);
});
