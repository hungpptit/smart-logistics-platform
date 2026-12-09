import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  DriverType,
  GatewayProvider,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
  StorageType,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { RoutingService } from '../src/services/routing/routing.service';
import { BadRequestException } from '../src/middlewares/error.middleware';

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
  console.log(`🧪 [Update CREATED Order Real DB Suite] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const routingService = new RoutingService();
  const runTag = `UPD_${Date.now().toString().slice(-6)}`;

  const created = {
    facilityIds: [] as string[],
    userIds: [] as string[],
    staffIds: [] as string[],
    customerIds: [] as string[],
    vehicleIds: [] as string[],
    assignmentIds: [] as string[],
    orderIds: [] as string[],
    addressIds: [] as string[],
  };

  try {
    // Clean any leftover UPD_ test entities from previous aborted runs before creating fresh isolated test records
    await prisma.driverVehicleAssignment.deleteMany({ where: { vehicle: { vehicleCode: { contains: 'UPD_' } } } });
    await prisma.staffDriverType.deleteMany({ where: { staff: { employeeCode: { contains: 'UPD_' } } } });
    await prisma.vehicle.deleteMany({ where: { vehicleCode: { contains: 'UPD_' } } });
    await prisma.customer.deleteMany({ where: { customerCode: { contains: 'UPD_' } } });
    await prisma.staff.deleteMany({ where: { employeeCode: { contains: 'UPD_' } } });
    await prisma.facility.deleteMany({ where: { facilityCode: { contains: 'UPD_' } } });
    await prisma.user.deleteMany({ where: { username: { contains: 'UPD_' } } });
    await prisma.address.deleteMany({ where: { addressLine1: { contains: 'UPD_' } } });

    const [shipperRole, custRole, serviceStd, serviceExp, hubL3Type, vehicleType] = await Promise.all([
      prisma.role.findFirstOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.role.findFirstOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'EXPRESS' } }),
      prisma.facilityType.findFirst({ where: { typeCode: { in: ['WARD_STATION', 'LAST_MILE_STATION', 'MICRO_HUB'] } } }).then(
        async (row) => row || prisma.facilityType.findFirstOrThrow()
      ),
      prisma.vehicleType.findFirstOrThrow(),
    ]);

    // Isolated coordinates (10.500, 106.500 & 10.560, 106.560) so findNearestHub chooses temp facilities
    const fac1Addr = await prisma.address.create({
      data: {
        addressLine1: `Fac1 ${runTag}`,
        latitude: 10.5,
        longitude: 106.5,
      },
    });
    const fac2Addr = await prisma.address.create({
      data: {
        addressLine1: `Fac2 ${runTag}`,
        latitude: 10.56,
        longitude: 106.56,
      },
    });
    created.addressIds.push(fac1Addr.id, fac2Addr.id);

    const fac1 = await prisma.facility.create({
      data: {
        facilityCode: `FAC1-${runTag}`,
        facilityName: `Bưu cục Test 1 ${runTag}`,
        facilityTypeId: hubL3Type.id,
        addressId: fac1Addr.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    const fac2 = await prisma.facility.create({
      data: {
        facilityCode: `FAC2-${runTag}`,
        facilityName: `Bưu cục Test 2 ${runTag}`,
        facilityTypeId: hubL3Type.id,
        addressId: fac2Addr.id,
        operatingStatus: 'ACTIVE',
        openedAt: new Date(),
      },
    });
    created.facilityIds.push(fac1.id, fac2.id);

    // Customer owner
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
        phone: '0900003333',
        customerType: 'INDIVIDUAL',
      },
    });
    created.customerIds.push(customer.id);

    // 1 HUB_DELIVERY driver for fac1 (for routing concurrency test)
    const drvUser = await prisma.user.create({
      data: {
        username: `drv_${runTag}`,
        passwordHash: 'not_used',
        status: 'ACTIVE',
        roleId: shipperRole.id,
      },
    });
    created.userIds.push(drvUser.id);
    const drvStaff = await prisma.staff.create({
      data: {
        userId: drvUser.id,
        employeeCode: `SHP-${runTag}`,
        fullName: `Tài xế Test ${runTag}`,
        phone: '0900004444',
        assignedFacilityId: fac1.id,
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
        vehicleCode: `VEH-${runTag}`,
        plateNumber: `59U-${runTag.slice(-4)}`,
        vehicleTypeId: vehicleType.id,
        assignedFacilityId: fac1.id,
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

    const helperCreateCreatedOrder = async (suffix: string, paid: boolean) => {
      const pAddr = await prisma.address.create({
        data: {
          addressLine1: `Số 10 Đường A ${suffix}`,
          latitude: 10.502,
          longitude: 106.502,
        },
      });
      const dAddr = await prisma.address.create({
        data: {
          addressLine1: `Số 20 Đường B ${suffix}`,
          latitude: 10.504,
          longitude: 106.504,
        },
      });
      created.addressIds.push(pAddr.id, dAddr.id);

      const now = new Date();
      const orderCode = `ORD-${runTag}-${suffix}`;
      const order = await prisma.order.create({
        data: {
          orderCode,
          customerId: customer.id,
          serviceId: serviceStd.id,
          pickupAddressId: pAddr.id,
          deliveryAddressId: dAddr.id,
          originFacilityId: fac1.id,
          destinationFacilityId: fac1.id,
          pickupAddressText: `${pAddr.addressLine1}, Xã Test 1, TP. Hồ Chí Minh`,
          deliveryAddressText: `${dAddr.addressLine1}, Xã Test 1, TP. Hồ Chí Minh`,
          pickupLatitude: pAddr.latitude,
          pickupLongitude: pAddr.longitude,
          deliveryLatitude: dAddr.latitude,
          deliveryLongitude: dAddr.longitude,
          receiverName: `Receiver ${suffix}`,
          receiverPhone: '0903334444',
          status: OrderStatus.CREATED,
          pickupType: PickupType.PICKUP,
          scheduledPickupAt: now,
          estimatedCodAmount: 100000,
        },
      });
      created.orderIds.push(order.id);

      await prisma.package.create({
        data: {
          orderId: order.id,
          packageCode: `${orderCode}-PKG`,
          description: 'Hàng test ban đầu',
          weight: 1.5,
          length: 20,
          width: 15,
          height: 10,
          volume: 0.003,
          declaredValue: 100000,
          storageType: StorageType.NORMAL,
        },
      });

      const orderPayment = await prisma.orderPayment.create({
        data: {
          orderId: order.id,
          paymentMethod: PaymentMethod.CASH,
          feePayer: 'SENDER',
          finalShippingFee: 25000,
          finalInsuranceFee: 500,
          finalCodAmount: 100000,
          shippingPaymentStatus: paid ? PaymentStatus.PAID : PaymentStatus.UNPAID,
          paymentStatus: paid ? PaymentStatus.PAID : PaymentStatus.UNPAID,
          shippingCollectionStatus: paid ? CodCollectionStatus.COLLECTED : CodCollectionStatus.NOT_APPLICABLE,
          codCollectionStatus: CodCollectionStatus.PENDING,
        },
      });

      if (!paid) {
        await prisma.paymentTransaction.create({
          data: {
            orderPaymentId: orderPayment.id,
            merchantTransCode: `ZP-${runTag}-${suffix}`,
            gatewayProvider: GatewayProvider.ZALOPAY,
            transactionType: TransactionType.PREPAY_SHIPPING,
            amount: 25500,
            transactionStatus: TransactionStatus.PENDING,
          },
        });
      }

      return order;
    };

    // CASE 1: Unpaid CREATED order -> full edit (address moves to fac2, storage FROZEN, service EXPRESS, DROP_OFF clears schedule, PENDING tx cancelled)
    const ord1 = await helperCreateCreatedOrder('C1', false);
    const updated1 = await orderService.updateOrder(
      ord1.id,
      {
        deliveryAddress: {
          addressLine1: '99 Đường Mới',
          ward: 'Xã Test 2',
          province: 'TP. Hồ Chí Minh',
          latitude: 10.561,
          longitude: 106.561,
        },
        serviceCode: serviceExp.serviceCode,
        pickupType: 'DROP_OFF',
        scheduledPickupAt: null,
        feePayer: 'RECEIVER',
        paymentMethod: 'COD',
        codAmount: 250000,
        packages: [
          {
            description: 'Hàng đông lạnh mới',
            weight: 3.0,
            temperatureRequirement: '-18C',
            isFragile: true,
          },
        ],
      },
      custUser.id,
      ['CUSTOMER']
    );

    const dbOrd1 = await prisma.order.findUniqueOrThrow({
      where: { id: ord1.id },
      include: { package: true, statusHistory: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    assert(dbOrd1.destinationFacilityId === fac2.id, `Expected destinationFacilityId=${fac2.id}, got ${dbOrd1.destinationFacilityId}`);
    assert(dbOrd1.pickupType === PickupType.DROP_OFF, 'Expected pickupType=DROP_OFF');
    assert(dbOrd1.scheduledPickupAt === null, 'Expected scheduledPickupAt=null on DROP_OFF');
    assert(dbOrd1.package?.storageType === StorageType.FROZEN, `Expected FROZEN storageType, got ${dbOrd1.package?.storageType}`);
    assert(dbOrd1.status === OrderStatus.CREATED, 'Expected status stays CREATED');
    assert(dbOrd1.statusHistory.length >= 1, 'Expected OrderStatusHistory logged');

    const cancelledTxs = await prisma.paymentTransaction.findMany({
      where: { orderPayment: { orderId: ord1.id } },
    });
    assert(
      cancelledTxs.length === 1 && cancelledTxs[0].transactionStatus === TransactionStatus.CANCELLED,
      'Expected PENDING ZaloPay transaction to become CANCELLED when fee/terms changed'
    );
    console.log('✅ [CASE 1] Unpaid CREATED full update + facility recompute + DROP_OFF clear + PENDING tx CANCELLED');

    // CASE 2: Paid CREATED order -> rejects address/weight edit, allows light contact & description edit
    const ord2 = await helperCreateCreatedOrder('C2', true);
    await expectThrows(
      () => orderService.updateOrder(ord2.id, { packages: [{ weight: 5 }] }, custUser.id, ['CUSTOMER']),
      BadRequestException,
      'PAID order weight change'
    );
    await orderService.updateOrder(
      ord2.id,
      {
        receiverContact: { fullName: 'Người Nhận Đã Đổi', phone: '0908887777' },
        packages: [{ description: 'Mô tả nhẹ đã cập nhật' }],
      },
      custUser.id,
      ['CUSTOMER']
    );
    const dbOrd2 = await prisma.order.findUniqueOrThrow({
      where: { id: ord2.id },
      include: { package: true },
    });
    assert(dbOrd2.receiverName === 'Người Nhận Đã Đổi', 'Expected PAID contact edit saved');
    assert(dbOrd2.package?.description === 'Mô tả nhẹ đã cập nhật', 'Expected PAID description edit saved');
    console.log('✅ [CASE 2] PAID CREATED order locked commercial fields & allowed light contact edit');

    // CASE 3: Real DB Concurrency Race between OrderService.updateOrder & RoutingService.optimizeRoutesForFacility
    const ord3 = await helperCreateCreatedOrder('C3', false);
    const shiftTime = new Date();
    shiftTime.setHours(10, 30, 0, 0);
    await prisma.order.update({
      where: { id: ord3.id },
      data: { scheduledPickupAt: shiftTime },
    });

    // Only ord3 stays eligible PICKUP at fac1 (ord1 became DROP_OFF, ord2 keepPickup check: delete/mark ord2 DROP_OFF or READY? Let's focus fac1 to ord3 by shifting ord2 to DROP_OFF via prisma)
    await prisma.order.update({
      where: { id: ord2.id },
      data: { pickupType: PickupType.DROP_OFF, scheduledPickupAt: null },
    });

    const newLat = 10.509;
    const newLng = 106.509;
    const [raceUpdateRes, raceRouteRes] = await Promise.allSettled([
      orderService.updateOrder(
        ord3.id,
        {
          pickupAddress: {
            addressLine1: `888 Đường Race Mới ${runTag}`,
            ward: 'Xã Test 1',
            province: 'TP. Hồ Chí Minh',
            latitude: newLat,
            longitude: newLng,
          },
        },
        custUser.id,
        ['CUSTOMER']
      ),
      routingService.optimizeRoutesForFacility(fac1.id, drvUser.id, 'PICKUP', false),
    ]);

    const freshOrd3 = await prisma.order.findUniqueOrThrow({
      where: { id: ord3.id },
      include: { routeStops: true },
    });

    if (raceUpdateRes.status === 'fulfilled' && raceRouteRes.status === 'fulfilled') {
      // Routing won the lock after or before update; if routeStop exists for ord3, stop coordinates MUST match fresh order or routing rejected post-update status
      if (freshOrd3.routeStops.length > 0) {
        const stop = freshOrd3.routeStops[0];
        if (Math.abs((freshOrd3.pickupLatitude || 0) - newLat) < 0.0001) {
          assert(
            Math.abs((stop.latitude || 0) - newLat) < 0.0001 &&
              stop.address.includes(`888 Đường Race Mới ${runTag}`),
            `Stale coordinate race detected! Order has ${freshOrd3.pickupLatitude} but RouteStop has ${stop.latitude} (${stop.address})`
          );
        }
      }
      console.log(`✅ [CASE 3] Concurrency race clean: update=${raceUpdateRes.status}, route=${raceRouteRes.status}, ord3Stops=${freshOrd3.routeStops.length}`);
    } else if (raceUpdateRes.status === 'rejected' && raceRouteRes.status === 'fulfilled') {
      // Routing locked first -> transitioned ord3 to READY_FOR_PICKUP & created RouteStop -> updateOrder correctly blocked!
      assert(
        raceUpdateRes.reason instanceof BadRequestException,
        `Expected BadRequestException when routing won race, got ${raceUpdateRes.reason}`
      );
      assert(
        freshOrd3.status === OrderStatus.PICKUP_ASSIGNED || freshOrd3.status === OrderStatus.READY_FOR_PICKUP,
        `Expected ord3 PICKUP_ASSIGNED or READY_FOR_PICKUP, got ${freshOrd3.status}`
      );
      assert(freshOrd3.routeStops.length === 1, 'Expected 1 RouteStop created cleanly');
      console.log(`✅ [CASE 3] Concurrency race clean: Routing acquired advisory lock first (${freshOrd3.status}); updateOrder cleanly rejected with BadRequestException`);
    } else {
      throw new Error(`Unexpected race outcome: update=${raceUpdateRes.status}, route=${raceRouteRes.status}`);
    }
  } finally {
    const relatedOrders = created.orderIds.length
      ? await prisma.order.findMany({
          where: { id: { in: created.orderIds } },
          select: { pickupAddressId: true, deliveryAddressId: true },
        })
      : [];
    for (const o of relatedOrders) {
      if (o.pickupAddressId) created.addressIds.push(o.pickupAddressId);
      if (o.deliveryAddressId) created.addressIds.push(o.deliveryAddressId);
    }

    const extraRoutes = created.facilityIds.length
      ? await prisma.route.findMany({
          where: { startFacilityId: { in: created.facilityIds } },
          select: { id: true, optimizationId: true },
        })
      : [];
    const routeIds = extraRoutes.map((r) => r.id);
    const optIds = Array.from(new Set(extraRoutes.map((r) => r.optimizationId).filter((x): x is string => Boolean(x))));
    const shipments = routeIds.length
      ? await prisma.shipment.findMany({ where: { routeId: { in: routeIds } }, select: { id: true } })
      : [];
    const shipmentIds = shipments.map((s) => s.id);

    if (routeIds.length > 0) {
      await prisma.routeAdjustmentLog.deleteMany({ where: { routeId: { in: routeIds } } });
      await prisma.dispatchTask.deleteMany({ where: { routeId: { in: routeIds } } });
    }
    if (created.orderIds.length > 0 || shipmentIds.length > 0) {
      await prisma.shipmentPackage.deleteMany({
        where: {
          OR: [
            ...(created.orderIds.length > 0 ? [{ package: { orderId: { in: created.orderIds } } }] : []),
            ...(shipmentIds.length > 0 ? [{ shipmentId: { in: shipmentIds } }] : []),
          ],
        },
      });
    }
    if (created.orderIds.length > 0 || routeIds.length > 0) {
      await prisma.routeStop.deleteMany({
        where: {
          OR: [
            ...(created.orderIds.length > 0 ? [{ orderId: { in: created.orderIds } }] : []),
            ...(routeIds.length > 0 ? [{ routeId: { in: routeIds } }] : []),
          ],
        },
      });
    }
    if (created.orderIds.length > 0) {
      await prisma.paymentTransaction.deleteMany({
        where: { orderPayment: { orderId: { in: created.orderIds } } },
      });
      await prisma.orderPayment.deleteMany({ where: { orderId: { in: created.orderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: created.orderIds } } });
      await prisma.package.deleteMany({ where: { orderId: { in: created.orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: created.orderIds } } });
    }
    if (shipmentIds.length > 0) {
      await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
      await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
    }
    if (routeIds.length > 0) {
      await prisma.route.deleteMany({ where: { id: { in: routeIds } } });
    }
    if (optIds.length > 0) {
      await prisma.routeOptimization.deleteMany({ where: { id: { in: optIds } } });
    }
    if (created.assignmentIds.length > 0) {
      await prisma.driverVehicleAssignment.deleteMany({ where: { id: { in: created.assignmentIds } } });
    }
    if (created.staffIds.length > 0) {
      await prisma.staffDriverType.deleteMany({ where: { staffId: { in: created.staffIds } } });
    }
    if (created.vehicleIds.length > 0) {
      await prisma.vehicle.deleteMany({ where: { id: { in: created.vehicleIds } } });
    }
    if (created.customerIds.length > 0) {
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
      await prisma.address.deleteMany({ where: { id: { in: Array.from(new Set(created.addressIds)) } } });
    }
    await prisma.$disconnect();
    console.log('✅ Đã dọn sạch dữ liệu tạm.');
  }
}

main().catch((err) => {
  console.error('❌ UPDATE CREATED ORDER REAL DB TEST FAILED:', err);
  process.exit(1);
});
