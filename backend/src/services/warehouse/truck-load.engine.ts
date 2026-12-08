import { extractShortToteCode } from './packing.engine';
import {
  CandidateVehicleInput,
  DEFAULT_TRUCK_LOAD_CONFIG,
  STORAGE_TYPE_LABEL_VI,
  StorageType,
  SuggestedSmallerVehicle,
  TruckLoadConfig,
  TruckLoadEvaluation,
  TruckLoadingOrderItem,
  TruckLoadStatus,
  TruckToteInput,
  TruckVehicleInput,
  ValidateAddToteResult,
} from './packing.types';

const EPSILON = 1e-6;

const STORAGE_LOAD_PRIORITY: Readonly<Record<StorageType, number>> = {
  NORMAL: 1,  // Bottom / loaded first
  FROZEN: 2,  // Middle
  FRAGILE: 3, // Top / loaded last
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * Compute gross weight of a tote = goods weight + tare (shell) weight.
 */
export function computeToteGrossWeightKg(tote: Pick<TruckToteInput, 'goodsWeightKg' | 'tareWeightKg'>): number {
  return Math.max(0, Number(tote.goodsWeightKg || 0)) + Math.max(0, Number(tote.tareWeightKg || 0));
}

/**
 * Compute occupied volume (m³) of a tote on a truck from its OUTER dimensions (L×W×H cm -> m³),
 * regardless of how full or empty the tote is inside.
 * Priority: outerLengthCm/Width/Height -> explicit outer volumeM3 -> inner dimensions fallback (legacy unit tests only).
 */
export function computeToteVolumeM3(
  tote: Pick<
    TruckToteInput,
    | 'outerLengthCm'
    | 'outerWidthCm'
    | 'outerHeightCm'
    | 'volumeM3'
    | 'innerLengthCm'
    | 'innerWidthCm'
    | 'innerHeightCm'
  >
): number {
  const outerL = Number(tote.outerLengthCm || 0);
  const outerW = Number(tote.outerWidthCm || 0);
  const outerH = Number(tote.outerHeightCm || 0);
  if (outerL > 0 && outerW > 0 && outerH > 0) {
    return (outerL * outerW * outerH) / 1_000_000;
  }
  if (tote.volumeM3 !== null && tote.volumeM3 !== undefined && Number.isFinite(tote.volumeM3) && tote.volumeM3 > 0) {
    return tote.volumeM3;
  }
  const L = Number(tote.innerLengthCm || 0);
  const W = Number(tote.innerWidthCm || 0);
  const H = Number(tote.innerHeightCm || 0);
  if (L > 0 && W > 0 && H > 0) {
    return (L * W * H) / 1_000_000;
  }
  return 0;
}

/**
 * Suggest optimal loading order onto the truck:
 * 1. Multi-stop LIFO: higher deliveryStopSequence (later stop) loads FIRST (deeper inside truck).
 * 2. Storage layer: NORMAL (heavy bottom) -> FROZEN (middle) -> FRAGILE (top).
 * 3. Within same stop & storage type: heavier totes load FIRST.
 */
export function suggestTruckLoadingOrder(totes: TruckToteInput[]): TruckLoadingOrderItem[] {
  const hasStopSequences = totes.some(
    (t) => t.deliveryStopSequence !== null && t.deliveryStopSequence !== undefined
  );

  const sorted = [...totes].sort((a, b) => {
    if (hasStopSequences) {
      const stopA = a.deliveryStopSequence ?? 0;
      const stopB = b.deliveryStopSequence ?? 0;
      if (stopA !== stopB) {
        // LIFO: later delivery stop goes deeper into the truck (loaded earlier)
        return stopB - stopA;
      }
    }

    const prioA = STORAGE_LOAD_PRIORITY[a.storageType] ?? 1;
    const prioB = STORAGE_LOAD_PRIORITY[b.storageType] ?? 1;
    if (prioA !== prioB) {
      return prioA - prioB;
    }

    const weightDiff = computeToteGrossWeightKg(b) - computeToteGrossWeightKg(a);
    if (Math.abs(weightDiff) > EPSILON) {
      return weightDiff;
    }

    return a.toteCode.localeCompare(b.toteCode);
  });

  return sorted.map((tote, idx) => {
    const shortCode = tote.shortCode || extractShortToteCode(tote.toteCode);
    const grossWeightKg = round2(computeToteGrossWeightKg(tote));
    const layerHint =
      tote.storageType === 'NORMAL'
        ? 'Xếp tầng dưới (hàng thường / chịu lực)'
        : tote.storageType === 'FROZEN'
          ? 'Xếp khu vực giữa / khoang lạnh'
          : 'Xếp tầng trên cùng (hàng dễ vỡ)';
    const stopHint =
      tote.deliveryStopSequence !== null && tote.deliveryStopSequence !== undefined
        ? ` — Điểm giao #${tote.deliveryStopSequence}${tote.destinationName ? ` (${tote.destinationName})` : ''} (LIFO)`
        : '';

    return {
      loadSequence: idx + 1,
      toteId: tote.toteId,
      toteCode: tote.toteCode,
      shortCode,
      storageType: tote.storageType,
      grossWeightKg,
      deliveryStopSequence: tote.deliveryStopSequence ?? null,
      destinationName: tote.destinationName ?? null,
      positionHint: `${layerHint}${stopHint}`,
    };
  });
}

/**
 * Find the best smaller available vehicle at the same facility:
 * - maxWeightKg < currentVehicleMaxWeightKg
 * - maxWeightKg >= totalLoadedWeightKg
 * - If any loaded tote is FROZEN, candidate must have isRefrigerated = true
 * - If candidate has maxVolumeM3 > 0, must satisfy maxVolumeM3 >= totalLoadedVolumeM3
 * Picks the candidate giving the HIGHEST resulting weight utilization ratio.
 */
export function suggestSmallerVehicle(
  currentVehicleMaxWeightKg: number,
  totalLoadedWeightKg: number,
  totalLoadedVolumeM3: number,
  hasFrozenTote: boolean,
  availableVehicles: CandidateVehicleInput[] = []
): SuggestedSmallerVehicle | null {
  if (totalLoadedWeightKg <= 0 || currentVehicleMaxWeightKg <= 0) {
    return null;
  }

  let best: SuggestedSmallerVehicle | null = null;

  for (const v of availableVehicles) {
    if (!Number.isFinite(v.maxWeightKg) || v.maxWeightKg <= 0) continue;
    if (v.maxWeightKg >= currentVehicleMaxWeightKg - EPSILON) continue;
    if (v.maxWeightKg < totalLoadedWeightKg - EPSILON) continue;
    if (hasFrozenTote && !v.isRefrigerated) continue;
    if (
      v.maxVolumeM3 !== null &&
      v.maxVolumeM3 !== undefined &&
      v.maxVolumeM3 > 0 &&
      v.maxVolumeM3 < totalLoadedVolumeM3 - EPSILON
    ) {
      continue;
    }

    const projectedWeightRatio = round4(totalLoadedWeightKg / v.maxWeightKg);
    if (!best || projectedWeightRatio > best.projectedWeightRatio + EPSILON) {
      best = {
        vehicleId: v.vehicleId,
        vehicleCode: v.vehicleCode,
        plateNumber: v.plateNumber,
        maxWeightKg: v.maxWeightKg,
        maxVolumeM3: v.maxVolumeM3 ?? null,
        projectedWeightRatio,
      };
    }
  }

  return best;
}

/**
 * Pure Truck Load Evaluation Function.
 *
 * Weight ratio = Σ(goodsWeightKg + tareWeightKg of LOADED totes) / vehicle.maxWeightKg
 * Volume ratio = Σ(tote volumeM3) / vehicle.maxVolumeM3
 */
export function evaluateTruckLoad(
  vehicle: TruckVehicleInput,
  loadedTotes: TruckToteInput[],
  config: TruckLoadConfig = DEFAULT_TRUCK_LOAD_CONFIG,
  availableVehicles: CandidateVehicleInput[] = []
): TruckLoadEvaluation {
  const minLoadRatio = config.minLoadRatio;
  const bulkyVolumeRatio = config.bulkyVolumeRatio;

  let totalGoodsWeightKg = 0;
  let totalTareWeightKg = 0;
  let totalLoadedVolumeM3 = 0;
  const frozenTotes: TruckToteInput[] = [];

  for (const tote of loadedTotes) {
    totalGoodsWeightKg += Math.max(0, Number(tote.goodsWeightKg || 0));
    totalTareWeightKg += Math.max(0, Number(tote.tareWeightKg || 0));
    totalLoadedVolumeM3 += computeToteVolumeM3(tote);
    if (tote.storageType === 'FROZEN') {
      frozenTotes.push(tote);
    }
  }

  totalGoodsWeightKg = round2(totalGoodsWeightKg);
  totalTareWeightKg = round2(totalTareWeightKg);
  const totalLoadedWeightKg = round2(totalGoodsWeightKg + totalTareWeightKg);
  totalLoadedVolumeM3 = round4(totalLoadedVolumeM3);

  const maxWeightKg =
    vehicle.maxWeightKg !== null &&
    vehicle.maxWeightKg !== undefined &&
    Number.isFinite(vehicle.maxWeightKg) &&
    vehicle.maxWeightKg > 0
      ? vehicle.maxWeightKg
      : null;

  const maxVolumeM3 =
    vehicle.maxVolumeM3 !== null &&
    vehicle.maxVolumeM3 !== undefined &&
    Number.isFinite(vehicle.maxVolumeM3) &&
    vehicle.maxVolumeM3 > 0
      ? vehicle.maxVolumeM3
      : null;

  const rawWeightRatio = maxWeightKg !== null ? totalLoadedWeightKg / maxWeightKg : null;
  const rawVolumeRatio = maxVolumeM3 !== null ? totalLoadedVolumeM3 / maxVolumeM3 : null;
  const weightRatio = rawWeightRatio !== null ? round4(rawWeightRatio) : null;
  const volumeRatio = rawVolumeRatio !== null ? round4(rawVolumeRatio) : null;

  const warnings: string[] = [];
  const blockingErrors: string[] = [];

  // Refrigeration constraint check
  if (frozenTotes.length > 0 && !vehicle.isRefrigerated) {
    const codes = frozenTotes
      .map((t) => t.shortCode || extractShortToteCode(t.toteCode))
      .join(', ');
    blockingErrors.push(
      `Không thể xếp sọt Đông lạnh (${codes}) lên xe không có hệ thống làm lạnh.`
    );
  }

  let status: TruckLoadStatus = 'OK';
  let isOverloaded = false;
  let isUnderloaded = false;
  let isBulkyFullVolume = false;
  let missingWeightToMinKg = 0;
  let suggestedSmaller: SuggestedSmallerVehicle | null = null;

  // Volume overflow always blocks if maxVolumeM3 is configured (compare raw ratio with epsilon)
  if (rawVolumeRatio !== null && rawVolumeRatio > 1.0 + EPSILON) {
    isOverloaded = true;
    blockingErrors.push(
      `Vượt quá 100% thể tích thùng xe (${round2(totalLoadedVolumeM3)}/${round2(maxVolumeM3!)} m³, đạt ${Math.round(rawVolumeRatio * 100)}%). Không thể thêm sọt.`
    );
  }

  if (maxWeightKg === null) {
    status = isOverloaded || blockingErrors.length > 0 ? 'OVERLOADED' : 'UNCONFIGURED';
    warnings.push('Xe chưa khai báo tải trọng');
  } else if (rawWeightRatio! > 1.0 + EPSILON) {
    isOverloaded = true;
    status = 'OVERLOADED';
    blockingErrors.push(
      `Vượt quá 100% tải trọng xe (${totalLoadedWeightKg}/${maxWeightKg} kg, đạt ${Math.round(rawWeightRatio! * 100)}%). Không thể thêm sọt.`
    );
  } else if (isOverloaded || blockingErrors.length > 0) {
    status = 'OVERLOADED';
  } else if (rawWeightRatio! < minLoadRatio - EPSILON) {
    isUnderloaded = true;
    status = 'UNDERLOADED';
    const targetWeight = maxWeightKg * minLoadRatio;
    missingWeightToMinKg = round2(Math.max(0, targetWeight - totalLoadedWeightKg));
    const minPct = Math.round(minLoadRatio * 100);

    suggestedSmaller = suggestSmallerVehicle(
      maxWeightKg,
      totalLoadedWeightKg,
      totalLoadedVolumeM3,
      frozenTotes.length > 0,
      availableVehicles
    );

    if (rawVolumeRatio !== null && rawVolumeRatio >= bulkyVolumeRatio - EPSILON) {
      isBulkyFullVolume = true;
      warnings.push(
        `Hàng cồng kềnh, xe đã đầy thể tích (${Math.round(rawVolumeRatio * 100)}% thể tích, nhưng tải trọng mới đạt ${Math.round(rawWeightRatio! * 100)}%).`
      );
    }

    const suggestionSuffix = suggestedSmaller
      ? ` Gợi ý: gom thêm sọt cùng tuyến hoặc đổi sang xe nhỏ hơn ${suggestedSmaller.plateNumber} (${suggestedSmaller.maxWeightKg} kg — đạt ${Math.round(suggestedSmaller.projectedWeightRatio * 100)}% tải).`
      : ' Gợi ý: gom thêm sọt cùng tuyến hoặc đổi xe nhỏ hơn.';

    warnings.push(
      `Xe chưa đủ ${minPct}% tải trọng – còn thiếu ~${missingWeightToMinKg} kg.${suggestionSuffix}`
    );
  } else {
    status = 'OK';
  }

  const loadingOrder = suggestTruckLoadingOrder(loadedTotes);
  const requiresUnderloadConfirm = isUnderloaded && blockingErrors.length === 0;
  const canDispatchWithoutConfirm = blockingErrors.length === 0 && !requiresUnderloadConfirm;

  return {
    status,
    totalGoodsWeightKg,
    totalTareWeightKg,
    totalLoadedWeightKg,
    totalLoadedVolumeM3,
    vehicleMaxWeightKg: maxWeightKg,
    vehicleMaxVolumeM3: maxVolumeM3,
    weightRatio,
    volumeRatio,
    minLoadRatio,
    bulkyVolumeRatio,
    missingWeightToMinKg,
    isUnderloaded,
    isOverloaded,
    isBulkyFullVolume,
    requiresUnderloadConfirm,
    canDispatchWithoutConfirm,
    warnings,
    blockingErrors,
    suggestedSmallerVehicle: suggestedSmaller,
    loadingOrder,
  };
}

/**
 * Pure guard called before loading an incoming tote onto a truck shipment.
 * Blocks when:
 * - Incoming tote is FROZEN and vehicle.isRefrigerated = false
 * - Adding tote exceeds 100% vehicle maxWeightKg
 * - Adding tote exceeds 100% vehicle maxVolumeM3
 */
export function validateAddToteToTruck(
  vehicle: TruckVehicleInput,
  currentlyLoadedTotes: TruckToteInput[],
  incomingTote: TruckToteInput,
  config: TruckLoadConfig = DEFAULT_TRUCK_LOAD_CONFIG,
  availableVehicles: CandidateVehicleInput[] = []
): ValidateAddToteResult {
  const projectedTotes = [...currentlyLoadedTotes, incomingTote];
  const evaluation = evaluateTruckLoad(vehicle, projectedTotes, config, availableVehicles);
  const shortCode = incomingTote.shortCode || extractShortToteCode(incomingTote.toteCode);

  if (incomingTote.storageType === 'FROZEN' && !vehicle.isRefrigerated) {
    return {
      allowed: false,
      blockReasonCode: 'REFRIGERATION_REQUIRED',
      blockMessage: `Không thể nạp sọt ${STORAGE_TYPE_LABEL_VI.FROZEN} [${shortCode}] lên xe không có thùng lạnh.`,
      evaluation,
    };
  }

  const rawWeightRatio =
    evaluation.vehicleMaxWeightKg !== null
      ? evaluation.totalLoadedWeightKg / evaluation.vehicleMaxWeightKg
      : null;
  if (rawWeightRatio !== null && rawWeightRatio > 1.0 + EPSILON) {
    return {
      allowed: false,
      blockReasonCode: 'OVERWEIGHT',
      blockMessage: `Chặn thêm sọt [${shortCode}]: tổng tải sẽ đạt ${evaluation.totalLoadedWeightKg}/${evaluation.vehicleMaxWeightKg} kg (${Math.round(rawWeightRatio * 100)}%), vượt quá 100% tải trọng xe.`,
      evaluation,
    };
  }

  const rawVolumeRatio =
    evaluation.vehicleMaxVolumeM3 !== null
      ? evaluation.totalLoadedVolumeM3 / evaluation.vehicleMaxVolumeM3
      : null;
  if (rawVolumeRatio !== null && rawVolumeRatio > 1.0 + EPSILON) {
    return {
      allowed: false,
      blockReasonCode: 'OVERVOLUME',
      blockMessage: `Chặn thêm sọt [${shortCode}]: tổng thể tích sẽ đạt ${evaluation.totalLoadedVolumeM3}/${evaluation.vehicleMaxVolumeM3} m³ (${Math.round(rawVolumeRatio * 100)}%), vượt quá 100% sức chứa thùng xe.`,
      evaluation,
    };
  }

  return {
    allowed: true,
    evaluation,
  };
}
