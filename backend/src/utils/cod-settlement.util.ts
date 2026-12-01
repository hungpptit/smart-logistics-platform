import {
  CodCollectionStatus,
  OrderStatus,
  Prisma,
  PrismaClient,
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
  remittance?: { status: RemittanceStatus } | null;
  transactions?: Array<{
    transactionType: TransactionType;
    transactionStatus: TransactionStatus;
    paidAt: Date | null;
    failureCode?: string | null;
  }>;
}

/**
 * Kiểm tra OrderPayment đã đủ điều kiện thanh toán COD cho Shop (Phase C / Report) hay chưa.
 * - Có COD > 0 và codCollectionStatus === REMITTED
 * - Không dính cờ NEED_REFUND / NEED_REVIEW / NEED_CASH_REFUND / UNKNOWN_TRANSACTION
 * - Đã có phiếu nộp tiền CONFIRMED hoặc giao dịch online COD_COLLECTION SUCCESS có paidAt
 */
export function isCodSettleable(orderPayment: SettleableOrderPaymentLike): boolean {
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
