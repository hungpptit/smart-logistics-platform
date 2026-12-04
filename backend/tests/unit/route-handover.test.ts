import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OrderStatus, RouteStopStatus } from '@prisma/client';
import {
  evaluateDeliveryReturnHandover,
  evaluatePickupRouteHandover,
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
