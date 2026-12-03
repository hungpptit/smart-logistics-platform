import dotenv from 'dotenv';
import {
  CashCollectionSource,
  CodCollectionStatus,
  FeePayer,
  GatewayProvider,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PickupType,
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
import { OrderService } from '../src/services/order.service';
import { CodService } from '../src/services/cod.service';
import { zalopayService } from '../src/services/zalopay.service';
import { BadRequestException, ConflictException } from '../src/middlewares/error.middleware';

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

async function assertPureCashInvariantsForOrders(
  orderIds: string[],
  stageLabel: string
): Promise<void> {
  const payments = await prisma.orderPayment.findMany({
    where: { orderId: { in: orderIds } },
    include: {
      remittance: { select: { id: true, status: true } },
      shippingRemittance: { select: { id: true, status: true } },
      remittanceItems: {
        include: { remittance: { select: { id: true, status: true } } },
      },
    },
  });

  let totalCollectedCash = new Prisma.Decimal(0);
  let totalConfirmed = new Prisma.Decimal(0);
  let totalPending = new Prisma.Decimal(0);
  let totalHoldingCash = new Prisma.Decimal(0);

  for (const p of payments) {
    // COD tiền mặt (không tính online REMITTED không có remittanceId)
    if (p.codCollectionStatus === CodCollectionStatus.COLLECTED) {
      const codAmt = new Prisma.Decimal(p.actualCodCollected ?? p.finalCodAmount);
      totalCollectedCash = totalCollectedCash.plus(codAmt);
      if (p.remittance?.status === RemittanceStatus.PENDING) {
        totalPending = totalPending.plus(codAmt);
      } else {
        totalHoldingCash = totalHoldingCash.plus(codAmt);
      }
    } else if (
      p.codCollectionStatus === CodCollectionStatus.REMITTED &&
      p.remittance?.status === RemittanceStatus.CONFIRMED
    ) {
      const codAmt = new Prisma.Decimal(p.actualCodCollected ?? p.finalCodAmount);
      totalCollectedCash = totalCollectedCash.plus(codAmt);
      totalConfirmed = totalConfirmed.plus(codAmt);
    }

    // Shipping tiền mặt
    if (p.shippingCollectionStatus === CodCollectionStatus.COLLECTED) {
      const shipAmt = new Prisma.Decimal(
        p.actualShippingCollected ??
          new Prisma.Decimal(p.finalShippingFee).plus(p.finalInsuranceFee)
      );
      totalCollectedCash = totalCollectedCash.plus(shipAmt);
      if (p.shippingRemittance?.status === RemittanceStatus.PENDING) {
        totalPending = totalPending.plus(shipAmt);
      } else {
        totalHoldingCash = totalHoldingCash.plus(shipAmt);
      }
    } else if (
      p.shippingCollectionStatus === CodCollectionStatus.REMITTED &&
      p.shippingRemittance?.status === RemittanceStatus.CONFIRMED
    ) {
      const shipAmt = new Prisma.Decimal(
        p.actualShippingCollected ??
          new Prisma.Decimal(p.finalShippingFee).plus(p.finalInsuranceFee)
      );
      totalCollectedCash = totalCollectedCash.plus(shipAmt);
      totalConfirmed = totalConfirmed.plus(shipAmt);
    }

    // Bất biến 2: mỗi (orderPaymentId, component) tối đa 1 phiếu hiệu lực (PENDING | CONFIRMED)
    const activeCodItems = p.remittanceItems.filter(
      (item) =>
        new Prisma.Decimal(item.codAmount).gt(0) &&
        (item.remittance.status === RemittanceStatus.PENDING ||
          item.remittance.status === RemittanceStatus.CONFIRMED)
    );
    const activeShipItems = p.remittanceItems.filter(
      (item) =>
        new Prisma.Decimal(item.shippingAmount).gt(0) &&
        (item.remittance.status === RemittanceStatus.PENDING ||
          item.remittance.status === RemittanceStatus.CONFIRMED)
    );
    assert(
      activeCodItems.length <= 1,
      `[${stageLabel}] Vi phạm bất biến 2 (COD) cho payment ${p.id}: ${activeCodItems.length} phiếu`
    );
    assert(
      activeShipItems.length <= 1,
      `[${stageLabel}] Vi phạm bất biến 2 (SHIPPING) cho payment ${p.id}: ${activeShipItems.length} phiếu`
    );
  }

  const rhs = totalConfirmed.plus(totalPending).plus(totalHoldingCash);
  assert(
    totalCollectedCash.equals(rhs),
    `[${stageLabel}] Vi phạm bất biến 1: collected(${totalCollectedCash}) !== confirmed(${totalConfirmed}) + pending(${totalPending}) + holding(${totalHoldingCash})`
  );
}

async function main() {
  const { host, dbName } = assertSafeTestDatabaseUrl();
  console.log(`🧪 [Phase A.2.6 E2E Real DB Test] host=${host}, db=${dbName}`);

  const orderService = new OrderService();
  const codService = new CodService();
  const runTag = `A26_${Date.now().toString().slice(-6)}`;
  const prevStrictFlag = process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION;
  process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION = 'true';

  const createdIds = {
    userIds: [] as string[],
    customerIds: [] as string[],
    addressIds: [] as string[],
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
      prisma.facility.findFirstOrThrow({ include: { address: true } }),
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
        phone: `0961${runTag.slice(-6)}`,
        assignedFacilityId: facility.id,
      },
    });
    createdIds.staffIds.push(staff.id);

    const makeDriver = async (tag: string, phonePrefix: string) => {
      const user = await prisma.user.create({
        data: { username: `drv_${tag}_${runTag}`, passwordHash: 'x', status: 'ACTIVE', roleId: shipperRole.id },
      });
      createdIds.userIds.push(user.id);
      const drv = await prisma.staff.create({
        data: {
          userId: user.id,
          employeeCode: `DRV-${tag}-${runTag}`,
          fullName: `Driver ${tag}`,
          position: 'SHIPPER',
          phone: `${phonePrefix}${runTag.slice(-6)}`,
          assignedFacilityId: facility.id,
        },
      });
      createdIds.staffIds.push(drv.id);
      const vehicle = await prisma.vehicle.create({
        data: {
          vehicleCode: `VEH-${tag}-${runTag}`,
          plateNumber: `${tag}-${runTag}`,
          vehicleTypeId: vehicleType.id,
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
          routeCode: `RT-${tag}-${runTag}`,
          driverVehicleAssignmentId: assignment.id,
          startFacilityId: facility.id,
          status: RouteStatus.IN_PROGRESS,
        },
      });
      createdIds.routeIds.push(route.id);
      return { user, drv, route };
    };

    const driverA = await makeDriver('A', '0962');
    const driverB = await makeDriver('B', '0963');

    const createPickupOrder = async (opts: {
      suffix: string;
      timing: ShippingPaymentTiming;
      shippingFee: number;
      codAmount: number;
      seq: number;
    }) => {
      const order = await prisma.order.create({
        data: {
          orderCode: `ORD-${opts.suffix}-${runTag}`,
          customerId: customer.id,
          serviceId: service.id,
          status: OrderStatus.PICKING,
          pickupAddressText: '1 Lê Lợi',
          pickupLatitude: 10.77,
          pickupLongitude: 106.7,
          receiverName: 'Receiver',
          receiverPhone: '0900000011',
          deliveryAddressText: '2 Nguyễn Huệ',
          deliveryLatitude: 10.775,
          deliveryLongitude: 106.705,
          estimatedShippingFee: opts.shippingFee,
          estimatedInsuranceFee: 0,
          estimatedCodAmount: opts.codAmount,
          originFacilityId: facility.id,
          destinationFacilityId: facility.id,
          payment: {
            create: {
              finalShippingFee: new Prisma.Decimal(opts.shippingFee),
              finalInsuranceFee: new Prisma.Decimal(0),
              finalCodAmount: new Prisma.Decimal(opts.codAmount),
              feePayer: FeePayer.SENDER,
              shippingPaymentTiming: opts.timing,
              paymentMethod: PaymentMethod.COD,
              paymentStatus: PaymentStatus.UNPAID,
              shippingPaymentStatus: PaymentStatus.UNPAID,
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
          routeId: driverA.route.id,
          orderId: order.id,
          stopType: RouteStopType.PICKUP,
          sequence: opts.seq,
          addressSnapshot: '1 Lê Lợi',
          latitude: 10.77,
          longitude: 106.7,
          status: RouteStopStatus.PENDING,
        },
      });
      createdIds.routeStopIds.push(stop.id);
      return { order, stop };
    };

    // CASE 1: ON_PICKUP từ chối trả -> PICK_FAILED, sau đó gán lại READY_FOR_PICKUP và lấy thành công
    const ordFail = await createPickupOrder({
      suffix: 'FAIL',
      timing: ShippingPaymentTiming.ON_PICKUP,
      shippingFee: 25000,
      codAmount: 0,
      seq: 1,
    });
    await orderService.updateStatus(
      ordFail.order.id,
      { status: OrderStatus.PICK_FAILED, reason: 'Người gửi chưa có tiền mặt' },
      driverA.user.id,
      ['SHIPPER']
    );
    const pFail = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordFail.order.payment!.id } });
    assert(pFail.shippingCollectionStatus === CodCollectionStatus.NOT_APPLICABLE, 'Case 1: PICK_FAILED không thu tiền');

    // Điều phối viên đưa về READY_FOR_PICKUP thủ công rồi lấy lại
    await orderService.updateStatus(
      ordFail.order.id,
      { status: OrderStatus.READY_FOR_PICKUP },
      staffUser.id,
      ['STAFF']
    );
    await orderService.updateStatus(
      ordFail.order.id,
      { status: OrderStatus.PICKED_UP, actualShippingCollected: 25000 },
      driverA.user.id,
      ['SHIPPER']
    );
    const pFailPicked = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordFail.order.payment!.id } });
    assert(pFailPicked.shippingCollectionStatus === CodCollectionStatus.COLLECTED, 'Case 1: sau PICK_FAILED lấy lại thu tiền thành công');
    console.log('✅ Pass Case 1: ON_PICKUP PICK_FAILED không thu tiền và lấy lại sau READY_FOR_PICKUP');

    // CASE 2: Phương án A — SENDER + PREPAID + UNPAID lúc PICKED_UP
    const ordPrepaid = await createPickupOrder({
      suffix: 'PREP',
      timing: ShippingPaymentTiming.PREPAID,
      shippingFee: 30000,
      codAmount: 0,
      seq: 2,
    });

    // 2a. Có phiên ZaloPay PENDING chưa hết hạn (return_code=3) -> phải chặn thu tiền mặt
    const pendingTx = await prisma.paymentTransaction.create({
      data: {
        orderPaymentId: ordPrepaid.order.payment!.id,
        gatewayProvider: GatewayProvider.ZALOPAY,
        merchantTransCode: `ZP_${runTag}`,
        amount: new Prisma.Decimal(30000),
        transactionType: TransactionType.PREPAY_SHIPPING,
        transactionStatus: TransactionStatus.PENDING,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    const origQueryGateway = zalopayService.requestGatewayQuery.bind(zalopayService);
    (zalopayService as any).requestGatewayQuery = async () => ({
      return_code: 3,
      return_message: 'Giao dịch đang xử lý',
    });

    let blockedByPending = false;
    try {
      await orderService.updateStatus(
        ordPrepaid.order.id,
        { status: OrderStatus.PICKED_UP, actualShippingCollected: 30000 },
        driverA.user.id,
        ['SHIPPER']
      );
    } catch (e) {
      blockedByPending =
        (e instanceof ConflictException || e instanceof BadRequestException) &&
        e.message.includes('ZaloPay');
    } finally {
      (zalopayService as any).requestGatewayQuery = origQueryGateway;
    }
    assert(blockedByPending, 'Case 2a: Đang có ZaloPay PENDING chưa hết hạn phải chặn thu tiền mặt');

    // Cho phiên ZaloPay hết hạn
    await prisma.paymentTransaction.update({
      where: { id: pendingTx.id },
      data: { transactionStatus: TransactionStatus.EXPIRED },
    });

    // 2b. Thiếu actualShippingCollected trên PREPAID UNPAID -> phải chặn (không AUTO_FALLBACK)
    let blockedMissingPrepaidCash = false;
    try {
      await orderService.updateStatus(
        ordPrepaid.order.id,
        { status: OrderStatus.PICKED_UP },
        driverA.user.id,
        ['SHIPPER']
      );
    } catch (e) {
      blockedMissingPrepaidCash = e instanceof BadRequestException;
    }
    assert(blockedMissingPrepaidCash, 'Case 2b: PREPAID UNPAID thiếu actualShippingCollected phải bị chặn');

    // 2c. Thu tiền mặt thay thế -> đổi timing PREPAID -> ON_PICKUP + ghi OrderPaymentAudit
    await orderService.updateStatus(
      ordPrepaid.order.id,
      {
        status: OrderStatus.PICKED_UP,
        actualShippingCollected: 30000,
        shippingCollectionNote: 'Khách trả tiền mặt thay ZaloPay',
      },
      driverA.user.id,
      ['SHIPPER']
    );
    const pPrepAfter = await prisma.orderPayment.findUniqueOrThrow({ where: { id: ordPrepaid.order.payment!.id } });
    const audits = await prisma.orderPaymentAudit.findMany({ where: { orderPaymentId: pPrepAfter.id } });
    assert(pPrepAfter.shippingPaymentTiming === ShippingPaymentTiming.ON_PICKUP, 'Case 2c: timing đổi thành ON_PICKUP');
    assert(pPrepAfter.shippingCollectionStatus === CodCollectionStatus.COLLECTED, 'Case 2c: shipping = COLLECTED');
    assert(pPrepAfter.shippingCollectedByDriverId === driverA.drv.id, 'Case 2c: ghi đúng driverA');
    assert(pPrepAfter.shippingCollectionNote === 'Khách trả tiền mặt thay ZaloPay', 'Case 2c: giữ nguyên note sạch của shipper');
    assert(audits.length === 1, 'Case 2c: ghi đúng 1 dòng OrderPaymentAudit');
    assert(
      audits[0].field === 'shippingPaymentTiming' &&
        audits[0].oldValue === 'PREPAID' &&
        audits[0].newValue === 'ON_PICKUP' &&
        audits[0].changedByUserId === driverA.user.id,
      'Case 2c: OrderPaymentAudit ghi đúng field/oldValue/newValue/changedByUserId'
    );
    console.log('✅ Pass Case 2: Phương án A cho SENDER+PREPAID chưa trả (chặn PENDING, đổi timing -> ON_PICKUP, ghi OrderPaymentAudit)');

    // CASE 3: FULL E2E 2 TÀI XẾ (PICKED_UP thu cước bởi A -> DELIVERED thu COD bởi B -> My-Balance -> 2 Phiếu nộp -> Duyệt -> 2 Bất biến)
    const addrPickup = await prisma.address.create({
      data: {
        addressLine1: `10 Hai Bà Trưng ${runTag}`,
        latitude: facility.address?.latitude ?? 10.775,
        longitude: facility.address?.longitude ?? 106.702,
      },
    });
    const addrDelivery = await prisma.address.create({
      data: {
        addressLine1: `20 Nguyễn Trãi ${runTag}`,
        latitude: (facility.address?.latitude ?? 10.775) + 0.01,
        longitude: (facility.address?.longitude ?? 106.702) + 0.01,
      },
    });
    createdIds.addressIds.push(addrPickup.id, addrDelivery.id);

    const ordE2e = await orderService.createOrder(custUser.id, ['CUSTOMER'], {
      customerId: customer.id,
      serviceCode: service.serviceCode,
      pickupAddressId: addrPickup.id,
      deliveryAddressId: addrDelivery.id,
      senderContact: { fullName: 'E2E Sender', phone: '0909888666' },
      receiverContact: { fullName: 'E2E Receiver', phone: '0909888777' },
      pickupType: PickupType.PICKUP,
      feePayer: FeePayer.SENDER,
      shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
      paymentMethod: PaymentMethod.COD,
      codAmount: 450000,
      packages: [
        {
          weight: 1.5,
          length: 20,
          width: 15,
          height: 10,
          description: 'Gói E2E',
        },
      ],
    });
    createdIds.orderIds.push(ordE2e.id);
    const e2ePayInit = await prisma.orderPayment.findUniqueOrThrow({ where: { orderId: ordE2e.id } });
    createdIds.orderPaymentIds.push(e2ePayInit.id);
    const expectedShippingFee = new Prisma.Decimal(e2ePayInit.finalShippingFee).plus(
      new Prisma.Decimal(e2ePayInit.finalInsuranceFee)
    );
    assert(expectedShippingFee.gt(0), 'Case 3: E2E order phải có cước > 0');

    // Gán chặng PICKUP cho Driver A
    const stopPickup = await prisma.routeStop.create({
      data: {
        routeId: driverA.route.id,
        orderId: ordE2e.id,
        stopType: RouteStopType.PICKUP,
        sequence: 3,
        addressSnapshot: '10 Hai Bà Trưng',
        latitude: 10.775,
        longitude: 106.702,
        status: RouteStopStatus.PENDING,
      },
    });
    createdIds.routeStopIds.push(stopPickup.id);
    await orderService.updateStatus(ordE2e.id, { status: OrderStatus.PICKING }, driverA.user.id, ['SHIPPER']);

    // Driver A lấy hàng & thu tiền cước
    await orderService.updateStatus(
      ordE2e.id,
      {
        status: OrderStatus.PICKED_UP,
        actualShippingCollected: expectedShippingFee.toNumber(),
        requestId: `pickup-${runTag}`,
      },
      driverA.user.id,
      ['SHIPPER']
    );
    await assertPureCashInvariantsForOrders([ordE2e.id], 'E2E after PICKED_UP');

    // Gán chặng DELIVERY cho Driver B
    const stopDelivery = await prisma.routeStop.create({
      data: {
        routeId: driverB.route.id,
        orderId: ordE2e.id,
        stopType: RouteStopType.DELIVERY,
        sequence: 1,
        addressSnapshot: '20 Nguyễn Trãi',
        latitude: 10.755,
        longitude: 106.678,
        status: RouteStopStatus.PENDING,
      },
    });
    createdIds.routeStopIds.push(stopDelivery.id);
    await orderService.updateStatus(ordE2e.id, { status: OrderStatus.OUT_FOR_DELIVERY }, driverB.user.id, ['SHIPPER']);

    // Driver B giao hàng & thu COD
    await orderService.updateStatus(
      ordE2e.id,
      {
        status: OrderStatus.DELIVERED,
        actualCodCollected: 450000,
        requestId: `delivery-${runTag}`,
      },
      driverB.user.id,
      ['SHIPPER']
    );
    await assertPureCashInvariantsForOrders([ordE2e.id], 'E2E after DELIVERED');

    // Kiểm tra /cod/my-balance cho cả Driver A & Driver B
    const balA = await codService.getMyBalance(driverA.user.id);
    const balB = await codService.getMyBalance(driverB.user.id);
    const e2eRowA = balA.holdingOrders.find((o) => o.orderId === ordE2e.id);
    const e2eRowB = balB.holdingOrders.find((o) => o.orderId === ordE2e.id);
    assert(e2eRowA && e2eRowA.shippingAmount.equals(expectedShippingFee) && e2eRowA.codAmount.equals(0), 'Driver A chỉ giữ tiền cước E2E');
    assert(e2eRowB && e2eRowB.codAmount.toNumber() === 450000 && e2eRowB.shippingAmount.equals(0), 'Driver B chỉ giữ tiền COD E2E');

    // 2 tài xế lập 2 phiếu nộp riêng trên cùng đơn E2E
    const remA = await codService.createRemittance(driverA.user.id, { orderIds: [ordE2e.id] });
    const remB = await codService.createRemittance(driverB.user.id, { orderIds: [ordE2e.id] });
    createdIds.remittanceIds.push(remA!.remittance.id, remB!.remittance.id);
    assert(new Prisma.Decimal(remA!.remittance.expectedAmount).equals(expectedShippingFee), 'Phiếu A đúng bằng tiền cước');
    assert(new Prisma.Decimal(remB!.remittance.expectedAmount).toNumber() === 450000, 'Phiếu B đúng bằng tiền COD');
    await assertPureCashInvariantsForOrders([ordE2e.id], 'E2E after createRemittance');

    // Staff duyệt cả 2 phiếu
    const staffPayload = {
      id: staffUser.id,
      username: staffUser.username,
      email: '',
      roles: ['STAFF'],
      permissions: [],
    };
    await codService.confirmRemittance(staffPayload, remA!.remittance.id, {
      actualAmount: expectedShippingFee.toNumber(),
    });
    await codService.confirmRemittance(staffPayload, remB!.remittance.id, {
      actualAmount: 450000,
    });
    await assertPureCashInvariantsForOrders([ordE2e.id], 'E2E after confirmRemittance');

    // Kiểm tra bất biến trên TOÀN BỘ đơn tạo trong test A.2.6
    await assertPureCashInvariantsForOrders(createdIds.orderIds, 'All A.2.6 orders');

    const e2ePayFinal = await prisma.orderPayment.findUniqueOrThrow({ where: { orderId: ordE2e.id } });
    assert(e2ePayFinal.shippingCollectionStatus === CodCollectionStatus.REMITTED, 'E2E final shipping = REMITTED');
    assert(e2ePayFinal.codCollectionStatus === CodCollectionStatus.REMITTED, 'E2E final COD = REMITTED');
    assert(e2ePayFinal.shippingPaymentStatus === PaymentStatus.PAID, 'E2E final shippingPaymentStatus = PAID');
    assert(e2ePayFinal.paymentStatus === PaymentStatus.PAID, 'E2E final paymentStatus = PAID');

    console.log('✅ Pass Case 3: E2E 2 tài xế (PICKED_UP -> DELIVERED -> 2 phiếu -> duyệt) giữ nguyên 2 bất biến tiền mặt!');
    console.log('\n🎉 TẤT CẢ CÁC KỊCH BẢN PHASE A.2.6 E2E REAL-DB TEST ĐỀU ĐẠT 100%!');
  } finally {
    if (prevStrictFlag === undefined) {
      delete process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION;
    } else {
      process.env.ENABLE_STRICT_DRIVER_CASH_COLLECTION = prevStrictFlag;
    }

    await prisma.$transaction(async (tx) => {
      const remIds = createdIds.remittanceIds.filter(Boolean);
      if (remIds.length > 0) {
        await tx.codRemittanceItem.deleteMany({ where: { remittanceId: { in: remIds } } });
      }
      if (createdIds.orderPaymentIds.length > 0) {
        await tx.orderPaymentAudit.deleteMany({
          where: { orderPaymentId: { in: createdIds.orderPaymentIds } },
        });
        await tx.paymentTransaction.deleteMany({
          where: { orderPaymentId: { in: createdIds.orderPaymentIds } },
        });
        await tx.orderPayment.deleteMany({ where: { id: { in: createdIds.orderPaymentIds } } });
      }
      if (remIds.length > 0) {
        await tx.codRemittance.deleteMany({ where: { id: { in: remIds } } });
      }
      if (createdIds.routeStopIds.length > 0) {
        await tx.deliveryProof.deleteMany({ where: { routeStopId: { in: createdIds.routeStopIds } } });
        await tx.routeStop.deleteMany({ where: { id: { in: createdIds.routeStopIds } } });
      }
      if (createdIds.orderIds.length > 0) {
        await tx.package.deleteMany({ where: { orderId: { in: createdIds.orderIds } } });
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
      if (createdIds.addressIds.length > 0) {
        await tx.address.deleteMany({ where: { id: { in: createdIds.addressIds } } });
      }
      if (createdIds.userIds.length > 0) {
        await tx.user.deleteMany({ where: { id: { in: createdIds.userIds } } });
      }
    });
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ Test A.2.6 thất bại:', err);
  process.exit(1);
});
