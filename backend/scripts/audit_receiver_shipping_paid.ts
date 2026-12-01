import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  FeePayer,
  GatewayProvider,
  PaymentStatus,
  Prisma,
  RemittanceStatus,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../src/config/prisma';

dotenv.config();

export interface AuditMismatchedReceiverOrder {
  orderId: string;
  orderCode: string;
  orderStatus: string;
  finalShippingFee: string;
  finalInsuranceFee: string;
  expectedShippingTotal: string;
  finalCodAmount: string;
  actualCodCollected: string | null;
  remittanceId: string | null;
  remittanceCode: string | null;
  remittanceStatus: string | null;
  remittanceConfirmedAt: string | null;
  cashTxAmount: string | null;
  reason: string;
}

export interface AuditPendingReceiverRemittance {
  remittanceId: string;
  remittanceCode: string;
  shipperId: string;
  expectedAmount: string;
  receiverUnpaidOrdersCount: number;
  orderCodes: string[];
}

/**
 * Script audit CHỈ ĐỌC (Read-Only):
 * 1) Tìm các đơn feePayer = RECEIVER đã bị đánh dấu shippingPaymentStatus = PAID & codCollectionStatus = REMITTED
 *    nhưng không có bằng chứng đã thu cước qua ZaloPay hoặc phiếu nộp tiền mặt.
 * 2) Liệt kê các phiếu PENDING hiện có chứa đơn RECEIVER chưa thu cước để Ops nắm trước khi duyệt sau hotfix.
 */
async function main() {
  const isJson = process.argv.includes('--json');

  // 1. Kiểm tra các đơn RECEIVER đã bị gắn PAID + REMITTED
  const candidatePayments = await prisma.orderPayment.findMany({
    where: {
      feePayer: FeePayer.RECEIVER,
      shippingPaymentStatus: PaymentStatus.PAID,
      codCollectionStatus: CodCollectionStatus.REMITTED,
    },
    include: {
      order: {
        select: {
          id: true,
          orderCode: true,
          status: true,
        },
      },
      remittance: {
        select: {
          id: true,
          code: true,
          status: true,
          confirmedAt: true,
        },
      },
      remittanceItems: {
        select: {
          remittanceId: true,
          amount: true,
        },
      },
      transactions: {
        where: {
          transactionStatus: TransactionStatus.SUCCESS,
        },
        select: {
          gatewayProvider: true,
          transactionType: true,
          amount: true,
          shippingAmount: true,
          codAmount: true,
        },
      },
    },
    orderBy: { updatedAt: 'desc' },
  });

  const mismatchedOrders: AuditMismatchedReceiverOrder[] = [];
  let totalMissingShipping = new Prisma.Decimal(0);

  for (const op of candidatePayments) {
    const shippingTotal = new Prisma.Decimal(op.finalShippingFee).plus(op.finalInsuranceFee);
    if (shippingTotal.lte(0)) {
      continue;
    }

    // Có giao dịch ZaloPay SUCCESS nào ghi nhận shippingAmount > 0 chưa?
    const hasZaloPayShippingTx = op.transactions.some(
      (t) =>
        t.gatewayProvider === GatewayProvider.ZALOPAY &&
        t.shippingAmount !== null &&
        new Prisma.Decimal(t.shippingAmount).gt(0)
    );

    // Có giao dịch tiền mặt nào ghi nhận shippingAmount > 0 chưa?
    const hasCashShippingTx = op.transactions.some(
      (t) =>
        t.gatewayProvider === GatewayProvider.CASH &&
        t.shippingAmount !== null &&
        new Prisma.Decimal(t.shippingAmount).gt(0)
    );

    if (hasZaloPayShippingTx || hasCashShippingTx) {
      continue;
    }

    const cashCodTx = op.transactions.find(
      (t) =>
        t.gatewayProvider === GatewayProvider.CASH &&
        t.transactionType === TransactionType.COD_COLLECTION
    );

    const codExpected = op.actualCodCollected ?? op.finalCodAmount;
    const itemForCurrentRemit = op.remittanceItems.find((i) => i.remittanceId === op.remittanceId);
    const settledAmount = cashCodTx?.amount ?? itemForCurrentRemit?.amount ?? null;

    // Nếu số tiền nộp khớp COD (hoặc không có bằng chứng thu thêm cước) -> đánh dấu nghi vấn lệch sổ
    const looksCodOnly =
      settledAmount === null ||
      new Prisma.Decimal(settledAmount).lte(new Prisma.Decimal(codExpected));

    if (looksCodOnly) {
      totalMissingShipping = totalMissingShipping.plus(shippingTotal);
      mismatchedOrders.push({
        orderId: op.order.id,
        orderCode: op.order.orderCode,
        orderStatus: op.order.status,
        finalShippingFee: op.finalShippingFee.toString(),
        finalInsuranceFee: op.finalInsuranceFee.toString(),
        expectedShippingTotal: shippingTotal.toString(),
        finalCodAmount: op.finalCodAmount.toString(),
        actualCodCollected: op.actualCodCollected?.toString() ?? null,
        remittanceId: op.remittance?.id ?? null,
        remittanceCode: op.remittance?.code ?? null,
        remittanceStatus: op.remittance?.status ?? null,
        remittanceConfirmedAt: op.remittance?.confirmedAt?.toISOString() ?? null,
        cashTxAmount: cashCodTx?.amount?.toString() ?? null,
        reason:
          'feePayer=RECEIVER, shippingPaymentStatus=PAID & REMITTED nhưng không có giao dịch ZaloPay/CASH ghi nhận shippingAmount > 0',
      });
    }
  }

  // 2. Kiểm tra các phiếu PENDING hiện có chứa đơn RECEIVER (chưa thu cước)
  const pendingRemittances = await prisma.codRemittance.findMany({
    where: { status: RemittanceStatus.PENDING },
    include: {
      orderPayments: {
        where: {
          feePayer: FeePayer.RECEIVER,
          shippingPaymentStatus: PaymentStatus.UNPAID,
        },
        include: {
          order: { select: { orderCode: true } },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });

  const pendingAffected: AuditPendingReceiverRemittance[] = pendingRemittances
    .filter((r) => r.orderPayments.length > 0)
    .map((r) => ({
      remittanceId: r.id,
      remittanceCode: r.code,
      shipperId: r.shipperId,
      expectedAmount: r.expectedAmount.toString(),
      receiverUnpaidOrdersCount: r.orderPayments.length,
      orderCodes: r.orderPayments.map((op) => op.order.orderCode),
    }));

  if (isJson) {
    console.log(
      JSON.stringify(
        {
          readOnly: true,
          scannedPaidRemittedReceiverCount: candidatePayments.length,
          mismatchedCount: mismatchedOrders.length,
          totalEstimatedShippingAffectedVnd: totalMissingShipping.toString(),
          mismatchedOrders,
          pendingRemittancesWithReceiverUnpaidCount: pendingAffected.length,
          pendingRemittancesWithReceiverUnpaid: pendingAffected,
        },
        null,
        2
      )
    );
    return;
  }

  console.log('===================================================================');
  console.log('AUDIT READ-ONLY: ĐƠN RECEIVER BỊ ĐÁNH DẤU PAID KHI XÁC NHẬN PHIẾU NỘP COD');
  console.log('===================================================================');
  console.log(`- Tổng đơn RECEIVER (PAID + REMITTED) đã quét : ${candidatePayments.length}`);
  console.log(`- Số đơn nghi ngờ thiếu thu cước thực tế      : ${mismatchedOrders.length}`);
  console.log(`- Tổng cước (ship + bảo hiểm) ước tính bị lệch: ${totalMissingShipping.toString()} VND`);
  if (mismatchedOrders.length > 0) {
    console.table(
      mismatchedOrders.map((o) => ({
        orderCode: o.orderCode,
        remittanceCode: o.remittanceCode,
        cod: o.actualCodCollected ?? o.finalCodAmount,
        shippingTotal: o.expectedShippingTotal,
        cashTxAmount: o.cashTxAmount,
        confirmedAt: o.remittanceConfirmedAt,
      }))
    );
  }

  console.log('\n-------------------------------------------------------------------');
  console.log(`- Phiếu PENDING hiện có chứa đơn RECEIVER (cước UNPAID): ${pendingAffected.length}`);
  if (pendingAffected.length > 0) {
    console.table(
      pendingAffected.map((r) => ({
        remittanceCode: r.remittanceCode,
        expectedAmount: r.expectedAmount,
        receiverOrders: r.receiverUnpaidOrdersCount,
        orderCodes: r.orderCodes.join(', '),
      }))
    );
  }
  console.log('===================================================================');
}

main()
  .catch((err) => {
    console.error('❌ Audit script thất bại:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
