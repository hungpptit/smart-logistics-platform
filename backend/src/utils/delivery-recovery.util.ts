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

export const EXPRESS_SERVICE_CODE = 'EXPRESS';
export const EXPRESS_RETURN_FEE_RATE = 0.7;
export const EXPRESS_RETURN_STOP_PREFIX = '[HOÀN TRẢ NGƯỜI GỬI]';
export const EXPRESS_HANDOFF_STOP_PREFIX = '[NHẬN BÀN GIAO TÀI XẾ]';

export function isExpressServiceCode(serviceCode?: string | null): boolean {
  return String(serviceCode || '').trim().toUpperCase() === EXPRESS_SERVICE_CODE;
}

export function isExpressReturnToSenderAddressSnapshot(addressSnapshot?: string | null): boolean {
  return String(addressSnapshot || '').trim().startsWith(EXPRESS_RETURN_STOP_PREFIX);
}

export function isExpressDriverHandoffAddressSnapshot(addressSnapshot?: string | null): boolean {
  return String(addressSnapshot || '').trim().startsWith(EXPRESS_HANDOFF_STOP_PREFIX);
}

export const RETURN_ELIGIBLE_MANUAL_REFUND_STATUSES: ReadonlySet<OrderStatus> = new Set([
  OrderStatus.CANCELLED,
  OrderStatus.PICK_FAILED,
  OrderStatus.RETURNING,
  OrderStatus.RETURNED,
]);

export function canReturnOrderFromDeliveryFailed(
  deliveryFailedCount: number | null | undefined,
  serviceCode?: string | null
): boolean {
  if (isExpressServiceCode(serviceCode)) {
    return true;
  }
  return (deliveryFailedCount ?? 0) >= MAX_MANDATORY_DELIVERY_ATTEMPTS;
}

export function canStaffManualRefundOrder(params: {
  orderStatus: OrderStatus;
  deliveryFailedCount?: number | null;
  serviceCode?: string | null;
}): { allowed: boolean; reason?: string } {
  const { orderStatus, deliveryFailedCount, serviceCode } = params;
  if (RETURN_ELIGIBLE_MANUAL_REFUND_STATUSES.has(orderStatus)) {
    return { allowed: true };
  }
  if (orderStatus === OrderStatus.DELIVERY_FAILED) {
    if (isExpressServiceCode(serviceCode)) {
      return { allowed: true };
    }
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

export interface ExpressReturnFeePaymentLike {
  finalShippingFee?: Prisma.Decimal | number | string | null;
  finalInsuranceFee?: Prisma.Decimal | number | string | null;
  shippingPaymentStatus?: string | null;
  shippingCollectionStatus?: CodCollectionStatus | string | null;
  expressReturnShippingFee?: Prisma.Decimal | number | string | null;
  expressReturnShippingCollected?: Prisma.Decimal | number | string | null;
  expressReturnCollectionStatus?: CodCollectionStatus | string | null;
}

export interface ExpressReturnFeeBreakdown {
  outboundShippingTotal: number;
  expressReturnShippingFee: number;
  isOutboundShippingSettledOrCollected: boolean;
  isExpressReturnSettledOrCollected: boolean;
  outboundUnpaidToCollect: number;
  expressReturnUnpaidToCollect: number;
  totalReturnCashToCollect: number;
}

/**
 * Tính 70% phí ship hoàn Hỏa tốc + phần cước chiều đi chưa thu (nếu ban đầu Người nhận trả hoặc chưa thu).
 * Tuyệt đối tách biệt: COD luôn = 0 khi hoàn trả Người gửi.
 */
export function computeExpressReturnFeeBreakdown(
  payment?: ExpressReturnFeePaymentLike | null
): ExpressReturnFeeBreakdown {
  if (!payment) {
    return {
      outboundShippingTotal: 0,
      expressReturnShippingFee: 0,
      isOutboundShippingSettledOrCollected: true,
      isExpressReturnSettledOrCollected: true,
      outboundUnpaidToCollect: 0,
      expressReturnUnpaidToCollect: 0,
      totalReturnCashToCollect: 0,
    };
  }

  const baseShip = Math.max(0, Number(payment.finalShippingFee ?? 0) || 0);
  const insurance = Math.max(0, Number(payment.finalInsuranceFee ?? 0) || 0);
  const outboundShippingTotal = Math.max(0, Math.round(baseShip + insurance));

  const storedReturnFee = Math.max(0, Number(payment.expressReturnShippingFee ?? 0) || 0);
  const expressReturnShippingFee =
    storedReturnFee > 0
      ? Math.round(storedReturnFee)
      : Math.max(0, Math.round(baseShip * EXPRESS_RETURN_FEE_RATE));

  const shipPayStatus = String(payment.shippingPaymentStatus || '').toUpperCase();
  const shipColStatus = String(payment.shippingCollectionStatus || '').toUpperCase();
  const isOutboundShippingSettledOrCollected =
    shipPayStatus === 'PAID' ||
    shipColStatus === 'COLLECTED' ||
    shipColStatus === 'REMITTED';

  const retColStatus = String(payment.expressReturnCollectionStatus || '').toUpperCase();
  const isExpressReturnSettledOrCollected =
    expressReturnShippingFee <= 0 ||
    retColStatus === 'COLLECTED' ||
    retColStatus === 'REMITTED';

  const outboundUnpaidToCollect = isOutboundShippingSettledOrCollected
    ? 0
    : outboundShippingTotal;
  const expressReturnUnpaidToCollect = isExpressReturnSettledOrCollected
    ? 0
    : expressReturnShippingFee;

  return {
    outboundShippingTotal,
    expressReturnShippingFee,
    isOutboundShippingSettledOrCollected,
    isExpressReturnSettledOrCollected,
    outboundUnpaidToCollect,
    expressReturnUnpaidToCollect,
    totalReturnCashToCollect: outboundUnpaidToCollect + expressReturnUnpaidToCollect,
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
