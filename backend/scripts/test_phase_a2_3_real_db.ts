import dotenv from 'dotenv';
import {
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
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';
import { CodService } from '../src/services/cod.service';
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

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Phase A.2.3 Real DB Test (Fixture)] host=${host}, db=${dbName}`);

  const codService = new CodService();
  const runTag = `A23_${Date.now().toString().slice(-6)}`;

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
      data: { userId: custUser.id, customerCode: `CUS-${runTag}`, fullName: `Cus ${runTag}`, customerType: 'INDIVIDUAL' },
    });
    createdIds.customerIds.push(customer.id);

    const reviewerUser = await prisma.user.create({
      data: { username: `stf_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: staffRole.id },
    });
    createdIds.userIds.push(reviewerUser.id);
    const reviewerStaff = await prisma.staff.create({
      data: {
        userId: reviewerUser.id,
        employeeCode: `STF-${runTag}`,
        fullName: `Staff ${runTag}`,
        position: 'STAFF',
        phone: `0907${runTag.slice(-6)}`,
        assignedFacilityId: facility.id,
      },
    });
    createdIds.staffIds.push(reviewerStaff.id);

    const makeDriver = async (tag: string, phonePrefix: string) => {
      const user = await prisma.user.create({
        data: { username: `drv_${tag}_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: shipperRole.id },
      });
      createdIds.userIds.push(user.id);
      const staff = await prisma.staff.create({
        data: {
          userId: user.id,
          employeeCode: `DRV-${tag}-${runTag}`,
          fullName: `Driver ${tag} ${runTag}`,
          position: 'SHIPPER',
          phone: `${phonePrefix}${runTag.slice(-6)}`,
          assignedFacilityId: facility.id,
        },
      });
      createdIds.staffIds.push(staff.id);
      return { user, staff };
    };

    const driverA = await makeDriver('A', '0911');
    const driverB = await makeDriver('B', '0912');
    const driverC = await makeDriver('C', '0913');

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

    const assignA = await prisma.driverVehicleAssignment.create({
      data: { driverId: driverA.staff.id, vehicleId: vehicle.id, assignedFrom: new Date(), isActive: true },
    });
    createdIds.assignmentIds.push(assignA.id);
    const assignB = await prisma.driverVehicleAssignment.create({
      data: { driverId: driverB.staff.id, vehicleId: vehicle.id, assignedFrom: new Date(), isActive: true },
    });
    createdIds.assignmentIds.push(assignB.id);

    const routeReassign = await prisma.route.create({
      data: {
        routeCode: `RT-R-${runTag}`,
        driverVehicleAssignmentId: assignB.id, // Đơn từng được A thu, sau đó route đổi sang B!
        startFacilityId: facility.id,
        status: RouteStatus.IN_PROGRESS,
      },
    });
    createdIds.routeIds.push(routeReassign.id);

    // 1. Fixture đơn SENDER (ON_PICKUP) + COD > 0: A thu cước (20,500), B thu COD (300,000)
    const ordSplit = await prisma.order.create({
      data: {
        orderCode: `ORD-SPL-${runTag}`,
        customerId: customer.id,
        serviceId: service.id,
        status: OrderStatus.DELIVERED,
        pickupAddressText: '1 Lê Lợi',
        pickupLatitude: 10.77,
        pickupLongitude: 106.7,
        receiverName: 'Receiver Split',
        receiverPhone: '0900000012',
        deliveryAddressText: '2 Nguyễn Huệ',
        deliveryLatitude: 10.775,
        deliveryLongitude: 106.705,
        estimatedShippingFee: 20000,
        estimatedInsuranceFee: 500,
        estimatedCodAmount: 300000,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        payment: {
          create: {
            finalShippingFee: 20000,
            finalInsuranceFee: 500,
            finalCodAmount: 300000,
            actualShippingCollected: 20500,
            shippingCollectedAt: new Date(),
            shippingCollectedByDriverId: driverA.staff.id,
            shippingCollectionStatus: CodCollectionStatus.COLLECTED,
            actualCodCollected: 300000,
            codCollectedAt: new Date(),
            codCollectedByDriverId: driverB.staff.id,
            codCollectionStatus: CodCollectionStatus.COLLECTED,
            feePayer: FeePayer.SENDER,
            shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
            paymentMethod: PaymentMethod.COD,
            paymentStatus: PaymentStatus.UNPAID,
            shippingPaymentStatus: PaymentStatus.UNPAID,
          },
        },
      },
      include: { payment: true },
    });
    createdIds.orderIds.push(ordSplit.id);
    createdIds.orderPaymentIds.push(ordSplit.payment!.id);

    // 2. Fixture đơn đổi tài xế A -> B: A đã thu cước (15,000) nhưng routeStop gắn sang B -> B KHÔNG được phép lập phiếu của A!
    const ordReassigned = await prisma.order.create({
      data: {
        orderCode: `ORD-REA-${runTag}`,
        customerId: customer.id,
        serviceId: service.id,
        status: OrderStatus.PICKED_UP,
        pickupAddressText: '1 Lê Lợi',
        pickupLatitude: 10.77,
        pickupLongitude: 106.7,
        receiverName: 'Receiver Reassign',
        receiverPhone: '0900000013',
        deliveryAddressText: '2 Nguyễn Huệ',
        deliveryLatitude: 10.775,
        deliveryLongitude: 106.705,
        estimatedShippingFee: 15000,
        estimatedInsuranceFee: 0,
        estimatedCodAmount: 0,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        payment: {
          create: {
            finalShippingFee: 15000,
            finalInsuranceFee: 0,
            finalCodAmount: 0,
            actualShippingCollected: 15000,
            shippingCollectedAt: new Date(),
            shippingCollectedByDriverId: driverA.staff.id,
            shippingCollectionStatus: CodCollectionStatus.COLLECTED,
            feePayer: FeePayer.SENDER,
            shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
            paymentMethod: PaymentMethod.CASH,
            paymentStatus: PaymentStatus.UNPAID,
            shippingPaymentStatus: PaymentStatus.UNPAID,
          },
        },
      },
      include: { payment: true },
    });
    createdIds.orderIds.push(ordReassigned.id);
    createdIds.orderPaymentIds.push(ordReassigned.payment!.id);

    const stopReassigned = await prisma.routeStop.create({
      data: {
        routeId: routeReassign.id,
        orderId: ordReassigned.id,
        stopType: RouteStopType.PICKUP,
        sequence: 1,
        addressSnapshot: '1 Lê Lợi',
        latitude: 10.77,
        longitude: 106.7,
        status: RouteStopStatus.DEPARTED,
      },
    });
    createdIds.routeStopIds.push(stopReassigned.id);

    // Driver B không được thấy/nộp khoản cước của Driver A trên ordReassigned
    let blockedB = false;
    try {
      await codService.createRemittance(driverB.user.id, { orderIds: [ordReassigned.id] });
    } catch (e) {
      blockedB = e instanceof BadRequestException;
    }
    if (!blockedB) {
      throw new Error('Driver B vẫn lập được phiếu cho khoản cước do Driver A đã thu!');
    }

    // Driver A tạo phiếu cho riêng phần cước của ordSplit (20,500)
    const remitA = await codService.createRemittance(driverA.user.id, { orderIds: [ordSplit.id] });
    createdIds.remittanceIds.push(remitA!.remittance.id);
    if (!new Prisma.Decimal(remitA!.remittance.expectedAmount).equals(20500)) {
      throw new Error(`remitA expectedAmount sai: ${remitA!.remittance.expectedAmount}`);
    }

    // Driver B tạo phiếu cho riêng phần COD của CÙNG ĐƠN ordSplit (300,000) -> được phép vì khác component!
    const remitB = await codService.createRemittance(driverB.user.id, { orderIds: [ordSplit.id] });
    createdIds.remittanceIds.push(remitB!.remittance.id);
    if (!new Prisma.Decimal(remitB!.remittance.expectedAmount).equals(300000)) {
      throw new Error(`remitB expectedAmount sai: ${remitB!.remittance.expectedAmount}`);
    }

    // Nộp trùng component: A hoặc B gọi lại createRemittance cho ordSplit đều phải bị chặn
    for (const u of [driverA.user.id, driverB.user.id]) {
      let dupBlocked = false;
      try {
        await codService.createRemittance(u, { orderIds: [ordSplit.id] });
      } catch (e) {
        dupBlocked = e instanceof BadRequestException;
      }
      if (!dupBlocked) throw new Error('Cho phép nộp trùng cùng thành phần vào 2 phiếu PENDING!');
    }

    const reviewerPayload = {
      id: reviewerUser.id,
      username: reviewerUser.username,
      email: '',
      roles: ['STAFF'],
      permissions: [],
    };

    // Reject remitA -> chỉ mở khóa shippingRemittanceId, giữ nguyên remittanceId của remitB!
    await codService.rejectRemittance(reviewerPayload, remitA!.remittance.id, { rejectReason: 'Kiểm tra từ chối phiếu cước' });
    const opAfterReject = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordSplit.payment!.id } });
    if (opAfterReject.shippingRemittanceId !== null || opAfterReject.remittanceId !== remitB!.remittance.id) {
      throw new Error(`rejectRemittance mở khóa sai thành phần: ${JSON.stringify(opAfterReject)}`);
    }

    // Driver A nộp lại remitA2 (20,500) -> Confirm remitA2 trước -> CHỈ shipping chuyển REMITTED/PAID, COD vẫn COLLECTED!
    const remitA2 = await codService.createRemittance(driverA.user.id, { orderIds: [ordSplit.id] });
    createdIds.remittanceIds.push(remitA2!.remittance.id);
    await codService.confirmRemittance(reviewerPayload, remitA2!.remittance.id, { actualAmount: 20500 });

    const opAfterShipConfirm = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordSplit.payment!.id } });
    if (
      opAfterShipConfirm.shippingCollectionStatus !== CodCollectionStatus.REMITTED ||
      opAfterShipConfirm.shippingPaymentStatus !== PaymentStatus.PAID ||
      opAfterShipConfirm.codCollectionStatus !== CodCollectionStatus.COLLECTED ||
      opAfterShipConfirm.paymentStatus !== PaymentStatus.UNPAID
    ) {
      throw new Error(`confirmRemittance(SHIPPING) cập nhật sai trạng thái: ${JSON.stringify(opAfterShipConfirm)}`);
    }

    // Confirm remitB (COD) -> giờ cả COD và Shipping đều xong -> paymentStatus = PAID
    await codService.confirmRemittance(reviewerPayload, remitB!.remittance.id, { actualAmount: 300000 });
    const opAfterBoth = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordSplit.payment!.id } });
    if (
      opAfterBoth.codCollectionStatus !== CodCollectionStatus.REMITTED ||
      opAfterBoth.paymentStatus !== PaymentStatus.PAID
    ) {
      throw new Error(`Sau confirm cả 2 phiếu phải thành PAID: ${JSON.stringify(opAfterBoth)}`);
    }

    const txsSplit = await prisma.paymentTransaction.findMany({ where: { orderPaymentId: ordSplit.payment!.id } });
    const hasShipTx = txsSplit.some((t) => t.transactionType === TransactionType.PREPAY_SHIPPING && Number(t.shippingAmount) === 20500);
    const hasCodTx = txsSplit.some((t) => t.transactionType === TransactionType.COD_COLLECTION && Number(t.codAmount) === 300000);
    if (!hasShipTx || !hasCodTx) {
      throw new Error(`Thiếu PaymentTransaction tách thành phần: ${JSON.stringify(txsSplit)}`);
    }

    // 3. Fixture đơn RECEIVER thu cả COD (120,000) + Cước (25,000) bởi cùng 1 tài xế C -> 1 phiếu gộp 145,000
    const ordCombo = await prisma.order.create({
      data: {
        orderCode: `ORD-CMB-${runTag}`,
        customerId: customer.id,
        serviceId: service.id,
        status: OrderStatus.DELIVERED,
        pickupAddressText: '1 Lê Lợi',
        pickupLatitude: 10.77,
        pickupLongitude: 106.7,
        receiverName: 'Receiver Combo',
        receiverPhone: '0900000014',
        deliveryAddressText: '2 Nguyễn Huệ',
        deliveryLatitude: 10.775,
        deliveryLongitude: 106.705,
        estimatedShippingFee: 25000,
        estimatedInsuranceFee: 0,
        estimatedCodAmount: 120000,
        originFacilityId: facility.id,
        destinationFacilityId: facility.id,
        payment: {
          create: {
            finalShippingFee: 25000,
            finalInsuranceFee: 0,
            finalCodAmount: 120000,
            actualShippingCollected: 25000,
            shippingCollectedAt: new Date(),
            shippingCollectedByDriverId: driverC.staff.id,
            shippingCollectionStatus: CodCollectionStatus.COLLECTED,
            actualCodCollected: 120000,
            codCollectedAt: new Date(),
            codCollectedByDriverId: driverC.staff.id,
            codCollectionStatus: CodCollectionStatus.COLLECTED,
            feePayer: FeePayer.RECEIVER,
            shippingPaymentTiming: ShippingPaymentTiming.ON_DELIVERY,
            paymentMethod: PaymentMethod.COD,
            paymentStatus: PaymentStatus.UNPAID,
            shippingPaymentStatus: PaymentStatus.UNPAID,
          },
        },
      },
      include: { payment: true },
    });
    createdIds.orderIds.push(ordCombo.id);
    createdIds.orderPaymentIds.push(ordCombo.payment!.id);

    const remitC = await codService.createRemittance(driverC.user.id, { orderIds: [ordCombo.id] });
    createdIds.remittanceIds.push(remitC!.remittance.id);
    if (!new Prisma.Decimal(remitC!.remittance.expectedAmount).equals(145000)) {
      throw new Error(`remitC combo expectedAmount sai: ${remitC!.remittance.expectedAmount}`);
    }
    await codService.confirmRemittance(reviewerPayload, remitC!.remittance.id, { actualAmount: 145000 });

    const opComboAfter = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordCombo.payment!.id } });
    if (
      opComboAfter.codCollectionStatus !== CodCollectionStatus.REMITTED ||
      opComboAfter.shippingCollectionStatus !== CodCollectionStatus.REMITTED ||
      opComboAfter.shippingPaymentStatus !== PaymentStatus.PAID ||
      opComboAfter.paymentStatus !== PaymentStatus.PAID
    ) {
      throw new Error(`Combo RECEIVER confirm sai: ${JSON.stringify(opComboAfter)}`);
    }

    console.log('✅ [Phase A.2.3 Real DB Test] ĐẠT 100%:');
    console.log('   - 1 đơn SENDER(ON_PICKUP)+COD nằm ở 2 phiếu riêng của 2 tài xế A(Cước) & B(COD), khóa/mở khóa độc lập');
    console.log('   - Chặn nộp trùng cùng thành phần & chặn Driver B lập phiếu cho tiền Driver A thu dù route đã gán sang B');
    console.log('   - 1 đơn RECEIVER(ON_DELIVERY)+COD gộp vào 1 phiếu của tài xế C, duyệt xong chuyển cả COD & Cước -> REMITTED/PAID.');
  } finally {
    console.log('🧹 [Phase A.2.3 Real DB Test] Đang dọn dữ liệu tạm...');
    if (createdIds.orderPaymentIds.length > 0) {
      await prisma.paymentTransaction.deleteMany({ where: { orderPaymentId: { in: createdIds.orderPaymentIds } } });
      await prisma.orderPayment.updateMany({
        where: { id: { in: createdIds.orderPaymentIds } },
        data: { remittanceId: null, shippingRemittanceId: null },
      });
    }
    if (createdIds.remittanceIds.length > 0) {
      await prisma.codRemittanceItem.deleteMany({ where: { remittanceId: { in: createdIds.remittanceIds } } });
      await prisma.codRemittance.deleteMany({ where: { id: { in: createdIds.remittanceIds } } });
    }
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
    console.log('✅ [Phase A.2.3 Real DB Test] Đã dọn sạch dữ liệu tạm.');
  }
}

main()
  .catch((err) => {
    console.error('❌ [Phase A.2.3 Real DB Test] THẤT BẠI:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
