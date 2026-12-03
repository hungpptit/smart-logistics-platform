import {
  CodCollectionStatus,
  GatewayProvider,
  PaymentStatus,
  Prisma,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { prisma } from '../../config/prisma';
import { BadRequestException, ConflictException } from '../../middlewares/error.middleware';
import { UserPayload } from '../../middlewares/auth.middleware';
import { zalopayService } from '../zalopay.service';

const SYSTEM_RECONCILER_USER: UserPayload = {
  id: '00000000-0000-4000-a000-000000000000',
  username: 'system_cash_guard',
  email: '',
  roles: ['ADMIN'],
  permissions: [],
};

/**
 * Bước 1 (NGOÀI prisma.$transaction để không giữ DB lock khi gọi HTTP ra ZaloPay):
 * Nếu phát hiện đang có phiên ZaloPay PENDING cho loại giao dịch tương ứng,
 * chủ động gọi /v2/query (qua zalopayService.queryOrderStatus) để đồng bộ trạng thái mới nhất:
 * - return_code = 1 (SUCCESS) -> tự động chuyển đơn sang PAID / REMITTED.
 * - return_code = 2 (FAILED)  -> tự động chuyển giao dịch sang FAILED / CANCELLED.
 * - return_code = 3           -> giữ PENDING để Bước 2 quyết định theo expiresAt.
 */
export async function reconcilePendingZaloPayBeforeCash(params: {
  orderPaymentId: string;
  transactionType: TransactionType;
}): Promise<{ hadPending: boolean; syncedToOnlineSuccess: boolean }> {
  const pendingTxs = await prisma.paymentTransaction.findMany({
    where: {
      orderPaymentId: params.orderPaymentId,
      gatewayProvider: GatewayProvider.ZALOPAY,
      transactionType: params.transactionType,
      transactionStatus: TransactionStatus.PENDING,
    },
    select: {
      id: true,
      merchantTransCode: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  if (pendingTxs.length === 0) {
    return { hadPending: false, syncedToOnlineSuccess: false };
  }

  let syncedToOnlineSuccess = false;
  for (const pendingTx of pendingTxs) {
    try {
      const queryRes = await zalopayService.queryOrderStatus(
        pendingTx.merchantTransCode,
        SYSTEM_RECONCILER_USER
      );
      if (queryRes?.returnCode === 1 || queryRes?.success) {
        syncedToOnlineSuccess = true;
      }
    } catch (err: any) {
      console.warn(
        `⚠️ [CashGuard] Không thể đối soát trước phiên ZaloPay ${pendingTx.merchantTransCode}: ${err?.message || err}`
      );
    }
  }

  return { hadPending: true, syncedToOnlineSuccess };
}

/**
 * Bước 2 (BÊN TRONG prisma.$transaction kèm pg_advisory_xact_lock(hashtext(orderPayment.id))):
 * Áp dụng quy tắc 3 nhánh chống thu trùng 2 chiều:
 * 1. Đã thanh toán thành công qua ZaloPay (PAID / REMITTED / tx SUCCESS) -> TỪ CHỐI thu tiền mặt.
 * 2. Phiên PENDING đã quá expiresAt -> đánh dấu EXPIRED, CHO PHÉP thu tiền mặt.
 *    (Nếu phiên đã FAILED/CANCELLED ở Bước 1 thì không còn PENDING -> CHO PHÉP thu tiền mặt.)
 * 3. Phiên PENDING chưa hết expiresAt (return_code = 3) -> TỪ CHỐI thu tiền mặt kèm số giây còn lại.
 */
export async function assertSafeForCashCollectionInTx(
  tx: Prisma.TransactionClient,
  params: {
    orderCode: string;
    orderPaymentId: string;
    transactionType: TransactionType;
  }
): Promise<void> {
  const { orderCode, orderPaymentId, transactionType } = params;

  if (typeof (tx as any).$executeRaw === 'function') {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${orderPaymentId}))`;
  }

  const freshPayment = await tx.orderPayment.findUniqueOrThrow({
    where: { id: orderPaymentId },
  });

  // Nhánh 1: Đã thanh toán online thành công -> từ chối thu tiền mặt
  if (transactionType === TransactionType.PREPAY_SHIPPING) {
    if (
      freshPayment.shippingPaymentStatus === PaymentStatus.PAID ||
      freshPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED
    ) {
      throw new BadRequestException(
        `Đơn hàng ${orderCode} đã được khách thanh toán cước trực tuyến qua ZaloPay. Không được thu thêm tiền mặt!`
      );
    }
  } else if (transactionType === TransactionType.COD_COLLECTION) {
    const hasCod = new Prisma.Decimal(freshPayment.finalCodAmount).gt(0);
    if (hasCod && freshPayment.codCollectionStatus === CodCollectionStatus.REMITTED) {
      throw new BadRequestException(
        `Đơn hàng ${orderCode} đã được thanh toán COD trực tuyến qua ZaloPay. Không được thu thêm tiền mặt!`
      );
    }
    if (
      !hasCod &&
      (freshPayment.shippingPaymentStatus === PaymentStatus.PAID ||
        freshPayment.shippingCollectionStatus === CodCollectionStatus.REMITTED)
    ) {
      throw new BadRequestException(
        `Đơn hàng ${orderCode} đã được thanh toán cước trực tuyến qua ZaloPay. Không được thu thêm tiền mặt!`
      );
    }
  }

  // Kiểm tra các phiên ZaloPay còn đang PENDING sau khi đã đối soát /v2/query
  const pendingTxs = await tx.paymentTransaction.findMany({
    where: {
      orderPaymentId,
      gatewayProvider: GatewayProvider.ZALOPAY,
      transactionType,
      transactionStatus: TransactionStatus.PENDING,
    },
    orderBy: { createdAt: 'desc' },
  });

  const now = new Date();
  for (const pendingTx of pendingTxs) {
    const isExpired = Boolean(pendingTx.expiresAt && now.getTime() >= pendingTx.expiresAt.getTime());

    if (isExpired) {
      // Nhánh 2: Đã quá expiresAt -> chuyển sang EXPIRED và cho phép thu tiền mặt
      const existingMeta =
        pendingTx.providerMetadata &&
        typeof pendingTx.providerMetadata === 'object' &&
        !Array.isArray(pendingTx.providerMetadata)
          ? (pendingTx.providerMetadata as Record<string, any>)
          : {};

      await tx.paymentTransaction.updateMany({
        where: {
          id: pendingTx.id,
          transactionStatus: TransactionStatus.PENDING,
        },
        data: {
          transactionStatus: TransactionStatus.EXPIRED,
          failureCode: 'EXPIRED_BEFORE_CASH_COLLECTION',
          failureMessage: 'Phiên thanh toán ZaloPay đã quá thời hạn chờ, chuyển sang thu tiền mặt',
          providerMetadata: {
            ...existingMeta,
            expiredByCashGuardAt: now.toISOString(),
          },
        },
      });
    } else {
      // Nhánh 3: Còn hạn chờ ZaloPay (return_code = 3) -> từ chối thu tiền mặt kèm số giây còn lại
      const remainingSeconds = pendingTx.expiresAt
        ? Math.max(1, Math.ceil((pendingTx.expiresAt.getTime() - now.getTime()) / 1000))
        : 180;

      throw new ConflictException(
        `Khách đang thanh toán qua ZaloPay, vui lòng đợi và thử lại sau ít giây (còn ${remainingSeconds} giây).`
      );
    }
  }
}
