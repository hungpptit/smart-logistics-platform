import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CandidateVehicleInput,
  DEFAULT_TRUCK_LOAD_CONFIG,
  TruckToteInput,
  TruckVehicleInput,
} from '../../src/services/warehouse/packing.types';
import {
  evaluateTruckLoad,
  suggestTruckLoadingOrder,
  validateAddToteToTruck,
} from '../../src/services/warehouse/truck-load.engine';

test('79% truck load triggers underload warning with missing kg and smaller vehicle suggestion', () => {
  const vehicle: TruckVehicleInput = {
    vehicleId: 'v-1000',
    vehicleCode: 'TRK-01',
    plateNumber: '51C-111.11',
    maxWeightKg: 1000,
    maxVolumeM3: 10,
    isRefrigerated: false,
  };

  // Total loaded weight = goods (775) + tare (15) = 790 kg -> 79% (< 80%, missing ~10 kg)
  const loadedTotes: TruckToteInput[] = [
    {
      toteId: 't1',
      toteCode: 'F1-Z1-TH-001',
      storageType: 'NORMAL',
      goodsWeightKg: 775,
      tareWeightKg: 15,
      volumeM3: 3.0,
    },
  ];

  const availableVehicles: CandidateVehicleInput[] = [
    {
      vehicleId: 'v-too-small',
      vehicleCode: 'VAN-01',
      plateNumber: '51C-222.22',
      maxWeightKg: 500, // < 790 -> too small
      maxVolumeM3: 5,
      isRefrigerated: false,
    },
    {
      vehicleId: 'v-850',
      vehicleCode: 'TRK-850',
      plateNumber: '51C-333.33',
      maxWeightKg: 850, // fits 790 kg -> 92.94% utilization (BEST)
      maxVolumeM3: 6,
      isRefrigerated: false,
    },
    {
      vehicleId: 'v-900',
      vehicleCode: 'TRK-900',
      plateNumber: '51C-444.44',
      maxWeightKg: 900, // fits 790 kg -> 87.78%
      maxVolumeM3: 8,
      isRefrigerated: false,
    },
  ];

  const evalRes = evaluateTruckLoad(vehicle, loadedTotes, DEFAULT_TRUCK_LOAD_CONFIG, availableVehicles);

  assert.equal(evalRes.status, 'UNDERLOADED');
  assert.equal(evalRes.totalLoadedWeightKg, 790);
  assert.equal(evalRes.weightRatio, 0.79);
  assert.equal(evalRes.missingWeightToMinKg, 10);
  assert.equal(evalRes.isUnderloaded, true);
  assert.equal(evalRes.requiresUnderloadConfirm, true);
  assert.equal(evalRes.canDispatchWithoutConfirm, false);
  assert.equal(evalRes.blockingErrors.length, 0);
  assert.equal(evalRes.suggestedSmallerVehicle?.vehicleId, 'v-850');
  assert.ok(
    evalRes.warnings.some((w) => w.includes('79%') && w.includes('80%') && w.includes('10 kg')),
    `Expected underload warning with missing kg, got: ${JSON.stringify(evalRes.warnings)}`
  );
  assert.ok(
    evalRes.warnings.some((w) => w.includes('51C-333.33')),
    'Expected suggested smaller vehicle plate number in warning'
  );
});

test('80% truck load is OK with no warnings and dispatches without confirmation', () => {
  const vehicle: TruckVehicleInput = {
    vehicleId: 'v-1000',
    maxWeightKg: 1000,
    maxVolumeM3: 10,
    isRefrigerated: false,
  };

  // Goods 785 + tare 15 = 800 kg -> exactly 80%
  const loadedTotes: TruckToteInput[] = [
    {
      toteId: 't1',
      toteCode: 'F1-Z1-TH-001',
      storageType: 'NORMAL',
      goodsWeightKg: 785,
      tareWeightKg: 15,
      volumeM3: 4.0,
    },
  ];

  const evalRes = evaluateTruckLoad(vehicle, loadedTotes, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(evalRes.status, 'OK');
  assert.equal(evalRes.weightRatio, 0.8);
  assert.equal(evalRes.isUnderloaded, false);
  assert.equal(evalRes.isOverloaded, false);
  assert.equal(evalRes.requiresUnderloadConfirm, false);
  assert.equal(evalRes.canDispatchWithoutConfirm, true);
  assert.equal(evalRes.warnings.length, 0);
  assert.equal(evalRes.blockingErrors.length, 0);
});

test('101% truck load blocks adding incoming tote (OVERWEIGHT)', () => {
  const vehicle: TruckVehicleInput = {
    vehicleId: 'v-1000',
    maxWeightKg: 1000,
    maxVolumeM3: 10,
    isRefrigerated: false,
  };

  const current: TruckToteInput[] = [
    {
      toteId: 't1',
      toteCode: 'F1-Z1-TH-001',
      storageType: 'NORMAL',
      goodsWeightKg: 985,
      tareWeightKg: 15, // 1000 kg (100%)
      volumeM3: 4.0,
    },
  ];

  const incoming: TruckToteInput = {
    toteId: 't2',
    toteCode: 'F1-Z1-TH-002',
    storageType: 'NORMAL',
    goodsWeightKg: 8.5,
    tareWeightKg: 1.5, // +10 kg -> 1010 kg = 101%
    volumeM3: 0.1,
  };

  const check = validateAddToteToTruck(vehicle, current, incoming, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(check.allowed, false);
  assert.equal(check.blockReasonCode, 'OVERWEIGHT');
  assert.equal(check.evaluation.status, 'OVERLOADED');
  assert.equal(check.evaluation.weightRatio, 1.01);
  assert.ok(check.blockMessage?.includes('TH-002'));
});

test('volume >= 95% with weight < 80% triggers dedicated bulky cargo warning', () => {
  const vehicle: TruckVehicleInput = {
    vehicleId: 'v-1000',
    maxWeightKg: 1000,
    maxVolumeM3: 10,
    isRefrigerated: false,
  };

  // Volume = 9.6 / 10 = 96% (>= 95%), Weight = 300 / 1000 = 30% (< 80%)
  const totes: TruckToteInput[] = [
    {
      toteId: 't-bulky',
      toteCode: 'F1-Z1-TH-001',
      storageType: 'NORMAL',
      goodsWeightKg: 280,
      tareWeightKg: 20,
      volumeM3: 9.6,
    },
  ];

  const evalRes = evaluateTruckLoad(vehicle, totes, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(evalRes.status, 'UNDERLOADED');
  assert.equal(evalRes.isBulkyFullVolume, true);
  assert.ok(
    evalRes.warnings.some((w) => w.includes('Hàng cồng kềnh') && w.includes('96%')),
    `Expected bulky cargo warning, got: ${JSON.stringify(evalRes.warnings)}`
  );
});

test('FROZEN tote on non-refrigerated vehicle is strictly blocked', () => {
  const nonRefVehicle: TruckVehicleInput = {
    vehicleId: 'v-dry',
    maxWeightKg: 1000,
    maxVolumeM3: 10,
    isRefrigerated: false,
  };

  const frozenTote: TruckToteInput = {
    toteId: 't-dl',
    toteCode: 'F1-Z1-DL-001',
    storageType: 'FROZEN',
    goodsWeightKg: 20,
    tareWeightKg: 1.5,
    volumeM3: 0.084,
  };

  const check = validateAddToteToTruck(nonRefVehicle, [], frozenTote, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(check.allowed, false);
  assert.equal(check.blockReasonCode, 'REFRIGERATION_REQUIRED');
  assert.ok(check.blockMessage?.includes('DL-001'));
});

test('suggestTruckLoadingOrder orders NORMAL (heaviest first) -> FROZEN -> FRAGILE and applies LIFO for multi-stop', () => {
  // Case A: Single stop / no stop sequences -> NORMAL heavy -> NORMAL light -> FROZEN -> FRAGILE
  const singleStopTotes: TruckToteInput[] = [
    { toteId: '1', toteCode: 'F-Z-DV-001', storageType: 'FRAGILE', goodsWeightKg: 15, tareWeightKg: 1.5 },
    { toteId: '2', toteCode: 'F-Z-DL-001', storageType: 'FROZEN', goodsWeightKg: 20, tareWeightKg: 1.5 },
    { toteId: '3', toteCode: 'F-Z-TH-001', storageType: 'NORMAL', goodsWeightKg: 10, tareWeightKg: 1.5 },
    { toteId: '4', toteCode: 'F-Z-TH-002', storageType: 'NORMAL', goodsWeightKg: 22, tareWeightKg: 1.5 },
  ];

  const orderA = suggestTruckLoadingOrder(singleStopTotes).map((i) => i.shortCode);
  assert.deepEqual(orderA, ['TH-002', 'TH-001', 'DL-001', 'DV-001']);

  // Case B: Multiple delivery stops -> LIFO (stop 3 loaded deepest/first, then stop 2, then stop 1 near door)
  const multiStopTotes: TruckToteInput[] = [
    { toteId: 's1-norm', toteCode: 'F-Z-TH-001', storageType: 'NORMAL', goodsWeightKg: 20, tareWeightKg: 1.5, deliveryStopSequence: 1 },
    { toteId: 's3-frag', toteCode: 'F-Z-DV-001', storageType: 'FRAGILE', goodsWeightKg: 5, tareWeightKg: 1.5, deliveryStopSequence: 3 },
    { toteId: 's3-norm', toteCode: 'F-Z-TH-002', storageType: 'NORMAL', goodsWeightKg: 18, tareWeightKg: 1.5, deliveryStopSequence: 3 },
    { toteId: 's2-froz', toteCode: 'F-Z-DL-001', storageType: 'FROZEN', goodsWeightKg: 15, tareWeightKg: 1.5, deliveryStopSequence: 2 },
  ];

  const orderB = suggestTruckLoadingOrder(multiStopTotes).map((i) => ({
    shortCode: i.shortCode,
    stop: i.deliveryStopSequence,
    seq: i.loadSequence,
  }));
  assert.deepEqual(orderB, [
    { shortCode: 'TH-002', stop: 3, seq: 1 },
    { shortCode: 'DV-001', stop: 3, seq: 2 },
    { shortCode: 'DL-001', stop: 2, seq: 3 },
    { shortCode: 'TH-001', stop: 1, seq: 4 },
  ]);
});

test('vehicle with null maxWeight skips weight ratio check and returns warning', () => {
  const unconfiguredVehicle: TruckVehicleInput = {
    vehicleId: 'v-null',
    maxWeightKg: null,
    maxVolumeM3: null,
    isRefrigerated: false,
  };

  const tote: TruckToteInput = {
    toteId: 't1',
    toteCode: 'F1-Z1-TH-001',
    storageType: 'NORMAL',
    goodsWeightKg: 15,
    tareWeightKg: 1.5,
  };

  const check = validateAddToteToTruck(unconfiguredVehicle, [], tote, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(check.allowed, true);
  assert.equal(check.evaluation.status, 'UNCONFIGURED');
  assert.equal(check.evaluation.weightRatio, null);
  assert.ok(
    check.evaluation.warnings.some((w) => w.includes('chưa có thông số tải trọng')),
    `Expected missing maxWeight warning, got: ${JSON.stringify(check.evaluation.warnings)}`
  );
});

test('floating-point boundary: exactly 80.00% is OK, 79.99% triggers underload warning', () => {
  const vehicle: TruckVehicleInput = {
    vehicleId: 'v-10k',
    maxWeightKg: 10000,
    maxVolumeM3: 40,
    isRefrigerated: false,
  };

  // 79.99%: 7999 / 10000 = 0.7999 (< 0.80 - eps) -> UNDERLOADED warning
  const load7999 = evaluateTruckLoad(
    vehicle,
    [
      {
        toteId: 't-7999',
        toteCode: 'F1-Z1-TH-001',
        storageType: 'NORMAL',
        goodsWeightKg: 7997.5,
        tareWeightKg: 1.5, // total = 7999 kg = 79.99%
        volumeM3: 10,
      },
    ],
    DEFAULT_TRUCK_LOAD_CONFIG
  );
  assert.equal(load7999.status, 'UNDERLOADED');
  assert.equal(load7999.isUnderloaded, true);
  assert.equal(load7999.missingWeightToMinKg, 1);
  assert.ok(load7999.warnings.some((w) => w.includes('80%') && w.includes('1 kg')));

  // Exactly 80.00% with classic IEEE-754 float sum (0.1 + 0.2 + 79.7 = 80.00000000000001 / 100)
  const vehicle100: TruckVehicleInput = {
    vehicleId: 'v-100',
    maxWeightKg: 100,
    maxVolumeM3: 5,
    isRefrigerated: false,
  };
  const load8000 = evaluateTruckLoad(
    vehicle100,
    [
      { toteId: 'a', toteCode: 'F1-Z1-TH-001', storageType: 'NORMAL', goodsWeightKg: 0.1, tareWeightKg: 0 },
      { toteId: 'b', toteCode: 'F1-Z1-TH-002', storageType: 'NORMAL', goodsWeightKg: 0.2, tareWeightKg: 0 },
      { toteId: 'c', toteCode: 'F1-Z1-TH-003', storageType: 'NORMAL', goodsWeightKg: 79.7, tareWeightKg: 0 },
    ],
    DEFAULT_TRUCK_LOAD_CONFIG
  );
  assert.equal(load8000.status, 'OK');
  assert.equal(load8000.isUnderloaded, false);
  assert.equal(load8000.warnings.length, 0);
});

test('101% volume overflow blocks adding incoming tote (OVERVOLUME)', () => {
  const vehicle: TruckVehicleInput = {
    vehicleId: 'v-vol',
    maxWeightKg: 5000,
    maxVolumeM3: 10,
    isRefrigerated: false,
  };

  const current: TruckToteInput[] = [
    {
      toteId: 't1',
      toteCode: 'F1-Z1-TH-001',
      storageType: 'NORMAL',
      goodsWeightKg: 200,
      tareWeightKg: 10,
      volumeM3: 9.8,
    },
  ];

  const incoming: TruckToteInput = {
    toteId: 't2',
    toteCode: 'F1-Z1-TH-002',
    storageType: 'NORMAL',
    goodsWeightKg: 10,
    tareWeightKg: 1.5,
    volumeM3: 0.3, // 9.8 + 0.3 = 10.1 m³ = 101%
  };

  const check = validateAddToteToTruck(vehicle, current, incoming, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(check.allowed, false);
  assert.equal(check.blockReasonCode, 'OVERVOLUME');
  assert.equal(check.evaluation.status, 'OVERLOADED');
});

test('outer crate dimensions drive truck volume even for nearly empty totes (bulky >=95% + OVERVOLUME >100%)', () => {
  // 10 nearly-empty crates of outer 64x44x38 cm (0.107008 m³ each -> 1.07008 m³ total)
  // Truck maxVolume = 1.10 m³ (10 crates = 97.3% volume >= 95% bulky!), maxWeight = 1000 kg (total = 17 kg = 1.7%)
  const vehicle: TruckVehicleInput = {
    vehicleId: 'v-outer',
    maxWeightKg: 1000,
    maxVolumeM3: 1.1,
    isRefrigerated: false,
  };

  const tenNearlyEmptyTotes: TruckToteInput[] = Array.from({ length: 10 }, (_, i) => ({
    toteId: `t-empty-${i + 1}`,
    toteCode: `F1-Z1-TH-${String(i + 1).padStart(3, '0')}`,
    storageType: 'NORMAL',
    goodsWeightKg: 0.2,
    tareWeightKg: 1.5,
    outerLengthCm: 64,
    outerWidthCm: 44,
    outerHeightCm: 38,
    innerLengthCm: 60,
    innerWidthCm: 40,
    innerHeightCm: 35,
  }));

  const eval10 = evaluateTruckLoad(vehicle, tenNearlyEmptyTotes, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(eval10.isBulkyFullVolume, true);
  assert.equal(eval10.isUnderloaded, true);
  assert.ok(eval10.totalLoadedVolumeM3 > 1.06 && eval10.totalLoadedVolumeM3 < 1.08);
  assert.ok(eval10.warnings.some((w) => w.includes('Hàng cồng kềnh')));

  // Adding 11th nearly-empty tote pushes volume to 1.177 m³ > 1.10 m³ -> OVERVOLUME block!
  const eleventhTote: TruckToteInput = {
    toteId: 't-empty-11',
    toteCode: 'F1-Z1-TH-011',
    storageType: 'NORMAL',
    goodsWeightKg: 0.1,
    tareWeightKg: 1.5,
    outerLengthCm: 64,
    outerWidthCm: 44,
    outerHeightCm: 38,
  };
  const check11 = validateAddToteToTruck(vehicle, tenNearlyEmptyTotes, eleventhTote, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(check11.allowed, false);
  assert.equal(check11.blockReasonCode, 'OVERVOLUME');
});

test('two-way refrigeration segregation blocks NORMAL/FRAGILE on refrigerated truck, allows FRAGILE on dry truck and FROZEN on refrigerated truck', () => {
  const dryTruck: TruckVehicleInput = {
    vehicleId: 'v-dry-seg',
    maxWeightKg: 1000,
    maxVolumeM3: 10,
    isRefrigerated: false,
  };
  const reeferTruck: TruckVehicleInput = {
    vehicleId: 'v-reefer-seg',
    maxWeightKg: 1000,
    maxVolumeM3: 10,
    isRefrigerated: true,
  };
  const unassignedTruck: TruckVehicleInput = {
    vehicleId: null,
    maxWeightKg: null,
    maxVolumeM3: null,
    isRefrigerated: null,
  };

  const normalTote: TruckToteInput = {
    toteId: 't-th',
    toteCode: 'F1-Z1-TH-001',
    storageType: 'NORMAL',
    goodsWeightKg: 20,
    tareWeightKg: 1.5,
    volumeM3: 0.084,
  };
  const fragileTote: TruckToteInput = {
    toteId: 't-dv',
    toteCode: 'F1-Z1-DV-001',
    storageType: 'FRAGILE',
    goodsWeightKg: 10,
    tareWeightKg: 1.5,
    volumeM3: 0.084,
  };
  const frozenTote: TruckToteInput = {
    toteId: 't-dl',
    toteCode: 'F1-Z1-DL-001',
    storageType: 'FROZEN',
    goodsWeightKg: 15,
    tareWeightKg: 1.5,
    volumeM3: 0.084,
  };

  // Dry truck allows NORMAL and FRAGILE, blocks FROZEN
  assert.equal(validateAddToteToTruck(dryTruck, [], normalTote, DEFAULT_TRUCK_LOAD_CONFIG).allowed, true);
  assert.equal(validateAddToteToTruck(dryTruck, [], fragileTote, DEFAULT_TRUCK_LOAD_CONFIG).allowed, true);
  const frozenOnDry = validateAddToteToTruck(dryTruck, [], frozenTote, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(frozenOnDry.allowed, false);
  assert.equal(frozenOnDry.blockReasonCode, 'REFRIGERATION_REQUIRED');

  // Refrigerated truck allows FROZEN, blocks NORMAL and FRAGILE
  assert.equal(validateAddToteToTruck(reeferTruck, [], frozenTote, DEFAULT_TRUCK_LOAD_CONFIG).allowed, true);
  const normalOnReefer = validateAddToteToTruck(reeferTruck, [], normalTote, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(normalOnReefer.allowed, false);
  assert.equal(normalOnReefer.blockReasonCode, 'DRY_CARGO_ON_REFRIGERATED_VEHICLE');
  assert.ok(normalOnReefer.blockMessage?.includes('TH-001'));

  const fragileOnReefer = validateAddToteToTruck(reeferTruck, [], fragileTote, DEFAULT_TRUCK_LOAD_CONFIG);
  assert.equal(fragileOnReefer.allowed, false);
  assert.equal(fragileOnReefer.blockReasonCode, 'DRY_CARGO_ON_REFRIGERATED_VEHICLE');
  assert.ok(fragileOnReefer.blockMessage?.includes('DV-001'));

  // evaluateTruckLoad never suggests a refrigerated vehicle for NORMAL totes
  const evalNormalUnderloaded = evaluateTruckLoad(
    { ...dryTruck, maxWeightKg: 2000 },
    [normalTote],
    DEFAULT_TRUCK_LOAD_CONFIG,
    [
      {
        vehicleId: 'cand-reefer',
        vehicleCode: 'VEH-COLD-SMALL',
        plateNumber: '51C-COLD',
        maxWeightKg: 500,
        maxVolumeM3: 5,
        isRefrigerated: true,
      },
      {
        vehicleId: 'cand-dry',
        vehicleCode: 'VEH-DRY-SMALL',
        plateNumber: '51C-DRY',
        maxWeightKg: 800,
        maxVolumeM3: 5,
        isRefrigerated: false,
      },
    ]
  );
  assert.equal(evalNormalUnderloaded.suggestedSmallerVehicle?.plateNumber, '51C-DRY');

  // Unassigned vehicle (isRefrigerated: null) does not false-block either way
  assert.equal(validateAddToteToTruck(unassignedTruck, [], normalTote, DEFAULT_TRUCK_LOAD_CONFIG).allowed, true);
  assert.equal(validateAddToteToTruck(unassignedTruck, [], frozenTote, DEFAULT_TRUCK_LOAD_CONFIG).allowed, true);
});
