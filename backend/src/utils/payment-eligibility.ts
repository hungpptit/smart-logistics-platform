import { FeePayer, OrderStatus, PaymentStatus, ShippingPaymentTiming } from '@prisma/client';
import { BadRequestException } from '../middlewares/error.middleware';

export const ORDER_STATUS_LABELS_VI: Record<OrderStatus, string> = {
  [OrderStatus.CREATED]: 'Mới tạo',
  [OrderStatus.READY_FOR_PICKUP]: 'Chờ lấy hàng',
  [OrderStatus.PICKUP_ASSIGNED]: 'Đã phân công lấy hàng',
  [OrderStatus.PICKING]: 'Đang lấy hàng',
  [OrderStatus.PICK_FAILED]: 'Lấy hàng thất bại',
  [OrderStatus.PICKED_UP]: 'Đã lấy hàng',
  [OrderStatus.ARRIVED_ORIGIN_FACILITY]: 'Đã về bưu cục gửi',
  [OrderStatus.READY_FOR_DISPATCH]: 'Chờ điều phối',
  [OrderStatus.IN_TRANSIT]: 'Đang trung chuyển',
  [OrderStatus.AT_HUB]: 'Đã tới bưu cục',
  [OrderStatus.OUT_FOR_DELIVERY]: 'Đang giao hàng',
  [OrderStatus.DELIVERED]: 'Đã giao hàng',
  [OrderStatus.DELIVERY_FAILED]: 'Giao hàng thất bại',
  [OrderStatus.RETURNING]: 'Đang hoàn hàng',
  [OrderStatus.RETURNED]: 'Đã hoàn hàng',
  [OrderStatus.COMPLETED]: 'Hoàn tất',
  [OrderStatus.CANCELLED]: 'Đã hủy',
};

/** Chuyển mã trạng thái đơn hàng sang nhãn tiếng Việt dễ hiểu cho người dùng cuối. */
export function formatOrderStatusVi(status: OrderStatus | string | null | undefined): string {
  if (!status) return 'Không xác định';
  return ORDER_STATUS_LABELS_VI[status as OrderStatus] ?? String(status);
}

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
        'Khi người gửi trả cước, chỉ hỗ trợ thanh toán trước hoặc thanh toán khi lấy hàng.',
        undefined,
        'INVALID_SHIPPING_PAYMENT_TIMING'
      );
    }
  } else if (feePayer === FeePayer.RECEIVER) {
    if (timing !== ShippingPaymentTiming.ON_DELIVERY) {
      throw new BadRequestException(
        'Khi người nhận trả cước, chỉ hỗ trợ thanh toán khi nhận hàng.',
        undefined,
        'INVALID_SHIPPING_PAYMENT_TIMING'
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
  errorCode?: string;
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
      errorCode: 'ORDER_PAYMENT_MISSING',
      reason: 'Đơn hàng chưa có thông tin thanh toán.',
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
      errorCode: 'SHIPPING_NOT_UNPAID',
      reason: 'Cước vận chuyển của đơn hàng đã được thanh toán hoặc không còn ở trạng thái chờ thanh toán.',
    };
  }

  if (payment.feePayer !== FeePayer.SENDER) {
    return {
      allowed: false,
      errorCode: 'RECEIVER_PAYS_SHIPPING',
      reason: 'Đơn hàng do người nhận thanh toán cước nên không hỗ trợ thanh toán trước.',
    };
  }

  if (payment.shippingPaymentTiming === 'ON_PICKUP' && initiatedBy !== 'DRIVER_AT_PICKUP') {
    return {
      allowed: false,
      errorCode: 'SHIPPING_PAY_ON_PICKUP_ONLY',
      reason: 'Đơn hàng này được chọn thanh toán cước khi lấy hàng nên không hỗ trợ thanh toán trước.',
    };
  }

  if (initiatedBy === 'DRIVER_AT_PICKUP') {
    if (!DRIVER_AT_PICKUP_PREPAY_ALLOWED_STATUSES.includes(order.status as OrderStatus)) {
      return {
        allowed: false,
        errorCode: 'INVALID_PICKUP_STATUS_FOR_QR',
        reason: `Chỉ có thể tạo mã QR thu cước khi đơn đang ở trạng thái lấy hàng (hiện tại: ${formatOrderStatusVi(order.status)}).`,
      };
    }
    return { allowed: true };
  }

  if (!PREPAY_SHIPPING_ALLOWED_STATUSES.includes(order.status as OrderStatus)) {
    return {
      allowed: false,
      errorCode: 'INVALID_ORDER_STATUS_FOR_PREPAY',
      reason: `Không thể thanh toán trước cước vận chuyển khi đơn hàng đang ở trạng thái "${formatOrderStatusVi(order.status)}".`,
    };
  }

  return { allowed: true };
}

export function canPrepayShipping(order: PrepayShippingOrderLike | null | undefined): boolean {
  return evaluatePrepayShippingEligibility(order, 'CUSTOMER').allowed;
}

export function hasPaymentLockedOrderEdit(
  payment?: {
    shippingPaymentStatus?: PaymentStatus | string | null;
    paymentStatus?: PaymentStatus | string | null;
    shippingCollectionStatus?: string | null;
    codCollectionStatus?: string | null;
  } | null
): boolean {
  if (!payment) return false;
  return Boolean(
    payment.shippingPaymentStatus === PaymentStatus.PAID ||
      payment.paymentStatus === PaymentStatus.PAID ||
      payment.paymentStatus === PaymentStatus.PARTIALLY_PAID ||
      payment.paymentStatus === PaymentStatus.REFUNDED ||
      payment.paymentStatus === PaymentStatus.PARTIALLY_REFUNDED ||
      payment.shippingCollectionStatus === 'COLLECTED' ||
      payment.shippingCollectionStatus === 'REMITTED' ||
      payment.codCollectionStatus === 'COLLECTED' ||
      payment.codCollectionStatus === 'REMITTED'
  );
}
