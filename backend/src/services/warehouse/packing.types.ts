/**
 * Pure TypeScript domain types for Warehouse Crate Packing & Truck Load Engine.
 * Zero dependency on Prisma or Express.
 */

export type StorageType = 'FROZEN' | 'FRAGILE' | 'NORMAL';

export type CrateStatus = 'OPEN' | 'SEALED' | 'LOADED';

export type CratePrefix = 'DL' | 'DV' | 'TH';

export const STORAGE_TYPE_PREFIX: Readonly<Record<StorageType, CratePrefix>> = {
  FROZEN: 'DL',
  FRAGILE: 'DV',
  NORMAL: 'TH',
};

export const STORAGE_TYPE_LABEL_VI: Readonly<Record<StorageType, string>> = {
  FROZEN: 'Đông lạnh',
  FRAGILE: 'Dễ vỡ',
  NORMAL: 'Thường',
};

export interface DimensionsCm {
  lengthCm: number;
  widthCm: number;
  heightCm: number;
}

export interface CrateSpec {
  innerLengthCm: number;
  innerWidthCm: number;
  innerHeightCm: number;
  outerLengthCm?: number;
  outerWidthCm?: number;
  outerHeightCm?: number;
  maxWeightKg: number;
  tareWeightKg: number;
}

export type FillRatioByStorageType = Record<StorageType, number>;

export const DEFAULT_CRATE_OUTER_DIMS = {
  outerLengthCm: 64,
  outerWidthCm: 44,
  outerHeightCm: 38,
} as const;

export const DEFAULT_CRATE_SPEC: Readonly<Required<CrateSpec>> = {
  innerLengthCm: 60,
  innerWidthCm: 40,
  innerHeightCm: 35,
  outerLengthCm: 64,
  outerWidthCm: 44,
  outerHeightCm: 38,
  maxWeightKg: 25,
  tareWeightKg: 1.5,
};

export const DEFAULT_FILL_RATIOS: Readonly<FillRatioByStorageType> = {
  FROZEN: 0.9,
  FRAGILE: 0.7,
  NORMAL: 0.9,
};

export const DEFAULT_AUTO_SEAL_RATIO = 0.95;

export interface StorageResolutionPackageInput {
  storageType?: StorageType | string | null;
  isFragile?: boolean | null;
  temperatureRequirement?: string | null;
  placeOnTop?: boolean | null;
}

export interface StorageResolutionOrderInput {
  serviceCode?: string | null;
  service?: { serviceCode?: string | null } | null;
}

export interface ResolvedStorageClassification {
  storageType: StorageType;
  placeOnTop: boolean;
}

export interface PackingItemInput {
  itemId: string;
  code: string;
  orderId?: string | null;
  facilityId: string;
  zoneCode: string;
  weightKg?: number | null;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  storageType?: StorageType | string | null;
  isFragile?: boolean | null;
  temperatureRequirement?: string | null;
  serviceCode?: string | null;
  keepUpright?: boolean | null;
  placeOnTop?: boolean | null;
}

export interface CratePlacementItem {
  itemId: string;
  code: string;
  weightKg: number;
  volumeCm3: number;
  placeOnTop: boolean;
  placementOrder: number;
  rotatedDims: DimensionsCm | null;
}

export interface OpenCrateState {
  crateId: string;
  crateCode: string;
  shortCode: string;
  facilityId: string;
  zoneCode: string;
  storageType: StorageType;
  status: CrateStatus;
  // Snapshot of crate parameters at creation time (immune to later SystemSetting edits).
  // Nullable to safely represent legacy tote_bags created before migration (automatically excluded from candidates).
  innerLengthCm: number | null | undefined;
  innerWidthCm: number | null | undefined;
  innerHeightCm: number | null | undefined;
  maxWeightKg: number | null | undefined;
  tareWeightKg: number | null | undefined;
  maxFillRatio: number | null | undefined;
  openedAt: Date;
  // Goods-only weight (kg) inside this crate — EXCLUDES tareWeightKg (shell weight)
  currentWeightKg: number;
  currentVolumeCm3: number;
  items: CratePlacementItem[];
}

export type PackingExceptionReasonCode =
  | 'NOT_FOUND'
  | 'MISSING_WEIGHT'
  | 'MISSING_DIMENSIONS'
  | 'OVERSIZED'
  | 'OVERWEIGHT';

export interface PackingExceptionRecord {
  rawCode: string;
  itemId?: string;
  orderId?: string | null;
  facilityId: string;
  reasonCode: PackingExceptionReasonCode;
  message: string;
  details?: string;
}

export interface PackingAssignment {
  itemId: string;
  code: string;
  orderId?: string | null;
  crateId: string;
  crateCode: string;
  shortCode: string;
  isNewCrate: boolean;
  facilityId: string;
  zoneCode: string;
  storageType: StorageType;
  placeOnTop: boolean;
  rotatedDims: DimensionsCm;
  placementOrder: number;
  crateAutoSealed: boolean;
  crateWeightKg: number;
  crateVolumeCm3: number;
  crateMaxWeightKg: number;
  crateMaxUsableVolumeCm3: number;
  crateWeightRatio: number;
  crateFillRatio: number;
  instruction: string;
}

export interface NewCrateCodeInfo {
  crateId: string;
  crateCode: string;
  shortCode: string;
}

export interface PackItemsOptions {
  mode: 'ONLINE' | 'OFFLINE';
  now?: Date;
  facilityCode?: string;
  /** Auto-seal threshold ratio (0.5 - 1.0, default 0.95). Seals crate when weight >= maxWeight*ratio OR volume >= usableVol*ratio. */
  autoSealRatio?: number;
  codeGenerator?: (params: {
    facilityId: string;
    zoneCode: string;
    storageType: StorageType;
    sequenceIndex: number;
  }) => NewCrateCodeInfo;
}

export interface PackingResult {
  assignments: PackingAssignment[];
  newCrates: OpenCrateState[];
  updatedCrates: OpenCrateState[];
  sealedCrateIds: string[];
  placementsByCrateId: Record<string, CratePlacementItem[]>;
  exceptions: PackingExceptionRecord[];
}

// ==========================================
// TRUCK LOAD & WARNING ENGINE TYPES
// ==========================================

export interface TruckLoadConfig {
  minLoadRatio: number; // Default 0.80
  bulkyVolumeRatio: number; // Default 0.95
}

export const DEFAULT_TRUCK_LOAD_CONFIG: Readonly<TruckLoadConfig> = {
  minLoadRatio: 0.8,
  bulkyVolumeRatio: 0.95,
};

export interface TruckVehicleInput {
  vehicleId?: string | null;
  vehicleCode?: string | null;
  plateNumber?: string | null;
  maxWeightKg: number | null | undefined;
  maxVolumeM3: number | null | undefined;
  isRefrigerated: boolean | null;
}

export interface CandidateVehicleInput {
  vehicleId: string;
  vehicleCode: string;
  plateNumber: string;
  maxWeightKg: number;
  maxVolumeM3: number | null | undefined;
  isRefrigerated: boolean;
}

export interface TruckToteInput {
  toteId: string;
  toteCode: string;
  shortCode?: string;
  storageType: StorageType;
  goodsWeightKg: number;
  tareWeightKg: number;
  outerLengthCm?: number | null;
  outerWidthCm?: number | null;
  outerHeightCm?: number | null;
  innerLengthCm?: number | null;
  innerWidthCm?: number | null;
  innerHeightCm?: number | null;
  volumeM3?: number | null;
  deliveryStopSequence?: number | null;
  destinationName?: string | null;
}

export type TruckLoadStatus = 'UNDERLOADED' | 'OK' | 'OVERLOADED' | 'UNCONFIGURED';

export type TruckBlockReasonCode =
  | 'REFRIGERATION_REQUIRED'
  | 'DRY_CARGO_ON_REFRIGERATED_VEHICLE'
  | 'OVERWEIGHT'
  | 'OVERVOLUME';

export interface SuggestedSmallerVehicle {
  vehicleId: string;
  vehicleCode: string;
  plateNumber: string;
  maxWeightKg: number;
  maxVolumeM3: number | null;
  projectedWeightRatio: number;
}

export interface TruckLoadingOrderItem {
  loadSequence: number;
  toteId: string;
  toteCode: string;
  shortCode: string;
  storageType: StorageType;
  grossWeightKg: number;
  deliveryStopSequence: number | null;
  destinationName: string | null;
  positionHint: string;
}

export interface TruckLoadEvaluation {
  status: TruckLoadStatus;
  totalGoodsWeightKg: number;
  totalTareWeightKg: number;
  totalLoadedWeightKg: number;
  totalLoadedVolumeM3: number;
  vehicleMaxWeightKg: number | null;
  vehicleMaxVolumeM3: number | null;
  weightRatio: number | null;
  volumeRatio: number | null;
  minLoadRatio: number;
  bulkyVolumeRatio: number;
  missingWeightToMinKg: number;
  isUnderloaded: boolean;
  isOverloaded: boolean;
  isBulkyFullVolume: boolean;
  requiresUnderloadConfirm: boolean;
  canDispatchWithoutConfirm: boolean;
  warnings: string[];
  blockingErrors: string[];
  suggestedSmallerVehicle: SuggestedSmallerVehicle | null;
  loadingOrder: TruckLoadingOrderItem[];
}

export interface ValidateAddToteResult {
  allowed: boolean;
  blockReasonCode?: TruckBlockReasonCode;
  blockMessage?: string;
  blockDetails?: string;
  evaluation: TruckLoadEvaluation;
}
