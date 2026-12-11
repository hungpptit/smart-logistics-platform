import test from 'node:test';
import assert from 'node:assert/strict';
import { ShipmentStatus } from '@prisma/client';
import { evaluateShipmentScanGuard } from '../../src/services/warehouse/shipment-scan-guard.util';

const SHIPMENT_A_TO_C = {
  shipmentCode: 'SHP-LH-26120001',
  status: ShipmentStatus.ASSIGNED,
  originFacilityId: 'fac-a',
  destinationFacilityId: 'fac-c',
  originFacilityName: 'Kho A',
  destinationFacilityName: 'Kho C',
};

const STOPS_MULTI_HUB = [
  { facilityId: 'fac-a', stopType: 'PICKUP', sequence: 1, status: 'DEPARTED' },
  { facilityId: 'fac-b', stopType: 'PICKUP', sequence: 2, status: 'PENDING' },
  { facilityId: 'fac-c', stopType: 'DELIVERY', sequence: 3, status: 'PENDING' },
];

test('evaluateShipmentScanGuard blocks ASSIGNED shipment scanned at Nhập kho and guides switch to Xuất kho', () => {
  const res = evaluateShipmentScanGuard({
    targetStatus: ShipmentStatus.AT_HUB,
    shipment: { ...SHIPMENT_A_TO_C, status: ShipmentStatus.ASSIGNED },
    routeStops: [{ facilityId: 'fac-a', stopType: 'PICKUP', sequence: 1, status: 'PENDING' }],
    actorFacility: { id: 'fac-a', facilityName: 'Kho A' },
  });

  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.errorCode, 'WRONG_MODE_USE_DISPATCH');
  }
});

test('evaluateShipmentScanGuard blocks destination facility scanned at Xuất kho and guides switch to Nhập kho', () => {
  const res = evaluateShipmentScanGuard({
    targetStatus: ShipmentStatus.IN_TRANSIT,
    shipment: { ...SHIPMENT_A_TO_C, status: ShipmentStatus.IN_TRANSIT },
    routeStops: STOPS_MULTI_HUB,
    actorFacility: { id: 'fac-c', facilityName: 'Kho C' },
  });

  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.errorCode, 'WRONG_MODE_USE_INBOUND');
  }
});

test('evaluateShipmentScanGuard blocks facility NOT in shipment route', () => {
  const res = evaluateShipmentScanGuard({
    targetStatus: ShipmentStatus.AT_HUB,
    shipment: { ...SHIPMENT_A_TO_C, status: ShipmentStatus.IN_TRANSIT },
    routeStops: STOPS_MULTI_HUB,
    actorFacility: { id: 'fac-unrelated', facilityName: 'Kho D Lạ' },
  });

  assert.equal(res.allowed, false);
  if (!res.allowed) {
    assert.equal(res.errorCode, 'WRONG_FACILITY_NOT_IN_ROUTE');
  }
});

test('evaluateShipmentScanGuard allows intermediate PICKUP hub on multi-hub route to Nhập kho and then Xuất kho', () => {
  // 1. Truck IN_TRANSIT arrives at Kho B (seq 2 PICKUP) -> Nhập kho (AT_HUB) allowed
  const inboundAtB = evaluateShipmentScanGuard({
    targetStatus: ShipmentStatus.AT_HUB,
    shipment: { ...SHIPMENT_A_TO_C, status: ShipmentStatus.IN_TRANSIT },
    routeStops: STOPS_MULTI_HUB,
    actorFacility: { id: 'fac-b', facilityName: 'Kho B' },
  });
  assert.equal(inboundAtB.allowed, true);

  // 2. After loading more totes at Kho B (stop seq 2 status = ARRIVED), Kho B clicks Xuất kho (IN_TRANSIT) -> allowed
  const dispatchFromB = evaluateShipmentScanGuard({
    targetStatus: ShipmentStatus.IN_TRANSIT,
    shipment: { ...SHIPMENT_A_TO_C, status: ShipmentStatus.AT_HUB },
    routeStops: [
      { facilityId: 'fac-a', stopType: 'PICKUP', sequence: 1, status: 'DEPARTED' },
      { facilityId: 'fac-b', stopType: 'PICKUP', sequence: 2, status: 'ARRIVED' },
      { facilityId: 'fac-c', stopType: 'DELIVERY', sequence: 3, status: 'PENDING' },
    ],
    actorFacility: { id: 'fac-b', facilityName: 'Kho B' },
  });
  assert.equal(dispatchFromB.allowed, true);

  // 3. Re-scanning Nhập kho at Kho B while already ARRIVED at Kho B -> prompts switch to Xuất kho
  const repeatInboundAtB = evaluateShipmentScanGuard({
    targetStatus: ShipmentStatus.AT_HUB,
    shipment: { ...SHIPMENT_A_TO_C, status: ShipmentStatus.AT_HUB },
    routeStops: [
      { facilityId: 'fac-a', stopType: 'PICKUP', sequence: 1, status: 'DEPARTED' },
      { facilityId: 'fac-b', stopType: 'PICKUP', sequence: 2, status: 'ARRIVED' },
      { facilityId: 'fac-c', stopType: 'DELIVERY', sequence: 3, status: 'PENDING' },
    ],
    actorFacility: { id: 'fac-b', facilityName: 'Kho B' },
  });
  assert.equal(repeatInboundAtB.allowed, false);
  if (!repeatInboundAtB.allowed) {
    assert.equal(repeatInboundAtB.errorCode, 'WRONG_MODE_USE_DISPATCH');
  }

  // 4. Premature Nhập kho at Kho C while truck is still ARRIVED at intermediate Kho B -> blocked with ALREADY_AT_HUB
  const prematureInboundAtC = evaluateShipmentScanGuard({
    targetStatus: ShipmentStatus.AT_HUB,
    shipment: { ...SHIPMENT_A_TO_C, status: ShipmentStatus.AT_HUB },
    routeStops: [
      { facilityId: 'fac-a', stopType: 'PICKUP', sequence: 1, status: 'DEPARTED' },
      { facilityId: 'fac-b', stopType: 'PICKUP', sequence: 2, status: 'ARRIVED' },
      { facilityId: 'fac-c', stopType: 'DELIVERY', sequence: 3, status: 'PENDING' },
    ],
    actorFacility: { id: 'fac-c', facilityName: 'Kho C' },
  });
  assert.equal(prematureInboundAtC.allowed, false);
  if (!prematureInboundAtC.allowed) {
    assert.equal(prematureInboundAtC.errorCode, 'ALREADY_AT_HUB');
  }
});

test('evaluateShipmentScanGuard allows unbound ADMIN to dispatch ASSIGNED and receive IN_TRANSIT without false facility block', () => {
  const dispatchAdmin = evaluateShipmentScanGuard({
    targetStatus: ShipmentStatus.IN_TRANSIT,
    shipment: { ...SHIPMENT_A_TO_C, status: ShipmentStatus.ASSIGNED },
    routeStops: [{ facilityId: 'fac-a', stopType: 'PICKUP', sequence: 1, status: 'PENDING' }],
    actorFacility: null,
  });
  assert.equal(dispatchAdmin.allowed, true);

  const inboundAdmin = evaluateShipmentScanGuard({
    targetStatus: ShipmentStatus.AT_HUB,
    shipment: { ...SHIPMENT_A_TO_C, status: ShipmentStatus.IN_TRANSIT },
    routeStops: STOPS_MULTI_HUB,
    actorFacility: null,
  });
  assert.equal(inboundAdmin.allowed, true);
});
