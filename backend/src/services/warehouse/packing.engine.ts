import {
  CratePlacementItem,
  CrateSpec,
  DEFAULT_AUTO_SEAL_RATIO,
  DimensionsCm,
  FillRatioByStorageType,
  NewCrateCodeInfo,
  OpenCrateState,
  PackingAssignment,
  PackingExceptionRecord,
  PackingItemInput,
  PackingResult,
  PackItemsOptions,
  ResolvedStorageClassification,
  STORAGE_TYPE_LABEL_VI,
  STORAGE_TYPE_PREFIX,
  StorageResolutionOrderInput,
  StorageResolutionPackageInput,
  StorageType,
} from './packing.types';
import { formatWarehouseErrorMessage, WarehouseMessages } from './warehouse-messages';

const EPSILON = 1e-6;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function normalizeStorageType(raw?: StorageType | string | null): StorageType | null {
  if (!raw) return null;
  const upper = String(raw).trim().toUpperCase();
  if (upper === 'FROZEN' || upper === 'FRAGILE' || upper === 'NORMAL') {
    return upper;
  }
  return null;
}

/**
 * Pure helper to resolve storageType & placeOnTop with strict priority:
 *   FROZEN > FRAGILE > NORMAL
 * - If package already has explicit storageType: use it directly.
 *   (If FROZEN and isFragile or placeOnTop => placeOnTop = true)
 * - Otherwise infer for legacy data:
 *   - serviceCode === 'COLD_CHAIN' OR non-empty temperatureRequirement => FROZEN
 *     (if also isFragile => placeOnTop = true)
 *   - isFragile => FRAGILE
 *   - otherwise => NORMAL
 */
export function resolveStorageType(
  pkg: StorageResolutionPackageInput,
  order?: StorageResolutionOrderInput | null
): ResolvedStorageClassification {
  const explicit = normalizeStorageType(pkg.storageType);
  const isFragile = Boolean(pkg.isFragile);
  const explicitPlaceOnTop = Boolean(pkg.placeOnTop);

  if (explicit) {
    return {
      storageType: explicit,
      placeOnTop: explicitPlaceOnTop || (explicit === 'FROZEN' && isFragile),
    };
  }

  const serviceCode = (order?.serviceCode ?? order?.service?.serviceCode ?? '')
    .toString()
    .trim()
    .toUpperCase();
  const hasTempReq = Boolean(
    pkg.temperatureRequirement && pkg.temperatureRequirement.trim().length > 0
  );
  const isCold = serviceCode === 'COLD_CHAIN' || hasTempReq;

  if (isCold) {
    return {
      storageType: 'FROZEN',
      placeOnTop: explicitPlaceOnTop || isFragile,
    };
  }

  if (isFragile) {
    return {
      storageType: 'FRAGILE',
      placeOnTop: explicitPlaceOnTop,
    };
  }

  return {
    storageType: 'NORMAL',
    placeOnTop: explicitPlaceOnTop,
  };
}

/**
 * Extract short display code (e.g. "DL-001") from full toteCode
 * (e.g. "FAC_HCM-ZONE_W_LOCAL-DL-001" -> "DL-001").
 */
export function extractShortToteCode(toteCode: string): string {
  const clean = (toteCode || '').trim();
  const match = clean.match(/(DL|DV|TH)-(\d+)$/i);
  if (match) {
    return `${match[1].toUpperCase()}-${match[2]}`;
  }
  return clean;
}

/**
 * Format full tote code: {FACILITY}-{ZONE}-{DL|DV|TH}-{seq 3 digits}
 */
export function formatToteCode(
  facilityCode: string,
  zoneCode: string,
  storageType: StorageType,
  seq: number
): { crateCode: string; shortCode: string } {
  const prefix = STORAGE_TYPE_PREFIX[storageType];
  const seqStr = String(seq).padStart(3, '0');
  const shortCode = `${prefix}-${seqStr}`;
  const facPart = facilityCode.trim().replace(/[^a-zA-Z0-9_-]/g, '_').toUpperCase();
  const zonePart = zoneCode.trim().replace(/[^a-zA-Z0-9_-]/g, '_').toUpperCase();
  const crateCode = facPart
    ? `${facPart}-${zonePart}-${shortCode}`
    : `${zonePart}-${shortCode}`;
  return { crateCode, shortCode };
}

/**
 * Validate whether a toteCode conforms to the new standard format:
 *   {FACILITY}-{ZONE}-{DL|DV|TH}-{seq (>=3 digits)}
 * Anchored at tail `-(DL|DV|TH)-\d{3,}$` so facility/zone codes containing "-" (e.g. "HCM-TD") are accepted.
 * Legacy tote codes (e.g. "TOTE-ZONE-W-LOCAL-001") return false.
 */
export function isValidStandardToteCode(
  toteCode: string,
  storageType?: StorageType
): boolean {
  const clean = (toteCode || '').trim();
  if (!clean || /^TOTE-/i.test(clean)) {
    return false;
  }
  const tailMatch = clean.match(/-(DL|DV|TH)-(\d{3,})$/i);
  if (!tailMatch) {
    return false;
  }
  // Prefix before `-(DL|DV|TH)-seq` must contain at least {FACILITY}-{ZONE} (i.e. non-empty segments separated by '-')
  const head = clean.slice(0, tailMatch.index);
  if (!/^[A-Z0-9_]+(?:-[A-Z0-9_]+)+$/i.test(head)) {
    return false;
  }
  if (storageType) {
    return tailMatch[1].toUpperCase() === STORAGE_TYPE_PREFIX[storageType];
  }
  return true;
}

/**
 * Determine whether an existing OpenCrateState is eligible to accept newly scanned packages.
 * Legacy totes (created before migration with null/incomplete snapshots or legacy TOTE-* codes)
 * are strictly excluded from automatic packing candidates while still allowed to be SEALED/LOADED.
 */
export function isCrateEligibleForPacking(
  crate: OpenCrateState
): crate is OpenCrateState & {
  innerLengthCm: number;
  innerWidthCm: number;
  innerHeightCm: number;
  maxWeightKg: number;
  tareWeightKg: number;
  maxFillRatio: number;
} {
  if (crate.status !== 'OPEN') return false;
  if (!isValidStandardToteCode(crate.crateCode, crate.storageType)) return false;

  const {
    innerLengthCm,
    innerWidthCm,
    innerHeightCm,
    maxWeightKg,
    tareWeightKg,
    maxFillRatio,
  } = crate;

  if (
    innerLengthCm === null || innerLengthCm === undefined || !Number.isFinite(innerLengthCm) || innerLengthCm <= 0 ||
    innerWidthCm === null || innerWidthCm === undefined || !Number.isFinite(innerWidthCm) || innerWidthCm <= 0 ||
    innerHeightCm === null || innerHeightCm === undefined || !Number.isFinite(innerHeightCm) || innerHeightCm <= 0 ||
    maxWeightKg === null || maxWeightKg === undefined || !Number.isFinite(maxWeightKg) || maxWeightKg <= 0 ||
    tareWeightKg === null || tareWeightKg === undefined || !Number.isFinite(tareWeightKg) || tareWeightKg < 0 ||
    maxFillRatio === null || maxFillRatio === undefined || !Number.isFinite(maxFillRatio) || maxFillRatio <= 0 || maxFillRatio > 1
  ) {
    return false;
  }

  return true;
}

/**
 * Check if an item fits inside crate inner dimensions.
 * - keepUpright = true: only 2 orientations around vertical axis (height fixed).
 * - keepUpright = false: all 6 axis-aligned 3D rotations.
 * Returns the first fitting orientation, or null if it cannot fit.
 */
export function findFittingOrientation(
  itemDims: DimensionsCm,
  crateInnerDims: DimensionsCm,
  keepUpright: boolean = false
): DimensionsCm | null {
  const { lengthCm: L, widthCm: W, heightCm: H } = itemDims;
  const { lengthCm: cL, widthCm: cW, heightCm: cH } = crateInnerDims;

  if (
    !Number.isFinite(L) || !Number.isFinite(W) || !Number.isFinite(H) ||
    L <= 0 || W <= 0 || H <= 0 ||
    !Number.isFinite(cL) || !Number.isFinite(cW) || !Number.isFinite(cH) ||
    cL <= 0 || cW <= 0 || cH <= 0
  ) {
    return null;
  }

  const candidates: DimensionsCm[] = keepUpright
    ? [
        { lengthCm: L, widthCm: W, heightCm: H },
        { lengthCm: W, widthCm: L, heightCm: H },
      ]
    : [
        { lengthCm: L, widthCm: W, heightCm: H },
        { lengthCm: L, widthCm: H, heightCm: W },
        { lengthCm: W, widthCm: L, heightCm: H },
        { lengthCm: W, widthCm: H, heightCm: L },
        { lengthCm: H, widthCm: L, heightCm: W },
        { lengthCm: H, widthCm: W, heightCm: L },
      ];

  for (const rot of candidates) {
    if (
      rot.lengthCm <= cL + EPSILON &&
      rot.widthCm <= cW + EPSILON &&
      rot.heightCm <= cH + EPSILON
    ) {
      return rot;
    }
  }

  return null;
}

export function computeCrateInnerVolumeCm3(dims: {
  innerLengthCm: number;
  innerWidthCm: number;
  innerHeightCm: number;
}): number {
  return dims.innerLengthCm * dims.innerWidthCm * dims.innerHeightCm;
}

export function computeCrateMaxUsableVolumeCm3(crate: {
  innerLengthCm: number;
  innerWidthCm: number;
  innerHeightCm: number;
  maxFillRatio: number;
}): number {
  return computeCrateInnerVolumeCm3(crate) * crate.maxFillRatio;
}

/**
 * Compute placement order inside a crate (1 = bottom-most, N = top-most):
 * - placeOnTop items ALWAYS come last (on top).
 * - Non-placeOnTop items sorted by weight DESC, then volume DESC (heaviest/largest at bottom).
 *   For FRAGILE, this guarantees the heaviest item is always placed first at the bottom.
 * - Among placeOnTop items, heavier ones are below lighter ones.
 */
export function sortCratePlacements(
  items: Omit<CratePlacementItem, 'placementOrder'>[],
  _storageType: StorageType
): CratePlacementItem[] {
  const sorted = [...items].sort((a, b) => {
    if (a.placeOnTop !== b.placeOnTop) {
      return a.placeOnTop ? 1 : -1;
    }
    if (Math.abs(b.weightKg - a.weightKg) > EPSILON) {
      return b.weightKg - a.weightKg;
    }
    if (Math.abs(b.volumeCm3 - a.volumeCm3) > EPSILON) {
      return b.volumeCm3 - a.volumeCm3;
    }
    return a.code.localeCompare(b.code);
  });

  return sorted.map((item, idx) => ({
    ...item,
    placementOrder: idx + 1,
  }));
}

function cloneCrateState(crate: OpenCrateState): OpenCrateState {
  return {
    ...crate,
    shortCode: crate.shortCode || extractShortToteCode(crate.crateCode),
    openedAt: new Date(crate.openedAt),
    items: (crate.items || []).map((it) => ({
      ...it,
      rotatedDims: it.rotatedDims ? { ...it.rotatedDims } : null,
    })),
  };
}

interface NormalizedPackingItem {
  raw: PackingItemInput;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  volumeCm3: number;
  storageType: StorageType;
  placeOnTop: boolean;
  keepUpright: boolean;
}

/**
 * Pure Warehouse Crate Packing Function.
 *
 * Accepts (items, crateSpec, fillRatios, openCrates, options) and returns
 * (assignments, newCrates, updatedCrates, sealedCrateIds, placementsByCrateId, exceptions)
 * without mutating any inputs or touching DB/UI.
 *
 * Rules:
 * - Key for crate matching = (facilityId, zoneCode, storageType).
 * - Uses each open crate's OWN snapshot specs (inner dimensions, maxWeightKg, maxFillRatio)
 *   so SystemSetting changes do not affect already-open crates.
 * - ONLINE mode: preserves item order, applies Best Fit directly.
 * - OFFLINE mode (order/batch scan): sorts items by weight DESC, then volume DESC (FFD) + Best Fit.
 * - Best Fit: picks the OPEN crate of matching (facility, zone, storageType) that fits the item
 *   (dimensions + weight + usable volume) and leaves the SMALLEST remaining usable volume.
 * - Lazy creation: only creates a new crate when no existing OPEN crate can fit the item.
 * - Auto-seal: marks crate SEALED when reaching maxWeightKg or maxUsableVolumeCm3.
 */
export function packItems(
  items: PackingItemInput[],
  crateSpec: CrateSpec,
  fillRatios: FillRatioByStorageType,
  openCrates: OpenCrateState[],
  options: PackItemsOptions = { mode: 'ONLINE' }
): PackingResult {
  const now = options.now ?? new Date();
  const autoSealRatio =
    options.autoSealRatio !== undefined && Number.isFinite(options.autoSealRatio)
      ? options.autoSealRatio
      : DEFAULT_AUTO_SEAL_RATIO;
  const workingCrates: OpenCrateState[] = openCrates.map(cloneCrateState);
  const existingCrateIds = new Set(workingCrates.map((c) => c.crateId));
  const modifiedExistingIds = new Set<string>();
  const newCrates: OpenCrateState[] = [];
  const sealedCrateIdSet = new Set<string>();
  const assignments: PackingAssignment[] = [];
  const exceptions: PackingExceptionRecord[] = [];

  // Track synthetic sequence per (facilityId, zoneCode, storageType) when no custom codeGenerator is passed
  const localSeqCounter = new Map<string, number>();

  const generateNewCrateCode = (
    facilityId: string,
    zoneCode: string,
    storageType: StorageType
  ): NewCrateCodeInfo => {
    const key = `${facilityId}::${zoneCode}::${storageType}`;
    const nextIdx = (localSeqCounter.get(key) || 0) + 1;
    localSeqCounter.set(key, nextIdx);

    if (options.codeGenerator) {
      return options.codeGenerator({
        facilityId,
        zoneCode,
        storageType,
        sequenceIndex: nextIdx,
      });
    }

    // Determine next unused seq among existing standard crates of same key
    const prefix = STORAGE_TYPE_PREFIX[storageType];
    let maxExisting = 0;
    for (const c of workingCrates) {
      if (
        c.facilityId === facilityId &&
        c.zoneCode === zoneCode &&
        c.storageType === storageType &&
        isValidStandardToteCode(c.crateCode, storageType)
      ) {
        const m = c.crateCode.match(new RegExp(`${prefix}-(\\d+)$`, 'i'));
        if (m) {
          const parsed = parseInt(m[1], 10);
          if (!Number.isNaN(parsed) && parsed > maxExisting) {
            maxExisting = parsed;
          }
        }
      }
    }
    const seq = maxExisting + 1;
    const facCode = options.facilityCode?.trim() || facilityId;
    const { crateCode, shortCode } = formatToteCode(
      facCode,
      zoneCode,
      storageType,
      seq
    );
    return {
      crateId: `new-crate-${storageType.toLowerCase()}-${seq}-${newCrates.length + 1}`,
      crateCode,
      shortCode,
    };
  };

  // Step 1: Validate basic required fields (weight & dimensions) and resolve storageType
  const validItems: NormalizedPackingItem[] = [];

  for (const raw of items) {
    const weightKg = raw.weightKg;
    if (weightKg === null || weightKg === undefined || !Number.isFinite(weightKg) || weightKg <= 0) {
      const formatted = formatWarehouseErrorMessage('MISSING_WEIGHT', { rawCode: raw.code });
      exceptions.push({
        rawCode: raw.code,
        itemId: raw.itemId,
        orderId: raw.orderId ?? null,
        facilityId: raw.facilityId,
        reasonCode: 'MISSING_WEIGHT',
        message: formatted.message,
        details: formatted.details,
      });
      continue;
    }

    const { lengthCm, widthCm, heightCm } = raw;
    if (
      lengthCm === null || lengthCm === undefined || !Number.isFinite(lengthCm) || lengthCm <= 0 ||
      widthCm === null || widthCm === undefined || !Number.isFinite(widthCm) || widthCm <= 0 ||
      heightCm === null || heightCm === undefined || !Number.isFinite(heightCm) || heightCm <= 0
    ) {
      const formatted = formatWarehouseErrorMessage('MISSING_DIMENSIONS', { rawCode: raw.code });
      exceptions.push({
        rawCode: raw.code,
        itemId: raw.itemId,
        orderId: raw.orderId ?? null,
        facilityId: raw.facilityId,
        reasonCode: 'MISSING_DIMENSIONS',
        message: formatted.message,
        details: formatted.details,
      });
      continue;
    }

    const resolved = resolveStorageType(
      {
        storageType: raw.storageType,
        isFragile: raw.isFragile,
        temperatureRequirement: raw.temperatureRequirement,
        placeOnTop: raw.placeOnTop,
      },
      { serviceCode: raw.serviceCode }
    );

    validItems.push({
      raw,
      weightKg,
      lengthCm,
      widthCm,
      heightCm,
      volumeCm3: lengthCm * widthCm * heightCm,
      storageType: resolved.storageType,
      placeOnTop: resolved.placeOnTop,
      keepUpright: Boolean(raw.keepUpright),
    });
  }

  // Step 2: Order items (OFFLINE => FFD: weight DESC, tie-break volume DESC; ONLINE => preserve order)
  const orderedItems =
    options.mode === 'OFFLINE'
      ? [...validItems].sort((a, b) => {
          if (Math.abs(b.weightKg - a.weightKg) > EPSILON) {
            return b.weightKg - a.weightKg;
          }
          if (Math.abs(b.volumeCm3 - a.volumeCm3) > EPSILON) {
            return b.volumeCm3 - a.volumeCm3;
          }
          return a.raw.code.localeCompare(b.raw.code);
        })
      : validItems;

  // Step 3: Place each item using Best Fit on matching (facilityId, zoneCode, storageType)
  for (const item of orderedItems) {
    let bestCrate: (OpenCrateState & {
      innerLengthCm: number;
      innerWidthCm: number;
      innerHeightCm: number;
      maxWeightKg: number;
      tareWeightKg: number;
      maxFillRatio: number;
    }) | null = null;
    let bestRotatedDims: DimensionsCm | null = null;
    let bestRemainingVol = Infinity;

    for (const crate of workingCrates) {
      // Automatically exclude non-OPEN and legacy totes (null snapshot or legacy code format)
      if (!isCrateEligibleForPacking(crate)) continue;
      if (
        crate.facilityId !== item.raw.facilityId ||
        crate.zoneCode !== item.raw.zoneCode ||
        crate.storageType !== item.storageType
      ) {
        continue;
      }

      // Check against THIS crate's snapshot specs (never current SystemSetting!)
      const rotated = findFittingOrientation(
        { lengthCm: item.lengthCm, widthCm: item.widthCm, heightCm: item.heightCm },
        {
          lengthCm: crate.innerLengthCm,
          widthCm: crate.innerWidthCm,
          heightCm: crate.innerHeightCm,
        },
        item.keepUpright
      );
      if (!rotated) continue;

      // currentWeightKg tracks goods-only weight (EXCLUDING tareWeightKg)
      const projectedWeight = crate.currentWeightKg + item.weightKg;
      if (projectedWeight > crate.maxWeightKg + EPSILON) continue;

      const maxUsableVol = computeCrateMaxUsableVolumeCm3(crate);
      const projectedVol = crate.currentVolumeCm3 + item.volumeCm3;
      if (projectedVol > maxUsableVol + EPSILON) continue;

      const remainingVol = maxUsableVol - projectedVol;
      if (remainingVol < bestRemainingVol - EPSILON) {
        bestRemainingVol = remainingVol;
        bestCrate = crate;
        bestRotatedDims = rotated;
      }
    }

    let isNewCrate = false;

    // Lazy creation if no existing OPEN crate fits
    if (!bestCrate || !bestRotatedDims) {
      const fillRatio = fillRatios[item.storageType];

      if (item.weightKg > crateSpec.maxWeightKg + EPSILON) {
        const formatted = formatWarehouseErrorMessage('OVERWEIGHT', {
          rawCode: item.raw.code,
          weightKg: round2(item.weightKg),
          maxWeightKg: crateSpec.maxWeightKg,
        });
        exceptions.push({
          rawCode: item.raw.code,
          itemId: item.raw.itemId,
          orderId: item.raw.orderId ?? null,
          facilityId: item.raw.facilityId,
          reasonCode: 'OVERWEIGHT',
          message: formatted.message,
          details: formatted.details,
        });
        continue;
      }

      const rotatedForNew = findFittingOrientation(
        { lengthCm: item.lengthCm, widthCm: item.widthCm, heightCm: item.heightCm },
        {
          lengthCm: crateSpec.innerLengthCm,
          widthCm: crateSpec.innerWidthCm,
          heightCm: crateSpec.innerHeightCm,
        },
        item.keepUpright
      );

      const newMaxUsableVol =
        crateSpec.innerLengthCm *
        crateSpec.innerWidthCm *
        crateSpec.innerHeightCm *
        fillRatio;

      if (!rotatedForNew || item.volumeCm3 > newMaxUsableVol + EPSILON) {
        const formatted = formatWarehouseErrorMessage('OVERSIZED', {
          rawCode: item.raw.code,
          storageType: item.storageType,
          lengthCm: item.lengthCm,
          widthCm: item.widthCm,
          heightCm: item.heightCm,
          innerLengthCm: crateSpec.innerLengthCm,
          innerWidthCm: crateSpec.innerWidthCm,
          innerHeightCm: crateSpec.innerHeightCm,
          keepUpright: item.keepUpright,
        });
        exceptions.push({
          rawCode: item.raw.code,
          itemId: item.raw.itemId,
          orderId: item.raw.orderId ?? null,
          facilityId: item.raw.facilityId,
          reasonCode: 'OVERSIZED',
          message: formatted.message,
          details: formatted.details,
        });
        continue;
      }

      const codeInfo = generateNewCrateCode(
        item.raw.facilityId,
        item.raw.zoneCode,
        item.storageType
      );

      const created = {
        crateId: codeInfo.crateId,
        crateCode: codeInfo.crateCode,
        shortCode: codeInfo.shortCode,
        facilityId: item.raw.facilityId,
        zoneCode: item.raw.zoneCode,
        storageType: item.storageType,
        status: 'OPEN' as const,
        // Snapshot specs onto this new crate
        innerLengthCm: crateSpec.innerLengthCm,
        innerWidthCm: crateSpec.innerWidthCm,
        innerHeightCm: crateSpec.innerHeightCm,
        maxWeightKg: crateSpec.maxWeightKg,
        tareWeightKg: crateSpec.tareWeightKg,
        maxFillRatio: fillRatio,
        openedAt: new Date(now),
        // Goods-only weight (EXCLUDES tareWeightKg)
        currentWeightKg: 0,
        currentVolumeCm3: 0,
        items: [] as CratePlacementItem[],
      };

      workingCrates.push(created);
      newCrates.push(created);
      bestCrate = created;
      bestRotatedDims = rotatedForNew;
      isNewCrate = true;
    }

    // Assign item to bestCrate (currentWeightKg = goods-only weight, EXCLUDES tareWeightKg)
    bestCrate.currentWeightKg = round2(bestCrate.currentWeightKg + item.weightKg);
    bestCrate.currentVolumeCm3 = round2(bestCrate.currentVolumeCm3 + item.volumeCm3);

    const nextItems = sortCratePlacements(
      [
        ...bestCrate.items,
        {
          itemId: item.raw.itemId,
          code: item.raw.code,
          weightKg: item.weightKg,
          volumeCm3: item.volumeCm3,
          placeOnTop: item.placeOnTop,
          rotatedDims: bestRotatedDims,
        },
      ],
      bestCrate.storageType
    );
    bestCrate.items = nextItems;

    if (existingCrateIds.has(bestCrate.crateId)) {
      modifiedExistingIds.add(bestCrate.crateId);
    }

    const maxUsableVol = computeCrateMaxUsableVolumeCm3(bestCrate);
    const totalInnerVol = computeCrateInnerVolumeCm3(bestCrate);
    const rawWeightRatio = bestCrate.currentWeightKg / bestCrate.maxWeightKg;
    const rawUsableVolRatio = bestCrate.currentVolumeCm3 / maxUsableVol;
    const weightRatio = round4(rawWeightRatio);
    const fillRatioActual = round4(bestCrate.currentVolumeCm3 / totalInnerVol);

    // Auto-seal (SEALED) when weight >= autoSealRatio * maxWeight OR volume >= autoSealRatio * (innerVol * maxFillRatio)
    let crateAutoSealed = false;
    if (
      rawWeightRatio >= autoSealRatio - EPSILON ||
      rawUsableVolRatio >= autoSealRatio - EPSILON
    ) {
      bestCrate.status = 'SEALED';
      sealedCrateIdSet.add(bestCrate.crateId);
      crateAutoSealed = true;
    }

    const placedEntry = bestCrate.items.find((x) => x.itemId === item.raw.itemId)!;

    assignments.push({
      itemId: item.raw.itemId,
      code: item.raw.code,
      orderId: item.raw.orderId ?? null,
      crateId: bestCrate.crateId,
      crateCode: bestCrate.crateCode,
      shortCode: bestCrate.shortCode,
      isNewCrate,
      facilityId: bestCrate.facilityId,
      zoneCode: bestCrate.zoneCode,
      storageType: bestCrate.storageType,
      placeOnTop: item.placeOnTop,
      rotatedDims: bestRotatedDims,
      placementOrder: placedEntry.placementOrder,
      crateAutoSealed,
      crateWeightKg: bestCrate.currentWeightKg,
      crateVolumeCm3: bestCrate.currentVolumeCm3,
      crateMaxWeightKg: bestCrate.maxWeightKg,
      crateMaxUsableVolumeCm3: round2(maxUsableVol),
      crateWeightRatio: weightRatio,
      crateFillRatio: fillRatioActual,
      instruction: WarehouseMessages.sortInstruction(bestCrate.shortCode),
    });
  }

  // Re-sync final placementOrder on each assignment after all items in the batch are placed
  const placementsByCrateId: Record<string, CratePlacementItem[]> = {};
  for (const crate of workingCrates) {
    if (modifiedExistingIds.has(crate.crateId) || !existingCrateIds.has(crate.crateId)) {
      placementsByCrateId[crate.crateId] = crate.items;
    }
  }

  for (const a of assignments) {
    const finalItem = placementsByCrateId[a.crateId]?.find((x) => x.itemId === a.itemId);
    if (finalItem) {
      a.placementOrder = finalItem.placementOrder;
    }
  }

  const updatedCrates = workingCrates.filter((c) => modifiedExistingIds.has(c.crateId));

  return {
    assignments,
    newCrates,
    updatedCrates,
    sealedCrateIds: Array.from(sealedCrateIdSet),
    placementsByCrateId,
    exceptions,
  };
}

/**
 * Convenience wrapper for single-item online scan (Best Fit directly).
 */
export function packItemsOnline(
  items: PackingItemInput[],
  crateSpec: CrateSpec,
  fillRatios: FillRatioByStorageType,
  openCrates: OpenCrateState[],
  options?: Omit<PackItemsOptions, 'mode'>
): PackingResult {
  return packItems(items, crateSpec, fillRatios, openCrates, {
    ...options,
    mode: 'ONLINE',
  });
}

/**
 * Convenience wrapper for offline batch/order scan (FFD + Best Fit).
 */
export function packItemsOffline(
  items: PackingItemInput[],
  crateSpec: CrateSpec,
  fillRatios: FillRatioByStorageType,
  openCrates: OpenCrateState[],
  options?: Omit<PackItemsOptions, 'mode'>
): PackingResult {
  return packItems(items, crateSpec, fillRatios, openCrates, {
    ...options,
    mode: 'OFFLINE',
  });
}
