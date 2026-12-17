/**
 * Centralized Vietnamese user-facing message catalog for Warehouse Crate Sorting & Truck Load.
 *
 * Principles:
 * - Never expose technical error codes (OVERWEIGHT, TOTE_NOT_SEALED, SEALED, HTTP status, field names) in user messages.
 * - Never use square brackets [ ] around codes.
 * - Always use short crate codes (TH-001, DV-001, DL-001), never full FAC-...-ZONE-... strings.
 * - Round displayed weights (kg) and percentages (%) for easy reading; put technical numbers in `details`.
 * - 1 short sentence for what happened + 1 short sentence for what to do next (when applicable).
 */

import { PackingExceptionReasonCode, STORAGE_TYPE_LABEL_VI, StorageType, TruckBlockReasonCode } from './packing.types';

export type WarehouseMessageErrorCode =
  | PackingExceptionReasonCode
  | TruckBlockReasonCode
  | 'TOTE_NOT_SEALED'
  | 'TOTE_ALREADY_LOADED'
  | 'TOTE_NOT_LOADED_ON_SHIPMENT'
  | 'UNLOAD_BLOCKED_AFTER_DISPATCH'
  | 'UNLOAD_UNAUTHORIZED'
  | 'TOTE_NOT_FOUND'
  | 'TOTE_EMPTY'
  | 'TOTE_LOCAL_NOT_FOR_LINEHAUL'
  | 'TOTE_MIXED_DESTINATION'
  | 'TOTE_DESTINATION_MISMATCH'
  | 'UNDERLOAD_CONFIRM_REQUIRED'
  | 'TRUCK_LOAD_BLOCKED'
  | 'PACKING_EXCEPTION'
  | 'UNKNOWN_ERROR';

export interface FormattedUserMessage {
  message: string;
  details?: string;
}

export interface WarehouseMessageParams {
  shortCode?: string;
  rawCode?: string;
  storageType?: StorageType;
  weightKg?: number;
  maxWeightKg?: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  innerLengthCm?: number;
  innerWidthCm?: number;
  innerHeightCm?: number;
  keepUpright?: boolean;
  projectedWeightKg?: number;
  vehicleMaxWeightKg?: number;
  weightRatio?: number | null;
  projectedVolumeM3?: number;
  vehicleMaxVolumeM3?: number;
  volumeRatio?: number | null;
  minLoadRatio?: number;
  missingWeightKg?: number;
  suggestedPlate?: string;
  suggestedMaxWeightKg?: number;
  openMinutes?: number;
  shipmentCode?: string;
  toteDestName?: string;
  shipmentDestName?: string;
}

function roundKg(n: number): number {
  return Math.round(n);
}

function roundMissingKg(n: number): number {
  return Math.max(1, Math.ceil(n));
}

function roundPct(ratio: number): number {
  return Math.round(ratio * 100);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Single errorCode -> Vietnamese user-facing message (+ optional technical details) mapping.
 */
export function formatWarehouseErrorMessage(
  errorCode: WarehouseMessageErrorCode | string,
  params: WarehouseMessageParams = {}
): FormattedUserMessage {
  const code = params.shortCode || 'sọt này';

  switch (errorCode) {
    case 'NOT_FOUND':
      return {
        message: 'Không tìm thấy đơn hàng có mã này. Kiểm tra lại mã vừa quét.',
        details: params.rawCode ? `Mã vừa quét: ${params.rawCode}.` : undefined,
      };

    case 'MISSING_WEIGHT':
      return {
        message: 'Kiện hàng chưa có cân nặng hợp lệ. Đã chuyển vào danh sách Ngoại lệ để xử lý riêng.',
        details: params.rawCode
          ? `Mã đơn: ${params.rawCode}. Cân nặng khai báo phải lớn hơn 0 kg.`
          : undefined,
      };

    case 'MISSING_DIMENSIONS':
      return {
        message: 'Kiện hàng chưa có kích thước hợp lệ. Đã chuyển vào danh sách Ngoại lệ để xử lý riêng.',
        details: params.rawCode
          ? `Mã đơn: ${params.rawCode}. Kích thước dài, rộng, cao phải lớn hơn 0 cm.`
          : undefined,
      };

    case 'OVERWEIGHT': {
      // Distinguish crate overweight (has maxWeightKg without vehicleMaxWeightKg) vs truck overweight
      if (params.vehicleMaxWeightKg !== undefined || params.shortCode) {
        const details =
          params.projectedWeightKg !== undefined &&
          params.vehicleMaxWeightKg !== undefined &&
          params.weightRatio != null
            ? `Nếu thêm sọt ${code}, tổng tải đạt ${round1(params.projectedWeightKg)}/${roundKg(params.vehicleMaxWeightKg)} kg (${roundPct(params.weightRatio)}%).`
            : undefined;
        return {
          message: `Xe đã đủ tải. Không thể bốc thêm sọt ${code}.`,
          details,
        };
      }
      const limit = params.maxWeightKg !== undefined ? roundKg(params.maxWeightKg) : 25;
      const details =
        params.weightKg !== undefined
          ? `Cân nặng kiện: ${round1(params.weightKg)} kg; giới hạn sọt chuẩn: ${limit} kg.`
          : undefined;
      return {
        message: `Kiện nặng quá giới hạn sọt (${limit} kg). Đã chuyển vào danh sách Ngoại lệ.`,
        details,
      };
    }

    case 'OVERSIZED': {
      const storageLabel = params.storageType ? STORAGE_TYPE_LABEL_VI[params.storageType] : 'chuẩn';
      const hasDims =
        params.lengthCm !== undefined &&
        params.widthCm !== undefined &&
        params.heightCm !== undefined &&
        params.innerLengthCm !== undefined &&
        params.innerWidthCm !== undefined &&
        params.innerHeightCm !== undefined;
      const details = hasDims
        ? `Kích thước kiện: ${params.lengthCm}×${params.widthCm}×${params.heightCm} cm; lòng sọt ${storageLabel}: ${params.innerLengthCm}×${params.innerWidthCm}×${params.innerHeightCm} cm${params.keepUpright ? ' (yêu cầu đặt thẳng đứng)' : ''}.`
        : undefined;
      return {
        message: 'Kiện quá khổ, không vừa sọt. Đã chuyển vào danh sách Ngoại lệ để xử lý riêng.',
        details,
      };
    }

    case 'OVERVOLUME': {
      const details =
        params.projectedVolumeM3 !== undefined &&
        params.vehicleMaxVolumeM3 !== undefined &&
        params.volumeRatio != null
          ? `Nếu thêm sọt ${code}, thể tích đạt ${round2(params.projectedVolumeM3)}/${round2(params.vehicleMaxVolumeM3)} m³ (${roundPct(params.volumeRatio)}%).`
          : undefined;
      return {
        message: `Thùng xe đã hết chỗ. Không thể bốc thêm sọt ${code}.`,
        details,
      };
    }

    case 'REFRIGERATION_REQUIRED':
      return {
        message: `Sọt ${code} là hàng đông lạnh, chỉ bốc được lên xe có thùng lạnh.`,
      };

    case 'DRY_CARGO_ON_REFRIGERATED_VEHICLE':
      return {
        message: `Sọt ${code} là hàng khô hoặc dễ vỡ, không bốc lên xe đông lạnh để tránh ẩm ướt và tối ưu chi phí.`,
      };

    case 'TOTE_NOT_SEALED':
      return {
        message: `Sọt ${code} đang mở. Nhờ nhân viên kho đóng sọt trước khi bốc lên xe.`,
      };

    case 'TOTE_ALREADY_LOADED':
      return {
        message: `Sọt ${code} đã được bốc lên xe rồi.`,
      };

    case 'TOTE_NOT_LOADED_ON_SHIPMENT':
      return {
        message: `Sọt ${code} hiện không nằm trên chuyến xe này.`,
        details: 'Chỉ có thể gỡ các sọt đang ở trạng thái đã bốc lên chuyến xe tương ứng.',
      };

    case 'UNLOAD_BLOCKED_AFTER_DISPATCH':
      return {
        message: `Chuyến xe ${params.shipmentCode || ''} đã xuất bến hoặc hoàn tất, không thể gỡ sọt ${code} khỏi xe.`.trim(),
        details: 'Chỉ được phép gỡ sọt khi chuyến xe chưa xuất bến.',
      };

    case 'UNLOAD_UNAUTHORIZED':
      return {
        message: 'Bạn không có quyền gỡ sọt khỏi chuyến xe này.',
        details: 'Chỉ tài xế phụ trách chuyến xe hoặc nhân viên kho tại kho xuất phát mới có thể gỡ sọt.',
      };

    case 'TOTE_NOT_FOUND':
      return {
        message: 'Không tìm thấy sọt này. Kiểm tra lại mã vừa quét.',
        details: params.rawCode ? `Mã vừa quét: ${params.rawCode}.` : undefined,
      };

    case 'TOTE_EMPTY':
      return {
        message: `Sọt ${code} chưa có kiện hàng nào.`,
      };

    case 'TOTE_LOCAL_NOT_FOR_LINEHAUL':
      return {
        message: `Sọt ${code} là hàng giao nội phường, không thể bốc lên xe tải trung chuyển.`,
      };

    case 'TOTE_MIXED_DESTINATION':
      return {
        message: `Sọt ${code} chứa các kiện hàng đi nhiều kho khác nhau. Vui lòng mở sọt phân loại lại trước khi bốc xe.`,
      };

    case 'TOTE_DESTINATION_MISMATCH': {
      const toteDest = params.toteDestName || 'kho khác';
      const shipDest = params.shipmentDestName || 'tuyến hiện tại';
      return {
        message: `Sọt ${code} đi ${toteDest}, không khớp với chuyến xe đang đi ${shipDest}.`,
        details: 'Không thể bốc sọt khác hướng lên cùng một chuyến xe.',
      };
    }

    case 'UNDERLOAD_CONFIRM_REQUIRED': {
      const pct = params.weightRatio != null ? roundPct(params.weightRatio) : 0;
      const minPct = params.minLoadRatio != null ? roundPct(params.minLoadRatio) : 80;
      const missingKg = params.missingWeightKg != null ? roundMissingKg(params.missingWeightKg) : 0;
      return {
        message: `Xe mới đạt ${pct}% tải, còn thiếu khoảng ${missingKg} kg để đạt ${minPct}%. Bạn vẫn muốn xuất bến?`,
      };
    }

    case 'TRUCK_LOAD_BLOCKED':
      return {
        message: 'Xe không đủ điều kiện xuất bến. Kiểm tra lại tải trọng và loại hàng trên xe.',
      };

    case 'PACKING_EXCEPTION':
      return {
        message: 'Kiện không thể xếp vào sọt chuẩn. Đã chuyển vào danh sách Ngoại lệ để xử lý riêng.',
      };

    default:
      return {
        message: 'Đã có lỗi xảy ra. Vui lòng thử lại hoặc báo quản lý kho.',
      };
  }
}

export const WarehouseMessages = {
  // Sorting & crate lifecycle
  sortInstruction: (shortCode: string) => `Bỏ vào sọt ${shortCode}.`,
  alreadyInCrate: (shortCode: string) => `Kiện này đã nằm trong sọt ${shortCode}.`,
  crateAutoSealed: (shortCode: string) => `Sọt ${shortCode} đã đầy và được đóng tự động.`,
  crateManualSealed: (shortCode: string) => `Đã đóng sọt ${shortCode}.`,
  crateSealedAlreadyLoaded: (shortCode: string) => `Sọt ${shortCode} đã được bốc lên xe rồi.`,
  packageLockedInCrate: (shortCode: string, status: 'SEALED' | 'LOADED') =>
    status === 'LOADED'
      ? `Kiện này đang nằm trong sọt ${shortCode} đã bốc lên xe, không thể chuyển sang sọt khác.`
      : `Kiện này đang nằm trong sọt ${shortCode} đã đóng, không thể chuyển sang sọt khác.`,
  frozenCrateOverdue: (shortCode: string, openMinutes: number) =>
    `Sọt ${shortCode} đã mở ${openMinutes} phút. Nên đóng sọt và đưa vào kho lạnh.`,

  // Truck load warnings & notices
  truckWeightUnconfigured: () => 'Xe chưa có thông số tải trọng. Liên hệ quản lý kho để cập nhật.',
  truckOverweightDispatch: () => 'Xe đang vượt tải trọng cho phép. Cần bớt sọt trước khi xuất bến.',
  truckOvervolumeDispatch: () => 'Thùng xe đang vượt sức chứa. Cần bớt sọt trước khi xuất bến.',
  truckFrozenNeedsRefrigeratedDispatch: (shortCodes: string[]) =>
    `Sọt đông lạnh ${shortCodes.join(', ')} chỉ đi được trên xe có thùng lạnh.`,
  truckDryOnRefrigeratedDispatch: (shortCodes: string[]) =>
    `Sọt hàng khô/dễ vỡ ${shortCodes.join(', ')} không thể đi trên xe đông lạnh.`,
  truckBulkyWarning: (volumeRatio: number, weightRatio: number) =>
    `Hàng cồng kềnh, thùng xe đã đầy ${roundPct(volumeRatio)}% dù tải trọng mới đạt ${roundPct(weightRatio)}%.`,
  truckUnderloadWarning: (params: {
    weightRatio: number;
    minLoadRatio: number;
    missingWeightKg: number;
    suggestedPlate?: string;
    suggestedMaxWeightKg?: number;
  }) => {
    const pct = roundPct(params.weightRatio);
    const minPct = roundPct(params.minLoadRatio);
    const missingKg = roundMissingKg(params.missingWeightKg);
    if (params.suggestedPlate && params.suggestedMaxWeightKg) {
      return `Xe mới đạt ${pct}% tải (cần tối thiểu ${minPct}%). Nên gom thêm khoảng ${missingKg} kg hàng hoặc đổi sang xe ${params.suggestedPlate} (${roundKg(params.suggestedMaxWeightKg)} kg).`;
    }
    return `Xe mới đạt ${pct}% tải (cần tối thiểu ${minPct}%). Nên gom thêm khoảng ${missingKg} kg hàng hoặc đổi xe nhỏ hơn.`;
  },

  // Truck loading & dispatch outcomes
  loadToteSuccess: (shortCode: string, weightRatio: number | null) =>
    weightRatio !== null
      ? `Đã bốc sọt ${shortCode} lên xe (${roundPct(weightRatio)}% tải).`
      : `Đã bốc sọt ${shortCode} lên xe.`,
  unloadToteSuccess: (shortCode: string, remainingToteCount: number, shipmentCancelled: boolean) =>
    shipmentCancelled || remainingToteCount <= 0
      ? `Đã gỡ sọt ${shortCode} khỏi xe. Chuyến tạm đã được hủy để bạn quét lại đúng sọt.`
      : `Đã gỡ sọt ${shortCode} khỏi xe. Còn ${remainingToteCount} sọt trên chuyến.`,
  dispatchSuccess: (shipmentCode: string) => `Đã xuất bến chuyến ${shipmentCode}.`,

  // Mid-route auto-load skipped tote grouping (Principle 5)
  autoLoadSkippedSingle: (shortCode: string, reasonCode: string): string => {
    switch (reasonCode) {
      case 'OVERWEIGHT':
        return `Sọt ${shortCode} chưa được nạp: xe không còn đủ tải trọng.`;
      case 'OVERVOLUME':
        return `Sọt ${shortCode} chưa được nạp: thùng xe đã hết chỗ.`;
      case 'REFRIGERATION_REQUIRED':
        return `Sọt ${shortCode} chưa được nạp: sọt đông lạnh cần xe có thùng lạnh.`;
      case 'DRY_CARGO_ON_REFRIGERATED_VEHICLE':
        return `Sọt ${shortCode} chưa được nạp: xe đông lạnh chỉ chở sọt hàng đông lạnh.`;
      case 'TOTE_NOT_SEALED':
        return `Sọt ${shortCode} chưa được nạp: sọt đang mở, chưa đóng.`;
      case 'TOTE_ALREADY_LOADED':
        return `Sọt ${shortCode} chưa được nạp: sọt đã bốc lên xe khác.`;
      case 'TOTE_LOCAL_NOT_FOR_LINEHAUL':
        return `Sọt ${shortCode} chưa được nạp: là sọt giao nội phường, không đi trung chuyển.`;
      case 'TOTE_MIXED_DESTINATION':
        return `Sọt ${shortCode} chưa được nạp: chứa hàng đi nhiều kho khác nhau.`;
      case 'TOTE_DESTINATION_MISMATCH':
        return `Sọt ${shortCode} chưa được nạp: điểm đến của sọt khác với điểm đến của chuyến xe.`;
      default:
        return `Sọt ${shortCode} chưa được nạp thêm do không đủ điều kiện lên xe.`;
    }
  },
  autoLoadSkippedShortReason: (reasonCode: string): string => {
    switch (reasonCode) {
      case 'OVERWEIGHT':
        return 'xe đã đủ tải';
      case 'OVERVOLUME':
        return 'thùng xe hết chỗ';
      case 'REFRIGERATION_REQUIRED':
        return 'cần xe lạnh';
      case 'DRY_CARGO_ON_REFRIGERATED_VEHICLE':
        return 'xe lạnh chỉ chở hàng đông lạnh';
      case 'TOTE_NOT_SEALED':
        return 'chưa đóng sọt';
      case 'TOTE_ALREADY_LOADED':
        return 'đã lên xe khác';
      case 'TOTE_LOCAL_NOT_FOR_LINEHAUL':
        return 'hàng nội phường';
      case 'TOTE_MIXED_DESTINATION':
        return 'lẫn nhiều hướng';
      case 'TOTE_DESTINATION_MISMATCH':
        return 'khác điểm đến chuyến xe';
      default:
        return 'không đủ điều kiện';
    }
  },
  autoLoadSkippedSummary: (
    skipped: Array<{ shortCode: string; reasonCode: string }>
  ): string | null => {
    if (skipped.length === 0) return null;
    if (skipped.length === 1) {
      return WarehouseMessages.autoLoadSkippedSingle(skipped[0].shortCode, skipped[0].reasonCode);
    }
    const items = skipped
      .map((s) => `${s.shortCode} (${WarehouseMessages.autoLoadSkippedShortReason(s.reasonCode)})`)
      .join(', ');
    return `${skipped.length} sọt không được nạp thêm: ${items}.`;
  },
};
