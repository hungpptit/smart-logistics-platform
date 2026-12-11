import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  FeePayer,
  GatewayProvider,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  ShippingPaymentTiming,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../../src/config/prisma';
import { OrderService } from '../../src/services/order.service';
import { standardReturnService } from '../../src/services/returns/standard-return.service';

const orderService = new OrderService();

describe('E2E (Local Docker DB): Standard inter-province return workflow', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const testOrderCode = `ORD-E2E-RET-${uniqueSuffix}`;

  let createdOrderId: string | null = null;
  let createdPackageId: string | null = null;
  let createdPaymentId: string | null = null;
  let createdTxId: string | null = null;
  let createdPickupAddrId: string | null = null;
  let createdDeliveryAddrId: string | null = null;
  const touchedToteIds = new Set<string>();

  let originFacility!: { id: string; facilityCode: string; addressId: string | null };
  let midFacility!: { id: string; facilityCode: string };
  let destFacility!: { id: string; facilityCode: string; addressId: string | null };
  let staffOrigin!: { userId: string };
  let staffMid!: { userId: string };
  let staffDest!: { userId: string };
  let adminUser!: { id: string };
  let customer!: { id: string; userId: string };
  let standardService!: { id: string; serviceCode: string };

  before(async () => {
    const [orig, mid, dest, sOrig, sMid, sDest, adm, cust, svc] = await Promise.all([
      prisma.facility.findUniqueOrThrow({
        where: { facilityCode: 'FAC-TD-TANGNHONPHU' },
        select: { id: true, facilityCode: true, addressId: true },
      }),
      prisma.facility.findUniqueOrThrow({
        where: { facilityCode: 'FAC-HUB-HCM' },
        select: { id: true, facilityCode: true },
      }),
      prisma.facility.findUniqueOrThrow({
        where: { facilityCode: 'FAC-WM-TAYNINH' },
        select: { id: true, facilityCode: true, addressId: true },
      }),
      prisma.staff.findFirstOrThrow({
        where: { user: { username: 'stf_tangnhonphu_1' } },
        select: { userId: true },
      }),
      prisma.staff.findFirstOrThrow({
        where: { user: { username: 'stf_hub_hcm_1' } },
        select: { userId: true },
      }),
      prisma.staff.findFirstOrThrow({
        where: { user: { username: 'stf_wm_tayninh_1' } },
        select: { userId: true },
      }),
      prisma.user.findFirstOrThrow({
        where: { role: { roleCode: 'ADMIN' } },
        select: { id: true },
      }),
      prisma.customer.findFirstOrThrow({
        select: { id: true, userId: true },
      }),
      prisma.service.findFirstOrThrow({
        where: { serviceCode: 'STANDARD' },
        select: { id: true, serviceCode: true },
      }),
    ]);

    originFacility = orig;
    midFacility = mid;
    destFacility = dest;
    staffOrigin = sOrig;
    staffMid = sMid;
    staffDest = sDest;
    adminUser = adm;
    customer = cust;
    standardService = svc;

    // Clone real facility addresses so pickup/delivery have real ward/province/region links
    const origAddr = orig.addressId
      ? await prisma.address.findUniqueOrThrow({ where: { id: orig.addressId } })
      : null;
    const destAddr = dest.addressId
      ? await prisma.address.findUniqueOrThrow({ where: { id: dest.addressId } })
      : null;

    const pickupAddr = await prisma.address.create({
      data: {
        addressLine1: '123 Đường Test Hoàn Hàng (Người gửi)',
        wardCode: origAddr?.wardCode,
        latitude: origAddr?.latitude ?? 10.845,
        longitude: origAddr?.longitude ?? 106.79,
      },
    });
    createdPickupAddrId = pickupAddr.id;

    const deliveryAddr = await prisma.address.create({
      data: {
        addressLine1: '456 Đường Test Hoàn Hàng (Người nhận)',
        wardCode: destAddr?.wardCode,
        latitude: destAddr?.latitude ?? 11.36,
        longitude: destAddr?.longitude ?? 106.19,
      },
    });
    createdDeliveryAddrId = deliveryAddr.id;

    const order = await prisma.order.create({
      data: {
        orderCode: testOrderCode,
        customerId: customer.id,
        serviceId: standardService.id,
        pickupAddressId: pickupAddr.id,
        pickupAddressText: '123 Đường Test Hoàn Hàng, Tăng Nhơn Phú A, TP. Hồ Chí Minh',
        pickupLatitude: origAddr?.latitude ?? 10.845,
        pickupLongitude: origAddr?.longitude ?? 106.79,
        deliveryAddressId: deliveryAddr.id,
        deliveryAddressText: '456 Đường Test Hoàn Hàng, Dương Minh Châu, Tây Ninh',
        deliveryLatitude: destAddr?.latitude ?? 11.36,
        deliveryLongitude: destAddr?.longitude ?? 106.19,
        originFacilityId: originFacility.id,
        destinationFacilityId: destFacility.id,
        receiverName: 'Người Nhận E2E',
        receiverPhone: '0901234567',
        status: OrderStatus.OUT_FOR_DELIVERY,
        estimatedShippingFee: 100000,
        deliveryFailedCount: 0,
        createdBy: customer.userId,
      },
    });
    createdOrderId = order.id;

    const pkg = await prisma.package.create({
      data: {
        orderId: order.id,
        packageCode: `PKG-E2E-RET-${uniqueSuffix}`,
        weight: 2.0,
        length: 20,
        width: 15,
        height: 10,
        volume: 0.003,
        currentFacilityId: destFacility.id,
      },
    });
    createdPackageId = pkg.id;

    const payment = await prisma.orderPayment.create({
      data: {
        orderId: order.id,
        finalShippingFee: 100000,
        finalInsuranceFee: 0,
        finalCodAmount: 250000,
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.PREPAID,
        paymentMethod: PaymentMethod.ZALOPAY,
        paymentStatus: PaymentStatus.PAID,
        shippingPaymentStatus: PaymentStatus.PAID,
      },
    });
    createdPaymentId = payment.id;

    // Seed a real paid ZaloPay transaction so we can prove NO refund is enqueued
    const tx = await prisma.paymentTransaction.create({
      data: {
        orderPaymentId: payment.id,
        gatewayProvider: GatewayProvider.ZALOPAY,
        merchantTransCode: `E2E_RET_${uniqueSuffix}`,
        amount: 100000,
        shippingAmount: 100000,
        transactionType: TransactionType.PREPAY_SHIPPING,
        transactionStatus: TransactionStatus.SUCCESS,
        paidAt: new Date(),
      },
    });
    createdTxId = tx.id;
  });

  after(async () => {
    // Thorough cleanup so local DB stays spotless
    if (createdPackageId) {
      const scans = await prisma.warehouseScan.findMany({
        where: { packageId: createdPackageId },
        select: { toteBagId: true },
      });
      for (const s of scans) {
        if (s.toteBagId) touchedToteIds.add(s.toteBagId);
      }
      await prisma.warehouseScan.deleteMany({ where: { packageId: createdPackageId } });
    }
    if (createdOrderId) {
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: createdOrderId } });
      await prisma.packingException.deleteMany({ where: { orderId: createdOrderId } });
    }
    if (createdTxId) {
      await prisma.refundTransaction.deleteMany({ where: { paymentTransactionId: createdTxId } });
      await prisma.paymentTransaction.deleteMany({ where: { id: createdTxId } });
    }
    if (createdPaymentId) {
      await prisma.orderPayment.deleteMany({ where: { id: createdPaymentId } });
    }
    if (createdPackageId) {
      await prisma.package.deleteMany({ where: { id: createdPackageId } });
    }
    if (createdOrderId) {
      await prisma.order.deleteMany({ where: { id: createdOrderId } });
    }
    for (const toteId of touchedToteIds) {
      const remaining = await prisma.warehouseScan.count({ where: { toteBagId: toteId } });
      if (remaining === 0) {
        await prisma.toteBag.deleteMany({ where: { id: toteId } });
      }
    }
    if (createdPickupAddrId) {
      await prisma.address.deleteMany({ where: { id: createdPickupAddrId } });
    }
    if (createdDeliveryAddrId) {
      await prisma.address.deleteMany({ where: { id: createdDeliveryAddrId } });
    }
    await prisma.$disconnect();
  });

  it('runs full lifecycle: DELIVERY_FAILED x3 -> RETURNING -> reverse hub scans -> guards -> RETURNED (+70% fee, no refund)', async () => {
    assert.ok(createdOrderId && createdPackageId && createdTxId);

    // 1. Simulate 3 failed delivery attempts via real OrderService.updateOrderStatus
    for (let attempt = 1; attempt <= 3; attempt++) {
      await orderService.updateStatus(
        createdOrderId,
        { status: OrderStatus.DELIVERY_FAILED, reason: `Không liên hệ được khách lần ${attempt}` },
        adminUser.id,
        ['ADMIN']
      );
      if (attempt < 3) {
        await orderService.updateStatus(
          createdOrderId,
          { status: OrderStatus.AT_HUB, reason: `Hoàn ca về kho chờ giao lại lần ${attempt + 1}` },
          adminUser.id,
          ['ADMIN']
        );
        await orderService.updateStatus(
          createdOrderId,
          { status: OrderStatus.OUT_FOR_DELIVERY, reason: `Xuất giao lại lần ${attempt + 1}` },
          adminUser.id,
          ['ADMIN']
        );
      }
    }

    const after3Fails = await prisma.order.findUniqueOrThrow({ where: { id: createdOrderId } });
    assert.equal(after3Fails.status, OrderStatus.DELIVERY_FAILED);
    assert.equal(after3Fails.deliveryFailedCount, 3);

    // RISK 1 CHECK: NO forward shipping refund enqueued after DELIVERY_FAILED x3
    const refundsAfterFail = await prisma.refundTransaction.count({
      where: { paymentTransactionId: createdTxId },
    });
    const txAfterFail = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: createdTxId },
    });
    assert.equal(refundsAfterFail, 0, 'Must NOT enqueue refund on standard DELIVERY_FAILED');
    assert.equal(
      txAfterFail.transactionStatus,
      TransactionStatus.SUCCESS,
      'Paid forward shipping transaction must remain SUCCESS (no NEED_REFUND flag)'
    );

    // 2. Destination staff initiates RETURNING after 3 failed attempts
    await orderService.updateStatus(
      createdOrderId,
      { status: OrderStatus.RETURNING, reason: 'Giao thất bại 3/3 lần, bắt đầu chuyển hoàn' },
      staffDest.userId,
      ['STAFF']
    );

    // 3. Reverse scan at STEP 1: Destination Hub FAC-WM-TAYNINH -> ZONE-W-RETURN
    const scanDest = await orderService.assignPackageToZone(
      testOrderCode,
      undefined,
      staffDest.userId,
      undefined,
      undefined,
      destFacility.id
    );
    assert.equal(scanDest.zoneCode, 'ZONE-W-RETURN');
    if (scanDest.toteId) touchedToteIds.add(scanDest.toteId);

    // RISK 3 CHECK: Destination staff MUST be blocked from marking RETURNED
    await assert.rejects(
      () =>
        orderService.updateStatus(
          createdOrderId!,
          { status: OrderStatus.RETURNED, reason: 'Nhân viên kho đích bấm nhầm hoàn trả' },
          staffDest.userId,
          ['STAFF']
        ),
      /bưu cục gốc/
    );

    // 4. Reverse scan at STEP 2: Intermediate Hub FAC-HUB-HCM (NO RETURN zone!)
    //    MUST route to ZONE-P-INTRA-PROVINCE (back toward HCM origin, NOT back to Tây Ninh)
    const scanMid = await orderService.assignPackageToZone(
      testOrderCode,
      undefined,
      staffMid.userId,
      undefined,
      undefined,
      midFacility.id
    );
    assert.equal(
      scanMid.zoneCode,
      'ZONE-P-INTRA-PROVINCE',
      'Intermediate hub without RETURN zone must route back toward origin province (HCM)'
    );
    if (scanMid.toteId) touchedToteIds.add(scanMid.toteId);

    // RISK 3 CHECK: Intermediate hub staff MUST be blocked from marking RETURNED
    await assert.rejects(
      () =>
        orderService.updateStatus(
          createdOrderId!,
          { status: OrderStatus.RETURNED, reason: 'Nhân viên kho trung gian bấm nhầm hoàn trả' },
          staffMid.userId,
          ['STAFF']
        ),
      /bưu cục gốc/
    );

    // 5. Reverse scan at STEP 3: Origin Hub FAC-TD-TANGNHONPHU -> ZONE-W-RETURN
    const scanOrigin = await orderService.assignPackageToZone(
      testOrderCode,
      undefined,
      staffOrigin.userId,
      undefined,
      undefined,
      originFacility.id
    );
    assert.equal(scanOrigin.zoneCode, 'ZONE-W-RETURN');
    if (scanOrigin.toteId) touchedToteIds.add(scanOrigin.toteId);

    // 6. Origin hub staff finalizes RETURNING -> RETURNED via StandardReturnService
    const finalizeRes = await standardReturnService.confirmStandardReturnToSender({
      orderId: createdOrderId,
      userId: staffOrigin.userId,
      userRoles: ['STAFF'],
      reason: 'Người gửi đã ký nhận lại kiện hàng E2E',
    });

    assert.equal(finalizeRes.order.status, OrderStatus.RETURNED);
    assert.equal(finalizeRes.returnShippingFee, 70000);
    assert.equal(finalizeRes.forwardShippingRefunded, false);

    // Verify DB audit log records 70% return fee and no forward refund
    const returnedHistory = await prisma.orderStatusHistory.findFirst({
      where: { orderId: createdOrderId, status: OrderStatus.RETURNED },
      orderBy: { createdAt: 'desc' },
    });
    assert.ok(returnedHistory, 'RETURNED status history entry must exist');
    assert.match(returnedHistory.reason || '', /Không hoàn cước chiều đi/);
    assert.match(returnedHistory.reason || '', /70%/);
    assert.match(returnedHistory.reason || '', /70\.000/);

    // Verify STILL zero refund records after RETURNED
    const refundsAfterReturn = await prisma.refundTransaction.count({
      where: { paymentTransactionId: createdTxId },
    });
    assert.equal(refundsAfterReturn, 0, 'Must NOT enqueue refund on standard RETURNED');
  });
});
