import {
  CodCollectionStatus,
  GatewayProvider,
  OrderStatus,
  Prisma,
  RefundStatus,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';

const REFUND_TRIGGER_STATUSES = new Set<OrderStatus>([
  OrderStatus.CANCELLED,
  OrderStatus.DELIVERY_FAILED,
  OrderStatus.RETURNED,
]);

/**
 * Đưa các khoản tiền đã thu trước (ZaloPay online SUCCESS hoặc tiền mặt thu tại PICKUP)
 * vào hàng đợi Admin đối soát hoàn tiền khi đơn hàng chuyển sang CANCELLED / DELIVERY_FAILED / RETURNED:
 * - Không auto-refund ngay lập tức.
 * - Phân biệt rõ kênh hoàn tiền:
 *   + ZaloPay online -> gắn cờ `NEED_REFUND` (refundChannel = 'ZALOPAY')
 *   + Tiền mặt cước lấy hàng -> gắn cờ `NEED_CASH_REFUND` (refundChannel = 'CASH')
 * - An toàn idempotent: gọi lặp lại (vd DELIVERY_FAILED -> RETURNED) không tạo dòng trùng lặp.
 */
export async function enqueueOrderRefundIfApplicable(
  tx: Prisma.TransactionClient,
  params: {
    orderId: string;
    orderCode: string;
    targetStatus: OrderStatus;
    triggeredByUserId?: string | null;
  }
): Promise<{ flaggedZaloPayCount: number; flaggedCashCount: number }> {
  const { orderId, orderCode, targetStatus, triggeredByUserId } = params;

  if (!REFUND_TRIGGER_STATUSES.has(targetStatus)) {
    return { flaggedZaloPayCount: 0, flaggedCashCount: 0 };
  }

  const initialPayment = await tx.orderPayment.findUnique({
    where: { orderId },
    select: { id: true },
  });

  if (!initialPayment) {
    return { flaggedZaloPayCount: 0, flaggedCashCount: 0 };
  }

  if (typeof (tx as any).$executeRaw === 'function') {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${initialPayment.id}))`;
  }

  const freshPayment = await tx.orderPayment.findUnique({
    where: { id: initialPayment.id },
    include: {
      transactions: {
        include: { refunds: true },
      },
    },
  });

  if (!freshPayment) {
    return { flaggedZaloPayCount: 0, flaggedCashCount: 0 };
  }

  const now = new Date();
  const nowIso = now.toISOString();

  // Nếu đơn kết thúc ở CANCELLED hoặc RETURNED, hủy mọi phiên PENDING còn treo
  if (targetStatus === OrderStatus.CANCELLED || targetStatus === OrderStatus.RETURNED) {
    await tx.paymentTransaction.updateMany({
      where: {
        orderPaymentId: freshPayment.id,
        transactionStatus: TransactionStatus.PENDING,
      },
      data: {
        transactionStatus: TransactionStatus.CANCELLED,
        failureCode: `ORDER_${targetStatus}`,
        failureMessage: `Hủy phiên chờ thanh toán do đơn hàng chuyển sang trạng thái ${targetStatus}`,
      },
    });
  }

  let flaggedZaloPayCount = 0;
  let flaggedCashCount = 0;

  // 1. Gắn cờ NEED_REFUND cho các giao dịch ZaloPay online đã SUCCESS (chưa hoàn tiền & chưa gắn cờ)
  const unflaggedZaloPaySuccessTxs = freshPayment.transactions.filter(
    (t) =>
      t.gatewayProvider === GatewayProvider.ZALOPAY &&
      t.transactionStatus === TransactionStatus.SUCCESS &&
      t.failureCode !== 'NEED_REFUND' &&
      !t.refunds.some(
        (r) => r.refundStatus === RefundStatus.SUCCESS || r.refundStatus === RefundStatus.PENDING
      )
  );

  for (const zpTx of unflaggedZaloPaySuccessTxs) {
    const existingMeta =
      zpTx.providerMetadata &&
      typeof zpTx.providerMetadata === 'object' &&
      !Array.isArray(zpTx.providerMetadata)
        ? (zpTx.providerMetadata as Record<string, any>)
        : {};

    const msg = `Đơn hàng ${orderCode} chuyển sang trạng thái ${targetStatus} sau khi đã thu tiền trực tuyến ZaloPay (${Number(zpTx.amount).toLocaleString()} đ). Chờ Admin xét duyệt hoàn tiền.`;

    await tx.paymentTransaction.update({
      where: { id: zpTx.id },
      data: {
        failureCode: 'NEED_REFUND',
        failureMessage: msg,
        providerMetadata: {
          ...existingMeta,
          needRefund: true,
          refundChannel: 'ZALOPAY',
          triggerOrderStatus: targetStatus,
          flaggedAt: nowIso,
        },
      },
    });

    await tx.orderPaymentAudit.create({
      data: {
        orderPaymentId: freshPayment.id,
        field: 'refundQueue',
        oldValue: zpTx.failureCode || null,
        newValue: 'NEED_REFUND (ZALOPAY)',
        changedByUserId: triggeredByUserId || null,
        reason: msg,
      },
    });

    flaggedZaloPayCount++;
  }

  // 2. Gắn cờ NEED_CASH_REFUND nếu đơn đã thu tiền mặt cước vận chuyển (actualShippingCollected > 0 tại PICKUP)
  const actualShipCash = new Prisma.Decimal(freshPayment.actualShippingCollected ?? 0);
  const isZaloPayOnlineShip = Boolean(
    freshPayment.shippingCollectionNote &&
      freshPayment.shippingCollectionNote.startsWith('ZALOPAY_ONLINE')
  );
  const hasCollectedCashShipping =
    actualShipCash.gt(0) &&
    !isZaloPayOnlineShip &&
    (freshPayment.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
      freshPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED);

  const alreadyFlaggedCash = freshPayment.transactions.some(
    (t) =>
      t.failureCode === 'NEED_CASH_REFUND' ||
      t.refunds.some(
        (r) => r.refundStatus === RefundStatus.SUCCESS || r.refundStatus === RefundStatus.PENDING
      )
  );

  if (hasCollectedCashShipping && !alreadyFlaggedCash) {
    const cashMsg = `Đơn hàng ${orderCode} chuyển sang trạng thái ${targetStatus} sau khi đã thu tiền mặt cước vận chuyển (${actualShipCash.toNumber().toLocaleString()} đ). Chờ Admin đối soát hoàn tiền mặt.`;

    const existingCashShipTx = freshPayment.transactions.find(
      (t) =>
        t.gatewayProvider === GatewayProvider.CASH &&
        t.transactionType === TransactionType.PREPAY_SHIPPING
    );

    if (existingCashShipTx) {
      const existingMeta =
        existingCashShipTx.providerMetadata &&
        typeof existingCashShipTx.providerMetadata === 'object' &&
        !Array.isArray(existingCashShipTx.providerMetadata)
          ? (existingCashShipTx.providerMetadata as Record<string, any>)
          : {};

      await tx.paymentTransaction.update({
        where: { id: existingCashShipTx.id },
        data: {
          failureCode: 'NEED_CASH_REFUND',
          failureMessage: cashMsg,
          providerMetadata: {
            ...existingMeta,
            needCashRefund: true,
            refundChannel: 'CASH',
            triggerOrderStatus: targetStatus,
            shippingCollectionStatus: freshPayment.shippingCollectionStatus,
            flaggedAt: nowIso,
          },
        },
      });
    } else {
      await tx.paymentTransaction.create({
        data: {
          orderPaymentId: freshPayment.id,
          gatewayProvider: GatewayProvider.CASH,
          merchantTransCode: `CASH_REFUND_${orderCode}`,
          amount: actualShipCash,
          shippingAmount: actualShipCash,
          currency: 'VND',
          transactionType: TransactionType.PREPAY_SHIPPING,
          transactionStatus: TransactionStatus.SUCCESS,
          paidAt: freshPayment.shippingCollectedAt || now,
          collectedByDriverId: freshPayment.shippingCollectedByDriverId,
          failureCode: 'NEED_CASH_REFUND',
          failureMessage: cashMsg,
          providerMetadata: {
            needCashRefund: true,
            refundChannel: 'CASH',
            triggerOrderStatus: targetStatus,
            shippingCollectionStatus: freshPayment.shippingCollectionStatus,
            flaggedAt: nowIso,
          },
        },
      });
    }

    await tx.orderPaymentAudit.create({
      data: {
        orderPaymentId: freshPayment.id,
        field: 'refundQueue',
        oldValue: null,
        newValue: 'NEED_CASH_REFUND (CASH)',
        changedByUserId: triggeredByUserId || null,
        reason: cashMsg,
      },
    });

    flaggedCashCount++;
  }

  return { flaggedZaloPayCount, flaggedCashCount };
}
