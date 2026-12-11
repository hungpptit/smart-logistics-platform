import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OrderStatus, RouteStopStatus, RouteStopType } from '@prisma/client';
import {
  evaluateDeliveryReturnHandover,
  evaluatePickupRouteHandover,
  extractDirectExpressOrderIds,
  isDirectExpressRoute,
  PickupStopSnapshot,
} from '../../src/utils/pickup-handover.util';
import { classifyOpenStopsForIncidentStop } from '../../src/services/routing/routing.service';

function makeStop(
  id: string,
  stopType: RouteStopType | string,
  orderId: string | null,
  orderCode: string,
  orderStatus: OrderStatus,
  stopStatus: RouteStopStatus | string,
  facilityId: string | null = null
): PickupStopSnapshot {
  return {
    id,
    stopType,
    status: stopStatus,
    orderId,
    facilityId,
    order: orderId
      ? {
          id: orderId,
          orderCode,
          status: orderStatus,
        }
      : null,
  };
}

test('Isolation: batch PICKUP, batch DELIVERY, and LINEHAUL routes never trigger direct-express mode', () => {
  const batchPickup = [
    makeStop('p1', 'PICKUP', 'ord-1', 'ORD-1', OrderStatus.PICKED_UP, RouteStopStatus.DEPARTED),
    makeStop('p2', 'PICKUP', 'ord-2', 'ORD-2', OrderStatus.PICKED_UP, RouteStopStatus.DEPARTED),
  ];
  assert.equal(isDirectExpressRoute(batchPickup), false);
  assert.equal(extractDirectExpressOrderIds(batchPickup).size, 0);
  // Batch pickup STILL strictly requires warehouse handover for both orders!
  const puEval = evaluatePickupRouteHandover(batchPickup);
  assert.equal(puEval.requiredStops.length, 2);
  assert.equal(puEval.allHandedOver, false);

  const batchDelivery = [
    makeStop('d1', 'DELIVERY', 'ord-3', 'ORD-3', OrderStatus.DELIVERY_FAILED, RouteStopStatus.FAILED),
  ];
  assert.equal(isDirectExpressRoute(batchDelivery), false);
  const delEval = evaluateDeliveryReturnHandover(batchDelivery);
  assert.equal(delEval.allReturned, false);
  assert.deepEqual(delEval.missingReturnOrderCodes, ['ORD-3']);

  const linehaul = [
    makeStop('h1', 'HUB', null, 'SH-1', OrderStatus.IN_TRANSIT, RouteStopStatus.DEPARTED, 'fac-1'),
    makeStop('h2', 'HUB', null, 'SH-1', OrderStatus.IN_TRANSIT, RouteStopStatus.PENDING, 'fac-2'),
  ];
  assert.equal(isDirectExpressRoute(linehaul), false);
});

test('EXPRESS Happy Path: PICKUP DEPARTED + DELIVERY DELIVERED -> 0 warehouse scans required, completable on street', () => {
  const stops = [
    makeStop('exp-p1', 'PICKUP', 'ord-exp-1', 'ORD-EXP-1', OrderStatus.DELIVERED, RouteStopStatus.DEPARTED),
    makeStop('exp-d1', 'DELIVERY', 'ord-exp-1', 'ORD-EXP-1', OrderStatus.DELIVERED, RouteStopStatus.DEPARTED),
  ];
  assert.equal(isDirectExpressRoute(stops), true);

  const puEval = evaluatePickupRouteHandover(stops);
  assert.equal(puEval.requiredStops.length, 0);
  assert.equal(puEval.allHandedOver, true);

  const delEval = evaluateDeliveryReturnHandover(stops);
  assert.equal(delEval.requiredReturnStops.length, 0);
  assert.equal(delEval.unfinishedStops.length, 0);
  assert.equal(delEval.allReturned, true);
});

test('EXPRESS Mid-trip state: after PICKED_UP -> OUT_FOR_DELIVERY, pickup exempt & delivery still unfinished until delivered', () => {
  const stops = [
    makeStop('exp-p1', 'PICKUP', 'ord-exp-1', 'ORD-EXP-1', OrderStatus.OUT_FOR_DELIVERY, RouteStopStatus.DEPARTED),
    makeStop('exp-d1', 'DELIVERY', 'ord-exp-1', 'ORD-EXP-1', OrderStatus.OUT_FOR_DELIVERY, RouteStopStatus.ARRIVED),
  ];
  const delEval = evaluateDeliveryReturnHandover(stops);
  assert.equal(delEval.unfinishedStops.length, 1);
  assert.equal(delEval.allReturned, false);
});

test('EXPRESS PICK_FAILED at Stop 1: auto-SKIPPED Stop 2 requires 0 return scans and allows route completion', () => {
  const stops = [
    makeStop('exp-p1', 'PICKUP', 'ord-exp-2', 'ORD-EXP-2', OrderStatus.PICK_FAILED, RouteStopStatus.FAILED),
    makeStop('exp-d1', 'DELIVERY', 'ord-exp-2', 'ORD-EXP-2', OrderStatus.PICK_FAILED, RouteStopStatus.SKIPPED),
  ];

  const puEval = evaluatePickupRouteHandover(stops);
  assert.equal(puEval.requiredStops.length, 0);
  assert.equal(puEval.allHandedOver, true);

  const delEval = evaluateDeliveryReturnHandover(stops);
  assert.equal(delEval.requiredReturnStops.length, 0);
  assert.equal(delEval.unfinishedStops.length, 0);
  assert.equal(delEval.allReturned, true);
});

test('EXPRESS DELIVERY_FAILED at Stop 2: forces warehouse DELIVERY_RETURN scan, unlocks only after warehouse confirms return', () => {
  const beforeWarehouseScan = [
    makeStop('exp-p1', 'PICKUP', 'ord-exp-3', 'ORD-EXP-3', OrderStatus.DELIVERY_FAILED, RouteStopStatus.DEPARTED),
    makeStop('exp-d1', 'DELIVERY', 'ord-exp-3', 'ORD-EXP-3', OrderStatus.DELIVERY_FAILED, RouteStopStatus.FAILED),
  ];

  const puEval = evaluatePickupRouteHandover(beforeWarehouseScan);
  assert.equal(puEval.requiredStops.length, 0);
  assert.equal(puEval.allHandedOver, true);

  const delBefore = evaluateDeliveryReturnHandover(beforeWarehouseScan);
  assert.equal(delBefore.requiredReturnStops.length, 1);
  assert.deepEqual(delBefore.missingReturnOrderCodes, ['ORD-EXP-3']);
  assert.equal(delBefore.allReturned, false);

  const afterWarehouseScan = [
    makeStop('exp-p1', 'PICKUP', 'ord-exp-3', 'ORD-EXP-3', OrderStatus.DELIVERY_FAILED, RouteStopStatus.DEPARTED),
    makeStop('exp-d1', 'DELIVERY', 'ord-exp-3', 'ORD-EXP-3', OrderStatus.DELIVERY_FAILED, RouteStopStatus.DEPARTED),
  ];
  const delAfter = evaluateDeliveryReturnHandover(afterWarehouseScan);
  assert.equal(delAfter.requiredReturnStops.length, 1);
  assert.deepEqual(delAfter.missingReturnOrderCodes, []);
  assert.equal(delAfter.allReturned, true);
});

test('EXPRESS INCIDENT_STOP BEFORE pickup: closes paired DELIVERY stop cleanly without fake return-to-hub requirement', () => {
  const openStops = [
    makeStop('exp-p1', RouteStopType.PICKUP, 'ord-exp-4', 'ORD-EXP-4', OrderStatus.PICKING, RouteStopStatus.ARRIVED),
    makeStop('exp-d1', RouteStopType.DELIVERY, 'ord-exp-4', 'ORD-EXP-4', OrderStatus.PICKING, RouteStopStatus.ARRIVED),
  ];
  const classified = classifyOpenStopsForIncidentStop(openStops);
  assert.deepEqual(classified.pickupIncidentStops.map((s) => s.stopId), ['exp-p1']);
  assert.deepEqual(classified.pairedUnpickedExpressStopIds, ['exp-d1']);
  assert.equal(classified.deliveryIncidentStops.length, 0);

  const simulatedAfterStop = [
    makeStop('exp-p1', RouteStopType.PICKUP, 'ord-exp-4', 'ORD-EXP-4', OrderStatus.READY_FOR_PICKUP, RouteStopStatus.SKIPPED),
    makeStop('exp-d1', RouteStopType.DELIVERY, 'ord-exp-4', 'ORD-EXP-4', OrderStatus.READY_FOR_PICKUP, RouteStopStatus.SKIPPED),
  ];
  const puEval = evaluatePickupRouteHandover(simulatedAfterStop);
  const delEval = evaluateDeliveryReturnHandover(simulatedAfterStop);
  assert.equal(puEval.allHandedOver, true);
  assert.equal(delEval.requiredReturnStops.length, 0);
  assert.equal(delEval.allReturned, true);
});

test('EXPRESS INCIDENT_STOP AFTER pickup: blocks completion & requires warehouse QR scan for parcel on bike', () => {
  const openStops = [
    makeStop('exp-p1', RouteStopType.PICKUP, 'ord-exp-5', 'ORD-EXP-5', OrderStatus.OUT_FOR_DELIVERY, RouteStopStatus.DEPARTED),
    makeStop('exp-d1', RouteStopType.DELIVERY, 'ord-exp-5', 'ORD-EXP-5', OrderStatus.OUT_FOR_DELIVERY, RouteStopStatus.ARRIVED),
  ];
  const classified = classifyOpenStopsForIncidentStop(openStops);
  assert.equal(classified.pickupIncidentStops.length, 0);
  assert.equal(classified.pairedUnpickedExpressStopIds.length, 0);
  assert.deepEqual(classified.deliveryIncidentStops.map((s) => s.stopId), ['exp-d1']);

  const simulatedAfterStop = [
    makeStop('exp-p1', RouteStopType.PICKUP, 'ord-exp-5', 'ORD-EXP-5', OrderStatus.OUT_FOR_DELIVERY, RouteStopStatus.DEPARTED),
    makeStop('exp-d1', RouteStopType.DELIVERY, 'ord-exp-5', 'ORD-EXP-5', OrderStatus.OUT_FOR_DELIVERY, RouteStopStatus.SKIPPED),
  ];
  const delEval = evaluateDeliveryReturnHandover(simulatedAfterStop);
  assert.equal(delEval.requiredReturnStops.length, 1);
  assert.deepEqual(delEval.missingReturnOrderCodes, ['ORD-EXP-5']);
  assert.equal(delEval.allReturned, false);
});
