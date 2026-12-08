import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AUTO_SEAL_RATIO,
  DEFAULT_CRATE_SPEC,
  DEFAULT_FILL_RATIOS,
  OpenCrateState,
  PackingItemInput,
} from '../../src/services/warehouse/packing.types';
import {
  findFittingOrientation,
  isCrateEligibleForPacking,
  isValidStandardToteCode,
  packItemsOffline,
  packItemsOnline,
  resolveStorageType,
} from '../../src/services/warehouse/packing.engine';

// ==========================================
// 1. resolveStorageType
// ==========================================

test('resolveStorageType uses explicit storageType when present', () => {
  assert.deepEqual(
    resolveStorageType({ storageType: 'NORMAL', isFragile: true }, { serviceCode: 'COLD_CHAIN' }),
    { storageType: 'NORMAL', placeOnTop: false }
  );
  assert.deepEqual(
    resolveStorageType({ storageType: 'FRAGILE', isFragile: true }),
    { storageType: 'FRAGILE', placeOnTop: false }
  );
  assert.deepEqual(
    resolveStorageType({ storageType: 'FROZEN', isFragile: true }),
    { storageType: 'FROZEN', placeOnTop: true }
  );
  assert.deepEqual(
    resolveStorageType({ storageType: 'NORMAL', placeOnTop: true }),
    { storageType: 'NORMAL', placeOnTop: true }
  );
});

test('resolveStorageType infers FROZEN from COLD_CHAIN or temperatureRequirement and prioritizes FROZEN > FRAGILE > NORMAL', () => {
  // COLD_CHAIN only -> FROZEN
  assert.deepEqual(
    resolveStorageType({ isFragile: false }, { serviceCode: 'COLD_CHAIN' }),
    { storageType: 'FROZEN', placeOnTop: false }
  );

  // Chilled 2-8°C (temperatureRequirement) -> FROZEN (only 3 crate types)
  assert.deepEqual(
    resolveStorageType({ temperatureRequirement: '2-8 °C', isFragile: false }),
    { storageType: 'FROZEN', placeOnTop: false }
  );

  // Both FROZEN & FRAGILE -> FROZEN + placeOnTop = true
  assert.deepEqual(
    resolveStorageType({ temperatureRequirement: '-18 °C', isFragile: true }),
    { storageType: 'FROZEN', placeOnTop: true }
  );
  assert.deepEqual(
    resolveStorageType({ isFragile: true }, { service: { serviceCode: 'COLD_CHAIN' } }),
    { storageType: 'FROZEN', placeOnTop: true }
  );

  // Fragile only -> FRAGILE
  assert.deepEqual(
    resolveStorageType({ isFragile: true }, { serviceCode: 'STANDARD' }),
    { storageType: 'FRAGILE', placeOnTop: false }
  );

  // Default -> NORMAL
  assert.deepEqual(
    resolveStorageType({ isFragile: false, temperatureRequirement: '   ' }, { serviceCode: 'EXPRESS' }),
    { storageType: 'NORMAL', placeOnTop: false }
  );
});

// ==========================================
// 2. Orientation check (6-way vs keepUpright 2-way)
// ==========================================

test('findFittingOrientation allows 6 rotations normally and restricts keepUpright to 2 rotations around vertical axis', () => {
  const crateDims = { lengthCm: 60, widthCm: 40, heightCm: 35 };

  // Item height 50 > crate height 35, but can be laid on its side (50 x 30 x 20 <= 60 x 40 x 35)
  const tallItem = { lengthCm: 30, widthCm: 20, heightCm: 50 };
  const rot6 = findFittingOrientation(tallItem, crateDims, false);
  assert.ok(rot6 !== null, 'Should fit when 6-way rotation is allowed');
  assert.ok(rot6!.lengthCm <= 60 && rot6!.widthCm <= 40 && rot6!.heightCm <= 35);

  const rot2 = findFittingOrientation(tallItem, crateDims, true);
  assert.equal(rot2, null, 'keepUpright=true must reject item whose height exceeds crate height');

  // Item 38 x 55 x 30 fits upright only when rotated 90° around Z -> (55, 38, 30) <= (60, 40, 35)
  const uprightRotateZ = { lengthCm: 38, widthCm: 55, heightCm: 30 };
  const rotZ = findFittingOrientation(uprightRotateZ, crateDims, true);
  assert.deepEqual(rotZ, { lengthCm: 55, widthCm: 38, heightCm: 30 });
});

// ==========================================
// 3. Packing Engine Core Rules
// ==========================================

test('single-type order creates 1 crate lazily and returns clear Vietnamese instruction', () => {
  const items: PackingItemInput[] = [
    {
      itemId: 'pkg-1',
      code: 'ORD-001-PKG-01',
      orderId: 'ord-1',
      facilityId: 'fac-1',
      zoneCode: 'ZONE-W-LOCAL',
      weightKg: 5,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 15,
      storageType: 'NORMAL',
    },
  ];

  const res = packItemsOffline(items, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, [], {
    facilityCode: 'FAC_HCM',
  });

  assert.equal(res.exceptions.length, 0);
  assert.equal(res.newCrates.length, 1);
  assert.equal(res.assignments.length, 1);
  assert.equal(res.assignments[0].storageType, 'NORMAL');
  assert.equal(res.assignments[0].shortCode, 'TH-001');
  assert.equal(res.assignments[0].crateCode, 'FAC_HCM-ZONE-W-LOCAL-TH-001');
  assert.equal(res.assignments[0].instruction, 'Bỏ vào sọt TH-001.');
});

test('mixed batch splits into 3 separate crate types DL, DV, TH without mixing', () => {
  const items: PackingItemInput[] = [
    {
      itemId: 'p-norm',
      code: 'PKG-NORM',
      facilityId: 'fac-1',
      zoneCode: 'ZONE-A',
      weightKg: 4,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
      storageType: 'NORMAL',
    },
    {
      itemId: 'p-frag',
      code: 'PKG-FRAG',
      facilityId: 'fac-1',
      zoneCode: 'ZONE-A',
      weightKg: 3,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
      storageType: 'FRAGILE',
    },
    {
      itemId: 'p-froz',
      code: 'PKG-FROZ',
      facilityId: 'fac-1',
      zoneCode: 'ZONE-A',
      weightKg: 6,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
      storageType: 'FROZEN',
    },
  ];

  const res = packItemsOffline(items, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, [], {
    facilityCode: 'HUB1',
  });

  assert.equal(res.exceptions.length, 0);
  assert.equal(res.newCrates.length, 3);
  const shortCodes = res.assignments.map((a) => a.shortCode).sort();
  assert.deepEqual(shortCodes, ['DL-001', 'DV-001', 'TH-001']);
});

test('oversized, overweight, missing weight/dimensions items go to exceptions', () => {
  const items: PackingItemInput[] = [
    {
      itemId: 'p-big',
      code: 'PKG-BIG',
      facilityId: 'fac-1',
      zoneCode: 'ZONE-A',
      weightKg: 5,
      lengthCm: 70, // > 60 in all rotations (70x50x40)
      widthCm: 50,
      heightCm: 40,
      storageType: 'NORMAL',
    },
    {
      itemId: 'p-heavy',
      code: 'PKG-HEAVY',
      facilityId: 'fac-1',
      zoneCode: 'ZONE-A',
      weightKg: 30, // > 25 kg maxWeightKg
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
      storageType: 'NORMAL',
    },
    {
      itemId: 'p-upright-tall',
      code: 'PKG-UPRIGHT-TALL',
      facilityId: 'fac-1',
      zoneCode: 'ZONE-A',
      weightKg: 4,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 40, // > 35 cm height with keepUpright=true
      keepUpright: true,
      storageType: 'FRAGILE',
    },
    {
      itemId: 'p-no-weight',
      code: 'PKG-NO-W',
      facilityId: 'fac-1',
      zoneCode: 'ZONE-A',
      weightKg: null,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
      storageType: 'NORMAL',
    },
    {
      itemId: 'p-no-dims',
      code: 'PKG-NO-D',
      facilityId: 'fac-1',
      zoneCode: 'ZONE-A',
      weightKg: 2,
      lengthCm: 0,
      widthCm: 20,
      heightCm: 20,
      storageType: 'NORMAL',
    },
  ];

  const res = packItemsOnline(items, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, []);

  assert.equal(res.assignments.length, 0);
  assert.equal(res.newCrates.length, 0);
  assert.equal(res.exceptions.length, 5);
  const byCode = new Map(res.exceptions.map((e) => [e.rawCode, e.reasonCode]));
  assert.equal(byCode.get('PKG-BIG'), 'OVERSIZED');
  assert.equal(byCode.get('PKG-HEAVY'), 'OVERWEIGHT');
  assert.equal(byCode.get('PKG-UPRIGHT-TALL'), 'OVERSIZED');
  assert.equal(byCode.get('PKG-NO-W'), 'MISSING_WEIGHT');
  assert.equal(byCode.get('PKG-NO-D'), 'MISSING_DIMENSIONS');
});

test('exceeding crate weight or fillRatio creates a new crate lazily and auto-seals full crates', () => {
  // Crate inner vol = 60*40*35 = 84,000 cm³. FRAGILE 70% = 58,800 cm³.
  // Test weight overflow: 15 kg + 15 kg > 25 kg -> creates TH-002
  const weightItems: PackingItemInput[] = [
    {
      itemId: 'w1',
      code: 'W1',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 15,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
      storageType: 'NORMAL',
    },
    {
      itemId: 'w2',
      code: 'W2',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 15,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
      storageType: 'NORMAL',
    },
  ];

  const resW = packItemsOnline(weightItems, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, [], {
    facilityCode: 'F1',
  });
  assert.equal(resW.newCrates.length, 2);
  assert.equal(resW.assignments[0].shortCode, 'TH-001');
  assert.equal(resW.assignments[1].shortCode, 'TH-002');

  // Test fillRatio overflow for FRAGILE (max usable = 58,800 cm³):
  // Item 40x30x30 = 36,000 cm³ each -> 2 items = 72,000 > 58,800 -> creates DV-002
  const volItems: PackingItemInput[] = [
    {
      itemId: 'v1',
      code: 'V1',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 5,
      lengthCm: 40,
      widthCm: 30,
      heightCm: 30,
      storageType: 'FRAGILE',
    },
    {
      itemId: 'v2',
      code: 'V2',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 5,
      lengthCm: 40,
      widthCm: 30,
      heightCm: 30,
      storageType: 'FRAGILE',
    },
  ];
  const resV = packItemsOnline(volItems, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, [], {
    facilityCode: 'F1',
  });
  assert.equal(resV.newCrates.length, 2);
  assert.equal(resV.assignments[0].shortCode, 'DV-001');
  assert.equal(resV.assignments[1].shortCode, 'DV-002');

  // Test auto-seal when reaching exact maxWeightKg (25 kg)
  const exactFull: PackingItemInput[] = [
    {
      itemId: 'full-1',
      code: 'FULL-1',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 25,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 20,
      storageType: 'NORMAL',
    },
  ];
  const resSeal = packItemsOnline(exactFull, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, []);
  assert.equal(resSeal.assignments[0].crateAutoSealed, true);
  assert.equal(resSeal.newCrates[0].status, 'SEALED');
  assert.equal(resSeal.sealedCrateIds.length, 1);
});

test('Best Fit selects the open crate with smallest remaining usable volume', () => {
  // Max usable volume for NORMAL (90% of 84,000) = 75,600 cm³
  const openCrates: OpenCrateState[] = [
    {
      crateId: 'c-loose',
      crateCode: 'F1-Z1-TH-001',
      shortCode: 'TH-001',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      storageType: 'NORMAL',
      status: 'OPEN',
      ...DEFAULT_CRATE_SPEC,
      maxFillRatio: 0.9,
      openedAt: new Date('2026-12-07T08:00:00Z'),
      currentWeightKg: 5,
      currentVolumeCm3: 20_000, // remaining = 55,600
      items: [],
    },
    {
      crateId: 'c-tight',
      crateCode: 'F1-Z1-TH-002',
      shortCode: 'TH-002',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      storageType: 'NORMAL',
      status: 'OPEN',
      ...DEFAULT_CRATE_SPEC,
      maxFillRatio: 0.9,
      openedAt: new Date('2026-12-07T08:05:00Z'),
      currentWeightKg: 10,
      currentVolumeCm3: 60_000, // remaining = 15,600 -> fits 10,000 with 5,600 left (tightest!)
      items: [],
    },
    {
      crateId: 'c-too-small',
      crateCode: 'F1-Z1-TH-003',
      shortCode: 'TH-003',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      storageType: 'NORMAL',
      status: 'OPEN',
      ...DEFAULT_CRATE_SPEC,
      maxFillRatio: 0.9,
      openedAt: new Date('2026-12-07T08:10:00Z'),
      currentWeightKg: 10,
      currentVolumeCm3: 70_000, // remaining = 5,600 -> cannot fit 10,000
      items: [],
    },
  ];

  const incoming: PackingItemInput[] = [
    {
      itemId: 'item-bf',
      code: 'ITEM-BF',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 3,
      lengthCm: 25,
      widthCm: 20,
      heightCm: 20, // 10,000 cm³
      storageType: 'NORMAL',
    },
  ];

  const res = packItemsOnline(incoming, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, openCrates);

  assert.equal(res.newCrates.length, 0);
  assert.equal(res.assignments.length, 1);
  assert.equal(res.assignments[0].crateId, 'c-tight');
  assert.equal(res.assignments[0].shortCode, 'TH-002');
  // Pure function check: original openCrates must NOT be mutated
  assert.equal(openCrates[1].currentWeightKg, 10);
  assert.equal(openCrates[1].currentVolumeCm3, 60_000);
});

test('FRAGILE places heaviest item at bottom (order 1) and placeOnTop items always go last', () => {
  // FRAGILE crate placement: heavy -> light
  const fragileItems: PackingItemInput[] = [
    {
      itemId: 'f-light',
      code: 'F-LIGHT',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 1.5,
      lengthCm: 15,
      widthCm: 15,
      heightCm: 10,
      storageType: 'FRAGILE',
    },
    {
      itemId: 'f-heavy',
      code: 'F-HEAVY',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 8.0,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 15,
      storageType: 'FRAGILE',
    },
    {
      itemId: 'f-med',
      code: 'F-MED',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 4.0,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      storageType: 'FRAGILE',
    },
  ];

  const resF = packItemsOnline(fragileItems, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, []);
  const crateIdF = resF.newCrates[0].crateId;
  const orderF = resF.placementsByCrateId[crateIdF].map((p) => p.code);
  assert.deepEqual(orderF, ['F-HEAVY', 'F-MED', 'F-LIGHT']);

  // FROZEN crate with fragile+frozen item (placeOnTop=true) even if heavier goes LAST
  const frozenItems: PackingItemInput[] = [
    {
      itemId: 'dl-fragile',
      code: 'DL-FRAGILE-TOP',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 10, // heavier than regular frozen item, but isFragile + COLD_CHAIN => placeOnTop=true!
      lengthCm: 20,
      widthCm: 20,
      heightCm: 15,
      isFragile: true,
      serviceCode: 'COLD_CHAIN',
    },
    {
      itemId: 'dl-normal',
      code: 'DL-NORMAL-BOTTOM',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 3,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 15,
      isFragile: false,
      serviceCode: 'COLD_CHAIN',
    },
  ];

  const resDL = packItemsOnline(frozenItems, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, []);
  assert.equal(resDL.newCrates.length, 1);
  const crateIdDL = resDL.newCrates[0].crateId;
  const orderDL = resDL.placementsByCrateId[crateIdDL].map((p) => ({
    code: p.code,
    placementOrder: p.placementOrder,
    placeOnTop: p.placeOnTop,
  }));
  assert.deepEqual(orderDL, [
    { code: 'DL-NORMAL-BOTTOM', placementOrder: 1, placeOnTop: false },
    { code: 'DL-FRAGILE-TOP', placementOrder: 2, placeOnTop: true },
  ]);
});

test('never mixes items across different zones or storage types', () => {
  const openCrates: OpenCrateState[] = [
    {
      crateId: 'c-z1-norm',
      crateCode: 'F1-Z1-TH-001',
      shortCode: 'TH-001',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      storageType: 'NORMAL',
      status: 'OPEN',
      ...DEFAULT_CRATE_SPEC,
      maxFillRatio: 0.9,
      openedAt: new Date(),
      currentWeightKg: 2,
      currentVolumeCm3: 5000,
      items: [],
    },
  ];

  const items: PackingItemInput[] = [
    {
      itemId: 'diff-zone',
      code: 'DIFF-ZONE',
      facilityId: 'fac-1',
      zoneCode: 'Z2', // different zone
      weightKg: 2,
      lengthCm: 15,
      widthCm: 15,
      heightCm: 15,
      storageType: 'NORMAL',
    },
    {
      itemId: 'diff-type',
      code: 'DIFF-TYPE',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 2,
      lengthCm: 15,
      widthCm: 15,
      heightCm: 15,
      storageType: 'FRAGILE', // different storage type
    },
  ];

  const res = packItemsOnline(items, DEFAULT_CRATE_SPEC, DEFAULT_FILL_RATIOS, openCrates);
  assert.equal(res.updatedCrates.length, 0);
  assert.equal(res.newCrates.length, 2);
  assert.notEqual(res.assignments[0].crateId, 'c-z1-norm');
  assert.notEqual(res.assignments[1].crateId, 'c-z1-norm');
});

test('changing SystemSetting crate specs does not affect already-open crate snapshot', () => {
  // Existing open crate was created when maxWeightKg was 40 kg and innerLengthCm was 80 cm
  const legacyOpenCrate: OpenCrateState = {
    crateId: 'c-legacy',
    crateCode: 'F1-Z1-TH-001',
    shortCode: 'TH-001',
    facilityId: 'fac-1',
    zoneCode: 'Z1',
    storageType: 'NORMAL',
    status: 'OPEN',
    innerLengthCm: 80,
    innerWidthCm: 50,
    innerHeightCm: 40,
    maxWeightKg: 40,
    tareWeightKg: 2,
    maxFillRatio: 0.9,
    openedAt: new Date('2026-12-07T07:00:00Z'),
    currentWeightKg: 20,
    currentVolumeCm3: 40_000,
    items: [],
  };

  // Admin later shrinks SystemSetting crateSpec to 60x40x35, maxWeight 25 kg
  const shrunkSettingSpec = {
    innerLengthCm: 60,
    innerWidthCm: 40,
    innerHeightCm: 35,
    maxWeightKg: 25,
    tareWeightKg: 1.5,
  };

  // Incoming item is 15 kg and 70x20x20 cm:
  // Would NOT fit new shrunk setting (20+15=35 > 25, length 70 > 60),
  // MUST fit legacyOpenCrate because legacyOpenCrate keeps its own snapshot (40 kg, 80 cm)!
  const incoming: PackingItemInput[] = [
    {
      itemId: 'i-snap',
      code: 'I-SNAP',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 15,
      lengthCm: 70,
      widthCm: 20,
      heightCm: 20,
      storageType: 'NORMAL',
    },
  ];

  const res = packItemsOnline(incoming, shrunkSettingSpec, DEFAULT_FILL_RATIOS, [legacyOpenCrate]);
  assert.equal(res.exceptions.length, 0);
  assert.equal(res.newCrates.length, 0);
  assert.equal(res.assignments[0].crateId, 'c-legacy');
  assert.equal(res.assignments[0].crateWeightKg, 35);
  assert.equal(res.assignments[0].crateMaxWeightKg, 40);
});

test('legacy totes (null snapshot or legacy TOTE-* code) are excluded from packing candidates', () => {
  const legacyNullSnapshot: OpenCrateState = {
    crateId: 'legacy-null',
    crateCode: 'F1-Z1-TH-001',
    shortCode: 'TH-001',
    facilityId: 'fac-1',
    zoneCode: 'Z1',
    storageType: 'NORMAL',
    status: 'OPEN',
    innerLengthCm: null,
    innerWidthCm: null,
    innerHeightCm: null,
    maxWeightKg: null,
    tareWeightKg: null,
    maxFillRatio: null,
    openedAt: new Date('2026-12-01T00:00:00Z'),
    currentWeightKg: 0,
    currentVolumeCm3: 0,
    items: [],
  };

  const legacyCodeFormat: OpenCrateState = {
    crateId: 'legacy-code',
    crateCode: 'TOTE-ZONE-W-LOCAL-001',
    shortCode: 'TOTE-ZONE-W-LOCAL-001',
    facilityId: 'fac-1',
    zoneCode: 'Z1',
    storageType: 'NORMAL',
    status: 'OPEN',
    ...DEFAULT_CRATE_SPEC,
    maxFillRatio: 0.9,
    openedAt: new Date('2026-12-01T00:00:00Z'),
    currentWeightKg: 0,
    currentVolumeCm3: 0,
    items: [],
  };

  assert.equal(isValidStandardToteCode('TOTE-ZONE-W-LOCAL-001'), false);
  assert.equal(isValidStandardToteCode('DL-001'), false);
  assert.equal(isValidStandardToteCode('FAC_HCM-ZONE-W-LOCAL-DL-001', 'FROZEN'), true);
  assert.equal(isValidStandardToteCode('FAC_HCM-ZONE-W-LOCAL-DL-001', 'NORMAL'), false);
  assert.equal(isValidStandardToteCode('HCM-TD-ZONE-W-LOCAL-DL-001', 'FROZEN'), true);
  assert.equal(isValidStandardToteCode('HCM-TD-ZONE-S-DISPATCH-HCM-DV-012', 'FRAGILE'), true);
  assert.equal(isValidStandardToteCode('FAC-000055-ZONE-W-PROVINCE-DISPATCH-TH-100', 'NORMAL'), true);
  assert.equal(isCrateEligibleForPacking(legacyNullSnapshot), false);
  assert.equal(isCrateEligibleForPacking(legacyCodeFormat), false);

  const incoming: PackingItemInput[] = [
    {
      itemId: 'item-new',
      code: 'ITEM-NEW',
      facilityId: 'fac-1',
      zoneCode: 'Z1',
      weightKg: 3,
      lengthCm: 20,
      widthCm: 20,
      heightCm: 20,
      storageType: 'NORMAL',
    },
  ];

  const res = packItemsOnline(
    incoming,
    DEFAULT_CRATE_SPEC,
    DEFAULT_FILL_RATIOS,
    [legacyNullSnapshot, legacyCodeFormat],
    { facilityCode: 'F1' }
  );

  assert.equal(res.exceptions.length, 0);
  assert.equal(res.updatedCrates.length, 0);
  assert.equal(res.newCrates.length, 1);
  assert.notEqual(res.assignments[0].crateId, 'legacy-null');
  assert.notEqual(res.assignments[0].crateId, 'legacy-code');
  assert.equal(res.assignments[0].shortCode, 'TH-002'); // TH-001 existed on legacyNullSnapshot's standard code, so next seq is 002
});

test('auto-seal triggers at 95% weight or 95% usable volume threshold and stays OPEN below 95%', () => {
  assert.equal(DEFAULT_AUTO_SEAL_RATIO, 0.95);

  // 1. Below 95% weight (23.70 / 25 = 94.8%) & low volume -> stays OPEN
  const belowRes = packItemsOnline(
    [
      {
        itemId: 'w-below',
        code: 'W-BELOW',
        facilityId: 'fac-1',
        zoneCode: 'Z1',
        weightKg: 23.7,
        lengthCm: 20,
        widthCm: 20,
        heightCm: 20,
        storageType: 'NORMAL',
      },
    ],
    DEFAULT_CRATE_SPEC,
    DEFAULT_FILL_RATIOS,
    []
  );
  assert.equal(belowRes.assignments[0].crateAutoSealed, false);
  assert.equal(belowRes.newCrates[0].status, 'OPEN');

  // 2. Exactly 95% weight (23.75 / 25 = 95.0%) -> auto SEALED
  const atWeightThresholdRes = packItemsOnline(
    [
      {
        itemId: 'w-95',
        code: 'W-95',
        facilityId: 'fac-1',
        zoneCode: 'Z1',
        weightKg: 23.75,
        lengthCm: 20,
        widthCm: 20,
        heightCm: 20,
        storageType: 'NORMAL',
      },
    ],
    DEFAULT_CRATE_SPEC,
    DEFAULT_FILL_RATIOS,
    []
  );
  assert.equal(atWeightThresholdRes.assignments[0].crateAutoSealed, true);
  assert.equal(atWeightThresholdRes.newCrates[0].status, 'SEALED');
  assert.equal(atWeightThresholdRes.sealedCrateIds.length, 1);

  // 3. >= 95% usable volume for NORMAL (usable = 60*40*35*0.90 = 75,600 cm³; 95% = 71,820 cm³)
  // Item 60*40*30 = 72,000 cm³ (>= 71,820 and <= 75,600), light weight 5 kg -> auto SEALED by volume
  const atVolThresholdRes = packItemsOnline(
    [
      {
        itemId: 'v-95',
        code: 'V-95',
        facilityId: 'fac-1',
        zoneCode: 'Z1',
        weightKg: 5,
        lengthCm: 60,
        widthCm: 40,
        heightCm: 30, // 72,000 cm³ -> 95.24% of usable volume
        storageType: 'NORMAL',
      },
    ],
    DEFAULT_CRATE_SPEC,
    DEFAULT_FILL_RATIOS,
    []
  );
  assert.equal(atVolThresholdRes.assignments[0].crateAutoSealed, true);
  assert.equal(atVolThresholdRes.newCrates[0].status, 'SEALED');
});
