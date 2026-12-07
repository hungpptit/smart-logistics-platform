import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OrderStatus, RouteStopStatus } from '@prisma/client';
import {
  evaluateDeliveryReturnHandover,
  evaluatePickupRouteHandover,
  isIncidentSkippedStop,
  PickupStopSnapshot,
} from '../../src/utils/pickup-handover.util';

function makePickupStop(
  id: string,
  orderCode: string,
  orderStatus: OrderStatus,
  stopStatus: RouteStopStatus | string = RouteStopStatus.DEPARTED,
  facilityId: string | null = null
): PickupStopSnapshot {
  return {
    id,
    stopType: 'PICKUP',
    status: stopStatus,
    orderId: `ord-${id}`,
    facilityId,
    order: {
      id: `ord-${id}`,
      orderCode,
      status: orderStatus,
    },
  };
}

function makeDeliveryStop(
  id: string,
  orderCode: string,
  orderStatus: OrderStatus,
  stopStatus: RouteStopStatus | string = RouteStopStatus.PENDING,
  facilityId: string | null = null
): PickupStopSnapshot {
  return {
    id,
    stopType: 'DELIVERY',
    status: stopStatus,
    orderId: `ord-${id}`,
    facilityId,
    order: {
      id: `ord-${id}`,
      orderCode,
      status: orderStatus,
    },
  };
}

test('PICKUP: 1 order PICK_FAILED -> exempt from warehouse handover (requiredStops = 0, allHandedOver = true)', () => {
  const res = evaluatePickupRouteHandover([
    makePickupStop('1', 'ORD-PU-FAIL-1', OrderStatus.PICK_FAILED, RouteStopStatus.FAILED),
  ]);

  assert.equal(res.pickupStops.length, 1);
  assert.equal(res.exemptStops.length, 1);
  assert.equal(res.requiredStops.length, 0);
  assert.equal(res.unfinishedStops.length, 0);
  assert.deepEqual(res.missingOrderCodes, []);
  assert.equal(res.allHandedOver, true);
});

test('PICKUP cross-route regression: old stop FAILED stays exempt even when order is reassigned (PICKUP_ASSIGNED on new route)', () => {
  const res = evaluatePickupRouteHandover([
    makePickupStop('1', 'ORD-2070000001', OrderStatus.PICKUP_ASSIGNED, RouteStopStatus.FAILED),
  ]);

  assert.equal(res.exemptStops.length, 1);
  assert.equal(res.requiredStops.length, 0);
  assert.equal(res.unfinishedStops.length, 0);
  assert.deepEqual(res.missingOrderCodes, []);
  assert.equal(res.allHandedOver, true);
});

test('PICKUP mixed 2 orders: 1 PICKED_UP + 1 PICK_FAILED -> only PICKED_UP requires warehouse scan (0/1)', () => {
  const res = evaluatePickupRouteHandover([
    makePickupStop('1', 'ORD-PU-OK', OrderStatus.PICKED_UP, RouteStopStatus.DEPARTED),
    makePickupStop('2', 'ORD-PU-FAIL', OrderStatus.PICK_FAILED, RouteStopStatus.FAILED),
  ]);

  assert.equal(res.exemptStops.length, 1);
  assert.equal(res.requiredStops.length, 1);
  assert.equal(res.handedOverStops.length, 0);
  assert.deepEqual(res.missingOrderCodes, ['ORD-PU-OK']);
  assert.equal(res.allHandedOver, false);

  const afterScan = evaluatePickupRouteHandover([
    makePickupStop('1', 'ORD-PU-OK', OrderStatus.AT_HUB, RouteStopStatus.DEPARTED),
    makePickupStop('2', 'ORD-PU-FAIL', OrderStatus.PICK_FAILED, RouteStopStatus.FAILED),
  ]);
  assert.equal(afterScan.requiredStops.length, 1);
  assert.equal(afterScan.handedOverStops.length, 1);
  assert.deepEqual(afterScan.missingOrderCodes, []);
  assert.equal(afterScan.allHandedOver, true);
});

test('DELIVERY: 100% DELIVERED -> no return scan required (requiredReturnStops = 0, allReturned = true)', () => {
  const res = evaluateDeliveryReturnHandover([
    makeDeliveryStop('1', 'ORD-DEL-1', OrderStatus.DELIVERED, RouteStopStatus.DEPARTED),
    makeDeliveryStop('2', 'ORD-DEL-2', OrderStatus.DELIVERED, RouteStopStatus.DEPARTED),
  ]);

  assert.equal(res.deliveryStops.length, 2);
  assert.equal(res.unfinishedStops.length, 0);
  assert.equal(res.requiredReturnStops.length, 0);
  assert.deepEqual(res.missingReturnOrderCodes, []);
  assert.equal(res.allReturned, true);
});

test('DELIVERY mixed 2 orders: 1 DELIVERED + 1 DELIVERY_FAILED (FAILED) -> requires return only for failed order', () => {
  const beforeScan = evaluateDeliveryReturnHandover([
    makeDeliveryStop('1', 'ORD-DEL-OK', OrderStatus.DELIVERED, RouteStopStatus.DEPARTED),
    makeDeliveryStop('2', 'ORD-DEL-FAIL', OrderStatus.DELIVERY_FAILED, RouteStopStatus.FAILED),
  ]);

  assert.equal(beforeScan.unfinishedStops.length, 0);
  assert.equal(beforeScan.requiredReturnStops.length, 1);
  assert.equal(beforeScan.returnedStops.length, 0);
  assert.deepEqual(beforeScan.missingReturnOrderCodes, ['ORD-DEL-FAIL']);
  assert.equal(beforeScan.allFieldDone, true);
  assert.equal(beforeScan.allReturned, false);

  // Sau khi kho quét nhận lại kiện hoàn -> stop.status = DEPARTED, order.status vẫn là DELIVERY_FAILED
  const afterScan = evaluateDeliveryReturnHandover([
    makeDeliveryStop('1', 'ORD-DEL-OK', OrderStatus.DELIVERED, RouteStopStatus.DEPARTED),
    makeDeliveryStop('2', 'ORD-DEL-FAIL', OrderStatus.DELIVERY_FAILED, RouteStopStatus.DEPARTED),
  ]);

  assert.equal(afterScan.requiredReturnStops.length, 1);
  assert.equal(afterScan.returnedStops.length, 1);
  assert.deepEqual(afterScan.missingReturnOrderCodes, []);
  assert.equal(afterScan.allReturned, true);
});

test('DELIVERY mixed with unfinished PENDING stop -> allFieldDone = false, allReturned = false', () => {
  const res = evaluateDeliveryReturnHandover([
    makeDeliveryStop('1', 'ORD-DEL-FAIL', OrderStatus.DELIVERY_FAILED, RouteStopStatus.FAILED),
    makeDeliveryStop('2', 'ORD-DEL-WAIT', OrderStatus.OUT_FOR_DELIVERY, RouteStopStatus.PENDING),
  ]);

  assert.equal(res.unfinishedStops.length, 1);
  assert.deepEqual(res.unfinishedOrderCodes, ['ORD-DEL-WAIT']);
  assert.deepEqual(res.missingReturnOrderCodes, ['ORD-DEL-FAIL']);
  assert.equal(res.allFieldDone, false);
  assert.equal(res.allReturned, false);
});

test('LINEHAUL stops (facilityId != null) are completely ignored by both pickup and delivery helpers', () => {
  const linehaulPickup = makePickupStop(
    'lh-1',
    'ORD-LH-1',
    OrderStatus.IN_TRANSIT,
    RouteStopStatus.PENDING,
    'fac-hub-1'
  );
  const linehaulDelivery = makeDeliveryStop(
    'lh-2',
    'ORD-LH-2',
    OrderStatus.DELIVERY_FAILED,
    RouteStopStatus.FAILED,
    'fac-hub-2'
  );

  const pickupEval = evaluatePickupRouteHandover([linehaulPickup, linehaulDelivery]);
  const deliveryEval = evaluateDeliveryReturnHandover([linehaulPickup, linehaulDelivery]);

  assert.equal(pickupEval.pickupStops.length, 0);
  assert.equal(pickupEval.requiredStops.length, 0);
  assert.equal(deliveryEval.deliveryStops.length, 0);
  assert.equal(deliveryEval.requiredReturnStops.length, 0);
});

test('isIncidentSkippedStop truth-table (must match Frontend & Mobile identically)', () => {
  const cases: Array<{
    stopStatus: string | null | undefined;
    orderStatus: string | null | undefined;
    expected: boolean;
  }> = [
    { stopStatus: 'SKIPPED', orderStatus: 'READY_FOR_PICKUP', expected: true },
    { stopStatus: 'SKIPPED', orderStatus: 'PICKUP_ASSIGNED', expected: true },
    { stopStatus: 'SKIPPED', orderStatus: 'PICKING', expected: true },
    { stopStatus: 'SKIPPED', orderStatus: 'OUT_FOR_DELIVERY', expected: true },
    { stopStatus: 'SKIPPED', orderStatus: 'READY_FOR_DISPATCH', expected: true },
    { stopStatus: 'SKIPPED', orderStatus: 'AT_HUB', expected: true },
    { stopStatus: 'skipped', orderStatus: 'out_for_delivery', expected: true },
    { stopStatus: 'SKIPPED', orderStatus: 'CANCELLED', expected: false },
    { stopStatus: 'SKIPPED', orderStatus: 'cancelled', expected: false },
    { stopStatus: 'SKIPPED', orderStatus: null, expected: true },
    { stopStatus: 'PENDING', orderStatus: 'OUT_FOR_DELIVERY', expected: false },
    { stopStatus: 'ARRIVED', orderStatus: 'PICKUP_ASSIGNED', expected: false },
    { stopStatus: 'DEPARTED', orderStatus: 'DELIVERED', expected: false },
    { stopStatus: 'FAILED', orderStatus: 'DELIVERY_FAILED', expected: false },
    { stopStatus: null, orderStatus: 'READY_FOR_PICKUP', expected: false },
  ];

  for (const tc of cases) {
    assert.equal(
      isIncidentSkippedStop(tc.stopStatus, tc.orderStatus),
      tc.expected,
      `Mismatch for stopStatus=${String(tc.stopStatus)}, orderStatus=${String(tc.orderStatus)}`
    );
  }
});

test('Case 1 PICKUP (10 orders): 5 PICKED_UP + 2 PICK_FAILED + 3 SKIPPED (READY_FOR_PICKUP) -> warehouse scans only 5', () => {
  const makeCase1Stops = (pickedStatus: OrderStatus, skippedOrderStatus: OrderStatus) => [
    ...Array.from({ length: 5 }, (_, i) =>
      makePickupStop(`p-${i + 1}`, `ORD-PU-${i + 1}`, pickedStatus, RouteStopStatus.DEPARTED)
    ),
    ...Array.from({ length: 2 }, (_, i) =>
      makePickupStop(`f-${i + 1}`, `ORD-PU-FAIL-${i + 1}`, OrderStatus.PICK_FAILED, RouteStopStatus.FAILED)
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      makePickupStop(`s-${i + 1}`, `ORD-PU-SKIP-${i + 1}`, skippedOrderStatus, RouteStopStatus.SKIPPED)
    ),
  ];

  const beforeScan = evaluatePickupRouteHandover(
    makeCase1Stops(OrderStatus.PICKED_UP, OrderStatus.READY_FOR_PICKUP)
  );
  assert.equal(beforeScan.pickupStops.length, 10);
  assert.equal(beforeScan.exemptStops.length, 5);
  assert.equal(beforeScan.requiredStops.length, 5);
  assert.equal(beforeScan.unfinishedStops.length, 0);
  assert.equal(beforeScan.handedOverStops.length, 0);
  assert.deepEqual(beforeScan.missingOrderCodes, [
    'ORD-PU-1',
    'ORD-PU-2',
    'ORD-PU-3',
    'ORD-PU-4',
    'ORD-PU-5',
  ]);
  assert.equal(beforeScan.allHandedOver, false);

  // Even if the 3 skipped orders are reassigned to another driver (PICKUP_ASSIGNED) before RT-OLD finishes
  const afterReassignedWhileInProgress = evaluatePickupRouteHandover(
    makeCase1Stops(OrderStatus.AT_HUB, OrderStatus.PICKUP_ASSIGNED)
  );
  assert.equal(afterReassignedWhileInProgress.exemptStops.length, 5);
  assert.equal(afterReassignedWhileInProgress.requiredStops.length, 5);
  assert.equal(afterReassignedWhileInProgress.handedOverStops.length, 5);
  assert.deepEqual(afterReassignedWhileInProgress.missingOrderCodes, []);
  assert.equal(afterReassignedWhileInProgress.allHandedOver, true);
});

test('Case 1 edge PICKUP (0 picked): 0 PICKED_UP + 2 PICK_FAILED + 8 SKIPPED -> requiredStops = 0, allHandedOver = true', () => {
  const res = evaluatePickupRouteHandover([
    ...Array.from({ length: 2 }, (_, i) =>
      makePickupStop(`f-${i + 1}`, `ORD-PU-FAIL-${i + 1}`, OrderStatus.PICK_FAILED, RouteStopStatus.FAILED)
    ),
    ...Array.from({ length: 8 }, (_, i) =>
      makePickupStop(`s-${i + 1}`, `ORD-PU-SKIP-${i + 1}`, OrderStatus.READY_FOR_PICKUP, RouteStopStatus.SKIPPED)
    ),
  ]);

  assert.equal(res.exemptStops.length, 10);
  assert.equal(res.requiredStops.length, 0);
  assert.equal(res.unfinishedStops.length, 0);
  assert.equal(res.allHandedOver, true);
});

test('Case 2 DELIVERY (10 orders): 5 DELIVERED + 2 DELIVERY_FAILED + 3 SKIPPED (OUT_FOR_DELIVERY) -> requires 5 return scans', () => {
  const beforeScan = evaluateDeliveryReturnHandover([
    ...Array.from({ length: 5 }, (_, i) =>
      makeDeliveryStop(`d-${i + 1}`, `ORD-DEL-${i + 1}`, OrderStatus.DELIVERED, RouteStopStatus.DEPARTED)
    ),
    ...Array.from({ length: 2 }, (_, i) =>
      makeDeliveryStop(`f-${i + 1}`, `ORD-DEL-FAIL-${i + 1}`, OrderStatus.DELIVERY_FAILED, RouteStopStatus.FAILED)
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      makeDeliveryStop(`s-${i + 1}`, `ORD-DEL-INC-${i + 1}`, OrderStatus.OUT_FOR_DELIVERY, RouteStopStatus.SKIPPED)
    ),
  ]);

  assert.equal(beforeScan.deliveryStops.length, 10);
  assert.equal(beforeScan.unfinishedStops.length, 0);
  assert.equal(beforeScan.requiredReturnStops.length, 5);
  assert.equal(beforeScan.returnedStops.length, 0);
  assert.deepEqual(beforeScan.missingReturnOrderCodes, [
    'ORD-DEL-FAIL-1',
    'ORD-DEL-FAIL-2',
    'ORD-DEL-INC-1',
    'ORD-DEL-INC-2',
    'ORD-DEL-INC-3',
  ]);
  assert.equal(beforeScan.allFieldDone, true);
  assert.equal(beforeScan.allReturned, false);

  // Kho quét xong 3 kiện sự cố về AT_HUB, còn 2 kiện DELIVERY_FAILED chưa quét
  const midScan = evaluateDeliveryReturnHandover([
    ...Array.from({ length: 5 }, (_, i) =>
      makeDeliveryStop(`d-${i + 1}`, `ORD-DEL-${i + 1}`, OrderStatus.DELIVERED, RouteStopStatus.DEPARTED)
    ),
    ...Array.from({ length: 2 }, (_, i) =>
      makeDeliveryStop(`f-${i + 1}`, `ORD-DEL-FAIL-${i + 1}`, OrderStatus.DELIVERY_FAILED, RouteStopStatus.FAILED)
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      makeDeliveryStop(`s-${i + 1}`, `ORD-DEL-INC-${i + 1}`, OrderStatus.AT_HUB, RouteStopStatus.DEPARTED)
    ),
  ]);
  assert.equal(midScan.requiredReturnStops.length, 5);
  assert.equal(midScan.returnedStops.length, 3);
  assert.deepEqual(midScan.missingReturnOrderCodes, ['ORD-DEL-FAIL-1', 'ORD-DEL-FAIL-2']);
  assert.equal(midScan.allReturned, false);

  // Kho quét nốt 2 kiện DELIVERY_FAILED -> đủ 5/5 -> allReturned = true
  const afterFullScan = evaluateDeliveryReturnHandover([
    ...Array.from({ length: 5 }, (_, i) =>
      makeDeliveryStop(`d-${i + 1}`, `ORD-DEL-${i + 1}`, OrderStatus.DELIVERED, RouteStopStatus.DEPARTED)
    ),
    ...Array.from({ length: 2 }, (_, i) =>
      makeDeliveryStop(`f-${i + 1}`, `ORD-DEL-FAIL-${i + 1}`, OrderStatus.DELIVERY_FAILED, RouteStopStatus.DEPARTED)
    ),
    ...Array.from({ length: 3 }, (_, i) =>
      makeDeliveryStop(`s-${i + 1}`, `ORD-DEL-INC-${i + 1}`, OrderStatus.AT_HUB, RouteStopStatus.DEPARTED)
    ),
  ]);
  assert.equal(afterFullScan.requiredReturnStops.length, 5);
  assert.equal(afterFullScan.returnedStops.length, 5);
  assert.deepEqual(afterFullScan.missingReturnOrderCodes, []);
  assert.equal(afterFullScan.allReturned, true);
});

test('Case 2 edge DELIVERY (10/10 incident stops): 0 DELIVERED + 0 DELIVERY_FAILED + 10 SKIPPED -> all 10 must return to AT_HUB', () => {
  const beforeScan = evaluateDeliveryReturnHandover(
    Array.from({ length: 10 }, (_, i) =>
      makeDeliveryStop(`s-${i + 1}`, `ORD-ALL-INC-${i + 1}`, OrderStatus.OUT_FOR_DELIVERY, RouteStopStatus.SKIPPED)
    )
  );
  assert.equal(beforeScan.requiredReturnStops.length, 10);
  assert.equal(beforeScan.returnedStops.length, 0);
  assert.equal(beforeScan.unfinishedStops.length, 0);
  assert.equal(beforeScan.allReturned, false);

  const afterScan = evaluateDeliveryReturnHandover(
    Array.from({ length: 10 }, (_, i) =>
      makeDeliveryStop(`s-${i + 1}`, `ORD-ALL-INC-${i + 1}`, OrderStatus.AT_HUB, RouteStopStatus.DEPARTED)
    )
  );
  assert.equal(afterScan.requiredReturnStops.length, 10);
  assert.equal(afterScan.returnedStops.length, 10);
  assert.deepEqual(afterScan.missingReturnOrderCodes, []);
  assert.equal(afterScan.allReturned, true);
});

test('SKIPPED + CANCELLED stop is treated as customer cancellation, NOT driver incident return', () => {
  const res = evaluateDeliveryReturnHandover([
    makeDeliveryStop('1', 'ORD-DEL-OK', OrderStatus.DELIVERED, RouteStopStatus.DEPARTED),
    makeDeliveryStop('2', 'ORD-CUST-CANCEL', OrderStatus.CANCELLED, RouteStopStatus.SKIPPED),
  ]);

  assert.equal(res.requiredReturnStops.length, 0);
  assert.equal(res.unfinishedStops.length, 0);
  assert.deepEqual(res.missingReturnOrderCodes, []);
  assert.equal(res.allReturned, true);
});
