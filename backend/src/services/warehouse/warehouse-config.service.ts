import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import {
  CrateSpec,
  DEFAULT_AUTO_SEAL_RATIO,
  DEFAULT_CRATE_SPEC,
  DEFAULT_FILL_RATIOS,
  DEFAULT_TRUCK_LOAD_CONFIG,
  FillRatioByStorageType,
  TruckLoadConfig,
} from './packing.types';

export const DEFAULT_FROZEN_CRATE_MAX_OPEN_MINUTES = 15;

export const WAREHOUSE_SETTING_KEYS = {
  CRATE_INNER_LENGTH_CM: 'CRATE_INNER_LENGTH_CM',
  CRATE_INNER_WIDTH_CM: 'CRATE_INNER_WIDTH_CM',
  CRATE_INNER_HEIGHT_CM: 'CRATE_INNER_HEIGHT_CM',
  CRATE_OUTER_LENGTH_CM: 'CRATE_OUTER_LENGTH_CM',
  CRATE_OUTER_WIDTH_CM: 'CRATE_OUTER_WIDTH_CM',
  CRATE_OUTER_HEIGHT_CM: 'CRATE_OUTER_HEIGHT_CM',
  CRATE_MAX_WEIGHT_KG: 'CRATE_MAX_WEIGHT_KG',
  CRATE_TARE_WEIGHT_KG: 'CRATE_TARE_WEIGHT_KG',
  CRATE_FILL_RATIO_FROZEN: 'CRATE_FILL_RATIO_FROZEN',
  CRATE_FILL_RATIO_FRAGILE: 'CRATE_FILL_RATIO_FRAGILE',
  CRATE_FILL_RATIO_NORMAL: 'CRATE_FILL_RATIO_NORMAL',
  CRATE_AUTO_SEAL_RATIO: 'CRATE_AUTO_SEAL_RATIO',
  FROZEN_CRATE_MAX_OPEN_MINUTES: 'FROZEN_CRATE_MAX_OPEN_MINUTES',
  TRUCK_MIN_LOAD_RATIO: 'TRUCK_MIN_LOAD_RATIO',
  TRUCK_BULKY_VOLUME_RATIO: 'TRUCK_BULKY_VOLUME_RATIO',
  TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT: 'TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT',
} as const;

export interface WarehouseRuntimeConfig {
  crateSpec: Required<CrateSpec>;
  fillRatios: FillRatioByStorageType;
  autoSealRatio: number;
  frozenMaxOpenMinutes: number;
  truckLoadConfig: TruckLoadConfig;
  allowLegacyUnderloadClient: boolean;
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function parseRangeNumber(
  raw: string | undefined,
  min: number,
  max: number,
  fallback: number
): number {
  if (raw === undefined) return fallback;
  const num = Number(raw);
  return Number.isFinite(num) && num >= min && num <= max ? num : fallback;
}

export class WarehouseConfigService {
  /**
   * Load all active crate & truck threshold settings from SystemSetting with safe fallback defaults.
   */
  public async getRuntimeConfig(
    dbClient: Prisma.TransactionClient | typeof prisma = prisma
  ): Promise<WarehouseRuntimeConfig> {
    const keys = Object.values(WAREHOUSE_SETTING_KEYS);
    const rows = await dbClient.systemSetting.findMany({
      where: {
        settingKey: { in: keys },
        isActive: true,
      },
      select: {
        settingKey: true,
        settingValue: true,
      },
    });

    const map = new Map<string, string>(rows.map((r) => [r.settingKey, r.settingValue]));

    const innerLengthCm = parsePositiveNumber(
      map.get(WAREHOUSE_SETTING_KEYS.CRATE_INNER_LENGTH_CM),
      DEFAULT_CRATE_SPEC.innerLengthCm
    );
    const innerWidthCm = parsePositiveNumber(
      map.get(WAREHOUSE_SETTING_KEYS.CRATE_INNER_WIDTH_CM),
      DEFAULT_CRATE_SPEC.innerWidthCm
    );
    const innerHeightCm = parsePositiveNumber(
      map.get(WAREHOUSE_SETTING_KEYS.CRATE_INNER_HEIGHT_CM),
      DEFAULT_CRATE_SPEC.innerHeightCm
    );

    const outerLengthCm = Math.max(
      innerLengthCm,
      parsePositiveNumber(
        map.get(WAREHOUSE_SETTING_KEYS.CRATE_OUTER_LENGTH_CM),
        DEFAULT_CRATE_SPEC.outerLengthCm
      )
    );
    const outerWidthCm = Math.max(
      innerWidthCm,
      parsePositiveNumber(
        map.get(WAREHOUSE_SETTING_KEYS.CRATE_OUTER_WIDTH_CM),
        DEFAULT_CRATE_SPEC.outerWidthCm
      )
    );
    const outerHeightCm = Math.max(
      innerHeightCm,
      parsePositiveNumber(
        map.get(WAREHOUSE_SETTING_KEYS.CRATE_OUTER_HEIGHT_CM),
        DEFAULT_CRATE_SPEC.outerHeightCm
      )
    );

    const crateSpec: Required<CrateSpec> = {
      innerLengthCm,
      innerWidthCm,
      innerHeightCm,
      outerLengthCm,
      outerWidthCm,
      outerHeightCm,
      maxWeightKg: parsePositiveNumber(
        map.get(WAREHOUSE_SETTING_KEYS.CRATE_MAX_WEIGHT_KG),
        DEFAULT_CRATE_SPEC.maxWeightKg
      ),
      tareWeightKg: parsePositiveNumber(
        map.get(WAREHOUSE_SETTING_KEYS.CRATE_TARE_WEIGHT_KG),
        DEFAULT_CRATE_SPEC.tareWeightKg
      ),
    };

    const fillRatios: FillRatioByStorageType = {
      FROZEN: parseRangeNumber(
        map.get(WAREHOUSE_SETTING_KEYS.CRATE_FILL_RATIO_FROZEN),
        0.1,
        1.0,
        DEFAULT_FILL_RATIOS.FROZEN
      ),
      FRAGILE: parseRangeNumber(
        map.get(WAREHOUSE_SETTING_KEYS.CRATE_FILL_RATIO_FRAGILE),
        0.1,
        1.0,
        DEFAULT_FILL_RATIOS.FRAGILE
      ),
      NORMAL: parseRangeNumber(
        map.get(WAREHOUSE_SETTING_KEYS.CRATE_FILL_RATIO_NORMAL),
        0.1,
        1.0,
        DEFAULT_FILL_RATIOS.NORMAL
      ),
    };

    const autoSealRatio = parseRangeNumber(
      map.get(WAREHOUSE_SETTING_KEYS.CRATE_AUTO_SEAL_RATIO),
      0.5,
      1.0,
      DEFAULT_AUTO_SEAL_RATIO
    );

    const frozenMaxOpenMinutes = Math.round(
      parsePositiveNumber(
        map.get(WAREHOUSE_SETTING_KEYS.FROZEN_CRATE_MAX_OPEN_MINUTES),
        DEFAULT_FROZEN_CRATE_MAX_OPEN_MINUTES
      )
    );

    const truckLoadConfig: TruckLoadConfig = {
      minLoadRatio: parseRangeNumber(
        map.get(WAREHOUSE_SETTING_KEYS.TRUCK_MIN_LOAD_RATIO),
        0.1,
        1.0,
        DEFAULT_TRUCK_LOAD_CONFIG.minLoadRatio
      ),
      bulkyVolumeRatio: parseRangeNumber(
        map.get(WAREHOUSE_SETTING_KEYS.TRUCK_BULKY_VOLUME_RATIO),
        0.1,
        1.0,
        DEFAULT_TRUCK_LOAD_CONFIG.bulkyVolumeRatio
      ),
    };

    const rawLegacyFlag = map.get(WAREHOUSE_SETTING_KEYS.TRUCK_UNDERLOAD_ALLOW_LEGACY_CLIENT);
    const allowLegacyUnderloadClient =
      rawLegacyFlag === undefined ? true : rawLegacyFlag.trim().toLowerCase() !== 'false';

    return {
      crateSpec,
      fillRatios,
      autoSealRatio,
      frozenMaxOpenMinutes,
      truckLoadConfig,
      allowLegacyUnderloadClient,
    };
  }
}

export const warehouseConfigService = new WarehouseConfigService();
