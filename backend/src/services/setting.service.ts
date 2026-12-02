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
]);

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
