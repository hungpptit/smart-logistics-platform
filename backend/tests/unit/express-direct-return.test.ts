import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CodCollectionStatus,
  OrderStatus,
  Prisma,
  RouteStopStatus,
} from '@prisma/client';
import {
  EXPRESS_HANDOFF_STOP_PREFIX,
  EXPRESS_RETURN_FEE_RATE,
  EXPRESS_RETURN_STOP_PREFIX,
  canReturnOrderFromDeliveryFailed,
  canStaffManualRefundOrder,
  computeExpressReturnFeeBreakdown,
  isExpressDriverHandoffAddressSnapshot,
  isExpressReturnToSenderAddressSnapshot,
  isExpressServiceCode,
} from '../../src/utils/delivery-recovery.util';
import {
  evaluateDeliveryReturnHandover,
  evaluatePickupRouteHandover,
  isExpressDriverHandoffStop,
  isExpressReturnToSenderStop,
  type PickupStopSnapshot,
} from '../../src/utils/pickup-handover.util';
import {
  resolveRemittanceItemBreakdown,
  summarizeRemittanceItems,
} from '../../src/utils/cod-settlement.util';

describe('Express Direct Return — Guards & Constants', () => {
  it('recognizes EXPRESS service code and [HOÀN TRẢ NGƯỜI GỬI] stop prefix', () => {
    assert.equal(EXPRESS_RETURN_FEE_RATE, 0.7);
    assert.equal(isExpressServiceCode('EXPRESS'), true);
    assert.equal(isExpressServiceCode('express'), true);
    assert.equal(isExpressServiceCode('STANDARD'), false);
    assert.equal(isExpressServiceCode(null), false);

    assert.equal(
      isExpressReturnToSenderAddressSnapshot(
        `${EXPRESS_RETURN_STOP_PREFIX} 123 Lê Lợi, Q1`
      ),
      true
    );
    assert.equal(
      isExpressReturnToSenderAddressSnapshot('123 Lê Lợi, Q1'),
      false
    );
    assert.equal(
      isExpressReturnToSenderStop({
        stopType: 'DELIVERY',
        facilityId: null,
        addressSnapshot: `${EXPRESS_RETURN_STOP_PREFIX} 96 Man Thiện`,
      }),
      true
    );
    assert.equal(
      isExpressReturnToSenderStop({
        stopType: 'DELIVERY',
        facilityId: 'fac-1',
        addressSnapshot: `${EXPRESS_RETURN_STOP_PREFIX} 96 Man Thiện`,
      }),
      false
    );
  });

  it('exempts EXPRESS from 3-attempt retry requirement while keeping normal orders blocked < 3', () => {
    assert.equal(canReturnOrderFromDeliveryFailed(1, 'EXPRESS'), true);
    assert.equal(canReturnOrderFromDeliveryFailed(1, 'STANDARD'), false);
    assert.equal(canReturnOrderFromDeliveryFailed(2, 'STANDARD'), false);
    assert.equal(canReturnOrderFromDeliveryFailed(3, 'STANDARD'), true);

    assert.equal(
      canStaffManualRefundOrder({
        orderStatus: OrderStatus.DELIVERY_FAILED,
        deliveryFailedCount: 1,
        serviceCode: 'EXPRESS',
      }).allowed,
      true
    );
    assert.equal(
      canStaffManualRefundOrder({
        orderStatus: OrderStatus.DELIVERY_FAILED,
        deliveryFailedCount: 1,
        serviceCode: 'STANDARD',
      }).allowed,
      false
    );
    assert.equal(
      canStaffManualRefundOrder({
        orderStatus: OrderStatus.DELIVERY_FAILED,
        deliveryFailedCount: 3,
        serviceCode: 'STANDARD',
      }).allowed,
      true
    );
  });
});

describe('Express Direct Return — 70% Fee & Cash Breakdown (Mức 2)', () => {
  it('computes 70% return fee only when sender already paid outbound via ZaloPay', () => {
    const res = computeExpressReturnFeeBreakdown({
      finalShippingFee: new Prisma.Decimal(50000),
      finalInsuranceFee: new Prisma.Decimal(5000),
      shippingPaymentStatus: 'PAID',
      shippingCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
      expressReturnShippingFee: null,
      expressReturnCollectionStatus: null,
    });

    assert.equal(res.outboundShippingTotal, 55000);
    assert.equal(res.expressReturnShippingFee, 35000);
    assert.equal(res.isOutboundShippingSettledOrCollected, true);
    assert.equal(res.isExpressReturnSettledOrCollected, false);
    assert.equal(res.outboundUnpaidToCollect, 0);
    assert.equal(res.expressReturnUnpaidToCollect, 35000);
    assert.equal(res.totalReturnCashToCollect, 35000);
  });

  it('computes 70% return fee only when outbound cash was already collected at pickup', () => {
    const res = computeExpressReturnFeeBreakdown({
      finalShippingFee: 40000,
      finalInsuranceFee: 0,
      shippingPaymentStatus: 'UNPAID',
      shippingCollectionStatus: CodCollectionStatus.COLLECTED,
    });

    assert.equal(res.isOutboundShippingSettledOrCollected, true);
    assert.equal(res.outboundUnpaidToCollect, 0);
    assert.equal(res.expressReturnUnpaidToCollect, 28000);
    assert.equal(res.totalReturnCashToCollect, 28000);
  });

  it('collects 100% unpaid outbound + insurance + 70% return fee when receiver/sender had not paid', () => {
    const res = computeExpressReturnFeeBreakdown({
      finalShippingFee: 50000,
      finalInsuranceFee: 5000,
      shippingPaymentStatus: 'UNPAID',
      shippingCollectionStatus: CodCollectionStatus.PENDING_COLLECTION,
      expressReturnShippingFee: 35000,
      expressReturnCollectionStatus: CodCollectionStatus.PENDING_COLLECTION,
    });

    assert.equal(res.outboundShippingTotal, 55000);
    assert.equal(res.expressReturnShippingFee, 35000);
    assert.equal(res.isOutboundShippingSettledOrCollected, false);
    assert.equal(res.outboundUnpaidToCollect, 55000);
    assert.equal(res.expressReturnUnpaidToCollect, 35000);
    assert.equal(res.totalReturnCashToCollect, 90000);
  });

  it('returns 0 cash to collect once return fee is marked COLLECTED/REMITTED', () => {
    const res = computeExpressReturnFeeBreakdown({
      finalShippingFee: 50000,
      finalInsuranceFee: 5000,
      shippingPaymentStatus: 'PAID',
      expressReturnShippingFee: 35000,
      expressReturnCollectionStatus: CodCollectionStatus.COLLECTED,
    });

    assert.equal(res.isExpressReturnSettledOrCollected, true);
    assert.equal(res.expressReturnUnpaidToCollect, 0);
    assert.equal(res.totalReturnCashToCollect, 0);
  });
});

describe('Express Direct Return — Warehouse Return Handover Isolation', () => {
  const buildDirectExpressFailureRoute = (
    stop3Status: RouteStopStatus,
    orderStatus: OrderStatus
  ): PickupStopSnapshot[] => {
    const order = {
      id: 'ord-exp-1',
      orderCode: 'ORD-EXP-001',
      status: orderStatus,
    };
    return [
      {
        id: 'stop-1',
        stopType: 'PICKUP',
        status: RouteStopStatus.DEPARTED,
        orderId: order.id,
        facilityId: null,
        addressSnapshot: '96 Man Thiện',
        order,
      },
      {
        id: 'stop-2',
        stopType: 'DELIVERY',
        status: RouteStopStatus.FAILED,
        orderId: order.id,
        facilityId: null,
        addressSnapshot: '180 Đặng Văn Bi',
        order,
      },
      {
        id: 'stop-3',
        stopType: 'DELIVERY',
        status: stop3Status,
        orderId: order.id,
        facilityId: null,
        addressSnapshot: `${EXPRESS_RETURN_STOP_PREFIX} 96 Man Thiện`,
        order,
      },
    ];
  };

  it('keeps route open (unfinishedStops = Stop #3) while driver is returning to sender', () => {
    const res = evaluateDeliveryReturnHandover(
      buildDirectExpressFailureRoute(RouteStopStatus.PENDING, OrderStatus.RETURNING)
    );
    assert.equal(res.unfinishedStops.length, 1);
    assert.equal(res.unfinishedStops[0].id, 'stop-3');
    assert.equal(res.requiredReturnStops.length, 0);
    assert.equal(res.allFieldDone, false);
    assert.equal(res.allReturned, false);
  });

  it('requires 0 warehouse QR scans once Stop #3 completes RETURNED on the street', () => {
    const res = evaluateDeliveryReturnHandover(
      buildDirectExpressFailureRoute(RouteStopStatus.DEPARTED, OrderStatus.RETURNED)
    );
    assert.equal(res.unfinishedStops.length, 0);
    assert.equal(res.requiredReturnStops.length, 0);
    assert.deepEqual(res.missingReturnOrderCodes, []);
    assert.equal(res.allFieldDone, true);
    assert.equal(res.allReturned, true);
  });

  it('supports chained EXPRESS route with one DELIVERED order and one direct RETURNED order', () => {
    const ordDelivered = {
      id: 'ord-exp-ok',
      orderCode: 'ORD-EXP-OK',
      status: OrderStatus.DELIVERED,
    };
    const ordReturned = {
      id: 'ord-exp-ret',
      orderCode: 'ORD-EXP-RET',
      status: OrderStatus.RETURNED,
    };
    const stops: PickupStopSnapshot[] = [
      {
        id: 's1',
        stopType: 'PICKUP',
        status: RouteStopStatus.DEPARTED,
        orderId: ordDelivered.id,
        facilityId: null,
        order: ordDelivered,
      },
      {
        id: 's2',
        stopType: 'DELIVERY',
        status: RouteStopStatus.DEPARTED,
        orderId: ordDelivered.id,
        facilityId: null,
        order: ordDelivered,
      },
      {
        id: 's3',
        stopType: 'PICKUP',
        status: RouteStopStatus.DEPARTED,
        orderId: ordReturned.id,
        facilityId: null,
        order: ordReturned,
      },
      {
        id: 's4',
        stopType: 'DELIVERY',
        status: RouteStopStatus.FAILED,
        orderId: ordReturned.id,
        facilityId: null,
        order: ordReturned,
      },
      {
        id: 's5',
        stopType: 'DELIVERY',
        status: RouteStopStatus.DEPARTED,
        orderId: ordReturned.id,
        facilityId: null,
        addressSnapshot: `${EXPRESS_RETURN_STOP_PREFIX} Điểm gửi`,
        order: ordReturned,
      },
    ];

    const res = evaluateDeliveryReturnHandover(stops);
    assert.equal(res.allFieldDone, true);
    assert.equal(res.allReturned, true);
    assert.equal(res.requiredReturnStops.length, 0);
  });

  it('still requires warehouse QR scan if Stop #3 hits incident-skipped breakdown mid-return', () => {
    const res = evaluateDeliveryReturnHandover(
      buildDirectExpressFailureRoute(RouteStopStatus.SKIPPED, OrderStatus.RETURNING)
    );
    assert.equal(res.unfinishedStops.length, 0);
    assert.equal(res.requiredReturnStops.length, 1);
    assert.equal(res.requiredReturnStops[0].id, 'stop-3');
    assert.deepEqual(res.missingReturnOrderCodes, ['ORD-EXP-001']);
    assert.equal(res.allFieldDone, true);
    assert.equal(res.allReturned, false);
  });

  it('does NOT affect normal warehouse-based delivery failure return scanning', () => {
    const stdOrder = {
      id: 'ord-std-1',
      orderCode: 'ORD-STD-001',
      status: OrderStatus.DELIVERY_FAILED,
    };
    const res = evaluateDeliveryReturnHandover([
      {
        id: 'std-stop-1',
        stopType: 'DELIVERY',
        status: RouteStopStatus.FAILED,
        orderId: stdOrder.id,
        facilityId: null,
        addressSnapshot: '22 Võ Văn Ngân',
        order: stdOrder,
      },
    ]);
    assert.equal(res.allFieldDone, true);
    assert.equal(res.requiredReturnStops.length, 1);
    assert.deepEqual(res.missingReturnOrderCodes, ['ORD-STD-001']);
    assert.equal(res.allReturned, false);
  });
});

describe('Express Direct Return — COD & Remittance Item Breakdown Isolation', () => {
  it('separates expressReturnAmount cleanly and skips legacy COD fallback when expressReturnAmount > 0', () => {
    const expOnly = resolveRemittanceItemBreakdown({
      amount: 35000,
      codAmount: 0,
      shippingAmount: 0,
      expressReturnAmount: 35000,
    });
    assert.equal(expOnly.isLegacyItem, false);
    assert.equal(expOnly.includesCod, false);
    assert.equal(expOnly.includesShipping, false);
    assert.equal(expOnly.includesExpressReturn, true);
    assert.equal(expOnly.expressReturnAmount.toNumber(), 35000);
    assert.equal(expOnly.totalAmount.toNumber(), 35000);

    const legacy = resolveRemittanceItemBreakdown({
      amount: 180000,
      codAmount: 0,
      shippingAmount: 0,
      expressReturnAmount: 0,
    });
    assert.equal(legacy.isLegacyItem, true);
    assert.equal(legacy.includesCod, true);
    assert.equal(legacy.codAmount.toNumber(), 180000);

    const summary = summarizeRemittanceItems([
      { amount: 90000, codAmount: 0, shippingAmount: 55000, expressReturnAmount: 35000 },
      { amount: 200000, codAmount: 200000, shippingAmount: 0, expressReturnAmount: 0 },
    ]);
    assert.equal(summary.codAmount.toNumber(), 200000);
    assert.equal(summary.shippingAmount.toNumber(), 55000);
    assert.equal(summary.expressReturnAmount.toNumber(), 35000);
    assert.equal(summary.totalAmount.toNumber(), 290000);
  });
});

describe('Express Driver Handoff (Pha 1) — Prefix & Handover Isolation', () => {
  it('recognizes [NHẬN BÀN GIAO TÀI XẾ] stop and keeps un-scanned handoff Stop 1 open even when Order is OUT_FOR_DELIVERY/RETURNING', () => {
    assert.equal(
      isExpressDriverHandoffAddressSnapshot(`${EXPRESS_HANDOFF_STOP_PREFIX} Nhận từ Tài xế A`),
      true
    );
    assert.equal(
      isExpressDriverHandoffStop({
        stopType: 'PICKUP',
        facilityId: null,
        addressSnapshot: `${EXPRESS_HANDOFF_STOP_PREFIX} Nhận từ Tài xế A`,
      }),
      true
    );

    const ord = {
      id: 'ord-hnd-1',
      orderCode: 'ORD-HND-001',
      status: OrderStatus.OUT_FOR_DELIVERY,
    };
    const beforeScan: PickupStopSnapshot[] = [
      {
        id: 'hnd-s1',
        stopType: 'PICKUP',
        status: RouteStopStatus.ARRIVED,
        orderId: ord.id,
        facilityId: null,
        addressSnapshot: `${EXPRESS_HANDOFF_STOP_PREFIX} Nhận từ Tài xế A`,
        order: ord,
      },
      {
        id: 'hnd-s2',
        stopType: 'DELIVERY',
        status: RouteStopStatus.PENDING,
        orderId: ord.id,
        facilityId: null,
        addressSnapshot: '180 Đặng Văn Bi',
        order: ord,
      },
    ];

    const pickupBefore = evaluatePickupRouteHandover(beforeScan);
    assert.equal(pickupBefore.unfinishedStops.length, 1, 'Chưa quét bàn giao thì Stop 1 chưa được coi là đã lấy');
    assert.equal(pickupBefore.allHandedOver, false);

    const afterScan: PickupStopSnapshot[] = [
      { ...beforeScan[0], status: RouteStopStatus.DEPARTED },
      beforeScan[1],
    ];
    const pickupAfter = evaluatePickupRouteHandover(afterScan);
    assert.equal(pickupAfter.unfinishedStops.length, 0);
    assert.equal(pickupAfter.allHandedOver, true);
  });
});
