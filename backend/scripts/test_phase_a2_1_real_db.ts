import dotenv from 'dotenv';
import {
  CashCollectionSource,
  CodCollectionStatus,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShippingPaymentTiming,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { CodService } from '../src/services/cod.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '../src/middlewares/error.middleware';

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

async function expectThrows(
  label: string,
  fn: () => Promise<any>,
  ErrorClass: any,
  msgContains?: string
) {
  let caught: any = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  if (!caught) {
    throw new Error(`[${label}] Kỳ vọng ném lỗi ${ErrorClass.name} nhưng lại thành công`);
  }
  if (!(caught instanceof ErrorClass)) {
    throw new Error(`[${label}] Lỗi sai kiểu: nhận ${caught?.constructor?.name}: ${caught?.message}`);
  }
  if (msgContains && !String(caught.message || '').includes(msgContains)) {
    throw new Error(`[${label}] Message "${caught.message}" không chứa "${msgContains}"`);
  }
}

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Phase A.2.1 Real DB Test] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const codService = new CodService();
  const runTag = `A21_${Date.now().toString().slice(-6)}`;
  const prevStrictFlag = process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION;

  const createdIds = {
    userIds: [] as string[],
    customerIds: [] as string[],
    staffIds: [] as string[],
    vehicleIds: [] as string[],
    assignmentIds: [] as string[],
    routeIds: [] as string[],
    routeStopIds: [] as string[],
    orderIds: [] as string[],
    orderPaymentIds: [] as string[],
  };

  try {
    const [custRole, shipperRole, service, facility, vehicleType] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.service.findFirstOrThrow({ where: { serviceCode: 'STANDARD' } }),
      prisma.facility.findFirstOrThrow(),
      prisma.vehicleType.findFirstOrThrow(),
    ]);

    const custUser = await prisma.user.create({
      data: { username: `cus_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: custRole.id },
    });
    createdIds.userIds.push(custUser.id);

    const customer = await prisma.customer.create({
      data: { userId: custUser.id, customerCode: `CUS-${runTag}`, fullName: `Customer ${runTag}`, customerType: 'INDIVIDUAL' },
    });
    createdIds.customerIds.push(customer.id);

    const createDriver = async (suffix: string) => {
      const user = await prisma.user.create({
        data: { username: `drv_${suffix}_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: shipperRole.id },
      });
      createdIds.userIds.push(user.id);
      const staff = await prisma.staff.create({
        data: {
          userId: user.id,
          employeeCode: `DRV-${suffix}-${runTag}`,
          fullName: `Driver ${suffix} ${runTag}`,
          position: 'SHIPPER',
          phone: `090${suffix === 'A' ? '111' : '222'}${runTag.slice(-4)}`,
          assignedFacilityId: facility.id,
        },
      });
      createdIds.staffIds.push(staff.id);
      return { user, staff };
    };

    const driverA = await createDriver('A');
    const driverB = await createDriver('B');

    const vehicle = await prisma.vehicle.create({
      data: {
        vehicleCode: `VEH-${runTag}`,
        plateNumber: `T-${runTag}`,
        vehicleTypeId: vehicleType.id,
        assignedFacilityId: facility.id,
        maxWeight: 100,
        maxVolume: 1,
        operatingStatus: 'ACTIVE',
      },
    });
    createdIds.vehicleIds.push(vehicle.id);

    const assignmentA = await prisma.driverVehicleAssignment.create({
      data: { driverId: driverA.staff.id, vehicleId: vehicle.id, assignedFrom: new Date(), isActive: true },
    });
    createdIds.assignmentIds.push(assignmentA.id);

    const assignmentB = await prisma.driverVehicleAssignment.create({
      data: { driverId: driverB.staff.id, vehicleId: vehicle.id, assignedFrom: new Date(), isActive: true },
    });
    createdIds.assignmentIds.push(assignmentB.id);

    const activeDeliveryRoute = await prisma.route.create({
      data: {
        routeCode: `RT-DLV-${runTag}`,
        driverVehicleAssignmentId: assignmentA.id,
        startFacilityId: facility.id,
        status: RouteStatus.IN_PROGRESS,
      },
    });
    createdIds.routeIds.push(activeDeliveryRoute.id);

    const pickupOnlyRoute = await prisma.route.create({
      data: {
        routeCode: `RT-PKP-${runTag}`,
        driverVehicleAssignmentId: assignmentB.id,
        startFacilityId: facility.id,
        status: RouteStatus.IN_PROGRESS,
      },
    });
    createdIds.routeIds.push(pickupOnlyRoute.id);

    const cancelledDeliveryRoute = await prisma.route.create({
      data: {
        routeCode: `RT-CXL-${runTag}`,
        driverVehicleAssignmentId: assignmentB.id,
        startFacilityId: facility.id,
        status: RouteStatus.CANCELLED,
      },
    });
    createdIds.routeIds.push(cancelledDeliveryRoute.id);

    const createCodOrder = async (codeSuffix: string, initialStatus: OrderStatus) => {
      const ord = await prisma.order.create({
        data: {
          orderCode: `ORD-${codeSuffix}-${runTag}`,
          customerId: customer.id,
          serviceId: service.id,
          status: initialStatus,
          pickupAddressText: '1 Lê Lợi, Q1',
          pickupLatitude: 10.77,
          pickupLongitude: 106.7,
          receiverName: `Receiver ${codeSuffix}`,
          receiverPhone: '0900000099',
          deliveryAddressText: '2 Nguyễn Huệ, Q1',
          deliveryLatitude: 10.775,
          deliveryLongitude: 106.705,
          estimatedShippingFee: 20000,
          estimatedInsuranceFee: 500,
          estimatedCodAmount: 100000,
          originFacilityId: facility.id,
          destinationFacilityId: facility.id,
          payment: {
            create: {
              finalShippingFee: 20000,
              finalInsuranceFee: 500,
              finalCodAmount: 100000,
              feePayer: FeePayer.SENDER,
              shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
              paymentMethod: PaymentMethod.COD,
              paymentStatus: PaymentStatus.UNPAID,
              shippingPaymentStatus: PaymentStatus.PAID,
              codCollectionStatus: CodCollectionStatus.PENDING_COLLECTION,
            },
          },
        },
        include: { payment: true },
      });
      createdIds.orderIds.push(ord.id);
      createdIds.orderPaymentIds.push(ord.payment!.id);
      return ord;
    };

    // Order 1: gắn DELIVERY cho driverA, PICKUP và CANCELLED_DELIVERY cho driverB
    const orderFallback = await createCodOrder('FB', OrderStatus.OUT_FOR_DELIVERY);
    const stop1 = await prisma.routeStop.create({
      data: {
        routeId: activeDeliveryRoute.id,
        orderId: orderFallback.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        addressSnapshot: '2 Nguyễn Huệ',
        latitude: 10.775,
        longitude: 106.705,
        status: RouteStopStatus.ARRIVED,
      },
    });
    createdIds.routeStopIds.push(stop1.id);

    const stopPickupB = await prisma.routeStop.create({
      data: {
        routeId: pickupOnlyRoute.id,
        orderId: orderFallback.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        addressSnapshot: '1 Lê Lợi',
        latitude: 10.77,
        longitude: 106.7,
        status: RouteStopStatus.DEPARTED,
      },
    });
    createdIds.routeStopIds.push(stopPickupB.id);

    const stopCancelledB = await prisma.routeStop.create({
      data: {
        routeId: cancelledDeliveryRoute.id,
        orderId: orderFallback.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        addressSnapshot: '2 Nguyễn Huệ',
        latitude: 10.775,
        longitude: 106.705,
        status: RouteStopStatus.SKIPPED,
      },
    });
    createdIds.routeStopIds.push(stopCancelledB.id);

    // 1. Phân quyền: driverB chỉ có stop PICKUP + route DELIVERY CANCELLED -> bị chặn 403 ở updateStatus(DELIVERED) & collectCod
    await expectThrows(
      'Driver B (không phải DELIVERY active) bị chặn updateStatus DELIVERED',
      () => orderService.updateStatus(orderFallback.id, { status: OrderStatus.DELIVERED }, driverB.user.id, ['SHIPPER']),
      ForbiddenException
    );
    await expectThrows(
      'Driver B (chỉ PICKUP / route CANCELLED) bị chặn collectCod',
      () => codService.collectCod(driverB.user.id, orderFallback.id, { actualAmount: 100000 }),
      ForbiddenException
    );

    // 2. Feature flag OFF (default) -> thiếu actualCodCollected được fallback AUTO_FALLBACK + DRIVER A ghi 1 lần
    delete process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION;
    await orderService.updateStatus(orderFallback.id, { status: OrderStatus.DELIVERED }, driverA.user.id, ['SHIPPER']);
    const dbPayFallback = await prisma.orderPayment.findUniqueOrThrow({ where: { id: orderFallback.payment!.id } });
    if (
      dbPayFallback.codCollectionStatus !== CodCollectionStatus.COLLECTED ||
      Number(dbPayFallback.actualCodCollected) !== 100000 ||
      dbPayFallback.codCollectionSource !== CashCollectionSource.AUTO_FALLBACK ||
      dbPayFallback.codCollectionNote !== 'AUTO_FALLBACK' ||
      dbPayFallback.codCollectedByDriverId !== driverA.staff.id
    ) {
      throw new Error(`Flag OFF AUTO_FALLBACK sai DB: ${JSON.stringify(dbPayFallback)}`);
    }

    // 3. Feature flag ON -> thiếu actualCodCollected bị từ chối REQUIRE_APP_UPDATE (cả updateStatus & collectCod)
    process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION = 'true';
    const orderStrict = await createCodOrder('ST', OrderStatus.OUT_FOR_DELIVERY);
    const stopStrict = await prisma.routeStop.create({
      data: {
        routeId: activeDeliveryRoute.id,
        orderId: orderStrict.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 2,
        addressSnapshot: '2 Nguyễn Huệ',
        latitude: 10.775,
        longitude: 106.705,
        status: RouteStopStatus.ARRIVED,
      },
    });
    createdIds.routeStopIds.push(stopStrict.id);

    await expectThrows(
      'Flag ON updateStatus(DELIVERED) thiếu actualCodCollected -> REQUIRE_APP_UPDATE',
      () => orderService.updateStatus(orderStrict.id, { status: OrderStatus.DELIVERED }, driverA.user.id, ['SHIPPER']),
      BadRequestException,
      'REQUIRE_APP_UPDATE'
    );

    // Có truyền actualCodCollected -> thành công với DRIVER_INPUT & ghi codCollectedByDriverId = driverA
    await orderService.updateStatus(
      orderStrict.id,
      { status: OrderStatus.DELIVERED, actualCodCollected: 100000 },
      driverA.user.id,
      ['SHIPPER']
    );
    const dbPayStrict = await prisma.orderPayment.findUniqueOrThrow({ where: { id: orderStrict.payment!.id } });
    if (
      dbPayStrict.codCollectionSource !== CashCollectionSource.DRIVER_INPUT ||
      dbPayStrict.codCollectedByDriverId !== driverA.staff.id
    ) {
      throw new Error(`Flag ON DRIVER_INPUT sai DB: ${JSON.stringify(dbPayStrict)}`);
    }

    // Kiểm tra collectCod khi strict ON & thiếu actualAmount trên đơn DELIVERED chưa thu
    const orderCollectStrict = await createCodOrder('CS', OrderStatus.DELIVERED);
    const stopCollectStrict = await prisma.routeStop.create({
      data: {
        routeId: activeDeliveryRoute.id,
        orderId: orderCollectStrict.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 3,
        addressSnapshot: '2 Nguyễn Huệ',
        latitude: 10.775,
        longitude: 106.705,
        status: RouteStopStatus.DEPARTED,
      },
    });
    createdIds.routeStopIds.push(stopCollectStrict.id);

    await expectThrows(
      'Flag ON collectCod thiếu actualAmount -> REQUIRE_APP_UPDATE',
      () => codService.collectCod(driverA.user.id, orderCollectStrict.id, {}),
      BadRequestException,
      'REQUIRE_APP_UPDATE'
    );

    // Driver A thu thành công via collectCod
    await codService.collectCod(driverA.user.id, orderCollectStrict.id, { actualAmount: 100000 });

    // 4. Đổi tài xế giữa chừng: gán lại route sang driverB -> driverB KHÔNG được ghi đè codCollectedByDriverId của driverA!
    await prisma.route.update({
      where: { id: activeDeliveryRoute.id },
      data: { driverVehicleAssignmentId: assignmentB.id },
    });

    await expectThrows(
      'Sau đổi route A -> B, Driver B gọi collectCod bị chặn ConflictException (không ghi đè ví A)',
      () => codService.collectCod(driverB.user.id, orderCollectStrict.id, { actualAmount: 100000 }),
      ConflictException
    );

    // Thậm chí nếu đơn có bug/trạng thái PENDING_COLLECTION nhưng codCollectedByDriverId đã ghi A -> vẫn từ chối B!
    await prisma.orderPayment.update({
      where: { id: orderCollectStrict.payment!.id },
      data: { codCollectionStatus: CodCollectionStatus.PENDING_COLLECTION },
    });
    await expectThrows(
      'codCollectedByDriverId chỉ ghi 1 lần: từ chối Driver B ghi đè ngay cả khi status chưa COLLECTED',
      () => codService.collectCod(driverB.user.id, orderCollectStrict.id, { actualAmount: 100000 }),
      ConflictException
    );

    const dbPayAfterReassign = await prisma.orderPayment.findUniqueOrThrow({
      where: { id: orderCollectStrict.payment!.id },
    });
    if (dbPayAfterReassign.codCollectedByDriverId !== driverA.staff.id) {
      throw new Error(`codCollectedByDriverId bị ghi đè sai: ${dbPayAfterReassign.codCollectedByDriverId}`);
    }

    console.log('✅ [Phase A.2.1 Real DB Test] ĐẠT 100%:');
    console.log('   - Phân quyền tài xế theo chặng & route hợp lệ (chặn PICKUP-only & route CANCELLED)');
    console.log('   - Feature Flag ENABLE_STRICT_DRIVER_CASH_COLLECTION cả OFF (AUTO_FALLBACK + CashCollectionSource) và ON (chặn REQUIRE_APP_UPDATE / DRIVER_INPUT)');
    console.log('   - Bất biến codCollectedByDriverId ghi đúng 1 lần, giữ nguyên ví Driver A dù route đổi sang Driver B.');
  } finally {
    if (prevStrictFlag === undefined) {
      delete process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION;
    } else {
      process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION = prevStrictFlag;
    }
    console.log('🧹 [Phase A.2.1 Real DB Test] Đang dọn dữ liệu tạm...');
    if (createdIds.routeStopIds.length > 0) {
      await prisma.deliveryProof.deleteMany({ where: { routeStopId: { in: createdIds.routeStopIds } } });
      await prisma.routeStop.deleteMany({ where: { id: { in: createdIds.routeStopIds } } });
    }
    if (createdIds.routeIds.length > 0) {
      await prisma.route.deleteMany({ where: { id: { in: createdIds.routeIds } } });
    }
    if (createdIds.assignmentIds.length > 0) {
      await prisma.driverVehicleAssignment.deleteMany({ where: { id: { in: createdIds.assignmentIds } } });
    }
    if (createdIds.vehicleIds.length > 0) {
      await prisma.vehicle.deleteMany({ where: { id: { in: createdIds.vehicleIds } } });
    }
    if (createdIds.orderIds.length > 0) {
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
    }
    if (createdIds.orderPaymentIds.length > 0) {
      await prisma.orderPayment.deleteMany({ where: { id: { in: createdIds.orderPaymentIds } } });
    }
    if (createdIds.orderIds.length > 0) {
      await prisma.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
    }
    if (createdIds.staffIds.length > 0) {
      await prisma.staff.deleteMany({ where: { id: { in: createdIds.staffIds } } });
    }
    if (createdIds.customerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: createdIds.customerIds } } });
    }
    if (createdIds.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
    }
    console.log('✅ [Phase A.2.1 Real DB Test] Đã dọn sạch dữ liệu tạm.');
  }
}

main()
  .catch((err) => {
    console.error('❌ [Phase A.2.1 Real DB Test] THẤT BẠI:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
