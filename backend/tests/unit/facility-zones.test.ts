import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDefaultZonesForFacility } from '../../src/utils/facility-zones.util';

test('getDefaultZonesForFacility returns 4 standard ward zones including RECEIVING for ward/micro hubs', () => {
  const zones = getDefaultZonesForFacility('WARD_STATION', 'FAC-000055', 'Hub EaKar');
  assert.equal(zones.length, 4);
  assert.equal(zones.some((z) => z.zoneType === 'RECEIVING' && z.zoneCode === 'ZONE-W-REC'), true);
  assert.equal(zones.some((z) => z.zoneCode === 'ZONE-W-LOCAL'), true);
  assert.equal(zones.some((z) => z.zoneCode === 'ZONE-W-PROVINCE-DISPATCH'), true);
  assert.equal(zones.some((z) => z.zoneCode === 'ZONE-W-RETURN'), true);
});

test('getDefaultZonesForFacility returns 4 provincial hub zones including ZONE-P-INBOUND', () => {
  const zones = getDefaultZonesForFacility('PROVINCIAL_HUB', 'FAC-HUB-PROV-66', 'Kho Đắk Lắk');
  assert.equal(zones.length, 4);
  assert.equal(zones.some((z) => z.zoneType === 'RECEIVING' && z.zoneCode === 'ZONE-P-INBOUND'), true);
});

test('getDefaultZonesForFacility returns sorting center zones including RECEIVING', () => {
  const southZones = getDefaultZonesForFacility('SORTING_CENTER', 'FAC-SC-SOUTH', 'Tổng Kho Miền Nam');
  assert.equal(southZones.some((z) => z.zoneType === 'RECEIVING' && z.zoneCode === 'ZONE-S-UNLOADING'), true);
  assert.ok(southZones.length >= 5);
});
