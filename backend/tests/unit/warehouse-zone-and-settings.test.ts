import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SettingValueType } from '@prisma/client';
import { matchFacilityZoneByAdminHierarchy } from '../../src/services/warehouse/zone-matcher.util';
import { SettingService } from '../../src/services/setting.service';
import { BadRequestException } from '../../src/middlewares/error.middleware';
import {
  isRetryableDbConcurrencyError,
  withDbRetry,
} from '../../src/services/warehouse/crate-packing.service';

const wardZones = [
  { id: 'z-rec', facilityId: 'f1', zoneCode: 'ZONE-W-REC', zoneName: 'Tiếp nhận', zoneType: 'RECEIVING' },
  { id: 'z-loc', facilityId: 'f1', zoneCode: 'ZONE-W-LOCAL', zoneName: 'Nội phường', zoneType: 'SORTING' },
  { id: 'z-disp', facilityId: 'f1', zoneCode: 'ZONE-W-PROVINCE-DISPATCH', zoneName: 'Đi kho tỉnh', zoneType: 'SHIPPING' },
  { id: 'z-ret', facilityId: 'f1', zoneCode: 'ZONE-W-RETURN', zoneName: 'Chuyển hoàn', zoneType: 'RETURN' },
];

test('matchFacilityZoneByAdminHierarchy routes intra-ward to LOCAL, inter-ward to PROVINCE-DISPATCH, and returning to RETURN', () => {
  assert.equal(
    matchFacilityZoneByAdminHierarchy(wardZones, { isIntraWard: true })?.zoneCode,
    'ZONE-W-LOCAL'
  );
  assert.equal(
    matchFacilityZoneByAdminHierarchy(wardZones, { isIntraWard: false })?.zoneCode,
    'ZONE-W-PROVINCE-DISPATCH'
  );
  assert.equal(
    matchFacilityZoneByAdminHierarchy(wardZones, { isIntraWard: true, isReturnOrder: true })?.zoneCode,
    'ZONE-W-RETURN'
  );
});

test('matchFacilityZoneByAdminHierarchy routes provincial hub and sorting center correctly', () => {
  const provZones = [
    { id: 'p-in', facilityId: 'f2', zoneCode: 'ZONE-P-INBOUND', zoneName: 'Nhập', zoneType: 'RECEIVING' },
    { id: 'p-intra', facilityId: 'f2', zoneCode: 'ZONE-P-INTRA-PROVINCE', zoneName: 'Nội tỉnh', zoneType: 'SORTING' },
    { id: 'p-inter', facilityId: 'f2', zoneCode: 'ZONE-P-INTER-HUB', zoneName: 'Liên tỉnh', zoneType: 'SHIPPING' },
  ];
  assert.equal(
    matchFacilityZoneByAdminHierarchy(provZones, { isIntraProvince: true })?.zoneCode,
    'ZONE-P-INTRA-PROVINCE'
  );
  assert.equal(
    matchFacilityZoneByAdminHierarchy(provZones, { isIntraProvince: false })?.zoneCode,
    'ZONE-P-INTER-HUB'
  );

  const scZones = [
    { id: 's-hcm', facilityId: 'f3', zoneCode: 'ZONE-S-DISPATCH-HCM', zoneName: 'HCM', zoneType: 'SHIPPING' },
    { id: 's-north', facilityId: 'f3', zoneCode: 'ZONE-S-NORTH-DISPATCH', zoneName: 'Bắc', zoneType: 'SHIPPING' },
  ];
  assert.equal(
    matchFacilityZoneByAdminHierarchy(scZones, { destProvinceCode: '79' })?.zoneCode,
    'ZONE-S-DISPATCH-HCM'
  );
  assert.equal(
    matchFacilityZoneByAdminHierarchy(scZones, { destRegionId: 2 })?.zoneCode,
    'ZONE-S-NORTH-DISPATCH'
  );
});

test('SettingService validates new warehouse crate and truck threshold ranges', () => {
  const svc = new SettingService();

  // Valid values
  assert.equal(svc.validateAndNormalizeValue('CRATE_INNER_LENGTH_CM', '60', SettingValueType.DECIMAL), '60');
  assert.equal(svc.validateAndNormalizeValue('CRATE_FILL_RATIO_FRAGILE', '0.70', SettingValueType.DECIMAL), '0.70');
  assert.equal(svc.validateAndNormalizeValue('CRATE_AUTO_SEAL_RATIO', '0.95', SettingValueType.DECIMAL), '0.95');
  assert.equal(svc.validateAndNormalizeValue('FROZEN_CRATE_MAX_OPEN_MINUTES', '15', SettingValueType.INTEGER), '15');
  assert.equal(svc.validateAndNormalizeValue('TRUCK_MIN_LOAD_RATIO', '0.80', SettingValueType.DECIMAL), '0.80');
  assert.equal(svc.validateAndNormalizeValue('CRATE_OUTER_LENGTH_CM', '64', SettingValueType.DECIMAL), '64');
  assert.equal(svc.validateAndNormalizeValue('TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT', 'true', SettingValueType.BOOLEAN), 'true');
  assert.equal(svc.validateAndNormalizeValue('TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT', 'FALSE', SettingValueType.BOOLEAN), 'false');

  // Cross-field outer >= inner validation
  assert.doesNotThrow(() =>
    svc.validateCrateOuterDimensions(
      new Map([
        ['CRATE_INNER_LENGTH_CM', 60],
        ['CRATE_OUTER_LENGTH_CM', 64],
        ['CRATE_INNER_WIDTH_CM', 40],
        ['CRATE_OUTER_WIDTH_CM', 40],
        ['CRATE_INNER_HEIGHT_CM', 35],
        ['CRATE_OUTER_HEIGHT_CM', 38],
      ])
    )
  );
  assert.throws(
    () =>
      svc.validateCrateOuterDimensions(
        new Map([
          ['CRATE_INNER_LENGTH_CM', 60],
          ['CRATE_OUTER_LENGTH_CM', 58],
        ])
      ),
    BadRequestException
  );
  assert.throws(
    () => svc.validateAndNormalizeValue('TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT', 'yes', SettingValueType.BOOLEAN),
    BadRequestException
  );

  // Invalid values
  assert.throws(
    () => svc.validateAndNormalizeValue('CRATE_MAX_WEIGHT_KG', '0', SettingValueType.DECIMAL),
    BadRequestException
  );
  assert.throws(
    () => svc.validateAndNormalizeValue('CRATE_TARE_WEIGHT_KG', '-1', SettingValueType.DECIMAL),
    BadRequestException
  );
  assert.throws(
    () => svc.validateAndNormalizeValue('CRATE_FILL_RATIO_FRAGILE', '0.05', SettingValueType.DECIMAL),
    BadRequestException
  );
  assert.throws(
    () => svc.validateAndNormalizeValue('CRATE_AUTO_SEAL_RATIO', '0.45', SettingValueType.DECIMAL),
    BadRequestException
  );
  assert.throws(
    () => svc.validateAndNormalizeValue('TRUCK_BULKY_VOLUME_RATIO', '1.2', SettingValueType.DECIMAL),
    BadRequestException
  );
  assert.throws(
    () => svc.validateAndNormalizeValue('FROZEN_CRATE_MAX_OPEN_MINUTES', '0', SettingValueType.INTEGER),
    BadRequestException
  );
});

test('withDbRetry retries up to 3 times on Postgres 40P01/40001/P2034 and fails fast on non-retryable errors', async () => {
  assert.equal(isRetryableDbConcurrencyError({ code: 'P2034' }), true);
  assert.equal(isRetryableDbConcurrencyError({ meta: { code: '40P01' } }), true);
  assert.equal(isRetryableDbConcurrencyError({ code: '40001' }), true);
  assert.equal(isRetryableDbConcurrencyError(new BadRequestException('invalid')), false);

  let attempts = 0;
  const okResult = await withDbRetry(async () => {
    attempts++;
    if (attempts < 3) {
      const err: any = new Error('deadlock detected (40P01)');
      err.code = '40P01';
      throw err;
    }
    return 'recovered';
  }, 3);
  assert.equal(okResult, 'recovered');
  assert.equal(attempts, 3);

  let nonRetryAttempts = 0;
  await assert.rejects(
    () =>
      withDbRetry(async () => {
        nonRetryAttempts++;
        throw new BadRequestException('do not retry');
      }, 3),
    BadRequestException
  );
  assert.equal(nonRetryAttempts, 1);
});
