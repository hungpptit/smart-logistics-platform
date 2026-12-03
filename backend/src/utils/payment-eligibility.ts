import { FeePayer, OrderStatus, PaymentStatus, ShippingPaymentTiming } from '@prisma/client';
import { BadRequestException } from '../middlewares/error.middleware';

/**
 * Chuẩn hóa và kiểm tra tính hợp lệ của tổ hợp (feePayer × shippingPaymentTiming):
 * - SENDER   : chỉ hợp lệ PREPAID (mặc định) hoặc ON_PICKUP
 * - RECEIVER : chỉ hợp lệ ON_DELIVERY (mặc định)
 */
export function resolveAndValidateShippingPaymentTiming(
  feePayer: FeePayer,
  requestedTiming?: ShippingPaymentTiming | null
): ShippingPaymentTiming {
  const timing =
    requestedTiming ??
    (feePayer === FeePayer.RECEIVER
      ? ShippingPaymentTiming.ON_DELIVERY
      : ShippingPaymentTiming.PREPAID);

  if (feePayer === FeePayer.SENDER) {
    if (
      timing !== ShippingPaymentTiming.PREPAID &&
      timing !== ShippingPaymentTiming.ON_PICKUP
    ) {
      throw new BadRequestException(
        `Tổ hợp không hợp lệ: Người gửi trả cước (SENDER) chỉ hỗ trợ PREPAID hoặc ON_PICKUP, không hỗ trợ ${timing}.`
      );
    }
  } else if (feePayer === FeePayer.RECEIVER) {
    if (timing !== ShippingPaymentTiming.ON_DELIVERY) {
      throw new BadRequestException(
        `Tổ hợp không hợp lệ: Người nhận trả cước (RECEIVER) chỉ hỗ trợ ON_DELIVERY, không hỗ trợ ${timing}.`
      );
    }
  }

  return timing;
}

/**
 * Allowlist các trạng thái đơn hàng ĐƯỢC PHÉP thanh toán trước cước vận chuyển (PREPAY_SHIPPING).
 * Dùng allowlist thay cho blocklist để mặc định chặn nếu có trạng thái mới trong tương lai.
 */
export const PREPAY_SHIPPING_ALLOWED_STATUSES: readonly OrderStatus[] = [
  OrderStatus.CREATED,
  OrderStatus.READY_FOR_PICKUP,
  OrderStatus.PICKUP_ASSIGNED,
  OrderStatus.PICKING,
  OrderStatus.PICK_FAILED,
  OrderStatus.PICKED_UP,
  OrderStatus.ARRIVED_ORIGIN_FACILITY,
  OrderStatus.READY_FOR_DISPATCH,
  OrderStatus.IN_TRANSIT,
  OrderStatus.AT_HUB,
  OrderStatus.OUT_FOR_DELIVERY,
];

export type PrepayShippingInitiatedBy = 'CUSTOMER' | 'DRIVER_AT_PICKUP';

/** Trạng thái đơn hàng hợp lệ để Shipper tạo QR ZaloPay thu cước tại điểm lấy hàng (PICKUP). */
export const DRIVER_AT_PICKUP_PREPAY_ALLOWED_STATUSES: readonly OrderStatus[] = [
  OrderStatus.READY_FOR_PICKUP,
  OrderStatus.PICKUP_ASSIGNED,
  OrderStatus.PICKING,
];

export interface PrepayShippingOrderLike {
  status: OrderStatus | string;
  payment?: {
    feePayer?: FeePayer | string | null;
    shippingPaymentStatus?: PaymentStatus | string | null;
    paymentStatus?: PaymentStatus | string | null;
    shippingPaymentTiming?: ShippingPaymentTiming | string | null;
  } | null;
}

export interface PrepayShippingEligibility {
  allowed: boolean;
  reason?: string;
}

/**
 * Quy tắc duy nhất đánh giá đơn hàng có được phép thanh toán cước (PREPAY_SHIPPING) hay không.
 * Dùng chung cho Backend `zalopayService.createPaymentOrder` và cờ `canPrepayShipping` trả ra cho Web/Mobile.
 * - `CUSTOMER` (mặc định): chặn `ON_PICKUP`, cho phép theo `PREPAY_SHIPPING_ALLOWED_STATUSES`.
 * - `DRIVER_AT_PICKUP`: cho phép cả `PREPAID` chưa trả lẫn `ON_PICKUP`, giới hạn trong trạng thái lấy hàng hợp lệ.
 */
export function evaluatePrepayShippingEligibility(
  order: PrepayShippingOrderLike | null | undefined,
  initiatedBy: PrepayShippingInitiatedBy = 'CUSTOMER'
): PrepayShippingEligibility {
  const payment = order?.payment;
  if (!order || !payment) {
    return {
      allowed: false,
      reason: 'Đơn hàng chưa có thông tin thanh toán (OrderPayment).',
    };
  }

  if (
    payment.shippingPaymentStatus !== PaymentStatus.UNPAID ||
    payment.paymentStatus === PaymentStatus.PAID ||
    payment.paymentStatus === PaymentStatus.REFUNDED ||
    payment.paymentStatus === PaymentStatus.PARTIALLY_REFUNDED
  ) {
    return {
      allowed: false,
      reason: `Cước vận chuyển của đơn hàng không ở trạng thái chờ thanh toán (shippingPaymentStatus=${payment.shippingPaymentStatus}, paymentStatus=${payment.paymentStatus}).`,
    };
  }

  if (payment.feePayer !== FeePayer.SENDER) {
    return {
      allowed: false,
      reason:
        'Đơn hàng do người nhận thanh toán cước (RECEIVER), không hỗ trợ thanh toán trước (PREPAY_SHIPPING).',
    };
  }

  if (payment.shippingPaymentTiming === 'ON_PICKUP' && initiatedBy !== 'DRIVER_AT_PICKUP') {
    return {
      allowed: false,
      reason:
        'Đơn hàng chọn thu cước tiền mặt khi lấy hàng (ON_PICKUP), không hỗ trợ thanh toán trước (PREPAY_SHIPPING).',
    };
  }

  if (initiatedBy === 'DRIVER_AT_PICKUP') {
    if (!DRIVER_AT_PICKUP_PREPAY_ALLOWED_STATUSES.includes(order.status as OrderStatus)) {
      return {
        allowed: false,
        reason: `Shipper chỉ được tạo mã QR ZaloPay thu cước khi đơn đang ở trạng thái lấy hàng hợp lệ (hiện tại: ${order.status}).`,
      };
    }
    return { allowed: true };
  }

  if (!PREPAY_SHIPPING_ALLOWED_STATUSES.includes(order.status as OrderStatus)) {
    return {
      allowed: false,
      reason: `Không thể thanh toán trước cước vận chuyển khi đơn hàng đang ở trạng thái ${order.status}.`,
    };
  }

  return { allowed: true };
}

export function canPrepayShipping(order: PrepayShippingOrderLike | null | undefined): boolean {
  return evaluatePrepayShippingEligibility(order, 'CUSTOMER').allowed;
}
