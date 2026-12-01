import dotenv from 'dotenv';
import {
  CashCollectionSource,
  CodCollectionStatus,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShippingPaymentTiming,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { OrderService } from '../src/services/order.service';
import { BadRequestException } from '../src/middlewares/error.middleware';

dotenv.config();

function assertSafeTestDatabaseUrl(): { host: string; dbName: string } {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error('[SAFETY BLOCK] Thiếu DATABASE_URL');
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  const fullLower = rawUrl.toLowerCase();
  const forbidden = [
    'prod',
    'production',
    'staging',
    'live',
    'supabase',
    'amazonaws',
    'neon.tech',
    'railway.app',
  ];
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

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Phase A.2.5 Real DB Test] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const runTag = `A25_${Date.now().toString().slice(-6)}`;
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
      data: {
        userId: custUser.id,
        customerCode: `CUS-${runTag}`,
        fullName: `Cus ${runTag}`,
        customerType: 'INDIVIDUAL',
      },
    });
    createdIds.customerIds.push(customer.id);

    const drvUser = await prisma.user.create({
      data: { username: `drv_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: shipperRole.id },
    });
    createdIds.userIds.push(drvUser.id);
    const driver = await prisma.staff.create({
      data: {
        userId: drvUser.id,
        employeeCode: `DRV-${runTag}`,
        fullName: `Driver ${runTag}`,
        position: 'SHIPPER',
        phone: `0971${runTag.slice(-6)}`,
        assignedFacilityId: facility.id,
      },
    });
    createdIds.staffIds.push(driver.id);

    const vehicle = await prisma.vehicle.create({
      data: {
        vehicleCode: `VEH-${runTag}`,
        plateNumber: `V-${runTag}`,
        vehicleTypeId: vehicleType.id,
        assignedFacilityId: facility.id,
        maxWeight: 100,
        maxVolume: 1,
        operatingStatus: 'ACTIVE',
      },
    });
    createdIds.vehicleIds.push(vehicle.id);

    const assignment = await prisma.driverVehicleAssignment.create({
      data: { driverId: driver.id, vehicleId: vehicle.id, assignedFrom: new Date(), isActive: true },
    });
    createdIds.assignmentIds.push(assignment.id);

    const route = await prisma.route.create({
      data: {
        routeCode: `RT-${runTag}`,
        driverVehicleAssignmentId: assignment.id,
        startFacilityId: facility.id,
        status: RouteStatus.IN_PROGRESS,
      },
    });
    createdIds.routeIds.push(route.id);

    let stopSeq = 1;
    const makeDeliveryOrder = async (opts: {
      suffix: string;
      feePayer: FeePayer;
      timing: ShippingPaymentTiming;
      shippingPaymentStatus: PaymentStatus;
      shippingFee: number;
      insuranceFee: number;
      codAmount: number;
    }) => {
      const order = await prisma.order.create({
        data: {
          orderCode: `ORD-${opts.suffix}-${runTag}`,
          customerId: customer.id,
          serviceId: service.id,
          status: OrderStatus.OUT_FOR_DELIVERY,
          pickupAddressText: '1 A',
          pickupLatitude: 10.77,
          pickupLongitude: 106.7,
          receiverName: 'Receiver',
          receiverPhone: '0900000099',
          deliveryAddressText: '2 B',
          deliveryLatitude: 10.775,
          deliveryLongitude: 106.705,
          estimatedShippingFee: opts.shippingFee,
          estimatedInsuranceFee: opts.insuranceFee,
          estimatedCodAmount: opts.codAmount,
          originFacilityId: facility.id,
          destinationFacilityId: facility.id,
          payment: {
            create: {
              finalShippingFee: new Prisma.Decimal(opts.shippingFee),
              finalInsuranceFee: new Prisma.Decimal(opts.insuranceFee),
              finalCodAmount: new Prisma.Decimal(opts.codAmount),
              feePayer: opts.feePayer,
              shippingPaymentTiming: opts.timing,
              paymentMethod: PaymentMethod.COD,
              paymentStatus: PaymentStatus.UNPAID,
              shippingPaymentStatus: opts.shippingPaymentStatus,
              codCollectionStatus:
                opts.codAmount > 0
                  ? CodCollectionStatus.PENDING_COLLECTION
                  : CodCollectionStatus.NOT_APPLICABLE,
              shippingCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
            },
          },
        },
        include: { payment: true },
      });
      createdIds.orderIds.push(order.id);
      createdIds.orderPaymentIds.push(order.payment!.id);

      const stop = await prisma.routeStop.create({
        data: {
          routeId: route.id,
          orderId: order.id,
          stopType: RouteStopType.DELIVERY,
          sequence: stopSeq++,
          addressSnapshot: '2 B',
          latitude: 10.775,
          longitude: 106.705,
          status: RouteStopStatus.PENDING,
        },
      });
      createdIds.routeStopIds.push(stop.id);
      return { order, stop };
    };

    process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION = 'true';

    // 1. RECEIVER + COD = 0 (chỉ thu cước 32,000 đ)
    const ordZeroCod = await makeDeliveryOrder({
      suffix: 'ZCOD',
      feePayer: FeePayer.RECEIVER,
      timing: ShippingPaymentTiming.ON_DELIVERY,
      shippingPaymentStatus: PaymentStatus.UNPAID,
      shippingFee: 30000,
      insuranceFee: 2000,
      codAmount: 0,
    });

    await orderService.updateStatus(
      ordZeroCod.order.id,
      {
        status: OrderStatus.DELIVERED,
        actualShippingCollected: 32000,
        shippingCollectionNote: 'Thu đủ cước người nhận',
      },
      drvUser.id,
      ['SHIPPER']
    );

    const p1 = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordZeroCod.order.payment!.id } });
    const proof1 = await prisma.deliveryProof.findUniqueOrThrow({ where: { routeStopId: ordZeroCod.stop.id } });
    assert(p1.shippingCollectionStatus === CodCollectionStatus.COLLECTED, 'Case 1: shippingCollectionStatus = COLLECTED');
    assert(p1.actualShippingCollected?.toNumber() === 32000, 'Case 1: actualShippingCollected = 32000');
    assert(p1.shippingCollectedByDriverId === driver.id, 'Case 1: shippingCollectedByDriverId = driver.id');
    assert(p1.shippingCollectionSource === CashCollectionSource.DRIVER_INPUT, 'Case 1: source = DRIVER_INPUT');
    assert(p1.codCollectionStatus === CodCollectionStatus.NOT_APPLICABLE, 'Case 1: codCollectionStatus giữ NOT_APPLICABLE');
    assert(proof1.actualCodCollected?.toNumber() === 0, 'Case 1: DeliveryProof.actualCodCollected = 0');
    console.log('✅ Pass Case 1: RECEIVER với COD = 0 thu cước tiền mặt thành công');

    // 2. RECEIVER + COD > 0 (COD = 250,000 + Cước = 35,000)
    const ordBoth = await makeDeliveryOrder({
      suffix: 'BOTH',
      feePayer: FeePayer.RECEIVER,
      timing: ShippingPaymentTiming.ON_DELIVERY,
      shippingPaymentStatus: PaymentStatus.UNPAID,
      shippingFee: 35000,
      insuranceFee: 0,
      codAmount: 250000,
    });

    // Lệch tiền cước không ghi chú -> phải chặn
    let mismatchBlocked = false;
    try {
      await orderService.updateStatus(
        ordBoth.order.id,
        {
          status: OrderStatus.DELIVERED,
          actualCodCollected: 250000,
          actualShippingCollected: 30000,
        },
        drvUser.id,
        ['SHIPPER']
      );
    } catch (e) {
      mismatchBlocked = e instanceof BadRequestException;
    }
    assert(mismatchBlocked, 'Case 2a: lệch tiền cước không ghi chú phải bị chặn');

    // Thu đủ cả COD & Cước
    await orderService.updateStatus(
      ordBoth.order.id,
      {
        status: OrderStatus.DELIVERED,
        actualCodCollected: 250000,
        actualShippingCollected: 35000,
      },
      drvUser.id,
      ['SHIPPER']
    );

    const p2 = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordBoth.order.payment!.id } });
    const proof2 = await prisma.deliveryProof.findUniqueOrThrow({ where: { routeStopId: ordBoth.stop.id } });
    assert(p2.codCollectionStatus === CodCollectionStatus.COLLECTED, 'Case 2b: COD = COLLECTED');
    assert(p2.shippingCollectionStatus === CodCollectionStatus.COLLECTED, 'Case 2b: Shipping = COLLECTED');
    assert(p2.codCollectedByDriverId === driver.id && p2.shippingCollectedByDriverId === driver.id, 'Case 2b: ghi đúng driverId cho cả 2');
    assert(proof2.actualCodCollected?.toNumber() === 250000, 'Case 2b: DeliveryProof.actualCodCollected = 250000 (không cộng dồn cước)');
    console.log('✅ Pass Case 2: RECEIVER + COD > 0 thu tách bạch 2 khoản và chặn lệch không ghi chú');

    // 3. Strict Flag ON vs OFF khi thiếu actualShippingCollected
    const ordFlag = await makeDeliveryOrder({
      suffix: 'FLAG',
      feePayer: FeePayer.RECEIVER,
      timing: ShippingPaymentTiming.ON_DELIVERY,
      shippingPaymentStatus: PaymentStatus.UNPAID,
      shippingFee: 28000,
      insuranceFee: 0,
      codAmount: 0,
    });

    let strictBlocked = false;
    try {
      await orderService.updateStatus(
        ordFlag.order.id,
        { status: OrderStatus.DELIVERED },
        drvUser.id,
        ['SHIPPER']
      );
    } catch (e) {
      strictBlocked = e instanceof BadRequestException && e.message.includes('REQUIRE_APP_UPDATE');
    }
    assert(strictBlocked, 'Case 3a: Strict flag ON thiếu actualShippingCollected phải trả REQUIRE_APP_UPDATE');

    process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION = 'false';
    await orderService.updateStatus(
      ordFlag.order.id,
      { status: OrderStatus.DELIVERED },
      drvUser.id,
      ['SHIPPER']
    );
    const p3 = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordFlag.order.payment!.id } });
    assert(p3.shippingCollectionSource === CashCollectionSource.AUTO_FALLBACK, 'Case 3b: Strict OFF -> AUTO_FALLBACK');
    assert(p3.actualShippingCollected?.toNumber() === 28000, 'Case 3b: AUTO_FALLBACK gán đủ 28000');
    console.log('✅ Pass Case 3: Feature flag ON/OFF hoạt động chuẩn cho thu cước ON_DELIVERY');

    // 4. SENDER đã PAID cước + COD = 150,000 -> chỉ thu COD
    process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION = 'true';
    const ordSenderPaid = await makeDeliveryOrder({
      suffix: 'PAID',
      feePayer: FeePayer.SENDER,
      timing: ShippingPaymentTiming.PREPAID,
      shippingPaymentStatus: PaymentStatus.PAID,
      shippingFee: 25000,
      insuranceFee: 0,
      codAmount: 150000,
    });

    await orderService.updateStatus(
      ordSenderPaid.order.id,
      { status: OrderStatus.DELIVERED, actualCodCollected: 150000 },
      drvUser.id,
      ['SHIPPER']
    );
    const p4 = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordSenderPaid.order.payment!.id } });
    assert(p4.codCollectionStatus === CodCollectionStatus.COLLECTED, 'Case 4: COD = COLLECTED');
    assert(p4.shippingCollectionStatus === CodCollectionStatus.NOT_APPLICABLE, 'Case 4: shipping giữ NOT_APPLICABLE');
    assert(p4.actualShippingCollected === null, 'Case 4: actualShippingCollected giữ null');
    console.log('✅ Pass Case 4: SENDER đã PAID cước chỉ thu COD');

    console.log('\n🎉 TẤT CẢ CÁC KỊCH BẢN PHASE A.2.5 REAL-DB TEST ĐỀU ĐẠT 100%!');
  } finally {
    if (prevStrictFlag === undefined) {
      delete process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION;
    } else {
      process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION = prevStrictFlag;
    }

    await prisma.$transaction(async (tx) => {
      if (createdIds.routeStopIds.length > 0) {
        await tx.deliveryProof.deleteMany({ where: { routeStopId: { in: createdIds.routeStopIds } } });
        await tx.routeStop.deleteMany({ where: { id: { in: createdIds.routeStopIds } } });
      }
      if (createdIds.orderPaymentIds.length > 0) {
        await tx.orderPayment.deleteMany({ where: { id: { in: createdIds.orderPaymentIds } } });
      }
      if (createdIds.orderIds.length > 0) {
        await tx.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
        await tx.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
      }
      if (createdIds.routeIds.length > 0) {
        await tx.route.deleteMany({ where: { id: { in: createdIds.routeIds } } });
      }
      if (createdIds.assignmentIds.length > 0) {
        await tx.driverVehicleAssignment.deleteMany({ where: { id: { in: createdIds.assignmentIds } } });
      }
      if (createdIds.vehicleIds.length > 0) {
        await tx.vehicle.deleteMany({ where: { id: { in: createdIds.vehicleIds } } });
      }
      if (createdIds.staffIds.length > 0) {
        await tx.staff.deleteMany({ where: { id: { in: createdIds.staffIds } } });
      }
      if (createdIds.customerIds.length > 0) {
        await tx.customer.deleteMany({ where: { id: { in: createdIds.customerIds } } });
      }
      if (createdIds.userIds.length > 0) {
        await tx.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
      }
    });
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ Test A.2.5 thất bại:', err);
  process.exit(1);
});
