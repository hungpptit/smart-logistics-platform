import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  FeePayer,
  GatewayProvider,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  RemittanceStatus,
  RouteStatus,
  RouteStopStatus,
  RouteStopType,
  ShippingPaymentTiming,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { codService } from '../src/services/cod.service';

dotenv.config();

/**
 * Chốt chặn an toàn: từ chối chạy nếu DATABASE_URL không phải DB local/test.
 */
function assertSafeTestDatabaseUrl(): { host: string; dbName: string } {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    throw new Error('[SAFETY BLOCK] Thiếu biến môi trường DATABASE_URL.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('[SAFETY BLOCK] DATABASE_URL không đúng định dạng URL hợp lệ.');
  }

  const host = parsed.hostname.toLowerCase();
  const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
  const fullLower = rawUrl.toLowerCase();

  const forbiddenKeywords = ['prod', 'production', 'staging', 'live', 'supabase', 'amazonaws', 'neon.tech', 'railway.app'];
  if (forbiddenKeywords.some((kw) => fullLower.includes(kw))) {
    throw new Error(
      `[SAFETY BLOCK] Từ chối chạy test ghi/xóa DB trên môi trường nghi ngờ staging/production (host=${host}, db=${dbName}).`
    );
  }

  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const isNamedTestDb = dbName.includes('test') || dbName.includes('local') || dbName.includes('dev');

  if (!isLocalHost && !isNamedTestDb) {
    throw new Error(
      `[SAFETY BLOCK] Từ chối chạy vì host "${host}" không phải localhost/127.0.0.1 và DB "${dbName}" không phải DB test/local.`
    );
  }

  return { host, dbName };
}

async function runRealDbConfirmRemittanceTest() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Real DB Test] Đã qua chốt chặn an toàn: host=${host}, db=${dbName}`);

  const runTag = `${Date.now().toString().slice(-8)}_${Math.floor(Math.random() * 1000)}`;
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
  };

  try {
    // Lấy dữ liệu danh mục có sẵn (chỉ đọc)
    const [customerRole, shipperRole, staffRole, facility, service, vehicleType] = await Promise.all([
      prisma.role.findUnique({ where: { roleCode: 'CUSTOMER' } }),
      prisma.role.findUnique({ where: { roleCode: 'SHIPPER' } }),
      prisma.role.findUnique({ where: { roleCode: 'STAFF' } }),
      prisma.facility.findFirst(),
      prisma.service.findFirst(),
      prisma.vehicleType.findFirst(),
    ]);

    if (!customerRole || !shipperRole || !staffRole || !facility || !service || !vehicleType) {
      throw new Error(
        'Thiếu dữ liệu nền tối thiểu (Role CUSTOMER/SHIPPER/STAFF, Facility, Service, VehicleType) để tạo fixture test.'
      );
    }

    // 1. Tạo User + Customer tạm
    const custUser = await prisma.user.create({
      data: {
        username: `test_cust_${runTag}`,
        passwordHash: 'not_used_in_test',
        status: 'ACTIVE',
        roleId: customerRole.id,
      },
    });
    createdIds.userIds.push(custUser.id);

    const customer = await prisma.customer.create({
      data: {
        userId: custUser.id,
        customerCode: `CUS-${runTag}`,
        fullName: `Customer ${runTag}`,
        customerType: 'INDIVIDUAL',
      },
    });
    createdIds.customerIds.push(customer.id);

    // 2. Tạo User + Shipper tạm & Staff duyệt phiếu tạm cùng bưu cục
    const shipperUser = await prisma.user.create({
      data: {
        username: `test_shp_${runTag}`,
        passwordHash: 'not_used_in_test',
        status: 'ACTIVE',
        roleId: shipperRole.id,
      },
    });
    createdIds.userIds.push(shipperUser.id);

    const shipperStaff = await prisma.staff.create({
      data: {
        userId: shipperUser.id,
        employeeCode: `SHP-${runTag}`,
        fullName: `Shipper ${runTag}`,
        phone: '0900000011',
        assignedFacilityId: facility.id,
        position: 'DRIVER',
      },
    });
    createdIds.staffIds.push(shipperStaff.id);

    const reviewerUser = await prisma.user.create({
      data: {
        username: `test_stf_${runTag}`,
        passwordHash: 'not_used_in_test',
        status: 'ACTIVE',
        roleId: staffRole.id,
      },
    });
    createdIds.userIds.push(reviewerUser.id);

    const reviewerStaff = await prisma.staff.create({
      data: {
        userId: reviewerUser.id,
        employeeCode: `STF-${runTag}`,
        fullName: `Staff ${runTag}`,
        phone: '0900000012',
        assignedFacilityId: facility.id,
        position: 'OFFICE_STAFF',
      },
    });
    createdIds.staffIds.push(reviewerStaff.id);

    // 3. Tạo Vehicle + Assignment + Route tạm cho shipper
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

    const assignment = await prisma.driverVehicleAssignment.create({
      data: {
        driverId: shipperStaff.id,
        vehicleId: vehicle.id,
        assignedFrom: new Date(),
        isActive: true,
      },
    });
    createdIds.assignmentIds.push(assignment.id);

    const route = await prisma.route.create({
      data: {
        routeCode: `RT-${runTag}`,
        driverVehicleAssignmentId: assignment.id,
        startFacilityId: facility.id,
        status: RouteStatus.COMPLETED,
      },
    });
    createdIds.routeIds.push(route.id);

    // 4. Tạo 2 đơn DELIVERED ở trạng thái COD COLLECTED:
    //    - Order 1: feePayer = RECEIVER, shippingPaymentStatus = UNPAID (case trọng tâm của Hotfix)
    //    - Order 2: feePayer = SENDER, shippingPaymentStatus = PAID
    const orderReceiver = await prisma.order.create({
      data: {
        orderCode: `ORD-RCV-${runTag}`,
        customerId: customer.id,
        serviceId: service.id,
        status: OrderStatus.DELIVERED,
        pickupAddressText: '1 Lê Lợi, Q1',
        pickupLatitude: 10.77,
        pickupLongitude: 106.7,
        receiverName: 'Người nhận A',
        receiverPhone: '0900000001',
        deliveryAddressText: '2 Nguyễn Huệ, Q1',
        deliveryLatitude: 10.775,
        deliveryLongitude: 106.705,
        estimatedShippingFee: 25000,
        estimatedInsuranceFee: 1000,
        estimatedCodAmount: 200000,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        payment: {
          create: {
            finalShippingFee: 25000,
            finalInsuranceFee: 1000,
            finalCodAmount: 200000,
            actualCodCollected: 200000,
            codCollectedAt: new Date(),
            feePayer: FeePayer.RECEIVER,
            shippingPaymentTiming: ShippingPaymentTiming.ON_DELIVERY,
            paymentMethod: PaymentMethod.COD,
            paymentStatus: PaymentStatus.UNPAID,
            shippingPaymentStatus: PaymentStatus.UNPAID,
            codCollectionStatus: CodCollectionStatus.COLLECTED,
          },
        },
      },
      include: { payment: true },
    });
    createdIds.orderIds.push(orderReceiver.id);
    createdIds.orderPaymentIds.push(orderReceiver.payment!.id);

    const orderSenderPaid = await prisma.order.create({
      data: {
        orderCode: `ORD-SND-${runTag}`,
        customerId: customer.id,
        serviceId: service.id,
        status: OrderStatus.DELIVERED,
        pickupAddressText: '1 Lê Lợi, Q1',
        pickupLatitude: 10.77,
        pickupLongitude: 106.7,
        receiverName: 'Người nhận B',
        receiverPhone: '0900000002',
        deliveryAddressText: '3 Đồng Khởi, Q1',
        deliveryLatitude: 10.776,
        deliveryLongitude: 106.706,
        estimatedShippingFee: 20000,
        estimatedInsuranceFee: 1000,
        estimatedCodAmount: 150000,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        payment: {
          create: {
            finalShippingFee: 20000,
            finalInsuranceFee: 1000,
            finalCodAmount: 150000,
            actualCodCollected: 150000,
            codCollectedAt: new Date(),
            feePayer: FeePayer.SENDER,
            paymentMethod: PaymentMethod.ZALOPAY,
            paymentStatus: PaymentStatus.UNPAID,
            shippingPaymentStatus: PaymentStatus.PAID,
            codCollectionStatus: CodCollectionStatus.COLLECTED,
          },
        },
      },
      include: { payment: true },
    });
    createdIds.orderIds.push(orderSenderPaid.id);
    createdIds.orderPaymentIds.push(orderSenderPaid.payment!.id);

    const stop1 = await prisma.routeStop.create({
      data: {
        routeId: route.id,
        orderId: orderReceiver.id,
        facilityId: facility.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        addressSnapshot: '2 Nguyễn Huệ, Q1',
        latitude: 10.775,
        longitude: 106.705,
        status: RouteStopStatus.DEPARTED,
      },
    });
    createdIds.routeStopIds.push(stop1.id);

    const stop2 = await prisma.routeStop.create({
      data: {
        routeId: route.id,
        orderId: orderSenderPaid.id,
        facilityId: facility.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 2,
        addressSnapshot: '3 Đồng Khởi, Q1',
        latitude: 10.776,
        longitude: 106.706,
        status: RouteStopStatus.DEPARTED,
      },
    });
    createdIds.routeStopIds.push(stop2.id);

    // 5. Gọi thật createRemittance() trên PostgreSQL (transaction + advisory lock thật)
    const createRes = await codService.createRemittance(shipperUser.id, {
      orderIds: [orderReceiver.id, orderSenderPaid.id],
      note: `Real DB test ${runTag}`,
    });
    createdIds.remittanceIds.push(createRes.remittance.id);

    if (!new Prisma.Decimal(createRes.remittance.expectedAmount).equals(350000)) {
      throw new Error(`expectedAmount sai: ${createRes.remittance.expectedAmount}`);
    }

    // 6. Gọi thật confirmRemittance() trên PostgreSQL
    await codService.confirmRemittance(
      {
        id: reviewerUser.id,
        username: reviewerUser.username,
        email: '',
        roles: ['STAFF'],
        permissions: [],
      },
      createRes.remittance.id,
      { actualAmount: 350000, note: 'Đã thu đủ tiền COD trên DB thật' }
    );

    // 7. Truy vấn trực tiếp DB sau transaction để khẳng định trạng thái cuối
    const [dbRemit, dbOpReceiver, dbOpSenderPaid, dbTxs] = await Promise.all([
      prisma.codRemittance.findUnique({ where: { id: createRes.remittance.id } }),
      prisma.orderPayment.findUnique({ where: { id: orderReceiver.payment!.id } }),
      prisma.orderPayment.findUnique({ where: { id: orderSenderPaid.payment!.id } }),
      prisma.paymentTransaction.findMany({
        where: { orderPaymentId: { in: createdIds.orderPaymentIds } },
      }),
    ]);

    if (dbRemit?.status !== RemittanceStatus.CONFIRMED || dbRemit.confirmedById !== reviewerStaff.id) {
      throw new Error(`CodRemittance DB sau confirm sai: ${JSON.stringify(dbRemit)}`);
    }

    if (
      dbOpReceiver?.codCollectionStatus !== CodCollectionStatus.REMITTED ||
      dbOpReceiver?.shippingPaymentStatus !== PaymentStatus.UNPAID ||
      dbOpReceiver?.paymentStatus !== PaymentStatus.UNPAID
    ) {
      throw new Error(`OrderPayment RECEIVER bị set sai trên DB thật: ${JSON.stringify(dbOpReceiver)}`);
    }

    if (
      dbOpSenderPaid?.codCollectionStatus !== CodCollectionStatus.REMITTED ||
      dbOpSenderPaid?.shippingPaymentStatus !== PaymentStatus.PAID ||
      dbOpSenderPaid?.paymentStatus !== PaymentStatus.PAID
    ) {
      throw new Error(`OrderPayment SENDER PAID cập nhật sai trên DB thật: ${JSON.stringify(dbOpSenderPaid)}`);
    }

    if (dbTxs.length !== 2) {
      throw new Error(`Kỳ vọng 2 PaymentTransaction CASH được tạo, nhận ${dbTxs.length}`);
    }
    for (const tx of dbTxs) {
      if (
        tx.gatewayProvider !== GatewayProvider.CASH ||
        tx.transactionType !== TransactionType.COD_COLLECTION ||
        tx.transactionStatus !== TransactionStatus.SUCCESS ||
        tx.shippingAmount !== null
      ) {
        throw new Error(`PaymentTransaction tạo sai: ${JSON.stringify(tx)}`);
      }
    }

    console.log('✅ [Real DB Test] ĐẠT 100%: createRemittance + confirmRemittance trên PostgreSQL thật hoạt động chuẩn!');
    console.log('   - Đơn RECEIVER cước UNPAID: codCollectionStatus=REMITTED, shippingPaymentStatus=UNPAID, paymentStatus=UNPAID');
    console.log('   - Đơn SENDER cước PAID  : codCollectionStatus=REMITTED, shippingPaymentStatus=PAID, paymentStatus=PAID');
  } finally {
    // 8. Luôn chỉ xóa ĐÚNG các ID do script này tự tạo ra (ngay cả khi test lỗi giữa chừng)
    console.log('🧹 [Real DB Test] Đang dọn đúng các bản ghi do script tạo...');
    if (createdIds.orderPaymentIds.length > 0) {
      await prisma.paymentTransaction.deleteMany({
        where: { orderPaymentId: { in: createdIds.orderPaymentIds } },
      });
      await prisma.orderPayment.updateMany({
        where: { id: { in: createdIds.orderPaymentIds } },
        data: { remittanceId: null },
      });
    }
    if (createdIds.remittanceIds.length > 0) {
      await prisma.codRemittanceItem.deleteMany({
        where: { remittanceId: { in: createdIds.remittanceIds } },
      });
      await prisma.codRemittance.deleteMany({
        where: { id: { in: createdIds.remittanceIds } },
      });
    }
    if (createdIds.routeStopIds.length > 0) {
      await prisma.routeStop.deleteMany({ where: { id: { in: createdIds.routeStopIds } } });
    }
    if (createdIds.routeIds.length > 0) {
      await prisma.route.deleteMany({ where: { id: { in: createdIds.routeIds } } });
    }
    if (createdIds.assignmentIds.length > 0) {
      await prisma.driverVehicleAssignment.deleteMany({
        where: { id: { in: createdIds.assignmentIds } },
      });
    }
    if (createdIds.vehicleIds.length > 0) {
      await prisma.vehicle.deleteMany({ where: { id: { in: createdIds.vehicleIds } } });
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
    console.log('✅ [Real DB Test] Đã dọn sạch dữ liệu tạm.');
  }
}

runRealDbConfirmRemittanceTest()
  .catch((err) => {
    console.error('❌ [Real DB Test] THẤT BẠI:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
