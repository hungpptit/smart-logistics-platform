import dotenv from 'dotenv';
import {
  DriverType,
  OrderStatus,
  PickupType,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShipmentStatus,
} from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../src/config/prisma';
import { redis, connectRedis } from '../src/config/redis';
import { OrderService } from '../src/services/order.service';
import { RoutingService } from '../src/services/routing/routing.service';
import { RoutingController } from '../src/controllers/routing.controller';
import { selectPreferredRouteStop } from '../src/controllers/tracking.controller';
import { isDriverAssignedToOrder } from '../src/utils/order-access.util';
import { BadRequestException, ForbiddenException, NotFoundException } from '../src/middlewares/error.middleware';

dotenv.config();

function assertSafeTestDatabaseUrl(): { host: string; dbName: string } {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error('[SAFETY BLOCK] Thiếu DATABASE_URL');
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  const fullLower = rawUrl.toLowerCase();
  const forbidden = ['prod', 'production', 'staging', 'live', 'supabase', 'amazonaws', 'neon.tech', 'railway.app'];
  if (forbidden.some((kw) => fullLower.includes(kw))) {
    throw new Error(`[SAFETY BLOCK] Từ chối chạy trên môi trường ${host}/${dbName}`);
  }
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const isTest = dbName.includes('test') || dbName.includes('local') || dbName.includes('dev');
  if (!isLocal && !isTest) {
    throw new Error(`[SAFETY BLOCK] Từ chối chạy trên DB ${host}/${dbName}`);
  }
  return { host, dbName };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function expectThrows(
  fn: () => Promise<any>,
  ErrorClass: new (...args: any[]) => Error,
  label: string
): Promise<Error> {
  try {
    await fn();
    throw new Error(`Kỳ vọng ném ${ErrorClass.name} cho [${label}] nhưng lại thành công`);
  } catch (err: any) {
    if (!(err instanceof ErrorClass)) {
      throw new Error(
        `[${label}] Kỳ vọng ${ErrorClass.name}, nhận được ${err?.constructor?.name || err?.name}: ${err?.message}`
      );
    }
    return err;
  }
}

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Incident Stop Real DB Suite] host=${host}, db=${dbName}`);

  await connectRedis();
  const redisEnabled = redis.isOpen;
  console.log(`📡 Redis status: ${redisEnabled ? 'CONNECTED (real GPS cleanup check ON)' : 'OFFLINE (skipping Redis keys check)'}`);

  const orderService = new OrderService();
  const routingService = new RoutingService();
  const runTag = `INC_${Date.now().toString().slice(-6)}`;

  const created = {
    facilityIds: [] as string[],
    zoneIds: [] as string[],
    userIds: [] as string[],
    staffIds: [] as string[],
    customerIds: [] as string[],
    addressIds: [] as string[],
    vehicleIds: [] as string[],
    assignmentIds: [] as string[],
    routeIds: [] as string[],
    routeStopIds: [] as string[],
    shipmentIds: [] as string[],
    orderIds: [] as string[],
  };

  const results: Array<{ id: string; title: string; detail: string }> = [];
  const recordPass = (id: string, title: string, detail: string) => {
    results.push({ id, title, detail });
    console.log(`✅ [${id}] ${title}: ${detail}`);
  };

  const seedLiveGps = async (routeId: string) => {
    if (!redisEnabled) return;
    await redis.set(`driver:location:${routeId}`, JSON.stringify({ latitude: 10.84, longitude: 106.78, recordedAt: new Date().toISOString() }));
    await redis.rPush(`driver:location_history:${routeId}`, JSON.stringify({ lat: 10.84, lng: 106.78 }));
    await redis.sAdd('active_routes_location_tracking', routeId);
  };

  const assertGpsCleared = async (routeId: string, label: string) => {
    if (!redisEnabled) return;
    const [loc, histLen, isTracked] = await Promise.all([
      redis.get(`driver:location:${routeId}`),
      redis.lLen(`driver:location_history:${routeId}`),
      redis.sIsMember('active_routes_location_tracking', routeId),
    ]);
    assert(loc === null, `[${label}] Redis driver:location:${routeId} phải null sau cleanup`);
    assert(histLen === 0, `[${label}] Redis driver:location_history:${routeId} phải rỗng`);
    assert(!isTracked, `[${label}] active_routes_location_tracking không được chứa ${routeId}`);
  };

  try {
    const [shipperRole, staffRole, custRole, serviceRow, facType, vehicleType] = await Promise.all([
      prisma.role.findFirstOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'STAFF' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facilityType.findFirstOrThrow(),
      prisma.vehicleType.findFirstOrThrow(),
    ]);

    const facAddr = await prisma.address.create({
      data: { addressLine1: `200 Lê Văn Việt ${runTag}`, latitude: 10.845, longitude: 106.787 },
    });
    created.addressIds.push(facAddr.id);

    const fac = await prisma.facility.create({
      data: {
        facilityCode: `FAC-${runTag}`,
        facilityName: `Bưu cục Test ${runTag}`,
        facilityTypeId: facType.id,
        addressId: facAddr.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    created.facilityIds.push(fac.id);

    const zone = await prisma.facilityZone.create({
      data: {
        facilityId: fac.id,
        zoneCode: `ZONE-${runTag}`,
        zoneName: `Khu Đối Soát ${runTag}`,
        zoneType: 'SORTING',
        capacity: 500,
      },
    });
    created.zoneIds.push(zone.id);

    const staffUser = await prisma.user.create({
      data: {
        username: `stf_${runTag}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: staffRole.id,
      },
    });
    created.userIds.push(staffUser.id);
    const staffRec = await prisma.staff.create({
      data: {
        userId: staffUser.id,
        employeeCode: `STF-${runTag}`,
        fullName: `Kho Staff ${runTag}`,
        phone: '0900001001',
        assignedFacilityId: fac.id,
        position: 'WAREHOUSE_STAFF',
      },
    });
    created.staffIds.push(staffRec.id);

    const custUser = await prisma.user.create({
      data: {
        username: `cus_${runTag}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: custRole.id,
      },
    });
    created.userIds.push(custUser.id);
    const customer = await prisma.customer.create({
      data: {
        userId: custUser.id,
        customerCode: `CUS-${runTag}`,
        fullName: `Khách ${runTag}`,
        customerType: 'INDIVIDUAL',
      },
    });
    created.customerIds.push(customer.id);

    const createDriverAndAssignment = async (suffix: string, facilityId: string = fac.id) => {
      const drvUser = await prisma.user.create({
        data: {
          username: `drv_${suffix}_${runTag}`,
          passwordHash: 'not_used',
          status: 'ACTIVE',
          roleId: shipperRole.id,
        },
      });
      created.userIds.push(drvUser.id);

      const drvStaff = await prisma.staff.create({
        data: {
          userId: drvUser.id,
          employeeCode: `SHP-${suffix}-${runTag}`,
          fullName: `Tài xế ${suffix} ${runTag}`,
          phone: '0900002002',
          assignedFacilityId: facilityId,
          position: 'DRIVER',
          employmentStatus: 'ACTIVE',
        },
      });
      created.staffIds.push(drvStaff.id);

      await prisma.staffDriverType.create({
        data: {
          staffId: drvStaff.id,
          driverType: DriverType.HUB_DELIVERY,
        },
      });

      const veh = await prisma.vehicle.create({
        data: {
          vehicleCode: `VEH-${suffix}-${runTag}`,
          plateNumber: `59T-${suffix}-${runTag.slice(-4)}`,
          vehicleTypeId: vehicleType.id,
          assignedFacilityId: facilityId,
          maxWeight: 500,
          maxVolume: 5,
          operatingStatus: 'ACTIVE',
        },
      });
      created.vehicleIds.push(veh.id);

      const dva = await prisma.driverVehicleAssignment.create({
        data: {
          driverId: drvStaff.id,
          vehicleId: veh.id,
          assignedFrom: new Date(),
          isActive: true,
        },
      });
      created.assignmentIds.push(dva.id);

      return { drvUser, drvStaff, dva };
    };

    const createOrderWithPackage = async (
      idx: string,
      orderStatus: OrderStatus,
      facilityId: string = fac.id
    ) => {
      const jitter = (created.orderIds.length % 10) * 0.0004;
      const pAddr = await prisma.address.create({
        data: {
          addressLine1: `Pickup ${idx} ${runTag}`,
          latitude: 10.846 + jitter,
          longitude: 106.788 + jitter,
        },
      });
      const dAddr = await prisma.address.create({
        data: {
          addressLine1: `Delivery ${idx} ${runTag}`,
          latitude: 10.849 + jitter,
          longitude: 106.791 + jitter,
        },
      });
      created.addressIds.push(pAddr.id, dAddr.id);

      const orderCode = `ORD-${runTag}-${idx}`;
      const order = await prisma.order.create({
        data: {
          orderCode,
          customerId: customer.id,
          serviceId: serviceRow.id,
          pickupAddressId: pAddr.id,
          deliveryAddressId: dAddr.id,
          originFacilityId: facilityId,
          destinationFacilityId: facilityId,
          pickupAddressText: pAddr.addressLine1,
          deliveryAddressText: dAddr.addressLine1,
          pickupLatitude: pAddr.latitude,
          pickupLongitude: pAddr.longitude,
          deliveryLatitude: dAddr.latitude,
          deliveryLongitude: dAddr.longitude,
          receiverName: `Receiver ${idx}`,
          receiverPhone: '0911111222',
          status: orderStatus,
          pickupType: PickupType.PICKUP,
          deliveryFailedCount: orderStatus === OrderStatus.DELIVERY_FAILED ? 1 : 0,
        },
      });
      created.orderIds.push(order.id);

      const pkg = await prisma.package.create({
        data: {
          orderId: order.id,
          packageCode: `${orderCode}-PKG`,
          weight: 1.0,
          length: 20,
          width: 15,
          height: 10,
          volume: 0.003,
          currentFacilityId: orderStatus === OrderStatus.OUT_FOR_DELIVERY ? null : facilityId,
        },
      });

      return { order, pkg };
    };

    const attachOrderToRoute = async (params: {
      routeId: string;
      orderId: string;
      pkgId: string;
      stopType: RouteStopType;
      sequence: number;
      stopStatus: RouteStopStatus;
      shipmentStatus?: ShipmentStatus;
      skipShipmentPkg?: boolean;
    }) => {
      const shipment = await prisma.shipment.create({
        data: {
          shipmentCode: `SH-${runTag}-${params.stopType[0]}-${params.sequence}-${Math.floor(Math.random() * 900 + 100)}`,
          status: params.shipmentStatus || ShipmentStatus.ASSIGNED,
          routeId: params.routeId,
          originFacilityId: fac.id,
          destinationFacilityId: fac.id,
        },
      });
      created.shipmentIds.push(shipment.id);

      if (!params.skipShipmentPkg) {
        await prisma.shipmentPackage.create({
          data: {
            shipmentId: shipment.id,
            packageId: params.pkgId,
          },
        });
      }

      const stop = await prisma.routeStop.create({
        data: {
          routeId: params.routeId,
          shipmentId: shipment.id,
          orderId: params.orderId,
          stopType: params.stopType,
          sequence: params.sequence,
          addressSnapshot: `Stop ${params.sequence}`,
          latitude: 10.847,
          longitude: 106.789,
          status: params.stopStatus,
        },
      });
      created.routeStopIds.push(stop.id);
      return { shipment, stop };
    };

    const drvA = await createDriverAndAssignment('A');
    const drvB = await createDriverAndAssignment('B');

    // =========================================================================
    // E2E-1: Case 1 (10 đơn lấy: 5 PICKED_UP, 2 PICK_FAILED, 3 PICKING -> SKIPPED)
    // + Parallel Promise.all real pg_advisory_xact_lock idempotency
    // + Driver A excluded from active AI optimize & blocked on SKIPPED
    // + 3 đơn về READY_FOR_PICKUP -> Driver B lấy trước khi RT-OLD đóng -> kho quét riêng từng chuyến
    // =========================================================================
    {
      const rtPick = await prisma.route.create({
        data: {
          routeCode: `RT-P10-${runTag}`,
          driverVehicleAssignmentId: drvA.dva.id,
          startFacilityId: fac.id,
          totalStops: 10,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtPick.id);
      await seedLiveGps(rtPick.id);

      const picked: Array<{ orderId: string; orderCode: string; pkgId: string }> = [];
      const failed: Array<{ orderId: string; orderCode: string }> = [];
      const unpicked: Array<{ orderId: string; orderCode: string; pkgId: string; shipmentId: string }> = [];

      for (let i = 1; i <= 5; i++) {
        const { order, pkg } = await createOrderWithPackage(`P1-${i}`, OrderStatus.PICKED_UP);
        await attachOrderToRoute({
          routeId: rtPick.id,
          orderId: order.id,
          pkgId: pkg.id,
          stopType: RouteStopType.PICKUP,
          sequence: i,
          stopStatus: RouteStopStatus.DEPARTED,
          shipmentStatus: ShipmentStatus.ASSIGNED,
        });
        picked.push({ orderId: order.id, orderCode: order.orderCode, pkgId: pkg.id });
      }
      for (let i = 1; i <= 2; i++) {
        const { order, pkg } = await createOrderWithPackage(`PF1-${i}`, OrderStatus.PICK_FAILED);
        await attachOrderToRoute({
          routeId: rtPick.id,
          orderId: order.id,
          pkgId: pkg.id,
          stopType: RouteStopType.PICKUP,
          sequence: 5 + i,
          stopStatus: RouteStopStatus.FAILED,
          shipmentStatus: ShipmentStatus.ASSIGNED,
        });
        failed.push({ orderId: order.id, orderCode: order.orderCode });
      }
      for (let i = 1; i <= 3; i++) {
        const { order, pkg } = await createOrderWithPackage(`PS1-${i}`, OrderStatus.PICKING);
        const { shipment } = await attachOrderToRoute({
          routeId: rtPick.id,
          orderId: order.id,
          pkgId: pkg.id,
          stopType: RouteStopType.PICKUP,
          sequence: 7 + i,
          stopStatus: RouteStopStatus.ARRIVED,
          shipmentStatus: ShipmentStatus.ASSIGNED,
        });
        unpicked.push({ orderId: order.id, orderCode: order.orderCode, pkgId: pkg.id, shipmentId: shipment.id });
      }

      // Parallel race on real PostgreSQL advisory lock!
      const [res1, res2] = await Promise.all([
        routingService.reportRouteIncidentStop(rtPick.id, drvA.drvUser.id, ['DRIVER'], 'Tài xế mệt giữa tuyến'),
        routingService.reportRouteIncidentStop(rtPick.id, drvA.drvUser.id, ['DRIVER'], 'Tài xế mệt giữa tuyến'),
      ]);

      assert(res1.idempotent !== res2.idempotent, 'Đúng 1 request tạo mới và 1 request trả idempotent');
      const primaryRes = res1.idempotent ? res2 : res1;
      assert(primaryRes.autoCompleted === false, 'Còn 5 kiện PICKED_UP nên route phải giữ IN_PROGRESS');
      assert(primaryRes.skippedCount === 3 && primaryRes.requiredHandoverCount === 5, 'Phải skip 3 stop & yêu cầu quét 5 kiện');

      const adjLogs = await prisma.routeAdjustmentLog.findMany({ where: { routeId: rtPick.id } });
      assert(adjLogs.length === 1, 'Chỉ có đúng 1 RouteAdjustmentLog khi chạy song song');

      // Kiểm tra 3 đơn chưa lấy về READY_FOR_PICKUP, Shipment CANCELLED, ShipmentPackage đã xóa
      const revertedOrders = await prisma.order.findMany({ where: { id: { in: unpicked.map((u) => u.orderId) } } });
      assert(revertedOrders.every((o) => o.status === OrderStatus.READY_FOR_PICKUP), '3 đơn chưa lấy phải về READY_FOR_PICKUP');
      const cancelledShips = await prisma.shipment.findMany({ where: { id: { in: unpicked.map((u) => u.shipmentId) } } });
      assert(cancelledShips.every((s) => s.status === ShipmentStatus.CANCELLED), '3 shipment của stop SKIPPED phải CANCELLED');
      const leftoverSp = await prisma.shipmentPackage.findMany({ where: { packageId: { in: unpicked.map((u) => u.pkgId) } } });
      assert(leftoverSp.length === 0, 'Phải gỡ sạch ShipmentPackage của 3 đơn quay pool');

      // Driver A không còn quyền thao tác trên 3 đơn đã SKIPPED
      const stillAssigned = await isDriverAssignedToOrder(prisma, unpicked[0].orderId, drvA.drvStaff.id, RouteStopType.PICKUP);
      assert(!stillAssigned, 'isDriverAssignedToOrder phải trả false cho stop SKIPPED');
      await expectThrows(
        () => orderService.updateStatus(unpicked[0].orderId, { status: OrderStatus.PICKED_UP }, drvA.drvUser.id, ['DRIVER']),
        ForbiddenException,
        'Driver A cố bấm PICKED_UP trên stop đã SKIPPED'
      );

      // AI driver exclusion check: Driver A bị loại khỏi pool AI khi còn chuyến INCIDENT_STOP IN_PROGRESS
      const eligibleDrivers = await prisma.staff.findMany({
        where: {
          id: { in: [drvA.drvStaff.id, drvB.drvStaff.id] },
          assignments: {
            none: {
              routes: {
                some: {
                  status: RouteStatus.IN_PROGRESS,
                  adjustmentLogs: { some: { adjustmentType: 'INCIDENT_STOP' } },
                },
              },
            },
          },
        },
        select: { id: true },
      });
      assert(
        eligibleDrivers.length === 1 && eligibleDrivers[0].id === drvB.drvStaff.id,
        'Driver A đang giữ chuyến INCIDENT_STOP phải bị loại khỏi AI driver pool, chỉ còn Driver B'
      );

      // Gán 1 đơn trong 3 đơn quay về pool sang Driver B (RT-NEW) TRƯỚC KHI RT-OLD của Driver A chốt xong
      const rtPickNew = await prisma.route.create({
        data: {
          routeCode: `RT-PNEW-${runTag}`,
          driverVehicleAssignmentId: drvB.dva.id,
          startFacilityId: fac.id,
          totalStops: 1,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtPickNew.id);
      await attachOrderToRoute({
        routeId: rtPickNew.id,
        orderId: unpicked[0].orderId,
        pkgId: unpicked[0].pkgId,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        stopStatus: RouteStopStatus.ARRIVED,
        shipmentStatus: ShipmentStatus.ASSIGNED,
      });

      // Tracking priority phải ưu tiên Driver B (RT-NEW ARRIVED) hơn Driver A (RT-OLD SKIPPED)!
      const orderWithStops = await prisma.order.findUniqueOrThrow({
        where: { id: unpicked[0].orderId },
        include: {
          routeStops: {
            include: { route: { select: { id: true, status: true } } },
          },
        },
      });
      const preferred = selectPreferredRouteStop(orderWithStops.routeStops);
      assert(preferred?.route?.id === rtPickNew.id, 'selectPreferredRouteStop phải chọn RT-NEW thay vì RT-OLD SKIPPED');

      // Driver B lấy đơn này và về kho quét trước khi Driver A bàn giao
      await orderService.updateStatus(unpicked[0].orderId, { status: OrderStatus.PICKED_UP }, drvB.drvUser.id, ['DRIVER']);
      const scanNewRes = await orderService.assignPackageToZone(unpicked[0].orderCode, zone.id, staffUser.id, undefined, rtPickNew.routeCode);
      assert(scanNewRes.pickupHandover?.routeId === rtPickNew.id && scanNewRes.pickupHandover?.routeCompleted === true, 'Quét đơn của Driver B phải chốt RT-NEW, không dính RT-OLD');
      const rtOldUnpickedStop = await prisma.routeStop.findFirstOrThrow({
        where: { routeId: rtPick.id, orderId: unpicked[0].orderId },
      });
      assert(rtOldUnpickedStop.status === RouteStopStatus.SKIPPED, 'RT-OLD stop SKIPPED không được bị ghi đè thành DEPARTED khi Driver B bàn giao');

      // Chặn Driver A quét đơn chưa mở QR, sau đó quét đủ 5 kiện PICKED_UP của RT-OLD
      await expectThrows(
        () => orderService.assignPackageToZone(picked[0].orderCode, zone.id, staffUser.id),
        BadRequestException,
        'Chặn quét kiện PICKED_UP khi chưa mở QR chuyến'
      );
      for (let i = 0; i < picked.length; i++) {
        const res = await orderService.assignPackageToZone(picked[i].orderCode, zone.id, staffUser.id, undefined, rtPick.routeCode);
        if (i < 4) {
          assert(res.pickupHandover?.routeCompleted === false, `Kiện ${i + 1}/5 chưa thể chốt route`);
        } else {
          assert(res.pickupHandover?.routeCompleted === true && res.pickupHandover?.requiredCount === 5, 'Đủ 5/5 kiện PICKED_UP phải auto-complete RT-OLD');
        }
      }

      const rtPickDone = await prisma.route.findUniqueOrThrow({ where: { id: rtPick.id } });
      assert(rtPickDone.status === RouteStatus.COMPLETED, 'RT-OLD phải chuyển COMPLETED');
      await assertGpsCleared(rtPick.id, 'E2E-1 RT-OLD');

      recordPass('E2E-1', 'Case 1 PICKUP (10 đơn) + Parallel Lock + Cross-Route RT-NEW + GPS Cleanup', 'PASS toàn trình thật trên PostgreSQL/Redis');
    }

    // =========================================================================
    // E2E-2: Case 1 biên (0 PICKED_UP: 1 PICK_FAILED + 2 PICKING) -> Auto-complete ngay
    // =========================================================================
    {
      const rtZero = await prisma.route.create({
        data: {
          routeCode: `RT-P0-${runTag}`,
          driverVehicleAssignmentId: drvA.dva.id,
          startFacilityId: fac.id,
          totalStops: 3,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtZero.id);
      await seedLiveGps(rtZero.id);

      const pf = await createOrderWithPackage('P0-FAIL', OrderStatus.PICK_FAILED);
      await attachOrderToRoute({
        routeId: rtZero.id,
        orderId: pf.order.id,
        pkgId: pf.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        stopStatus: RouteStopStatus.FAILED,
      });
      const p1 = await createOrderWithPackage('P0-S1', OrderStatus.PICKING);
      await attachOrderToRoute({
        routeId: rtZero.id,
        orderId: p1.order.id,
        pkgId: p1.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 2,
        stopStatus: RouteStopStatus.ARRIVED,
      });
      const p2 = await createOrderWithPackage('P0-S2', OrderStatus.PICKING);
      await attachOrderToRoute({
        routeId: rtZero.id,
        orderId: p2.order.id,
        pkgId: p2.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 3,
        stopStatus: RouteStopStatus.ARRIVED,
      });

      const res = await routingService.reportRouteIncidentStop(rtZero.id, drvA.drvUser.id, ['DRIVER'], 'Hư xe sớm');
      assert(res.autoCompleted === true && res.requiredHandoverCount === 0, '0 PICKED_UP phải autoCompleted ngay');

      const rtDone = await prisma.route.findUniqueOrThrow({ where: { id: rtZero.id } });
      assert(rtDone.status === RouteStatus.COMPLETED, 'Route 0 kiện phải thành COMPLETED trong DB');
      await assertGpsCleared(rtZero.id, 'E2E-2 RT-P0');

      const retryRes = await routingService.reportRouteIncidentStop(rtZero.id, drvA.drvUser.id, ['DRIVER'], 'Hư xe sớm');
      assert(retryRes.idempotent === true && retryRes.autoCompleted === true, 'Retry sau auto-complete phải trả idempotent');

      recordPass('E2E-2', 'Case 1 biên (0 PICKED_UP -> auto-complete & dọn GPS)', 'PASS');
    }

    // =========================================================================
    // E2E-3: Case 2 DELIVERY (10 đơn: 5 DELIVERED, 2 DELIVERY_FAILED, 3 OUT_FOR_DELIVERY)
    // - Mở QR quét 5 kiện (3 sự cố về AT_HUB không tăng deliveryFailedCount; 2 failed giữ DELIVERY_FAILED)
    // - Kiểm tra WarehouseScan giữ shipmentId hợp lệ & AI Gom Cụm lấy lại được 3 đơn AT_HUB + gắn Shipment mới
    // =========================================================================
    {
      const rtDel = await prisma.route.create({
        data: {
          routeCode: `RT-D10-${runTag}`,
          driverVehicleAssignmentId: drvB.dva.id,
          startFacilityId: fac.id,
          totalStops: 10,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtDel.id);
      await seedLiveGps(rtDel.id);

      const delFailed: Array<{ orderId: string; orderCode: string }> = [];
      const delInc: Array<{ orderId: string; orderCode: string; pkgId: string; shipmentId: string }> = [];

      for (let i = 1; i <= 5; i++) {
        const { order, pkg } = await createOrderWithPackage(`D10-OK-${i}`, OrderStatus.DELIVERED);
        await attachOrderToRoute({
          routeId: rtDel.id,
          orderId: order.id,
          pkgId: pkg.id,
          stopType: RouteStopType.DELIVERY,
          sequence: i,
          stopStatus: RouteStopStatus.DEPARTED,
          shipmentStatus: ShipmentStatus.DELIVERED,
        });
      }
      for (let i = 1; i <= 2; i++) {
        const { order, pkg } = await createOrderWithPackage(`D10-FAIL-${i}`, OrderStatus.DELIVERY_FAILED);
        await attachOrderToRoute({
          routeId: rtDel.id,
          orderId: order.id,
          pkgId: pkg.id,
          stopType: RouteStopType.DELIVERY,
          sequence: 5 + i,
          stopStatus: RouteStopStatus.FAILED,
          shipmentStatus: ShipmentStatus.OUT_FOR_DELIVERY,
        });
        delFailed.push({ orderId: order.id, orderCode: order.orderCode });
      }
      for (let i = 1; i <= 3; i++) {
        const { order, pkg } = await createOrderWithPackage(`D10-INC-${i}`, OrderStatus.OUT_FOR_DELIVERY);
        const { shipment } = await attachOrderToRoute({
          routeId: rtDel.id,
          orderId: order.id,
          pkgId: pkg.id,
          stopType: RouteStopType.DELIVERY,
          sequence: 7 + i,
          stopStatus: RouteStopStatus.ARRIVED,
          shipmentStatus: ShipmentStatus.OUT_FOR_DELIVERY,
        });
        delInc.push({ orderId: order.id, orderCode: order.orderCode, pkgId: pkg.id, shipmentId: shipment.id });
      }

      const stopRes = await routingService.reportRouteIncidentStop(rtDel.id, drvB.drvUser.id, ['DRIVER'], 'Sự cố xe / Thủng lốp');
      assert(stopRes.mode === 'DELIVERY_RETURN' && stopRes.skippedCount === 3 && stopRes.requiredHandoverCount === 5, 'Phải đòi 5 kiện hoàn kho');

      // Chặn quét trực tiếp khi chưa quét QR RT-...
      await expectThrows(
        () => orderService.assignPackageToZone(delInc[0].orderCode, zone.id, staffUser.id),
        BadRequestException,
        'Chặn quét kiện giao sự cố khi chưa mở QR chuyến RT-D10'
      );

      // Quét 3 kiện sự cố -> về AT_HUB, deliveryFailedCount vẫn = 0, WarehouseScan có shipmentId, ShipmentPackage cũ đã gỡ
      for (const inc of delInc) {
        const scanRes = await orderService.assignPackageToZone(inc.orderCode, zone.id, staffUser.id, undefined, rtDel.routeCode);
        assert(scanRes.pickupHandover?.routeCompleted === false, 'Chưa quét 2 kiện DELIVERY_FAILED nên route chưa được phép chốt');
        const dbOrder = await prisma.order.findUniqueOrThrow({ where: { id: inc.orderId } });
        assert(dbOrder.status === OrderStatus.AT_HUB, `${inc.orderCode} phải chuyển về AT_HUB`);
        assert(dbOrder.deliveryFailedCount === 0, `${inc.orderCode} tuyệt đối không được tăng deliveryFailedCount`);
        const dbShip = await prisma.shipment.findUniqueOrThrow({ where: { id: inc.shipmentId } });
        assert(dbShip.status === ShipmentStatus.AT_HUB, 'Shipment cũ phải chuyển AT_HUB');
        const ws = await prisma.warehouseScan.findFirstOrThrow({ where: { packageId: inc.pkgId } });
        assert(ws.shipmentId === inc.shipmentId, 'WarehouseScan phải giữ đúng shipmentId trước khi xóa ShipmentPackage');
        const sp = await prisma.shipmentPackage.findFirst({ where: { packageId: inc.pkgId } });
        assert(sp === null, 'ShipmentPackage cũ phải được gỡ để AI Gom Cụm gắn lại không vướng @unique');
      }

      // Kiểm chứng lại nghiệp vụ AI Gom Cụm DB query: 3 đơn AT_HUB tìm thấy & tạo được ShipmentPackage mới sạch sẽ!
      const eligibleReDispatch = await prisma.order.findMany({
        where: {
          destinationFacilityId: fac.id,
          status: OrderStatus.AT_HUB,
          id: { in: delInc.map((x) => x.orderId) },
        },
      });
      assert(eligibleReDispatch.length === 3, 'Cả 3 đơn sự cố AT_HUB phải sẵn sàng cho AI Gom Cụm');

      // Quét nốt 2 kiện DELIVERY_FAILED -> giữ DELIVERY_FAILED, đủ 5/5 -> auto-complete + dọn Redis GPS
      for (let i = 0; i < delFailed.length; i++) {
        const scanRes = await orderService.assignPackageToZone(delFailed[i].orderCode, zone.id, staffUser.id, undefined, rtDel.routeCode);
        const dbFail = await prisma.order.findUniqueOrThrow({ where: { id: delFailed[i].orderId } });
        assert(dbFail.status === OrderStatus.DELIVERY_FAILED && dbFail.deliveryFailedCount === 1, 'Kiện DELIVERY_FAILED phải giữ nguyên trạng thái & failedCount');
        if (i === delFailed.length - 1) {
          assert(scanRes.pickupHandover?.routeCompleted === true && scanRes.pickupHandover?.requiredCount === 5, 'Quét đủ 5/5 phải chốt COMPLETED');
        }
      }

      const rtDelDone = await prisma.route.findUniqueOrThrow({ where: { id: rtDel.id } });
      assert(rtDelDone.status === RouteStatus.COMPLETED, 'RT-D10 phải chuyển COMPLETED');
      await assertGpsCleared(rtDel.id, 'E2E-3 RT-D10');

      recordPass('E2E-3', 'Case 2 DELIVERY (10 đơn) -> AT_HUB (failedCount=0) + DELIVERY_FAILED + GPS Cleanup', 'PASS');
    }

    // =========================================================================
    // E2E-4: Case 2 biên (10/10 đơn giao dừng sự cố, 0 DELIVERED, 0 DELIVERY_FAILED)
    // =========================================================================
    {
      const rtDelAll = await prisma.route.create({
        data: {
          routeCode: `RT-DALL-${runTag}`,
          driverVehicleAssignmentId: drvA.dva.id,
          startFacilityId: fac.id,
          totalStops: 10,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtDelAll.id);

      const items: Array<{ orderId: string; orderCode: string }> = [];
      for (let i = 1; i <= 10; i++) {
        const { order, pkg } = await createOrderWithPackage(`DALL-${i}`, OrderStatus.OUT_FOR_DELIVERY);
        await attachOrderToRoute({
          routeId: rtDelAll.id,
          orderId: order.id,
          pkgId: pkg.id,
          stopType: RouteStopType.DELIVERY,
          sequence: i,
          stopStatus: RouteStopStatus.ARRIVED,
          shipmentStatus: ShipmentStatus.OUT_FOR_DELIVERY,
        });
        items.push({ orderId: order.id, orderCode: order.orderCode });
      }

      const stopRes = await routingService.reportRouteIncidentStop(rtDelAll.id, drvA.drvUser.id, ['DRIVER'], 'Hư xe nặng đầu tuyến');
      assert(stopRes.skippedCount === 10 && stopRes.requiredHandoverCount === 10 && !stopRes.autoCompleted, '10/10 đơn sự cố phải yêu cầu quét 10 kiện');

      for (let i = 0; i < 10; i++) {
        const scanRes = await orderService.assignPackageToZone(items[i].orderCode, zone.id, staffUser.id, undefined, rtDelAll.routeCode);
        if (i < 9) {
          assert(scanRes.pickupHandover?.routeCompleted === false, `Mới quét ${i + 1}/10 chưa thể chốt`);
        } else {
          assert(scanRes.pickupHandover?.routeCompleted === true && scanRes.pickupHandover?.handedOverCount === 10, 'Đủ 10/10 phải chốt COMPLETED');
        }
      }

      recordPass('E2E-4', 'Case 2 biên (10/10 đơn giao dừng sự cố)', 'PASS');
    }

    // =========================================================================
    // E2E-5: Stale ARRIVED+PICKED_UP repair + Khách hủy CANCELLED trước dừng sự cố
    // =========================================================================
    {
      const rtEdge = await prisma.route.create({
        data: {
          routeCode: `RT-EDGE-${runTag}`,
          driverVehicleAssignmentId: drvB.dva.id,
          startFacilityId: fac.id,
          totalStops: 3,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtEdge.id);

      const stalePicked = await createOrderWithPackage('E5-PICKED', OrderStatus.PICKED_UP);
      const stPicked = await attachOrderToRoute({
        routeId: rtEdge.id,
        orderId: stalePicked.order.id,
        pkgId: stalePicked.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        stopStatus: RouteStopStatus.ARRIVED, // cố tình giả lập stop kẹt ARRIVED dù order đã PICKED_UP
      });
      const cancelledOrd = await createOrderWithPackage('E5-CANCEL', OrderStatus.CANCELLED);
      const stCancel = await attachOrderToRoute({
        routeId: rtEdge.id,
        orderId: cancelledOrd.order.id,
        pkgId: cancelledOrd.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 2,
        stopStatus: RouteStopStatus.PENDING,
      });
      const genuineUnpicked = await createOrderWithPackage('E5-UNPICKED', OrderStatus.PICKING);
      await attachOrderToRoute({
        routeId: rtEdge.id,
        orderId: genuineUnpicked.order.id,
        pkgId: genuineUnpicked.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 3,
        stopStatus: RouteStopStatus.ARRIVED,
      });

      const res = await routingService.reportRouteIncidentStop(rtEdge.id, drvB.drvUser.id, ['DRIVER'], 'Sự cố xe');
      assert(res.skippedCount === 1 && res.requiredHandoverCount === 1, 'Chỉ skip 1 đơn thật và vẫn giữ 1 đơn PICKED_UP bị kẹt ARRIVED để kho quét!');

      const refreshedPickedStop = await prisma.routeStop.findUniqueOrThrow({ where: { id: stPicked.stop.id } });
      assert(refreshedPickedStop.status === RouteStopStatus.DEPARTED, 'Stop ARRIVED + PICKED_UP phải được tự sửa sang DEPARTED, không bị SKIPPED lọt hàng');
      const refreshedCancelStop = await prisma.routeStop.findUniqueOrThrow({ where: { id: stCancel.stop.id } });
      const refreshedCancelOrder = await prisma.order.findUniqueOrThrow({ where: { id: cancelledOrd.order.id } });
      assert(refreshedCancelStop.status === RouteStopStatus.SKIPPED && refreshedCancelOrder.status === OrderStatus.CANCELLED, 'Đơn CANCELLED giữ nguyên CANCELLED');

      // Quét nốt đơn stalePicked để đóng route sạch
      const finishScan = await orderService.assignPackageToZone(stalePicked.order.orderCode, zone.id, staffUser.id, undefined, rtEdge.routeCode);
      assert(finishScan.pickupHandover?.routeCompleted === true, 'Quét xong đơn đã lấy phải chốt COMPLETED');

      recordPass('E2E-5', 'Stale ARRIVED+PICKED_UP repair & CANCELLED separation', 'PASS');
    }

    // =========================================================================
    // E2E-6: Khóa chéo giữa assignPackageToZone & reportRouteIncidentStop
    // (cùng route -> cùng pg_advisory_xact_lock('route:' + id))
    // =========================================================================
    {
      // 6a: Chạy 4 vòng race thực sự cho Case 1 PICKUP, đảo thứ tự khởi tạo Promise
      for (let round = 1; round <= 4; round++) {
        const pickedRace = await createOrderWithPackage(`XR6-P-${round}`, OrderStatus.PICKED_UP);
        const unpickedRace = await createOrderWithPackage(`XR6-U-${round}`, OrderStatus.PICKING);
        const rtCross = await prisma.route.create({
          data: {
            routeCode: `RT-XR-${round}-${runTag}`,
            driverVehicleAssignmentId: drvA.dva.id,
            startFacilityId: fac.id,
            endFacilityId: fac.id,
            totalStops: 2,
            status: RouteStatus.IN_PROGRESS,
            actualStartAt: new Date(),
          },
        });
        created.routeIds.push(rtCross.id);
        await seedLiveGps(rtCross.id);

        await attachOrderToRoute({
          routeId: rtCross.id,
          orderId: pickedRace.order.id,
          pkgId: pickedRace.pkg.id,
          stopType: RouteStopType.PICKUP,
          sequence: 1,
          stopStatus: RouteStopStatus.DEPARTED,
          shipmentStatus: ShipmentStatus.ASSIGNED,
        });
        await attachOrderToRoute({
          routeId: rtCross.id,
          orderId: unpickedRace.order.id,
          pkgId: unpickedRace.pkg.id,
          stopType: RouteStopType.PICKUP,
          sequence: 2,
          stopStatus: RouteStopStatus.ARRIVED,
          shipmentStatus: ShipmentStatus.ASSIGNED,
        });

        const calls =
          round % 2 === 1
            ? [
                orderService.assignPackageToZone(
                  pickedRace.order.orderCode,
                  zone.id,
                  staffUser.id,
                  undefined,
                  rtCross.routeCode
                ),
                routingService.reportRouteIncidentStop(
                  rtCross.id,
                  drvA.drvUser.id,
                  ['DRIVER'],
                  `Mệt đột xuất vòng ${round}`
                ),
              ]
            : [
                routingService.reportRouteIncidentStop(
                  rtCross.id,
                  drvA.drvUser.id,
                  ['DRIVER'],
                  `Mệt đột xuất vòng ${round}`
                ),
                orderService.assignPackageToZone(
                  pickedRace.order.orderCode,
                  zone.id,
                  staffUser.id,
                  undefined,
                  rtCross.routeCode
                ),
              ];

        const [res0, res1] = await Promise.all(calls);
        assert(Boolean(res0) && Boolean(res1), `E2E-6a round ${round}: cả hai lời gọi khóa chéo phải hoàn tất không lỗi/deadlock`);

        const [rtCheck, pickedCheck, unpickedCheck, logs, unpickedSp] = await Promise.all([
          prisma.route.findUniqueOrThrow({ where: { id: rtCross.id } }),
          prisma.order.findUniqueOrThrow({ where: { id: pickedRace.order.id } }),
          prisma.order.findUniqueOrThrow({ where: { id: unpickedRace.order.id } }),
          prisma.routeAdjustmentLog.findMany({ where: { routeId: rtCross.id } }),
          prisma.shipmentPackage.findMany({ where: { packageId: unpickedRace.pkg.id } }),
        ]);

        assert(
          rtCheck.status === RouteStatus.COMPLETED,
          `E2E-6a round ${round}: route phải chốt COMPLETED bất kể hàm nào giữ khóa trước (hiện tại ${rtCheck.status})`
        );
        assert(pickedCheck.status === OrderStatus.AT_HUB, `E2E-6a round ${round}: đơn đã lấy phải về AT_HUB`);
        assert(unpickedCheck.status === OrderStatus.READY_FOR_PICKUP, `E2E-6a round ${round}: đơn sự cố phải về READY_FOR_PICKUP`);
        assert(unpickedSp.length === 0, `E2E-6a round ${round}: ShipmentPackage của đơn sự cố phải rỗng`);
        assert(logs.length === 1, `E2E-6a round ${round}: chỉ được có đúng 1 RouteAdjustmentLog`);
        await assertGpsCleared(rtCross.id, `E2E-6a-${round}`);
      }

      // 6b: Race xung đột ở Case 2 DELIVERY (kho quét đơn OUT_FOR_DELIVERY ngay khi tài xế bấm dừng tuyến)
      const delRaceOrd = await createOrderWithPackage('XR6-D1', OrderStatus.OUT_FOR_DELIVERY);
      const rtDelRace = await prisma.route.create({
        data: {
          routeCode: `RT-XRD-${runTag}`,
          driverVehicleAssignmentId: drvA.dva.id,
          startFacilityId: fac.id,
          endFacilityId: fac.id,
          totalStops: 1,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtDelRace.id);
      await seedLiveGps(rtDelRace.id);

      await attachOrderToRoute({
        routeId: rtDelRace.id,
        orderId: delRaceOrd.order.id,
        pkgId: delRaceOrd.pkg.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        stopStatus: RouteStopStatus.ARRIVED,
        shipmentStatus: ShipmentStatus.OUT_FOR_DELIVERY,
      });

      const [scanRaceRes, incidentRaceRes] = await Promise.allSettled([
        orderService.assignPackageToZone(
          delRaceOrd.order.orderCode,
          zone.id,
          staffUser.id,
          undefined,
          rtDelRace.routeCode
        ),
        routingService.reportRouteIncidentStop(
          rtDelRace.id,
          drvA.drvUser.id,
          ['DRIVER'],
          'Xe chết máy giữa cầu'
        ),
      ]);

      assert(
        incidentRaceRes.status === 'fulfilled',
        `E2E-6b: reportRouteIncidentStop phải thành công, gặp lỗi: ${
          incidentRaceRes.status === 'rejected' ? incidentRaceRes.reason : ''
        }`
      );
      if (scanRaceRes.status === 'rejected') {
        assert(
          scanRaceRes.reason instanceof BadRequestException,
          `E2E-6b: nếu kho giữ lock trước khi dừng tuyến thì chỉ được ném BadRequestException hợp lệ, thực tế: ${scanRaceRes.reason}`
        );
        // Quét lại sau khi dừng tuyến hoàn tất phải đóng route sạch sẽ
        const retryScan = await orderService.assignPackageToZone(
          delRaceOrd.order.orderCode,
          zone.id,
          staffUser.id,
          undefined,
          rtDelRace.routeCode
        );
        assert(retryScan.pickupHandover?.routeCompleted === true, 'E2E-6b retry scan phải chốt COMPLETED');
      }

      const [rtDelRaceAfter, delRaceOrdAfter] = await Promise.all([
        prisma.route.findUniqueOrThrow({ where: { id: rtDelRace.id } }),
        prisma.order.findUniqueOrThrow({ where: { id: delRaceOrd.order.id } }),
      ]);
      assert(rtDelRaceAfter.status === RouteStatus.COMPLETED, 'E2E-6b: route phải chốt COMPLETED không nửa vời');
      assert(
        delRaceOrdAfter.status === OrderStatus.AT_HUB && delRaceOrdAfter.deliveryFailedCount === 0,
        'E2E-6b: đơn sự cố phải về AT_HUB với deliveryFailedCount = 0'
      );
      await assertGpsCleared(rtDelRace.id, 'E2E-6b RT-XRD');

      recordPass('E2E-6', 'Cross-lock Promise.all (assignPackageToZone <-> reportRouteIncidentStop)', 'PASS 4 vòng Case 1 + Case 2 conflict guard');
    }

    // =========================================================================
    // E2E-7: Chạy AI Gom Cụm thật (routingService.optimizeRoutesForFacility)
    // - 7a: Khi Driver A còn chuyến PICKUP INCIDENT_STOP IN_PROGRESS -> AI loại Driver A,
    //       gom 2 đơn READY_FOR_PICKUP cho Driver B và gắn Shipment/ShipmentPackage mới
    // - 7b: Sau Case 2 trả hàng về AT_HUB -> AI DELIVERS gom lại đúng 2 đơn sự cố AT_HUB,
    //       chuyển READY_FOR_DISPATCH và tạo ShipmentPackage mới không đụng @unique(packageId)
    // =========================================================================
    {
      const facAiAddr = await prisma.address.create({
        data: { addressLine1: `88 AI Test ${runTag}`, latitude: 10.8455, longitude: 106.7875 },
      });
      created.addressIds.push(facAiAddr.id);

      const facAi = await prisma.facility.create({
        data: {
          facilityCode: `FACAI-${runTag}`,
          facilityName: `Bưu cục AI E2E ${runTag}`,
          facilityTypeId: facType.id,
          addressId: facAiAddr.id,
          operatingStatus: 'ACTIVE',
          openedAt: new Date(),
        },
      });
      created.facilityIds.push(facAi.id);

      const zoneAi = await prisma.facilityZone.create({
        data: {
          facilityId: facAi.id,
          zoneCode: `ZONEAI-${runTag}`,
          zoneName: `Khu AI Sorting ${runTag}`,
          zoneType: 'SORTING',
          capacity: 200,
        },
      });
      created.zoneIds.push(zoneAi.id);

      const aiDrvA = await createDriverAndAssignment('AIA', facAi.id);
      const aiDrvB = await createDriverAndAssignment('AIB', facAi.id);

      // --- 7a: Case 1 PICKUP -> AI optimize while aiDrvA still has IN_PROGRESS INCIDENT_STOP ---
      const aiP1 = await createOrderWithPackage('AI7-P1', OrderStatus.PICKED_UP, facAi.id);
      const aiP2 = await createOrderWithPackage('AI7-P2', OrderStatus.PICKED_UP, facAi.id);
      const aiP3 = await createOrderWithPackage('AI7-P3', OrderStatus.PICKING, facAi.id);
      const aiP4 = await createOrderWithPackage('AI7-P4', OrderStatus.PICKING, facAi.id);

      const rtAiP = await prisma.route.create({
        data: {
          routeCode: `RT-AIP-${runTag}`,
          driverVehicleAssignmentId: aiDrvA.dva.id,
          startFacilityId: facAi.id,
          endFacilityId: facAi.id,
          totalStops: 4,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtAiP.id);

      await attachOrderToRoute({
        routeId: rtAiP.id,
        orderId: aiP1.order.id,
        pkgId: aiP1.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        stopStatus: RouteStopStatus.DEPARTED,
        shipmentStatus: ShipmentStatus.ASSIGNED,
      });
      await attachOrderToRoute({
        routeId: rtAiP.id,
        orderId: aiP2.order.id,
        pkgId: aiP2.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 2,
        stopStatus: RouteStopStatus.DEPARTED,
        shipmentStatus: ShipmentStatus.ASSIGNED,
      });
      await attachOrderToRoute({
        routeId: rtAiP.id,
        orderId: aiP3.order.id,
        pkgId: aiP3.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 3,
        stopStatus: RouteStopStatus.ARRIVED,
        shipmentStatus: ShipmentStatus.ASSIGNED,
      });
      await attachOrderToRoute({
        routeId: rtAiP.id,
        orderId: aiP4.order.id,
        pkgId: aiP4.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 4,
        stopStatus: RouteStopStatus.PENDING,
        shipmentStatus: ShipmentStatus.ASSIGNED,
      });

      const stopAiPRes = await routingService.reportRouteIncidentStop(
        rtAiP.id,
        aiDrvA.drvUser.id,
        ['DRIVER'],
        'Tài xế mệt giữa ca lấy hàng'
      );
      assert(
        !stopAiPRes.autoCompleted && stopAiPRes.requiredHandoverCount === 2 && stopAiPRes.handedOverCount === 0,
        '7a: rtAiP phải chờ 2 đơn đã lấy'
      );

      const aiPickupRoutes = (await routingService.optimizeRoutesForFacility(
        facAi.id,
        staffUser.id,
        'PICKUP',
        false
      )) as any[];
      assert(Array.isArray(aiPickupRoutes) && aiPickupRoutes.length >= 1, '7a: optimizeRoutesForFacility PICKUP phải sinh route mới');

      const newPickupRoutesDb = await prisma.route.findMany({
        where: { id: { in: aiPickupRoutes.map((r) => r.id) } },
        include: {
          driverVehicleAssignment: true,
          stops: true,
        },
      });
      for (const nr of newPickupRoutesDb) {
        assert(
          nr.driverVehicleAssignment?.driverId === aiDrvB.drvStaff.id,
          `7a: AI Gom Cụm phải loại aiDrvA đang giữ sự cố và gán cho aiDrvB (thực tế: ${nr.driverVehicleAssignment?.driverId})`
        );
      }

      const [aiP3After, aiP4After, aiP3Sp, aiP4Sp] = await Promise.all([
        prisma.order.findUniqueOrThrow({ where: { id: aiP3.order.id } }),
        prisma.order.findUniqueOrThrow({ where: { id: aiP4.order.id } }),
        prisma.shipmentPackage.findMany({ where: { packageId: aiP3.pkg.id }, include: { shipment: true } }),
        prisma.shipmentPackage.findMany({ where: { packageId: aiP4.pkg.id }, include: { shipment: true } }),
      ]);
      assert(aiP3After.status === OrderStatus.PICKUP_ASSIGNED && aiP4After.status === OrderStatus.PICKUP_ASSIGNED, '7a: AI phải đưa 2 đơn về PICKUP_ASSIGNED');
      assert(aiP3Sp.length === 1 && aiP4Sp.length === 1, '7a: AI phải gắn lại ShipmentPackage mới cho 2 đơn sự cố');

      // Chốt hoàn tất chuyến cũ rtAiP để aiDrvA được mở khóa trước khi vào 7b
      await orderService.assignPackageToZone(aiP1.order.orderCode, zoneAi.id, staffUser.id, undefined, rtAiP.routeCode);
      const closeAiP = await orderService.assignPackageToZone(
        aiP2.order.orderCode,
        zoneAi.id,
        staffUser.id,
        undefined,
        rtAiP.routeCode
      );
      assert(closeAiP.pickupHandover?.routeCompleted === true, '7a: rtAiP phải đóng COMPLETED sau khi quét 2 kiện đã lấy');

      // --- 7b: Case 2 DELIVERY -> warehouse scans back -> real AI DELIVERY clustering ---
      const aiDOk = await createOrderWithPackage('AI7-DOK', OrderStatus.OUT_FOR_DELIVERY, facAi.id);
      const aiDFail = await createOrderWithPackage('AI7-DF', OrderStatus.OUT_FOR_DELIVERY, facAi.id);
      const aiDInc1 = await createOrderWithPackage('AI7-DI1', OrderStatus.OUT_FOR_DELIVERY, facAi.id);
      const aiDInc2 = await createOrderWithPackage('AI7-DI2', OrderStatus.OUT_FOR_DELIVERY, facAi.id);

      const rtAiD = await prisma.route.create({
        data: {
          routeCode: `RT-AID-${runTag}`,
          driverVehicleAssignmentId: aiDrvA.dva.id,
          startFacilityId: facAi.id,
          endFacilityId: facAi.id,
          totalStops: 4,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtAiD.id);

      await attachOrderToRoute({
        routeId: rtAiD.id,
        orderId: aiDOk.order.id,
        pkgId: aiDOk.pkg.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        stopStatus: RouteStopStatus.DEPARTED,
        shipmentStatus: ShipmentStatus.DELIVERED,
      });
      await prisma.order.update({ where: { id: aiDOk.order.id }, data: { status: OrderStatus.DELIVERED } });

      const attAiFail = await attachOrderToRoute({
        routeId: rtAiD.id,
        orderId: aiDFail.order.id,
        pkgId: aiDFail.pkg.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 2,
        stopStatus: RouteStopStatus.ARRIVED,
        shipmentStatus: ShipmentStatus.OUT_FOR_DELIVERY,
      });
      await orderService.updateStatus(
        aiDFail.order.id,
        { status: OrderStatus.DELIVERY_FAILED, reason: 'Khách hẹn ngày mai' },
        aiDrvA.drvUser.id,
        ['DRIVER']
      );
      await prisma.routeStop.update({ where: { id: attAiFail.stop.id }, data: { status: RouteStopStatus.FAILED } });

      const attAiInc1 = await attachOrderToRoute({
        routeId: rtAiD.id,
        orderId: aiDInc1.order.id,
        pkgId: aiDInc1.pkg.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 3,
        stopStatus: RouteStopStatus.ARRIVED,
        shipmentStatus: ShipmentStatus.OUT_FOR_DELIVERY,
      });
      const attAiInc2 = await attachOrderToRoute({
        routeId: rtAiD.id,
        orderId: aiDInc2.order.id,
        pkgId: aiDInc2.pkg.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 4,
        stopStatus: RouteStopStatus.PENDING,
        shipmentStatus: ShipmentStatus.OUT_FOR_DELIVERY,
      });

      await routingService.reportRouteIncidentStop(
        rtAiD.id,
        aiDrvA.drvUser.id,
        ['DRIVER'],
        'Hư lốp xe khi đi giao'
      );

      await orderService.assignPackageToZone(aiDFail.order.orderCode, zoneAi.id, staffUser.id, undefined, rtAiD.routeCode);
      await orderService.assignPackageToZone(aiDInc1.order.orderCode, zoneAi.id, staffUser.id, undefined, rtAiD.routeCode);
      const closeAiD = await orderService.assignPackageToZone(
        aiDInc2.order.orderCode,
        zoneAi.id,
        staffUser.id,
        undefined,
        rtAiD.routeCode
      );
      assert(closeAiD.pickupHandover?.routeCompleted === true, '7b: quét đủ 3 kiện hoàn kho phải chốt rtAiD COMPLETED');

      const aiDeliveryRoutes = (await routingService.optimizeRoutesForFacility(
        facAi.id,
        staffUser.id,
        'DELIVERY',
        false
      )) as any[];
      assert(Array.isArray(aiDeliveryRoutes) && aiDeliveryRoutes.length >= 1, '7b: optimizeRoutesForFacility DELIVERY phải sinh route giao mới');

      const [dInc1After, dInc2After, dFailAfter, spInc1, spInc2, optLog, dispatchCount] = await Promise.all([
        prisma.order.findUniqueOrThrow({ where: { id: aiDInc1.order.id } }),
        prisma.order.findUniqueOrThrow({ where: { id: aiDInc2.order.id } }),
        prisma.order.findUniqueOrThrow({ where: { id: aiDFail.order.id } }),
        prisma.shipmentPackage.findMany({ where: { packageId: aiDInc1.pkg.id }, include: { shipment: true } }),
        prisma.shipmentPackage.findMany({ where: { packageId: aiDInc2.pkg.id }, include: { shipment: true } }),
        prisma.routeOptimization.findUnique({ where: { id: aiDeliveryRoutes[0].optimizationId } }),
        prisma.dispatchTask.count({ where: { routeId: { in: aiDeliveryRoutes.map((r) => r.id) } } }),
      ]);

      assert(
        dInc1After.status === OrderStatus.READY_FOR_DISPATCH &&
          dInc2After.status === OrderStatus.READY_FOR_DISPATCH &&
          dInc1After.deliveryFailedCount === 0 &&
          dInc2After.deliveryFailedCount === 0,
        '7b: 2 đơn sự cố AT_HUB phải được AI Gom Cụm lấy lại thành READY_FOR_DISPATCH với failedCount=0'
      );
      assert(
        spInc1.length === 1 &&
          spInc2.length === 1 &&
          spInc1[0].shipmentId !== attAiInc1.shipment.id &&
          spInc2[0].shipmentId !== attAiInc2.shipment.id,
        '7b: 2 đơn sự cố phải gắn thành công ShipmentPackage vào Shipment mới (không đụng @unique(packageId))'
      );
      assert(dFailAfter.status === OrderStatus.DELIVERY_FAILED, '7b: đơn DELIVERY_FAILED không bị gộp nhầm vào luồng AT_HUB');
      assert(optLog?.optimizationStatus === 'SUCCESS' && dispatchCount >= 1, '7b: RouteOptimization và DispatchTask phải được tạo thật');

      recordPass('E2E-7', 'Real AI Clustering (optimizeRoutesForFacility PICKUP & DELIVERY)', 'PASS thật cả Case 1 & Case 2 + loại Driver A khi còn sự cố');
    }

    // =========================================================================
    // E2E-8: Phân quyền, Guard dữ liệu & tầng RoutingController.incidentStopRoute
    // =========================================================================
    {
      const guardOrd = await createOrderWithPackage('G8-1', OrderStatus.PICKING);
      const rtGuard = await prisma.route.create({
        data: {
          routeCode: `RT-G8-${runTag}`,
          driverVehicleAssignmentId: drvA.dva.id,
          startFacilityId: fac.id,
          endFacilityId: fac.id,
          totalStops: 1,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtGuard.id);

      await attachOrderToRoute({
        routeId: rtGuard.id,
        orderId: guardOrd.order.id,
        pkgId: guardOrd.pkg.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        stopStatus: RouteStopStatus.ARRIVED,
      });

      // 8a: Sai tài xế (drvB bấm dừng tuyến của drvA) -> ForbiddenException
      let wrongDriverDenied = false;
      try {
        await routingService.reportRouteIncidentStop(rtGuard.id, drvB.drvUser.id, ['DRIVER'], 'Hư xe hộ');
      } catch (err) {
        wrongDriverDenied = err instanceof ForbiddenException;
      }
      assert(wrongDriverDenied, '8a: Tài xế khác gọi reportRouteIncidentStop phải ném ForbiddenException');

      // 8b: Lý do rỗng -> BadRequestException
      let emptyReasonRejected = false;
      try {
        await routingService.reportRouteIncidentStop(rtGuard.id, drvA.drvUser.id, ['DRIVER'], '   ');
      } catch (err) {
        emptyReasonRejected = err instanceof BadRequestException;
      }
      assert(emptyReasonRejected, '8b: Lý do rỗng phải ném BadRequestException');

      // 8c: Route không tồn tại -> NotFoundException
      let notFoundRejected = false;
      try {
        await routingService.reportRouteIncidentStop(
          '00000000-0000-4000-8000-000000000000',
          drvA.drvUser.id,
          ['DRIVER'],
          'Lý do test'
        );
      } catch (err) {
        notFoundRejected = err instanceof NotFoundException;
      }
      assert(notFoundRejected, '8c: Route UUID không tồn tại phải ném NotFoundException');

      // 8d: Route Linehaul (stopType=HUB / facilityId != null) -> BadRequestException
      const rtLinehaul = await prisma.route.create({
        data: {
          routeCode: `RT-LH8-${runTag}`,
          driverVehicleAssignmentId: drvA.dva.id,
          startFacilityId: fac.id,
          endFacilityId: fac.id,
          totalStops: 1,
          status: RouteStatus.IN_PROGRESS,
          actualStartAt: new Date(),
        },
      });
      created.routeIds.push(rtLinehaul.id);
      const hubStop = await prisma.routeStop.create({
        data: {
          routeId: rtLinehaul.id,
          facilityId: fac.id,
          stopType: RouteStopType.HUB,
          sequence: 1,
          addressSnapshot: facAddr.addressLine1,
          latitude: 10.845,
          longitude: 106.787,
          status: RouteStopStatus.ARRIVED,
        },
      });
      created.routeStopIds.push(hubStop.id);

      let linehaulRejected = false;
      try {
        await routingService.reportRouteIncidentStop(rtLinehaul.id, drvA.drvUser.id, ['DRIVER'], 'Hư xe tải');
      } catch (err) {
        linehaulRejected = err instanceof BadRequestException;
      }
      assert(linehaulRejected, '8d: Tuyến trung chuyển HUB phải ném BadRequestException');

      // 8e: Route PLANNED chưa xuất phát -> BadRequestException
      const rtPlanned = await prisma.route.create({
        data: {
          routeCode: `RT-PL8-${runTag}`,
          driverVehicleAssignmentId: drvA.dva.id,
          startFacilityId: fac.id,
          endFacilityId: fac.id,
          totalStops: 0,
          status: RouteStatus.PLANNED,
        },
      });
      created.routeIds.push(rtPlanned.id);

      let plannedRejected = false;
      try {
        await routingService.reportRouteIncidentStop(rtPlanned.id, drvA.drvUser.id, ['DRIVER'], 'Chưa chạy đã báo');
      } catch (err) {
        plannedRejected = err instanceof BadRequestException;
      }
      assert(plannedRejected, '8e: Tuyến PLANNED chưa chạy phải ném BadRequestException');

      // 8f: Controller RoutingController.incidentStopRoute HTTP 200 & next(error) forwarding
      const controller = new RoutingController();
      let forwardedErr: unknown = null;
      const errReq = {
        params: { id: rtGuard.id },
        body: { reason: 'Tài xế B bấm qua controller' },
        user: { id: drvB.drvUser.id, roles: ['DRIVER'] },
      } as unknown as Request;
      let errStatusCode = 0;
      const errRes = {
        status(code: number) {
          errStatusCode = code;
          return this;
        },
        json() {
          return this;
        },
      } as unknown as Response;
      await controller.incidentStopRoute(errReq, errRes, ((err: unknown) => {
        forwardedErr = err;
      }) as NextFunction);
      assert(
        errStatusCode === 0 && forwardedErr instanceof ForbiddenException,
        '8f: RoutingController.incidentStopRoute phải chuyển ForbiddenException qua next(err)'
      );

      let okStatusCode = 0;
      let okBody: any = null;
      let okNextCalled = false;
      const okReq = {
        params: { id: rtGuard.id },
        body: { reason: 'Hư xe qua Controller' },
        user: { id: drvA.drvUser.id, roles: ['DRIVER'] },
      } as unknown as Request;
      const okRes = {
        status(code: number) {
          okStatusCode = code;
          return this;
        },
        json(payload: unknown) {
          okBody = payload;
          return this;
        },
      } as unknown as Response;
      await controller.incidentStopRoute(okReq, okRes, (() => {
        okNextCalled = true;
      }) as NextFunction);
      assert(
        !okNextCalled &&
          okStatusCode === 200 &&
          okBody?.success === true &&
          okBody?.data?.autoCompleted === true,
        '8f: RoutingController.incidentStopRoute hợp lệ phải trả HTTP 200 cùng payload đầy đủ'
      );

      const guardOrdAfter = await prisma.order.findUniqueOrThrow({ where: { id: guardOrd.order.id } });
      assert(guardOrdAfter.status === OrderStatus.READY_FOR_PICKUP, '8f: đơn qua controller phải hoàn về READY_FOR_PICKUP');

      recordPass('E2E-8', 'Permissions, Guards & RoutingController.incidentStopRoute', 'PASS 6 assertions (RBAC, empty reason, 404, HUB, PLANNED, HTTP 200/next)');
    }

    console.log('\n==============================================================');
    console.log(`🎉 INCIDENT STOP REAL DB SUITE: ${results.length}/8 CA PASS 100%!`);
    console.log('==============================================================');
  } finally {
    console.log(`\n🧹 Đang dọn dữ liệu test (runTag=${runTag})...`);
    const extraFacilityRoutes =
      created.facilityIds.length > 0
        ? await prisma.route.findMany({
            where: { startFacilityId: { in: created.facilityIds } },
            select: { id: true, optimizationId: true },
          })
        : [];
    const allRouteIds = Array.from(new Set([...created.routeIds, ...extraFacilityRoutes.map((r) => r.id)]));
    const allOptimizationIds = Array.from(
      new Set(extraFacilityRoutes.map((r) => r.optimizationId).filter((id): id is string => Boolean(id)))
    );

    const extraStops =
      allRouteIds.length > 0
        ? await prisma.routeStop.findMany({ where: { routeId: { in: allRouteIds } }, select: { id: true } })
        : [];
    const allRouteStopIds = Array.from(new Set([...created.routeStopIds, ...extraStops.map((s) => s.id)]));

    const extraShipments =
      allRouteIds.length > 0
        ? await prisma.shipment.findMany({
            where: {
              OR: [
                { routeId: { in: allRouteIds } },
                ...(created.facilityIds.length > 0 ? [{ originFacilityId: { in: created.facilityIds } }] : []),
              ],
            },
            select: { id: true },
          })
        : [];
    const allShipmentIds = Array.from(new Set([...created.shipmentIds, ...extraShipments.map((s) => s.id)]));

    if (redisEnabled && allRouteIds.length > 0) {
      for (const rid of allRouteIds) {
        await redis.del(`driver:location:${rid}`);
        await redis.del(`driver:location_history:${rid}`);
        await redis.sRem('active_routes_location_tracking', rid);
      }
    }
    if (allRouteIds.length > 0) {
      await prisma.routeAdjustmentLog.deleteMany({ where: { routeId: { in: allRouteIds } } });
      await prisma.dispatchTask.deleteMany({ where: { routeId: { in: allRouteIds } } });
    }
    if (created.orderIds.length > 0 || created.facilityIds.length > 0) {
      await prisma.warehouseScan.deleteMany({
        where: {
          OR: [
            ...(created.orderIds.length > 0 ? [{ package: { orderId: { in: created.orderIds } } }] : []),
            ...(created.facilityIds.length > 0 ? [{ facilityId: { in: created.facilityIds } }] : []),
          ],
        },
      });
    }
    if (created.orderIds.length > 0 || allShipmentIds.length > 0) {
      await prisma.shipmentPackage.deleteMany({
        where: {
          OR: [
            ...(created.orderIds.length > 0 ? [{ package: { orderId: { in: created.orderIds } } }] : []),
            ...(allShipmentIds.length > 0 ? [{ shipmentId: { in: allShipmentIds } }] : []),
          ],
        },
      });
    }
    if (allRouteStopIds.length > 0 || allShipmentIds.length > 0) {
      await prisma.deliveryProof.deleteMany({
        where: {
          OR: [
            ...(allRouteStopIds.length > 0 ? [{ routeStopId: { in: allRouteStopIds } }] : []),
            ...(allShipmentIds.length > 0 ? [{ shipmentId: { in: allShipmentIds } }] : []),
          ],
        },
      });
      await prisma.trackingEvent.deleteMany({
        where: {
          OR: [
            ...(allRouteStopIds.length > 0 ? [{ routeStopId: { in: allRouteStopIds } }] : []),
            ...(allShipmentIds.length > 0 ? [{ shipmentId: { in: allShipmentIds } }] : []),
          ],
        },
      });
    }
    if (created.orderIds.length > 0 || allRouteIds.length > 0) {
      await prisma.routeStop.deleteMany({
        where: {
          OR: [
            ...(created.orderIds.length > 0 ? [{ orderId: { in: created.orderIds } }] : []),
            ...(allRouteIds.length > 0 ? [{ routeId: { in: allRouteIds } }] : []),
          ],
        },
      });
    }
    if (created.orderIds.length > 0) {
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: created.orderIds } } });
      await prisma.package.deleteMany({ where: { orderId: { in: created.orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: created.orderIds } } });
    }
    if (allShipmentIds.length > 0) {
      await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: allShipmentIds } } });
      await prisma.shipment.deleteMany({ where: { id: { in: allShipmentIds } } });
    }
    if (allRouteIds.length > 0) {
      await prisma.route.deleteMany({ where: { id: { in: allRouteIds } } });
    }
    if (allOptimizationIds.length > 0) {
      await prisma.routeOptimization.deleteMany({ where: { id: { in: allOptimizationIds } } });
    }
    if (created.assignmentIds.length > 0 || created.staffIds.length > 0) {
      await prisma.driverVehicleAssignment.deleteMany({
        where: {
          OR: [
            ...(created.assignmentIds.length > 0 ? [{ id: { in: created.assignmentIds } }] : []),
            ...(created.staffIds.length > 0 ? [{ driverId: { in: created.staffIds } }] : []),
          ],
        },
      });
    }
    if (created.staffIds.length > 0) {
      await prisma.staffDriverType.deleteMany({ where: { staffId: { in: created.staffIds } } });
    }
    if (created.vehicleIds.length > 0) {
      await prisma.vehicle.deleteMany({ where: { id: { in: created.vehicleIds } } });
    }
    if (created.facilityIds.length > 0) {
      await prisma.toteBag.deleteMany({ where: { facilityId: { in: created.facilityIds } } });
    }
    if (created.zoneIds.length > 0) {
      await prisma.facilityZone.deleteMany({ where: { id: { in: created.zoneIds } } });
    }
    if (created.customerIds.length > 0) {
      await prisma.customerAddress.deleteMany({ where: { customerId: { in: created.customerIds } } });
      await prisma.customer.deleteMany({ where: { id: { in: created.customerIds } } });
    }
    if (created.staffIds.length > 0) {
      await prisma.staff.deleteMany({ where: { id: { in: created.staffIds } } });
    }
    if (created.facilityIds.length > 0) {
      await prisma.facility.deleteMany({ where: { id: { in: created.facilityIds } } });
    }
    if (created.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    }
    if (created.addressIds.length > 0) {
      await prisma.address.deleteMany({ where: { id: { in: created.addressIds } } });
    }
    if (redisEnabled) {
      await redis.quit().catch(() => undefined);
    }
    await prisma.$disconnect();
    console.log('✅ Đã dọn sạch dữ liệu tạm.');
  }
}

main().catch((err) => {
  console.error('❌ INCIDENT STOP REAL DB TEST FAILED:', err);
  process.exit(1);
});
