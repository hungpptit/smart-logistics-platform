import dotenv from 'dotenv';
import {
  CashCollectionSource,
  CodCollectionStatus,
  FeePayer,
  GatewayProvider,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShippingPaymentTiming,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { CodService } from '../src/services/cod.service';
import {
  getOrderDeliveredAt,
  isCodSettleable,
} from '../src/utils/cod-settlement.util';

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
  console.log(`🧪 [Phase A.2.4 Real DB Test (Fixture)] host=${host}, db=${dbName}`);

  const codService = new CodService();
  const runTag = `A24_${Date.now().toString().slice(-6)}`;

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
    remittanceIds: [] as string[],
    paymentTransactionIds: [] as string[],
  };

  try {
    const [custRole, shipperRole, staffRole, service, facility, vehicleType] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'CUSTOMER' } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'SHIPPER' } }),
      prisma.role.findUniqueOrThrow({ where: { roleCode: 'STAFF' } }),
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

    const staffUser = await prisma.user.create({
      data: { username: `stf_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: staffRole.id },
    });
    createdIds.userIds.push(staffUser.id);
    const staff = await prisma.staff.create({
      data: {
        userId: staffUser.id,
        employeeCode: `STF-${runTag}`,
        fullName: `Staff ${runTag}`,
        position: 'STAFF',
        phone: `0917${runTag.slice(-6)}`,
        assignedFacilityId: facility.id,
      },
    });
    createdIds.staffIds.push(staff.id);

    const makeDriver = async (suffix: string) => {
      const user = await prisma.user.create({
        data: {
          username: `drv_${suffix}_${runTag}`,
          passwordHash: 'x',
          status: 'ACTIVE',
          roleId: shipperRole.id,
        },
      });
      createdIds.userIds.push(user.id);
      const drv = await prisma.staff.create({
        data: {
          userId: user.id,
          employeeCode: `DRV-${suffix}-${runTag}`,
          fullName: `Driver ${suffix}`,
          position: 'DRIVER',
          phone: `098${suffix === 'A' ? '1' : suffix === 'B' ? '2' : '3'}${runTag.slice(-6)}`,
          assignedFacilityId: facility.id,
        },
      });
      createdIds.staffIds.push(drv.id);
      const vehicle = await prisma.vehicle.create({
        data: {
          vehicleCode: `VEH-${suffix}-${runTag}`,
          vehicleTypeId: vehicleType.id,
          plateNumber: `${suffix}-${runTag}`,
          assignedFacilityId: facility.id,
          maxWeight: 100,
          maxVolume: 1,
          operatingStatus: 'ACTIVE',
        },
      });
      createdIds.vehicleIds.push(vehicle.id);
      const assignment = await prisma.driverVehicleAssignment.create({
        data: { driverId: drv.id, vehicleId: vehicle.id, assignedFrom: new Date(), isActive: true },
      });
      createdIds.assignmentIds.push(assignment.id);
      const route = await prisma.route.create({
        data: {
          routeCode: `RT-${suffix}-${runTag}`,
          startFacilityId: facility.id,
          driverVehicleAssignmentId: assignment.id,
          status: RouteStatus.IN_PROGRESS,
        },
      });
      createdIds.routeIds.push(route.id);
      return { user, drv, route };
    };

    const driverA = await makeDriver('A');
    const driverB = await makeDriver('B');
    const driverC = await makeDriver('C'); // Tài xế mới bị gán lại route nhưng không cầm tiền

    const createOrderWithPayment = async (opts: {
      suffix: string;
      status: OrderStatus;
      feePayer: FeePayer;
      timing: ShippingPaymentTiming;
      finalShippingFee: number;
      finalCodAmount: number;
      codStatus: CodCollectionStatus;
      shippingStatus: CodCollectionStatus;
      codDriverId?: string | null;
      shippingDriverId?: string | null;
      actualCodCollected?: number | null;
      actualShippingCollected?: number | null;
      codSource?: CashCollectionSource;
      shippingSource?: CashCollectionSource;
      codNote?: string | null;
      shippingNote?: string | null;
    }) => {
      const order = await prisma.order.create({
        data: {
          orderCode: `ORD-${opts.suffix}-${runTag}`,
          customerId: customer.id,
          serviceId: service.id,
          originFacilityId: facility.id,
          destinationFacilityId: facility.id,
          pickupAddressText: '1 A St',
          pickupLatitude: 10.77,
          pickupLongitude: 106.7,
          deliveryAddressText: '2 B St',
          deliveryLatitude: 10.775,
          deliveryLongitude: 106.705,
          receiverName: 'Receiver',
          receiverPhone: '0902222222',
          estimatedShippingFee: opts.finalShippingFee,
          estimatedInsuranceFee: 0,
          estimatedCodAmount: opts.finalCodAmount,
          status: opts.status,
        },
      });
      createdIds.orderIds.push(order.id);

      const payment = await prisma.orderPayment.create({
        data: {
          orderId: order.id,
          finalShippingFee: new Prisma.Decimal(opts.finalShippingFee),
          finalInsuranceFee: new Prisma.Decimal(0),
          finalCodAmount: new Prisma.Decimal(opts.finalCodAmount),
          actualCodCollected:
            opts.actualCodCollected !== undefined && opts.actualCodCollected !== null
              ? new Prisma.Decimal(opts.actualCodCollected)
              : null,
          codCollectionStatus: opts.codStatus,
          codCollectedByDriverId: opts.codDriverId ?? null,
          codCollectedAt: opts.codStatus === CodCollectionStatus.COLLECTED ? new Date() : null,
          codCollectionSource: opts.codSource ?? CashCollectionSource.DRIVER_INPUT,
          codCollectionNote: opts.codNote ?? null,
          actualShippingCollected:
            opts.actualShippingCollected !== undefined && opts.actualShippingCollected !== null
              ? new Prisma.Decimal(opts.actualShippingCollected)
              : null,
          shippingCollectionStatus: opts.shippingStatus,
          shippingCollectedByDriverId: opts.shippingDriverId ?? null,
          shippingCollectedAt:
            opts.shippingStatus === CodCollectionStatus.COLLECTED ? new Date() : null,
          shippingCollectionSource: opts.shippingSource ?? CashCollectionSource.DRIVER_INPUT,
          shippingCollectionNote: opts.shippingNote ?? null,
          feePayer: opts.feePayer,
          shippingPaymentTiming: opts.timing,
          paymentMethod: PaymentMethod.COD,
          paymentStatus: PaymentStatus.UNPAID,
          shippingPaymentStatus:
            opts.shippingStatus === CodCollectionStatus.REMITTED
              ? PaymentStatus.PAID
              : PaymentStatus.UNPAID,
        },
      });
      createdIds.orderPaymentIds.push(payment.id);
      return { order, payment };
    };

    // Order 1: Driver A giữ CƯỚC (35,000), Driver B giữ COD (500,000), Driver C được gán routeStop mới
    const ord1 = await createOrderWithPayment({
      suffix: '01',
      status: OrderStatus.DELIVERED,
      feePayer: FeePayer.SENDER,
      timing: ShippingPaymentTiming.ON_PICKUP,
      finalShippingFee: 35000,
      finalCodAmount: 500000,
      codStatus: CodCollectionStatus.COLLECTED,
      shippingStatus: CodCollectionStatus.COLLECTED,
      codDriverId: driverB.drv.id,
      shippingDriverId: driverA.drv.id,
      actualCodCollected: 500000,
      actualShippingCollected: 35000,
    });

    const reassignedStop = await prisma.routeStop.create({
      data: {
        routeId: driverC.route.id,
        orderId: ord1.order.id,
        sequence: 1,
        stopType: RouteStopType.DELIVERY,
        addressSnapshot: '2 B St',
        latitude: 10.775,
        longitude: 106.705,
        status: RouteStopStatus.PENDING,
      },
    });
    createdIds.routeStopIds.push(reassignedStop.id);

    // 1. Test GET /cod/my-balance cho cả 3 tài xế
    const balA1 = await codService.getMyBalance(driverA.user.id);
    const balB1 = await codService.getMyBalance(driverB.user.id);
    const balC1 = await codService.getMyBalance(driverC.user.id);

    assert(balA1.summary.totalHoldingCod.toNumber() === 0, 'Driver A holding COD phải = 0');
    assert(balA1.summary.totalHoldingShipping.toNumber() === 35000, 'Driver A holding Shipping phải = 35000');
    assert(balA1.summary.totalHoldingAmount.toNumber() === 35000, 'Driver A totalHoldingAmount phải = 35000');
    assert(balA1.holdingOrders.length === 1, 'Driver A phải có đúng 1 đơn');
    assert(
      balA1.holdingOrders[0].holdingComponents.join(',') === 'SHIPPING',
      'Driver A chỉ giữ SHIPPING trên ord1'
    );

    assert(balB1.summary.totalHoldingCod.toNumber() === 500000, 'Driver B holding COD phải = 500000');
    assert(balB1.summary.totalHoldingShipping.toNumber() === 0, 'Driver B holding Shipping phải = 0');
    assert(balB1.summary.totalHoldingAmount.toNumber() === 500000, 'Driver B totalHoldingAmount phải = 500000');
    assert(
      balB1.holdingOrders[0].holdingComponents.join(',') === 'COD',
      'Driver B chỉ giữ COD trên ord1'
    );

    assert(balC1.summary.totalHoldingAmount.toNumber() === 0, 'Driver C (gán lại routeStop) phải có balance = 0');
    assert(balC1.holdingOrders.length === 0, 'Driver C holdingOrders phải rỗng');
    console.log('✅ Pass Case 1: /cod/my-balance đọc theo ...CollectedByDriverId, tách COD/SHIPPING và không nhầm khi đổi tài xế');

    // Driver A tạo phiếu nộp tiền CƯỚC -> holding về 0, pending = 35000
    const remA = await codService.createRemittance(driverA.user.id, { orderIds: [ord1.order.id] });
    createdIds.remittanceIds.push(remA!.remittance.id);
    const balA2 = await codService.getMyBalance(driverA.user.id);
    assert(balA2.summary.totalHoldingAmount.toNumber() === 0, 'Sau khi nộp phiếu, holding của A = 0');
    assert(balA2.summary.pendingRemittanceAmount.toNumber() === 35000, 'Pending remittance của A = 35000');

    // 2. Test /cod/report (autoFallbackCount theo enum + note cũ trên từng shipper, và shipping-only order)
    // Order 2: RECEIVER COD=0, Shipping COLLECTED qua AUTO_FALLBACK bởi Driver A
    const ord2 = await createOrderWithPayment({
      suffix: '02',
      status: OrderStatus.DELIVERED,
      feePayer: FeePayer.RECEIVER,
      timing: ShippingPaymentTiming.ON_DELIVERY,
      finalShippingFee: 28000,
      finalCodAmount: 0,
      codStatus: CodCollectionStatus.NOT_APPLICABLE,
      shippingStatus: CodCollectionStatus.COLLECTED,
      shippingDriverId: driverA.drv.id,
      actualShippingCollected: 28000,
      shippingSource: CashCollectionSource.AUTO_FALLBACK,
    });

    // Order 3: COD=200000 qua enum AUTO_FALLBACK bởi Driver B
    const ord3 = await createOrderWithPayment({
      suffix: '03',
      status: OrderStatus.DELIVERED,
      feePayer: FeePayer.SENDER,
      timing: ShippingPaymentTiming.PREPAID,
      finalShippingFee: 20000,
      finalCodAmount: 200000,
      codStatus: CodCollectionStatus.COLLECTED,
      shippingStatus: CodCollectionStatus.NOT_APPLICABLE,
      codDriverId: driverB.drv.id,
      actualCodCollected: 200000,
      codSource: CashCollectionSource.AUTO_FALLBACK,
    });

    // Order 4: COD=100000 note cũ AUTO_FALLBACK (enum DRIVER_INPUT) bởi Driver B
    await createOrderWithPayment({
      suffix: '04',
      status: OrderStatus.DELIVERED,
      feePayer: FeePayer.SENDER,
      timing: ShippingPaymentTiming.PREPAID,
      finalShippingFee: 20000,
      finalCodAmount: 100000,
      codStatus: CodCollectionStatus.COLLECTED,
      shippingStatus: CodCollectionStatus.NOT_APPLICABLE,
      codDriverId: driverB.drv.id,
      actualCodCollected: 100000,
      codSource: CashCollectionSource.DRIVER_INPUT,
      codNote: '[AUTO_FALLBACK] Cờ thu tiền đang tắt',
    });

    // Chờ Driver B nộp & confirm ord1 COD để kiểm tra codSettleableCount trên report
    const remB = await codService.createRemittance(driverB.user.id, { orderIds: [ord1.order.id] });
    createdIds.remittanceIds.push(remB!.remittance.id);
    await codService.confirmRemittance(
      {
        id: staffUser.id,
        username: staffUser.username,
        email: '',
        roles: ['STAFF'],
        permissions: [],
      },
      remB!.remittance.id,
      { actualAmount: 500000 }
    );

    const report = await codService.getCodReport({});
    const sA = report.byShipper.find((s: any) => s.shipperId === driverA.drv.id);
    const sB = report.byShipper.find((s: any) => s.shipperId === driverB.drv.id);

    assert(sA && sA.autoFallbackCount === 1, `Driver A autoFallbackCount phải = 1 (nhận ${sA?.autoFallbackCount})`);
    assert(sA && sA.shippingHoldingAmount.toNumber() === 28000, 'Driver A shippingHoldingAmount = 28000');
    assert(sA && sA.shippingInRemittanceAmount.toNumber() === 35000, 'Driver A shippingInRemittanceAmount = 35000');
    assert(sB && sB.autoFallbackCount === 2, `Driver B autoFallbackCount phải = 2 (nhận ${sB?.autoFallbackCount})`);
    assert(sB && sB.holdingAmount.toNumber() === 300000, 'Driver B COD holdingAmount = 300000 (ord3+ord4)');
    assert(sB && sB.remittedAmount.toNumber() === 500000, 'Driver B COD remittedAmount = 500000 (ord1)');
    assert(report.overview.autoFallbackCount >= 3, 'overview.autoFallbackCount phải >= 3');
    assert(report.overview.codSettleableCount >= 1, 'overview.codSettleableCount phải >= 1');
    console.log('✅ Pass Case 2: /cod/report tách đúng autoFallbackCount theo từng shipper (cả enum & note) và tiền cước');

    // 3. Test getOrderDeliveredAt & isCodSettleable trực tiếp trên DB thật
    const beforeDeliveredAt = await getOrderDeliveredAt(ord1.order.id);
    assert(beforeDeliveredAt === null, 'Chưa có lịch sử DELIVERED -> trả null');

    const deliveredTs = new Date('2026-11-30T10:15:00.000Z');
    await prisma.orderStatusHistory.create({
      data: {
        orderId: ord1.order.id,
        status: OrderStatus.DELIVERED,
        changedByUserId: driverB.user.id,
        createdAt: deliveredTs,
      },
    });
    const afterDeliveredAt = await getOrderDeliveredAt(ord1.order.id);
    assert(
      afterDeliveredAt?.getTime() === deliveredTs.getTime(),
      'getOrderDeliveredAt phải trả về đúng timestamp DELIVERED'
    );

    const ord1Loaded = await prisma.orderPayment.findUniqueOrThrow({
      where: { id: ord1.payment.id },
      include: { remittance: true, transactions: true },
    });
    assert(isCodSettleable(ord1Loaded) === true, 'Đơn ord1 đã CONFIRMED remittance -> isCodSettleable = true');

    // Thêm giao dịch bị gắn cờ NEED_REFUND vào ord1 -> phải chặn settle!
    const flaggedTx = await prisma.paymentTransaction.create({
      data: {
        orderPaymentId: ord1.payment.id,
        gatewayProvider: GatewayProvider.ZALOPAY,
        merchantTransCode: `DUP_${runTag}`,
        amount: new Prisma.Decimal(500000),
        transactionType: TransactionType.COD_COLLECTION,
        transactionStatus: TransactionStatus.SUCCESS,
        paidAt: new Date(),
        failureCode: 'NEED_REFUND',
      },
    });
    createdIds.paymentTransactionIds.push(flaggedTx.id);

    const ord1Flagged = await prisma.orderPayment.findUniqueOrThrow({
      where: { id: ord1.payment.id },
      include: { remittance: true, transactions: true },
    });
    assert(isCodSettleable(ord1Flagged) === false, 'Có NEED_REFUND -> isCodSettleable phải = false');

    // Kiểm tra đơn COD=0 cũng không settleable
    assert(isCodSettleable(ord2.payment) === false, 'COD=0 -> isCodSettleable = false');
    // Kiểm tra đơn online COD chưa có paidAt
    assert(
      isCodSettleable({
        finalCodAmount: 100000,
        codCollectionStatus: CodCollectionStatus.REMITTED,
        transactions: [
          {
            transactionType: TransactionType.COD_COLLECTION,
            transactionStatus: TransactionStatus.SUCCESS,
            paidAt: null,
          },
        ],
      }) === false,
      'Online COD thiếu paidAt và không có remittance CONFIRMED -> false'
    );
    assert(
      isCodSettleable({
        finalCodAmount: 100000,
        codCollectionStatus: CodCollectionStatus.REMITTED,
        transactions: [
          {
            transactionType: TransactionType.COD_COLLECTION,
            transactionStatus: TransactionStatus.SUCCESS,
            paidAt: new Date(),
          },
        ],
      }) === true,
      'Online COD có paidAt & không có cờ lỗi -> true'
    );
    console.log('✅ Pass Case 3: isCodSettleable & getOrderDeliveredAt hoạt động chính xác trên DB thật');

    console.log('\n🎉 TẤT CẢ CÁC KỊCH BẢN PHASE A.2.4 REAL-DB TEST ĐỀU ĐẠT 100%!');
  } finally {
    await prisma.$transaction(async (tx) => {
      if (createdIds.paymentTransactionIds.length > 0) {
        await tx.paymentTransaction.deleteMany({
          where: { id: { in: createdIds.paymentTransactionIds } },
        });
      }
      const remittanceIds = createdIds.remittanceIds.filter(Boolean);
      if (remittanceIds.length > 0) {
        await tx.codRemittanceItem.deleteMany({
          where: { remittanceId: { in: remittanceIds } },
        });
      }
      if (createdIds.orderPaymentIds.length > 0) {
        await tx.paymentTransaction.deleteMany({
          where: { orderPaymentId: { in: createdIds.orderPaymentIds } },
        });
        await tx.orderPayment.deleteMany({ where: { id: { in: createdIds.orderPaymentIds } } });
      }
      if (remittanceIds.length > 0) {
        await tx.codRemittance.deleteMany({ where: { id: { in: remittanceIds } } });
      }
      if (createdIds.routeStopIds.length > 0) {
        await tx.routeStop.deleteMany({ where: { id: { in: createdIds.routeStopIds } } });
      }
      if (createdIds.orderIds.length > 0) {
        await tx.orderStatusHistory.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
        await tx.order.deleteMany({ where: { id: { in: createdIds.orderIds } } });
      }
      if (createdIds.routeIds.length > 0) {
        await tx.route.deleteMany({ where: { id: { in: createdIds.routeIds } } });
      }
      if (createdIds.assignmentIds.length > 0) {
        await tx.driverVehicleAssignment.deleteMany({
          where: { id: { in: createdIds.assignmentIds } },
        });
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
  console.error('❌ Test A.2.4 thất bại:', err);
  process.exit(1);
});
