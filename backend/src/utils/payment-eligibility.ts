import { FeePayer, OrderStatus, PaymentStatus } from '@prisma/client';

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

export interface PrepayShippingOrderLike {
  status: OrderStatus | string;
  payment?: {
    feePayer?: FeePayer | string | null;
    shippingPaymentStatus?: PaymentStatus | string | null;
    paymentStatus?: PaymentStatus | string | null;
    // Chuẩn bị sẵn cho Phase A.1: khi có cột shippingPaymentTiming, đơn SENDER + ON_PICKUP sẽ tự động bị chặn PREPAY_SHIPPING
    shippingPaymentTiming?: string | null;
  } | null;
}

export interface PrepayShippingEligibility {
  allowed: boolean;
  reason?: string;
}

/**
 * Quy tắc duy nhất đánh giá đơn hàng có được phép thanh toán trước cước (PREPAY_SHIPPING) hay không.
 * Dùng chung cho Backend `zalopayService.createPaymentOrder` và cờ `canPrepayShipping` trả ra cho Web/Mobile.
 */
export function evaluatePrepayShippingEligibility(
  order: PrepayShippingOrderLike | null | undefined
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

  if (payment.shippingPaymentTiming === 'ON_PICKUP') {
    return {
      allowed: false,
      reason:
        'Đơn hàng chọn thu cước tiền mặt khi lấy hàng (ON_PICKUP), không hỗ trợ thanh toán trước (PREPAY_SHIPPING).',
    };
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
  return evaluatePrepayShippingEligibility(order).allowed;
}
