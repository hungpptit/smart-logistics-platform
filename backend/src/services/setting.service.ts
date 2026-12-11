import { SettingCategory, SettingValueType } from '@prisma/client';
import { prisma } from '../config/prisma';
import { BadRequestException, NotFoundException } from '../middlewares/error.middleware';

export interface SystemSettingOutput {
  id: string;
  settingKey: string;
  settingValue: string;
  valueType: SettingValueType;
  category: SettingCategory;
  description: string | null;
  isEditable: boolean;
  isActive: boolean;
  updatedAt: Date;
  updatedByName: string | null;
}

const RATIO_SETTING_KEYS = new Set(['MUTATION_RATE', 'CROSSOVER_RATE']);
const WAREHOUSE_RATIO_01_10_KEYS = new Set([
  'CRATE_FILL_RATIO_FROZEN',
  'CRATE_FILL_RATIO_FRAGILE',
  'CRATE_FILL_RATIO_NORMAL',
  'TRUCK_MIN_LOAD_RATIO',
  'TRUCK_BULKY_VOLUME_RATIO',
  'EXPRESS_RETURN_FEE_RATE',
]);
const WAREHOUSE_RATIO_05_10_KEYS = new Set(['CRATE_AUTO_SEAL_RATIO']);
const POSITIVE_SETTING_KEYS = new Set([
  'GPS_INTERVAL_SECONDS',
  'ETA_REFRESH_INTERVAL_MIN',
  'POPULATION_SIZE',
  'KMEANS_CLUSTER_RADIUS_METERS',
  'MAX_ROUTE_DISTANCE_KM',
  'MAX_STOPS_PER_ROUTE',
  'DEFAULT_SERVICE_TIME_MINUTES',
  'MAX_DELIVERY_ATTEMPTS',
  'OTP_EXPIRY_SECONDS',
  'CRATE_INNER_LENGTH_CM',
  'CRATE_INNER_WIDTH_CM',
  'CRATE_INNER_HEIGHT_CM',
  'CRATE_OUTER_LENGTH_CM',
  'CRATE_OUTER_WIDTH_CM',
  'CRATE_OUTER_HEIGHT_CM',
  'CRATE_MAX_WEIGHT_KG',
  'CRATE_TARE_WEIGHT_KG',
  'FROZEN_CRATE_MAX_OPEN_MINUTES',
  'EXPRESS_INCIDENT_WAIT_MINUTES',
  'EXPRESS_INCIDENT_SEARCH_RADIUS_KM',
]);

const CRATE_OUTER_INNER_PAIRS: ReadonlyArray<{
  outerKey: string;
  innerKey: string;
  axisLabel: string;
}> = [
  { outerKey: 'CRATE_OUTER_LENGTH_CM', innerKey: 'CRATE_INNER_LENGTH_CM', axisLabel: 'chiều dài' },
  { outerKey: 'CRATE_OUTER_WIDTH_CM', innerKey: 'CRATE_INNER_WIDTH_CM', axisLabel: 'chiều rộng' },
  { outerKey: 'CRATE_OUTER_HEIGHT_CM', innerKey: 'CRATE_INNER_HEIGHT_CM', axisLabel: 'chiều cao' },
];

export class SettingService {
  /**
   * Đọc chu kỳ gửi GPS (giây) cho ứng dụng tài xế (mặc định 10s nếu chưa cấu hình).
   */
  public async getGPSIntervalSeconds(): Promise<number> {
    const setting = await prisma.systemSetting.findUnique({
      where: { settingKey: 'GPS_INTERVAL_SECONDS' },
    });

    if (!setting || !setting.isActive) {
      return 10;
    }

    const parsed = parseInt(setting.settingValue, 10);
    return Number.isNaN(parsed) || parsed <= 0 ? 10 : parsed;
  }

  /**
   * Đọc cấu hình xử lý sự cố Hỏa tốc (EXPRESS):
   * - waitMinutes: thời gian chờ tìm tài xế B (mặc định 5 phút)
   * - searchRadiusKm: bán kính tìm tài xế B (mặc định 8 km)
   * - returnFeeRate: tỷ lệ phí hoàn (mặc định 0.7 = 70%)
   */
  public async getExpressIncidentConfig(): Promise<{
    waitMinutes: number;
    searchRadiusKm: number;
    returnFeeRate: number;
  }> {
    try {
      const rows = await prisma.systemSetting.findMany({
        where: {
          settingKey: {
            in: [
              'EXPRESS_INCIDENT_WAIT_MINUTES',
              'EXPRESS_INCIDENT_SEARCH_RADIUS_KM',
              'EXPRESS_RETURN_FEE_RATE',
            ],
          },
          isActive: true,
        },
        select: { settingKey: true, settingValue: true },
      });

      const map = new Map(rows.map((r) => [r.settingKey, r.settingValue]));
      const rawWait = Number(map.get('EXPRESS_INCIDENT_WAIT_MINUTES'));
      const rawRadius = Number(map.get('EXPRESS_INCIDENT_SEARCH_RADIUS_KM'));
      const rawRate = Number(map.get('EXPRESS_RETURN_FEE_RATE'));

      return {
        waitMinutes: Number.isFinite(rawWait) && rawWait > 0 ? rawWait : 5,
        searchRadiusKm: Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : 8,
        returnFeeRate: Number.isFinite(rawRate) && rawRate > 0 && rawRate <= 1 ? rawRate : 0.7,
      };
    } catch {
      return { waitMinutes: 5, searchRadiusKm: 8, returnFeeRate: 0.7 };
    }
  }

  /**
   * Lấy toàn bộ danh sách cấu hình đang kích hoạt cho trang Quản trị hệ thống.
   */
  public async getAllActiveSettings(): Promise<SystemSettingOutput[]> {
    const rows = await prisma.systemSetting.findMany({
      where: { isActive: true },
      include: {
        updater: {
          select: {
            username: true,
            staff: { select: { fullName: true } },
          },
        },
      },
      orderBy: [{ category: 'asc' }, { settingKey: 'asc' }],
    });

    return rows.map((row) => ({
      id: row.id,
      settingKey: row.settingKey,
      settingValue: row.settingValue,
      valueType: row.valueType,
      category: row.category,
      description: row.description,
      isEditable: row.isEditable,
      isActive: row.isActive,
      updatedAt: row.updatedAt,
      updatedByName: row.updater?.staff?.fullName?.trim() || row.updater?.username || null,
    }));
  }

  /**
   * Kiểm tra và chuẩn hóa giá trị theo đúng SettingValueType + ràng buộc miền giá trị.
   */
  public validateAndNormalizeValue(
    settingKey: string,
    rawValue: string,
    valueType: SettingValueType
  ): string {
    const trimmed = String(rawValue ?? '').trim();

    switch (valueType) {
      case SettingValueType.INTEGER: {
        if (!/^-?\d+$/.test(trimmed)) {
          throw new BadRequestException(
            `Tham số "${settingKey}" yêu cầu kiểu số nguyên (INTEGER), nhận giá trị "${rawValue}"`
          );
        }
        const num = Number(trimmed);
        if (!Number.isSafeInteger(num)) {
          throw new BadRequestException(`Giá trị số nguyên của "${settingKey}" vượt giới hạn cho phép`);
        }
        if (POSITIVE_SETTING_KEYS.has(settingKey) && num <= 0) {
          throw new BadRequestException(`Tham số "${settingKey}" phải lớn hơn 0`);
        }
        return String(num);
      }

      case SettingValueType.DECIMAL: {
        if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
          throw new BadRequestException(
            `Tham số "${settingKey}" yêu cầu kiểu số thực (DECIMAL), nhận giá trị "${rawValue}"`
          );
        }
        const num = Number(trimmed);
        if (!Number.isFinite(num)) {
          throw new BadRequestException(`Giá trị số thực của "${settingKey}" không hợp lệ`);
        }
        if (RATIO_SETTING_KEYS.has(settingKey) && (num < 0 || num > 1)) {
          throw new BadRequestException(
            `Tham số tỷ lệ "${settingKey}" phải nằm trong khoảng từ 0 đến 1`
          );
        }
        if (WAREHOUSE_RATIO_01_10_KEYS.has(settingKey) && (num < 0.1 || num > 1)) {
          throw new BadRequestException(
            `Tham số tỷ lệ "${settingKey}" phải nằm trong khoảng từ 0.1 đến 1.0`
          );
        }
        if (WAREHOUSE_RATIO_05_10_KEYS.has(settingKey) && (num < 0.5 || num > 1)) {
          throw new BadRequestException(
            `Tham số ngưỡng tự đóng "${settingKey}" phải nằm trong khoảng từ 0.5 đến 1.0`
          );
        }
        if (POSITIVE_SETTING_KEYS.has(settingKey) && num <= 0) {
          throw new BadRequestException(`Tham số "${settingKey}" phải lớn hơn 0`);
        }
        return trimmed;
      }

      case SettingValueType.BOOLEAN: {
        const lower = trimmed.toLowerCase();
        if (lower !== 'true' && lower !== 'false') {
          throw new BadRequestException(
            `Tham số "${settingKey}" yêu cầu kiểu BOOLEAN ("true" hoặc "false")`
          );
        }
        return lower;
      }

      case SettingValueType.JSON: {
        try {
          JSON.parse(trimmed);
          return trimmed;
        } catch {
          throw new BadRequestException(`Tham số "${settingKey}" yêu cầu chuỗi JSON hợp lệ`);
        }
      }

      case SettingValueType.STRING:
      default: {
        if (trimmed.length === 0) {
          throw new BadRequestException(`Tham số "${settingKey}" không được để trống`);
        }
        return trimmed;
      }
    }
  }

  /**
   * Kiểm tra ràng buộc kích thước phủ bì (ngoài) sọt phải >= kích thước lòng sọt ở mọi chiều.
   */
  public validateCrateOuterDimensions(effectiveDims: Map<string, number>): void {
    for (const pair of CRATE_OUTER_INNER_PAIRS) {
      const outer = effectiveDims.get(pair.outerKey);
      const inner = effectiveDims.get(pair.innerKey);
      if (
        outer !== undefined &&
        inner !== undefined &&
        Number.isFinite(outer) &&
        Number.isFinite(inner) &&
        outer < inner
      ) {
        throw new BadRequestException(
          `Kích thước ngoài (${pair.outerKey} = ${outer} cm) phải lớn hơn hoặc bằng kích thước lòng (${pair.innerKey} = ${inner} cm) ở ${pair.axisLabel}.`
        );
      }
    }
  }

  /**
   * Cập nhật hàng loạt các tham số cấu hình hệ thống (atomic transaction).
   */
  public async updateSettings(
    userId: string,
    items: Array<{ settingKey: string; settingValue: string }>
  ): Promise<SystemSettingOutput[]> {
    // Khử trùng settingKey (giữ giá trị cuối nếu gửi trùng trong cùng payload)
    const dedupMap = new Map<string, string>();
    for (const item of items) {
      const key = item.settingKey?.trim();
      if (!key) {
        throw new BadRequestException('settingKey không được để trống');
      }
      dedupMap.set(key, item.settingValue);
    }

    const keys = Array.from(dedupMap.keys());
    const existingRows = await prisma.systemSetting.findMany({
      where: { settingKey: { in: keys }, isActive: true },
    });

    const existingByKey = new Map(existingRows.map((r) => [r.settingKey, r]));

    for (const key of keys) {
      const existing = existingByKey.get(key);
      if (!existing) {
        throw new NotFoundException(`Không tìm thấy tham số cấu hình "${key}" đang hoạt động`);
      }
      if (!existing.isEditable) {
        throw new BadRequestException(
          `Tham số "${key}" là cấu hình cố định của hệ thống (chỉ đọc), không được phép chỉnh sửa`
        );
      }
    }

    const normalizedUpdates = keys.map((key) => {
      const existing = existingByKey.get(key)!;
      const cleanValue = this.validateAndNormalizeValue(
        key,
        dedupMap.get(key)!,
        existing.valueType
      );
      return { settingKey: key, settingValue: cleanValue };
    });

    // Cross-field validation: kích thước ngoài sọt phải >= kích thước lòng sọt ở mọi chiều
    const touchesCrateDims = keys.some(
      (k) => k.startsWith('CRATE_INNER_') || k.startsWith('CRATE_OUTER_')
    );
    if (touchesCrateDims) {
      const allDimKeys = CRATE_OUTER_INNER_PAIRS.flatMap((p) => [p.outerKey, p.innerKey]);
      const dimRows = await prisma.systemSetting.findMany({
        where: { settingKey: { in: allDimKeys }, isActive: true },
        select: { settingKey: true, settingValue: true },
      });
      const effectiveDims = new Map<string, number>(
        dimRows.map((r) => [r.settingKey, Number(r.settingValue)])
      );
      for (const upd of normalizedUpdates) {
        if (allDimKeys.includes(upd.settingKey)) {
          effectiveDims.set(upd.settingKey, Number(upd.settingValue));
        }
      }
      this.validateCrateOuterDimensions(effectiveDims);
    }

    const now = new Date();
    await prisma.$transaction(
      normalizedUpdates.map((upd) =>
        prisma.systemSetting.update({
          where: { settingKey: upd.settingKey },
          data: {
            settingValue: upd.settingValue,
            updatedBy: userId,
            updatedAt: now,
          },
        })
      )
    );

    return this.getAllActiveSettings();
  }
}

export const settingService = new SettingService();
