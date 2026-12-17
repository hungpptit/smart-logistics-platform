import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatWarehouseErrorMessage,
  WarehouseMessageErrorCode,
  WarehouseMessages,
} from '../../src/services/warehouse/warehouse-messages';

const FORBIDDEN_PATTERNS = [
  /\[/,
  /\]/,
  /\bOVERWEIGHT\b/,
  /\bOVERVOLUME\b/,
  /\bOVERSIZED\b/,
  /\bTOTE_NOT_SEALED\b/,
  /\bTOTE_ALREADY_LOADED\b/,
  /\bREFRIGERATION_REQUIRED\b/,
  /\bDRY_CARGO_ON_REFRIGERATED_VEHICLE\b/,
  /\bPACKING_EXCEPTION\b/,
  /\bUNDERLOAD_CONFIRM_REQUIRED\b/,
  /\bTRUCK_LOAD_BLOCKED\b/,
  /\bHTTP\b/,
  /\b422\b/,
  /\b409\b/,
  /\bSEALED\b/,
  /\bLOADED\b/,
  /\bOPEN\b/,
];

function assertCleanMessage(label: string, text: string) {
  assert.ok(text.trim().length > 0, `${label}: message must not be empty`);
  for (const re of FORBIDDEN_PATTERNS) {
    assert.equal(
      re.test(text),
      false,
      `${label}: message "${text}" matched forbidden pattern ${re}`
    );
  }
}

test('formatWarehouseErrorMessage never exposes technical codes or square brackets', () => {
  const codes: WarehouseMessageErrorCode[] = [
    'NOT_FOUND',
    'MISSING_WEIGHT',
    'MISSING_DIMENSIONS',
    'OVERWEIGHT',
    'OVERSIZED',
    'OVERVOLUME',
    'REFRIGERATION_REQUIRED',
    'DRY_CARGO_ON_REFRIGERATED_VEHICLE',
    'TOTE_NOT_SEALED',
    'TOTE_ALREADY_LOADED',
    'TOTE_NOT_LOADED_ON_SHIPMENT',
    'UNLOAD_BLOCKED_AFTER_DISPATCH',
    'UNLOAD_UNAUTHORIZED',
    'TOTE_NOT_FOUND',
    'TOTE_EMPTY',
    'UNDERLOAD_CONFIRM_REQUIRED',
    'TRUCK_LOAD_BLOCKED',
    'PACKING_EXCEPTION',
    'UNKNOWN_ERROR',
  ];

  for (const code of codes) {
    const res = formatWarehouseErrorMessage(code, {
      shortCode: 'TH-001',
      rawCode: 'ORD-TEST-001',
      storageType: 'NORMAL',
      weightKg: 28,
      maxWeightKg: 25,
      lengthCm: 75,
      widthCm: 50,
      heightCm: 40,
      innerLengthCm: 60,
      innerWidthCm: 40,
      innerHeightCm: 35,
      projectedWeightKg: 36,
      vehicleMaxWeightKg: 35,
      weightRatio: 1.03,
      projectedVolumeM3: 1.2,
      vehicleMaxVolumeM3: 1.0,
      volumeRatio: 1.2,
      minLoadRatio: 0.8,
      missingWeightKg: 10,
    });
    assertCleanMessage(code, res.message);
  }

  // Crate overweight (no vehicleMaxWeightKg / shortCode)
  const crateOverweight = formatWarehouseErrorMessage('OVERWEIGHT', {
    weightKg: 28,
    maxWeightKg: 25,
  });
  assertCleanMessage('CRATE_OVERWEIGHT', crateOverweight.message);
  assert.ok(crateOverweight.message.includes('25 kg'));
});

test('WarehouseMessages helpers format clean Vietnamese and group skipped totes into 1 line', () => {
  const samples = [
    WarehouseMessages.sortInstruction('TH-001'),
    WarehouseMessages.alreadyInCrate('TH-001'),
    WarehouseMessages.crateAutoSealed('DV-001'),
    WarehouseMessages.crateManualSealed('DL-001'),
    WarehouseMessages.crateSealedAlreadyLoaded('TH-001'),
    WarehouseMessages.packageLockedInCrate('TH-001', 'SEALED'),
    WarehouseMessages.packageLockedInCrate('TH-001', 'LOADED'),
    WarehouseMessages.frozenCrateOverdue('DL-001', 15),
    WarehouseMessages.truckWeightUnconfigured(),
    WarehouseMessages.truckOverweightDispatch(),
    WarehouseMessages.truckOvervolumeDispatch(),
    WarehouseMessages.truckFrozenNeedsRefrigeratedDispatch(['DL-001']),
    WarehouseMessages.truckDryOnRefrigeratedDispatch(['TH-001', 'DV-001']),
    WarehouseMessages.truckBulkyWarning(0.96, 0.3),
    WarehouseMessages.truckUnderloadWarning({
      weightRatio: 0.73,
      minLoadRatio: 0.8,
      missingWeightKg: 3,
      suggestedPlate: '51C-123.45',
      suggestedMaxWeightKg: 500,
    }),
    WarehouseMessages.loadToteSuccess('TH-001', 0.73),
    WarehouseMessages.unloadToteSuccess('TH-001', 0, true),
    WarehouseMessages.unloadToteSuccess('TH-001', 2, false),
    WarehouseMessages.dispatchSuccess('SHP-LH-26130052'),
  ];

  samples.forEach((msg, idx) => assertCleanMessage(`sample_${idx}`, msg));

  const grouped = WarehouseMessages.autoLoadSkippedSummary([
    { shortCode: 'TH-001', reasonCode: 'OVERWEIGHT' },
    { shortCode: 'DL-001', reasonCode: 'REFRIGERATION_REQUIRED' },
    { shortCode: 'DV-001', reasonCode: 'DRY_CARGO_ON_REFRIGERATED_VEHICLE' },
  ]);
  assert.equal(
    grouped,
    '3 sọt không được nạp thêm: TH-001 (xe đã đủ tải), DL-001 (cần xe lạnh), DV-001 (xe lạnh chỉ chở hàng đông lạnh).'
  );
  assertCleanMessage('grouped_skipped', grouped!);
});
