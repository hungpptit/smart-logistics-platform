import test from 'node:test';
import assert from 'node:assert/strict';
import { OrderStatus, RouteStatus, RouteStopStatus, RouteStopType, ShipmentStatus } from '@prisma/client';
import { prisma } from '../../src/config/prisma';
import { buildOrderRouteChecklist } from '../../src/services/routing/order_route_checklist.service';
import { expressDispatchService } from '../../src/services/routing/express_dispatch.service';

test('buildOrderRouteChecklist skips FAILED/SKIPPED stops while keeping COMPLETED driver names for normal orders', async () => {
  // 1. Normal delivered batch order (COMPLETED route, DEPARTED stops) keeps driver actor names
  const normalOrder: any = {
    id: 'ord-std-1',
    orderCode: 'ORD-STD-1',
    status: 'DELIVERED',
    pickupType: 'PICKUP',
    service: { serviceCode: 'STANDARD', serviceName: 'Giao hàng Tiêu chuẩn' },
    createdAt: new Date().toISOString(),
    originFacility: { id: 'fac-1', facilityName: 'Bưu cục A' },
    destinationFacility: { id: 'fac-1', facilityName: 'Bưu cục A' },
    statusHistory: [
      { status: 'CREATED', reason: 'Khởi tạo', createdAt: new Date().toISOString() },
      { status: 'PICKED_UP', reason: 'Đã lấy', createdAt: new Date().toISOString() },
      { status: 'DELIVERED', reason: 'Đã giao', createdAt: new Date().toISOString() },
    ],
    package: { warehouseScans: [], currentFacility: null },
    routeStops: [
      {
        stopType: 'PICKUP',
        status: 'DEPARTED',
        route: {
          status: 'COMPLETED',
          driverVehicleAssignment: { driver: { fullName: 'Tài xế Gom Chuẩn' } },
        },
      },
      {
        stopType: 'DELIVERY',
        status: 'DEPARTED',
        route: {
          status: 'COMPLETED',
          driverVehicleAssignment: { driver: { fullName: 'Tài xế Giao Chuẩn' } },
        },
      },
    ],
  };

  const normalChecklist = await buildOrderRouteChecklist(normalOrder);
  const normalPickupStep = normalChecklist.find((s) => s.key === 'PICKUP');
  const normalDeliveryStep = normalChecklist.find((s) => s.key === 'DELIVERED');
  assert.equal(normalPickupStep?.actor, 'Tài xế Gom Chuẩn');
  assert.equal(normalDeliveryStep?.actor, 'Tài xế Giao Chuẩn');

  // 2. Rescheduled EXPRESS order in READY_FOR_PICKUP after PICK_FAILED must NOT show the old FAILED driver
  const expressRescheduled: any = {
    id: 'ord-exp-fail-1',
    orderCode: 'ORD-EXP-FAIL-1',
    status: 'READY_FOR_PICKUP',
    pickupType: 'PICKUP',
    service: { serviceCode: 'EXPRESS', serviceName: 'Giao hàng Hỏa tốc 2h' },
    createdAt: new Date().toISOString(),
    statusHistory: [
      { status: 'CREATED', reason: 'Tạo đơn', createdAt: new Date().toISOString() },
      { status: 'PICK_FAILED', reason: 'Khách hẹn lại', createdAt: new Date().toISOString() },
      { status: 'READY_FOR_PICKUP', reason: 'Người gửi hẹn lấy lại', createdAt: new Date().toISOString() },
    ],
    package: { warehouseScans: [], currentFacility: null },
    routeStops: [
      {
        stopType: 'PICKUP',
        status: 'FAILED',
        route: {
          status: 'COMPLETED',
          driverVehicleAssignment: { driver: { fullName: 'Tài xế Lần Trước' } },
        },
      },
      {
        stopType: 'DELIVERY',
        status: 'SKIPPED',
        route: {
          status: 'COMPLETED',
          driverVehicleAssignment: { driver: { fullName: 'Tài xế Lần Trước' } },
        },
      },
    ],
  };

  const expChecklist = await buildOrderRouteChecklist(expressRescheduled);
  const expPickupStep = expChecklist.find((s) => s.key === 'PICKUP');
  assert.notEqual(expPickupStep?.actor, 'Tài xế Lần Trước');
});

test('ExpressDispatchService cleans stale ShipmentPackage after PICK_FAILED and supports ignorePreviousRejections fallback', async () => {
  const origOrderFindFirst = prisma.order.findFirst;
  const origHistFindMany = prisma.orderStatusHistory.findMany;
  const origStaffFindMany = prisma.staff.findMany;
  const origStaffCount = prisma.staff.count;
  const origTx = prisma.$transaction;
  const origResolveGps = (expressDispatchService as any).resolveDriverGps;
  const origBuildBikeMatrix = (expressDispatchService as any).buildBikeMatrix;

  let deletedSpIds: string[] = [];
  let cancelledShipmentIds: string[] = [];
  let createdRoutesCount = 0;

  try {
    (prisma.order as any).findFirst = async () => ({
      id: 'ord-exp-retry-1',
      orderCode: 'ORD-EXP-RETRY-1',
      status: OrderStatus.READY_FOR_PICKUP,
      pickupLatitude: 10.8482,
      pickupLongitude: 106.7872,
      deliveryLatitude: 10.848,
      deliveryLongitude: 106.7599,
      pickupAddressText: '97 Man Thiện, Thủ Đức',
      deliveryAddressText: '180 Đặng Văn Bi, Thủ Đức',
      originFacilityId: 'fac-1',
      destinationFacilityId: 'fac-1',
      service: { serviceCode: 'EXPRESS' },
      package: { id: 'pkg-retry-1', weight: 1.5 },
      routeStops: [], // No active route stops (only dead FAILED/SKIPPED stops in DB)
    });

    (prisma.orderStatusHistory as any).findMany = async () => [
      { changedBy: { staff: { id: 'drv-1' } } },
      { changedBy: { staff: { id: 'drv-2' } } },
    ];

    const fakeDrivers = [
      {
        id: 'drv-1',
        userId: 'usr-drv-1',
        fullName: 'Tài xế 1',
        phone: '0901111111',
        assignedFacilityId: 'fac-1',
        driverTypes: [{ driverType: 'ON_DEMAND' }],
        location: null,
        assignedFacility: { address: { latitude: 10.849, longitude: 106.786 } },
        assignments: [
          {
            id: 'assign-1',
            isActive: true,
            vehicle: { id: 'veh-1', plateNumber: '59C1-11111', isRefrigerated: false, maxWeight: 50, vehicleType: { typeCode: 'MOTORCYCLE' } },
            routes: [],
          },
        ],
      },
    ];

    (prisma.staff as any).findMany = async (args: any) => {
      const excluded = args?.where?.id?.notIn || [];
      if (excluded.includes('drv-1')) return [];
      return fakeDrivers;
    };
    (prisma.staff as any).count = async () => 2;

    (expressDispatchService as any).resolveDriverGps = async () => ({
      coords: { lat: 10.8485, lng: 106.7868 },
      gpsAgeSec: 10,
    });

    (expressDispatchService as any).buildBikeMatrix = async (points: any[]) => ({
      distanceMatrix: points.map((_, i) => points.map((__, j) => (i === j ? 0 : 1800))),
      durationMatrix: points.map((_, i) => points.map((__, j) => (i === j ? 0 : 240))),
    });

    (prisma as any).$transaction = async (cb: any) => {
      const tx = {
        $executeRaw: async () => 1,
        order: {
          findUnique: async () => ({
            id: 'ord-exp-retry-1',
            orderCode: 'ORD-EXP-RETRY-1',
            status: OrderStatus.READY_FOR_PICKUP,
            originFacilityId: 'fac-1',
            destinationFacilityId: 'fac-1',
            pickupAddressText: '97 Man Thiện, Thủ Đức',
            deliveryAddressText: '180 Đặng Văn Bi, Thủ Đức',
            package: { id: 'pkg-retry-1', weight: 1.5 },
            routeStops: [],
          }),
          update: async () => ({}),
        },
        shipmentPackage: {
          findUnique: async () => ({
            id: 'sp-stale-1',
            shipmentId: 'shp-stale-1',
            packageId: 'pkg-retry-1',
            shipment: {
              id: 'shp-stale-1',
              status: ShipmentStatus.ASSIGNED, // Stale status left from completed/PICK_FAILED trip
              shipmentPackages: [{ id: 'sp-stale-1' }],
              routeStops: [
                { status: RouteStopStatus.FAILED, route: { status: RouteStatus.COMPLETED } },
                { status: RouteStopStatus.SKIPPED, route: { status: RouteStatus.COMPLETED } },
              ],
            },
          }),
          delete: async ({ where }: any) => {
            deletedSpIds.push(where.id);
          },
          create: async () => ({}),
        },
        shipment: {
          update: async ({ where }: any) => {
            cancelledShipmentIds.push(where.id);
          },
          create: async () => ({ id: 'shp-new-1' }),
        },
        route: {
          findFirst: async () => null,
          create: async () => {
            createdRoutesCount++;
            return { id: 'rte-new-1', routeCode: 'RTE-EXP-NEW-1' };
          },
        },
        dispatchTask: { create: async () => ({}) },
        routeStop: {
          create: async ({ data }: any) => ({ id: `stop-${data.sequence}` }),
        },
        trackingEvent: { create: async () => ({}) },
        orderStatusHistory: { create: async () => ({}) },
      };
      return await cb(tx);
    };

    // Case A: All online ON_DEMAND drivers rejected before -> clear flag returned
    const rejectedOutcome = await expressDispatchService.dispatchExpressOrder('ord-exp-retry-1');
    assert.equal(rejectedOutcome.dispatched, false);
    assert.equal(rejectedOutcome.allDriversRejected, true);
    assert.equal(rejectedOutcome.rejectedOnlineCount, 2);
    assert.match(rejectedOutcome.message, /tất cả 2 tài xế/i);

    // Case B: Staff forces re-dispatch with ignorePreviousRejections=true -> cleans stale ShipmentPackage and dispatches
    const recoveredOutcome = await expressDispatchService.dispatchExpressOrder('ord-exp-retry-1', {
      ignorePreviousRejections: true,
    });
    assert.equal(recoveredOutcome.dispatched, true);
    assert.equal(recoveredOutcome.routeCode, 'RTE-EXP-NEW-1');
    assert.deepEqual(cancelledShipmentIds, ['shp-stale-1']);
    assert.deepEqual(deletedSpIds, ['sp-stale-1']);
    assert.equal(createdRoutesCount, 1);
  } finally {
    (prisma.order as any).findFirst = origOrderFindFirst;
    (prisma.orderStatusHistory as any).findMany = origHistFindMany;
    (prisma.staff as any).findMany = origStaffFindMany;
    (prisma.staff as any).count = origStaffCount;
    (prisma as any).$transaction = origTx;
    (expressDispatchService as any).resolveDriverGps = origResolveGps;
    (expressDispatchService as any).buildBikeMatrix = origBuildBikeMatrix;
  }
});
