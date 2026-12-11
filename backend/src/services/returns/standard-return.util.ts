import { OrderStatus } from '@prisma/client';
import {
  isExpressServiceCode,
  MAX_MANDATORY_DELIVERY_ATTEMPTS,
} from '../../utils/delivery-recovery.util';

export const STANDARD_RETURN_FEE_RATE = 0.7;

export interface ReturnRoutingInput {
  orderStatus?: OrderStatus | string | null;
  serviceCode?: string | null;
  currentFacilityId?: string | null;
  currentFacilityProvinceCode?: string | null;
  currentFacilityWardCode?: string | null;
  originFacilityId?: string | null;
  originWardCode?: string | null;
  originProvinceCode?: string | null;
  originProvinceCodeName?: string | null;
  originProvinceName?: string | null;
  originRegionId?: number | null;
  originFacilityName?: string | null;
  destFacilityId?: string | null;
  destWardCode?: string | null;
  destProvinceCode?: string | null;
  destProvinceCodeName?: string | null;
  destProvinceName?: string | null;
  destRegionId?: number | null;
  destFacilityName?: string | null;
}

export interface ReturnRoutingTarget {
  isReverseReturn: boolean;
  arrivedAtOrigin: boolean;
  targetProvinceCode?: string;
  targetProvinceCodeName?: string;
  targetProvinceName?: string;
  targetRegionId?: number;
  targetFacilityName?: string;
  isIntraWard: boolean;
  isIntraProvince: boolean;
}

/**
 * Pure guard: returns true ONLY for non-EXPRESS orders currently in RETURNING status.
 * Guarantees zero overlap with EXPRESS direct-return flow or forward delivery flow.
 */
export function isStandardReturningOrder(
  order?: { status?: OrderStatus | string | null; serviceCode?: string | null } | null
): boolean {
  if (!order) return false;
  if (isExpressServiceCode(order.serviceCode)) return false;
  return String(order.status || '').trim().toUpperCase() === OrderStatus.RETURNING;
}

/**
 * Calculates the return shipping surcharge for a standard order (70% of original shipping fee).
 */
export function calculateStandardReturnFee(
  finalShippingFee: number | string | { toString(): string } | null | undefined
): number {
  const numeric = Number(finalShippingFee ?? 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.round(numeric * STANDARD_RETURN_FEE_RATE);
}

/**
 * Resolves routing target for zone matching.
 * - For normal forward orders or EXPRESS orders: returns destination hierarchy unchanged.
 * - For standard RETURNING orders: flips target to originFacility / pickupAddress hierarchy
 *   so intermediate hubs (Sorting Centers / Provincial Hubs without RETURN zone) route BACK
 *   toward the sender instead of looping toward the recipient.
 */
export function resolveReturnRoutingTarget(input: ReturnRoutingInput): ReturnRoutingTarget {
  const isReverse = isStandardReturningOrder({
    status: input.orderStatus,
    serviceCode: input.serviceCode,
  });

  if (!isReverse) {
    const isIntraWard = Boolean(
      (input.destFacilityId && input.destFacilityId === input.currentFacilityId) ||
        (input.currentFacilityWardCode &&
          input.destWardCode &&
          input.currentFacilityWardCode === input.destWardCode) ||
        (input.originWardCode &&
          input.destWardCode &&
          input.originWardCode === input.destWardCode)
    );
    const isIntraProvince = Boolean(
      (input.currentFacilityProvinceCode &&
        input.destProvinceCode &&
        input.currentFacilityProvinceCode === input.destProvinceCode)
    );

    return {
      isReverseReturn: false,
      arrivedAtOrigin: false,
      targetProvinceCode: input.destProvinceCode || undefined,
      targetProvinceCodeName: input.destProvinceCodeName || undefined,
      targetProvinceName: input.destProvinceName || undefined,
      targetRegionId: input.destRegionId ?? undefined,
      targetFacilityName: input.destFacilityName || undefined,
      isIntraWard,
      isIntraProvince,
    };
  }

  const arrivedAtOrigin = Boolean(
    (input.originFacilityId &&
      input.currentFacilityId &&
      input.originFacilityId === input.currentFacilityId) ||
      (input.currentFacilityWardCode &&
        input.originWardCode &&
        input.currentFacilityWardCode === input.originWardCode)
  );

  const isIntraProvince = Boolean(
    arrivedAtOrigin ||
      (input.currentFacilityProvinceCode &&
        input.originProvinceCode &&
        input.currentFacilityProvinceCode === input.originProvinceCode)
  );

  return {
    isReverseReturn: true,
    arrivedAtOrigin,
    targetProvinceCode: input.originProvinceCode || undefined,
    targetProvinceCodeName: input.originProvinceCodeName || undefined,
    targetProvinceName: input.originProvinceName || undefined,
    targetRegionId: input.originRegionId ?? undefined,
    targetFacilityName: input.originFacilityName || undefined,
    isIntraWard: arrivedAtOrigin,
    isIntraProvince,
  };
}

export interface StandardReturnTransitionCheckInput {
  orderStatus?: OrderStatus | string | null;
  serviceCode?: string | null;
  deliveryFailedCount?: number | null;
  originFacilityId?: string | null;
  currentFacilityId?: string | null;
  isAdmin: boolean;
  allowedFacilityIds: string[];
}

export interface StandardReturnTransitionCheckResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Checks whether a STAFF (at origin hub) or ADMIN can finalize a standard order
 * from RETURNING -> RETURNED (handed back to sender).
 * Strictly isolated from EXPRESS orders.
 */
export function canTransitionStandardReturnToReturned(
  input: StandardReturnTransitionCheckInput
): StandardReturnTransitionCheckResult {
  if (isExpressServiceCode(input.serviceCode)) {
    return {
      allowed: false,
      reason: 'Đơn Hỏa tốc (EXPRESS) sử dụng luồng hoàn trả trực tiếp riêng của tài xế.',
    };
  }

  if (String(input.orderStatus || '').trim().toUpperCase() !== OrderStatus.RETURNING) {
    return {
      allowed: false,
      reason: 'Chỉ đơn hàng thường đang ở trạng thái chuyển hoàn (RETURNING) mới được chốt hoàn trả (RETURNED).',
    };
  }

  const failedCount = input.deliveryFailedCount ?? 0;
  if (failedCount < MAX_MANDATORY_DELIVERY_ATTEMPTS) {
    return {
      allowed: false,
      reason: `Đơn hàng mới giao thất bại ${failedCount}/${MAX_MANDATORY_DELIVERY_ATTEMPTS} lần, chưa đủ điều kiện hoàn trả.`,
    };
  }

  if (!input.originFacilityId) {
    return input.isAdmin
      ? { allowed: true }
      : {
          allowed: false,
          reason: 'Đơn hàng chưa xác định bưu cục gốc để xác nhận hoàn trả.',
        };
  }

  if (input.currentFacilityId !== input.originFacilityId) {
    return {
      allowed: false,
      reason:
        'Hàng chưa quay về đúng bưu cục gốc của người gửi, chưa thể chốt trạng thái đã hoàn trả (RETURNED).',
    };
  }

  if (!input.isAdmin && !input.allowedFacilityIds.includes(input.originFacilityId)) {
    return {
      allowed: false,
      reason:
        'Chỉ nhân viên tại bưu cục gốc của người gửi (hoặc Quản trị viên) mới có quyền xác nhận đã hoàn trả hàng.',
    };
  }

  return { allowed: true };
}
