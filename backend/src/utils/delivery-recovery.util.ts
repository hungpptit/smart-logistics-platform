import {
  CodCollectionStatus,
  OrderStatus,
  Prisma,
  RefundReason,
  RefundStatus,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';

/**
 * Quy định nghiệp vụ giao lại bắt buộc:
 * 1 lần giao đầu + 2 lần giao lại = tối thiểu 3 lần giao thất bại mới được phép chuyển hoàn hoặc hoàn tiền.
 */
export const MAX_MANDATORY_DELIVERY_ATTEMPTS = 3;

export const RETURN_ELIGIBLE_MANUAL_REFUND_STATUSES: ReadonlySet<OrderStatus> = new Set([
  OrderStatus.CANCELLED,
  OrderStatus.PICK_FAILED,
  OrderStatus.RETURNING,
  OrderStatus.RETURNED,
]);

export function canReturnOrderFromDeliveryFailed(deliveryFailedCount: number | null | undefined): boolean {
  return (deliveryFailedCount ?? 0) >= MAX_MANDATORY_DELIVERY_ATTEMPTS;
}

export function canStaffManualRefundOrder(params: {
  orderStatus: OrderStatus;
  deliveryFailedCount?: number | null;
}): { allowed: boolean; reason?: string } {
  const { orderStatus, deliveryFailedCount } = params;
  if (RETURN_ELIGIBLE_MANUAL_REFUND_STATUSES.has(orderStatus)) {
    return { allowed: true };
  }
  if (orderStatus === OrderStatus.DELIVERY_FAILED) {
    const count = deliveryFailedCount ?? 0;
    if (count >= MAX_MANDATORY_DELIVERY_ATTEMPTS) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `Đơn hàng mới giao thất bại ${count}/${MAX_MANDATORY_DELIVERY_ATTEMPTS} lần. Hệ thống yêu cầu giao lại đủ 2 lần (tổng ${MAX_MANDATORY_DELIVERY_ATTEMPTS} lần thất bại) mới được phép chuyển hoàn hoặc hoàn tiền.`,
    };
  }
  return {
    allowed: false,
    reason: `Không thể hoàn tiền khi đơn hàng đang ở trạng thái ${orderStatus}. Chỉ hoàn tiền cho đơn đã hủy, lấy thất bại, chuyển hoàn hoặc giao thất bại đủ ${MAX_MANDATORY_DELIVERY_ATTEMPTS} lần.`,
  };
}

export interface RefundTransactionLike {
  amount: Prisma.Decimal | number | string;
  refundStatus: RefundStatus;
}

export interface PaymentTransactionForRefundLike {
  id: string;
  transactionType: TransactionType;
  transactionStatus: TransactionStatus;
  gatewayProvider: string;
  amount: Prisma.Decimal | number | string;
  shippingAmount?: Prisma.Decimal | number | string | null;
  failureCode?: string | null;
  refunds?: RefundTransactionLike[] | null;
}

export interface OrderPaymentForRefundLike {
  shippingPaymentStatus?: string | null;
  actualShippingCollected?: Prisma.Decimal | number | string | null;
  shippingCollectionStatus?: CodCollectionStatus | string | null;
  transactions?: PaymentTransactionForRefundLike[] | null;
}

/**
 * Tính số tiền cước vận chuyển thực thu tối đa có thể hoàn lại (tuyệt đối KHÔNG bao gồm tiền COD):
 * - Gồm tiền cước ZaloPay PREPAY_SHIPPING SUCCESS hoặc cước tiền mặt đã thu thực tế (`actualShippingCollected > 0`)
 * - Trừ tổng các lệnh hoàn tiền đã SUCCESS hoặc đang PENDING trên các giao dịch PREPAY_SHIPPING
 */
export function computeRefundableShippingSummary(payment?: OrderPaymentForRefundLike | null): {
  collectedShippingAmount: number;
  refundedOrPendingAmount: number;
  refundableShippingAmount: number;
  hasSuccessfulRefund: boolean;
  hasPendingRefund: boolean;
} {
  if (!payment) {
    return {
      collectedShippingAmount: 0,
      refundedOrPendingAmount: 0,
      refundableShippingAmount: 0,
      hasSuccessfulRefund: false,
      hasPendingRefund: false,
    };
  }

  const txs = payment.transactions ?? [];
  const prepayTxs = txs.filter(
    (t) =>
      t.transactionType === TransactionType.PREPAY_SHIPPING &&
      t.transactionStatus === TransactionStatus.SUCCESS
  );

  let collectedFromTx = 0;
  let refundedOrPendingAmount = 0;
  let hasSuccessfulRefund = false;
  let hasPendingRefund = false;

  for (const tx of prepayTxs) {
    collectedFromTx += Number(tx.amount ?? 0);
    for (const r of tx.refunds ?? []) {
      if (r.refundStatus === RefundStatus.SUCCESS || r.refundStatus === RefundStatus.PENDING) {
        refundedOrPendingAmount += Number(r.amount ?? 0);
      }
      if (r.refundStatus === RefundStatus.SUCCESS) hasSuccessfulRefund = true;
      if (r.refundStatus === RefundStatus.PENDING) hasPendingRefund = true;
    }
  }

  // Nếu đơn thu cước tiền mặt tại điểm lấy nhưng chưa tạo sẵn row PaymentTransaction CASH
  const actualShipCash = Number(payment.actualShippingCollected ?? 0);
  const cashCollected =
    actualShipCash > 0 &&
    (payment.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
      payment.shippingCollectionStatus === CodCollectionStatus.REMITTED);

  const collectedShippingAmount = Math.max(collectedFromTx, cashCollected ? actualShipCash : 0);
  const refundableShippingAmount = Math.max(0, Math.round(collectedShippingAmount - refundedOrPendingAmount));

  return {
    collectedShippingAmount: Math.round(collectedShippingAmount),
    refundedOrPendingAmount: Math.round(refundedOrPendingAmount),
    refundableShippingAmount,
    hasSuccessfulRefund,
    hasPendingRefund,
  };
}

export function resolveManualRefundReasonCode(orderStatus: OrderStatus): RefundReason {
  if (orderStatus === OrderStatus.CANCELLED) return RefundReason.CUSTOMER_CANCEL;
  if (
    orderStatus === OrderStatus.DELIVERY_FAILED ||
    orderStatus === OrderStatus.RETURNING ||
    orderStatus === OrderStatus.RETURNED
  ) {
    return RefundReason.DELIVERY_FAILED_REFUND;
  }
  return RefundReason.OTHER;
}
