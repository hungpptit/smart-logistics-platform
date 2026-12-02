import dotenv from 'dotenv';
import {
  CodCollectionStatus,
  FeePayer,
  GatewayProvider,
  OrderStatus,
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

export interface AuditDeliveredReceiverUnpaidOrder {
  orderId: string;
  orderCode: string;
  orderStatus: string;
  deliveredAt: string | null;
  deliveredSource: 'ORDER_STATUS_HISTORY' | 'NONE';
  ageDays: number | null;
  codCollectionStatus: string;
  finalShippingFee: string;
  finalInsuranceFee: string;
  expectedShippingTotal: string;
  finalCodAmount: string;
}

export interface AuditPendingReceiverPrepayTx {
  transactionId: string;
  merchantTransCode: string;
  orderId: string;
  orderCode: string;
  orderStatus: string;
  amount: string;
  createdAt: string;
  expiresAt: string | null;
}

/**
 * Script audit CHỈ ĐỌC (Read-Only):
 * 1) Tìm các đơn feePayer = RECEIVER đã bị đánh dấu shippingPaymentStatus = PAID & codCollectionStatus = REMITTED
 *    nhưng không có bằng chứng đã thu cước qua ZaloPay hoặc phiếu nộp tiền mặt.
 * 2) Liệt kê các phiếu PENDING hiện có chứa đơn RECEIVER chưa thu cước để Ops nắm trước khi duyệt sau hotfix.
 * 3) Liệt kê các đơn feePayer = RECEIVER đã DELIVERED/COMPLETED nhưng shippingPaymentStatus = UNPAID
 *    (kèm deliveredAt và tổng cước chưa ghi nhận để kế toán theo dõi khoản thu từ shipper trước Phase A).
 * 4) Liệt kê các giao dịch PREPAY_SHIPPING đang PENDING trên đơn RECEIVER (nếu phát sinh trước khi deploy rule chặn).
 */
async function main() {
  const isJson = process.argv.includes('--json');
  const nowMs = Date.now();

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

    const hasZaloPayShippingTx = op.transactions.some(
      (t) =>
        t.gatewayProvider === GatewayProvider.ZALOPAY &&
        t.shippingAmount !== null &&
        new Prisma.Decimal(t.shippingAmount).gt(0)
    );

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

  // 3. Kiểm tra các đơn RECEIVER đã DELIVERED/COMPLETED nhưng shippingPaymentStatus = UNPAID
  const deliveredReceiverUnpaidRaw = await prisma.orderPayment.findMany({
    where: {
      feePayer: FeePayer.RECEIVER,
      shippingPaymentStatus: PaymentStatus.UNPAID,
      order: {
        status: { in: [OrderStatus.DELIVERED, OrderStatus.COMPLETED] },
      },
    },
    include: {
      order: {
        select: {
          id: true,
          orderCode: true,
          status: true,
          statusHistory: {
            where: { status: OrderStatus.DELIVERED },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { createdAt: true },
          },
        },
      },
    },
    orderBy: { updatedAt: 'asc' },
  });

  let totalDeliveredUnpaidShipping = new Prisma.Decimal(0);
  const deliveredReceiverUnpaidOrders: AuditDeliveredReceiverUnpaidOrder[] = [];

  for (const op of deliveredReceiverUnpaidRaw) {
    const shippingTotal = new Prisma.Decimal(op.finalShippingFee).plus(op.finalInsuranceFee);
    if (shippingTotal.lte(0)) {
      continue;
    }

    totalDeliveredUnpaidShipping = totalDeliveredUnpaidShipping.plus(shippingTotal);
    const deliveredHistory = op.order.statusHistory[0];
    const deliveredAtDate = deliveredHistory?.createdAt ?? null;
    const ageDays = deliveredAtDate
      ? Math.max(0, Math.floor((nowMs - deliveredAtDate.getTime()) / (1000 * 60 * 60 * 24)))
      : null;

    deliveredReceiverUnpaidOrders.push({
      orderId: op.order.id,
      orderCode: op.order.orderCode,
      orderStatus: op.order.status,
      deliveredAt: deliveredAtDate ? deliveredAtDate.toISOString() : null,
      deliveredSource: deliveredAtDate ? 'ORDER_STATUS_HISTORY' : 'NONE',
      ageDays,
      codCollectionStatus: op.codCollectionStatus,
      finalShippingFee: op.finalShippingFee.toString(),
      finalInsuranceFee: op.finalInsuranceFee.toString(),
      expectedShippingTotal: shippingTotal.toString(),
      finalCodAmount: op.finalCodAmount.toString(),
    });
  }

  // 4. Kiểm tra xem có giao dịch PREPAY_SHIPPING đang PENDING nào trên đơn RECEIVER không
  const pendingReceiverPrepayRaw = await prisma.paymentTransaction.findMany({
    where: {
      transactionType: TransactionType.PREPAY_SHIPPING,
      transactionStatus: TransactionStatus.PENDING,
      orderPayment: {
        feePayer: FeePayer.RECEIVER,
      },
    },
    include: {
      orderPayment: {
        select: {
          order: {
            select: {
              id: true,
              orderCode: true,
              status: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  const pendingReceiverPrepayTxs: AuditPendingReceiverPrepayTx[] = pendingReceiverPrepayRaw
    .filter((tx) => tx.orderPayment?.order)
    .map((tx) => ({
      transactionId: tx.id,
      merchantTransCode: tx.merchantTransCode,
      orderId: tx.orderPayment!.order.id,
      orderCode: tx.orderPayment!.order.orderCode,
      orderStatus: tx.orderPayment!.order.status,
      amount: tx.amount.toString(),
      createdAt: tx.createdAt.toISOString(),
      expiresAt: tx.expiresAt ? tx.expiresAt.toISOString() : null,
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
          deliveredReceiverUnpaidCount: deliveredReceiverUnpaidOrders.length,
          totalDeliveredReceiverUnpaidShippingVnd: totalDeliveredUnpaidShipping.toString(),
          deliveredReceiverUnpaidOrders,
          pendingReceiverPrepayTxCount: pendingReceiverPrepayTxs.length,
          pendingReceiverPrepayTxs,
        },
        null,
        2
      )
    );
    return;
  }

  console.log('===================================================================');
  console.log('AUDIT READ-ONLY: ĐƠN RECEIVER BỊ ĐÁNH DẤU PAID & CƯỚC CHƯA GHI NHẬN');
  console.log('===================================================================');
  console.log(`1) Đơn RECEIVER (PAID + REMITTED) đã quét       : ${candidatePayments.length}`);
  console.log(`   - Nghi ngờ thiếu thu cước thực tế            : ${mismatchedOrders.length}`);
  console.log(`   - Tổng cước ước tính bị đánh dấu PAID nhầm   : ${totalMissingShipping.toString()} VND`);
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
  console.log(`2) Phiếu PENDING chứa đơn RECEIVER (cước UNPAID): ${pendingAffected.length}`);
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

  console.log('\n-------------------------------------------------------------------');
  console.log(`3) Đơn RECEIVER đã DELIVERED/COMPLETED nhưng cước vẫn UNPAID : ${deliveredReceiverUnpaidOrders.length}`);
  console.log(`   - Tổng cước (ship + bảo hiểm) chưa ghi nhận từ shipper    : ${totalDeliveredUnpaidShipping.toString()} VND`);
  if (deliveredReceiverUnpaidOrders.length > 0) {
    console.table(
      deliveredReceiverUnpaidOrders.map((o) => ({
        orderCode: o.orderCode,
        orderStatus: o.orderStatus,
        deliveredAt: o.deliveredAt,
        ageDays: o.ageDays,
        codStatus: o.codCollectionStatus,
        shippingTotal: o.expectedShippingTotal,
      }))
    );
  }

  console.log('\n-------------------------------------------------------------------');
  console.log(`4) Giao dịch PREPAY_SHIPPING đang PENDING trên đơn RECEIVER   : ${pendingReceiverPrepayTxs.length}`);
  if (pendingReceiverPrepayTxs.length > 0) {
    console.table(pendingReceiverPrepayTxs);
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
