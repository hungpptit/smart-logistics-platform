import {
  CodCollectionStatus,
  OrderStatus,
  Prisma,
  PrismaClient,
  RefundStatus,
  RemittanceStatus,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../config/prisma';

export type SettlementDbClient = PrismaClient | Prisma.TransactionClient;

const BLOCKING_FAILURE_CODES = new Set([
  'NEED_REFUND',
  'NEED_REVIEW',
  'NEED_CASH_REFUND',
  'UNKNOWN_TRANSACTION',
]);

export interface SettleableOrderPaymentLike {
  finalCodAmount: Prisma.Decimal | number | string;
  codCollectionStatus: CodCollectionStatus;
  order?: { status: OrderStatus } | null;
  remittance?: { status: RemittanceStatus } | null;
  transactions?: Array<{
    transactionType: TransactionType;
    transactionStatus: TransactionStatus;
    paidAt: Date | null;
    failureCode?: string | null;
    refunds?: Array<{ refundStatus: RefundStatus }>;
  }>;
}

/**
 * Kiểm tra OrderPayment đã đủ điều kiện thanh toán COD cho Shop (Phase C / Report) hay chưa.
 * - Nếu có kèm order thì trạng thái đơn bắt buộc phải là DELIVERED
 * - Có COD > 0 và codCollectionStatus === REMITTED
 * - Không dính cờ NEED_REFUND / NEED_REVIEW / NEED_CASH_REFUND / UNKNOWN_TRANSACTION
 * - Không có RefundTransaction (PENDING/SUCCESS) trên giao dịch COD_COLLECTION
 * - Đã có phiếu nộp tiền CONFIRMED hoặc giao dịch online COD_COLLECTION SUCCESS có paidAt
 */
export function isCodSettleable(orderPayment: SettleableOrderPaymentLike): boolean {
  if (orderPayment.order && orderPayment.order.status !== OrderStatus.DELIVERED) {
    return false;
  }

  const finalCod = new Prisma.Decimal(orderPayment.finalCodAmount ?? 0);
  if (finalCod.lte(0)) {
    return false;
  }

  if (orderPayment.codCollectionStatus !== CodCollectionStatus.REMITTED) {
    return false;
  }

  const transactions = orderPayment.transactions ?? [];
  const hasBlockingIssue = transactions.some(
    (tx) => Boolean(tx.failureCode && BLOCKING_FAILURE_CODES.has(tx.failureCode))
  );
  if (hasBlockingIssue) {
    return false;
  }

  const hasRefundedCodCollection = transactions.some(
    (tx) =>
      tx.transactionType === TransactionType.COD_COLLECTION &&
      Boolean(
        tx.refunds?.some(
          (r) =>
            r.refundStatus === RefundStatus.PENDING ||
            r.refundStatus === RefundStatus.SUCCESS
        )
      )
  );
  if (hasRefundedCodCollection) {
    return false;
  }

  const hasConfirmedRemittance =
    orderPayment.remittance?.status === RemittanceStatus.CONFIRMED;
  const hasVerifiedOnlineCod = transactions.some(
    (tx) =>
      tx.transactionType === TransactionType.COD_COLLECTION &&
      tx.transactionStatus === TransactionStatus.SUCCESS &&
      tx.paidAt !== null &&
      tx.paidAt !== undefined
  );

  return hasConfirmedRemittance || hasVerifiedOnlineCod;
}

/**
 * Lấy thời điểm đơn hàng chuyển sang DELIVERED gần nhất từ OrderStatusHistory.
 */
export async function getOrderDeliveredAt(
  orderId: string,
  db: SettlementDbClient = prisma
): Promise<Date | null> {
  const history = await db.orderStatusHistory.findFirst({
    where: {
      orderId,
      status: OrderStatus.DELIVERED,
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });

  return history?.createdAt ?? null;
}

export interface RemittanceItemAmountsLike {
  amount?: Prisma.Decimal | number | string | null;
  codAmount?: Prisma.Decimal | number | string | null;
  shippingAmount?: Prisma.Decimal | number | string | null;
  expressReturnAmount?: Prisma.Decimal | number | string | null;
}

export interface RemittanceItemBreakdown {
  isLegacyItem: boolean;
  includesCod: boolean;
  includesShipping: boolean;
  includesExpressReturn: boolean;
  codAmount: Prisma.Decimal;
  shippingAmount: Prisma.Decimal;
  expressReturnAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
}

/**
 * Chuẩn hóa số tiền COD / Cước / Phí hoàn Hỏa tốc thuộc một dòng CodRemittanceItem (giữ tương thích phiếu cũ trước Phase A.2).
 */
export function resolveRemittanceItemBreakdown(
  item?: RemittanceItemAmountsLike | null
): RemittanceItemBreakdown {
  const zero = new Prisma.Decimal(0);
  if (!item) {
    return {
      isLegacyItem: false,
      includesCod: false,
      includesShipping: false,
      includesExpressReturn: false,
      codAmount: zero,
      shippingAmount: zero,
      expressReturnAmount: zero,
      totalAmount: zero,
    };
  }

  const rawCod = new Prisma.Decimal(item.codAmount ?? 0);
  const rawShip = new Prisma.Decimal(item.shippingAmount ?? 0);
  const rawExpressReturn = new Prisma.Decimal(item.expressReturnAmount ?? 0);
  const rawTotal = new Prisma.Decimal(item.amount ?? 0);
  const isLegacyItem =
    rawCod.isZero() && rawShip.isZero() && rawExpressReturn.isZero() && rawTotal.gt(0);

  const codAmount = isLegacyItem ? rawTotal : rawCod;
  const shippingAmount = rawShip;
  const expressReturnAmount = rawExpressReturn;
  const totalAmount = rawTotal.gt(0)
    ? rawTotal
    : codAmount.plus(shippingAmount).plus(expressReturnAmount);

  return {
    isLegacyItem,
    includesCod: isLegacyItem || codAmount.gt(0),
    includesShipping: shippingAmount.gt(0),
    includesExpressReturn: expressReturnAmount.gt(0),
    codAmount,
    shippingAmount,
    expressReturnAmount,
    totalAmount,
  };
}

/**
 * Tổng hợp tổng COD, Cước & Phí hoàn Hỏa tốc thuộc một phiếu nộp tiền từ danh sách CodRemittanceItem.
 */
export function summarizeRemittanceItems(
  items: ReadonlyArray<RemittanceItemAmountsLike> = []
): {
  codAmount: Prisma.Decimal;
  shippingAmount: Prisma.Decimal;
  expressReturnAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
} {
  let codAmount = new Prisma.Decimal(0);
  let shippingAmount = new Prisma.Decimal(0);
  let expressReturnAmount = new Prisma.Decimal(0);
  let totalAmount = new Prisma.Decimal(0);

  for (const item of items) {
    const b = resolveRemittanceItemBreakdown(item);
    codAmount = codAmount.plus(b.codAmount);
    shippingAmount = shippingAmount.plus(b.shippingAmount);
    expressReturnAmount = expressReturnAmount.plus(b.expressReturnAmount);
    totalAmount = totalAmount.plus(b.totalAmount);
  }

  return { codAmount, shippingAmount, expressReturnAmount, totalAmount };
}
