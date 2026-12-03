import {
  GatewayProvider,
  TransactionStatus,
} from '@prisma/client';
import { prisma } from '../config/prisma';
import { zalopayService } from '../services/zalopay.service';
import { resolveZaloPayFailure } from '../utils/zalopay-codes.util';

export const ZALOPAY_CRON_ADVISORY_LOCK_KEY = 99887766;
export const ZALOPAY_MAX_CRON_QUERY_ATTEMPTS = 5;
export const ZALOPAY_CRON_GRACE_MS = 60 * 1000; // Quét các phiên đã qua expiresAt + 60s

export interface ZaloPaySweepSummary {
  acquiredLock: boolean;
  scanned: number;
  succeeded: number;
  failedOrExpired: number;
  retried: number;
  flaggedNeedReview: number;
}

export class ZaloPayReconciliationWorker {
  private timer: NodeJS.Timeout | null = null;
  private isRunningInProcess = false;

  /**
   * Quét 1 batch nhỏ các phiên ZaloPay PENDING đã quá hạn (expiresAt + 60s).
   * Bọc toàn bộ trong prisma.$transaction kèm pg_try_advisory_xact_lock(99887766)
   * (tự động giải phóng khóa khi commit/rollback, an toàn tuyệt đối với connection pool multi-instance).
   */
  public async runSweepOnce(batchSize = 10): Promise<ZaloPaySweepSummary> {
    if (this.isRunningInProcess) {
      return {
        acquiredLock: false,
        scanned: 0,
        succeeded: 0,
        failedOrExpired: 0,
        retried: 0,
        flaggedNeedReview: 0,
      };
    }

    this.isRunningInProcess = true;
    try {
      return await prisma.$transaction(
        async (tx) => {
          const lockRows = await tx.$queryRaw<Array<{ locked: boolean }>>`
            SELECT pg_try_advisory_xact_lock(${ZALOPAY_CRON_ADVISORY_LOCK_KEY}) AS locked
          `;

          if (!lockRows[0]?.locked) {
            return {
              acquiredLock: false,
              scanned: 0,
              succeeded: 0,
              failedOrExpired: 0,
              retried: 0,
              flaggedNeedReview: 0,
            };
          }

          const cutoff = new Date(Date.now() - ZALOPAY_CRON_GRACE_MS);
          const candidates = await tx.paymentTransaction.findMany({
            where: {
              gatewayProvider: GatewayProvider.ZALOPAY,
              transactionStatus: TransactionStatus.PENDING,
              expiresAt: { lte: cutoff },
              OR: [{ failureCode: null }, { failureCode: { not: 'NEED_REVIEW' } }],
            },
            include: {
              orderPayment: {
                include: {
                  order: {
                    include: { routeStops: true },
                  },
                },
              },
            },
            orderBy: { expiresAt: 'asc' },
            take: batchSize,
          });

          let succeeded = 0;
          let failedOrExpired = 0;
          let retried = 0;
          let flaggedNeedReview = 0;

          for (const candidate of candidates) {
            const existingMeta =
              candidate.providerMetadata &&
              typeof candidate.providerMetadata === 'object' &&
              !Array.isArray(candidate.providerMetadata)
                ? (candidate.providerMetadata as Record<string, any>)
                : {};

            const resData = await zalopayService.requestGatewayQuery(
              candidate.merchantTransCode,
              4000
            );
            const nowIso = new Date().toISOString();

            if (resData?.return_code === 1) {
              const hasGatewayAmount =
                resData.amount !== undefined &&
                resData.amount !== null &&
                Number(resData.amount) > 0;

              if (
                hasGatewayAmount &&
                Math.round(Number(resData.amount)) !== Math.round(Number(candidate.amount))
              ) {
                const mismatchMsg = `Số tiền từ ZaloPay Cron Query (${Number(resData.amount).toLocaleString()} đ) không khớp với DB (${Number(candidate.amount).toLocaleString()} đ). Cần kế toán kiểm tra.`;
                await tx.paymentTransaction.update({
                  where: { id: candidate.id },
                  data: {
                    transactionStatus: TransactionStatus.EXPIRED,
                    failureCode: 'NEED_REVIEW',
                    failureMessage: mismatchMsg,
                    providerMetadata: {
                      ...existingMeta,
                      needReview: true,
                      reason: 'CRON_QUERY_AMOUNT_MISMATCH',
                      dbAmount: Number(candidate.amount),
                      receivedAmount: Number(resData.amount),
                      flaggedAt: nowIso,
                    },
                  },
                });
                flaggedNeedReview++;
              } else {
                await zalopayService.processPaymentSuccess(
                  candidate,
                  resData.zp_trans_id || candidate.gatewayTransCode || 'cron_sync',
                  resData.server_time || Date.now(),
                  resData,
                  tx
                );
                succeeded++;
              }
            } else if (resData?.return_code === 2) {
              const resolvedFailure = resolveZaloPayFailure(
                resData.sub_return_code,
                resData.sub_return_message || resData.return_message,
                resData.return_code
              );

              await tx.paymentTransaction.updateMany({
                where: {
                  id: candidate.id,
                  transactionStatus: TransactionStatus.PENDING,
                },
                data: {
                  transactionStatus: resolvedFailure.transactionStatus,
                  failureCode: resolvedFailure.failureCode,
                  failureMessage: resolvedFailure.failureMessage,
                  providerMetadata: {
                    ...existingMeta,
                    lastCronResponse: resData,
                    resolvedByCronAt: nowIso,
                  },
                },
              });
              failedOrExpired++;
            } else {
              // return_code = 3 hoặc không kết nối được gateway sau khi đã qua expiresAt + 60s
              const prevAttempts = Number(existingMeta.queryAttempts || 0);
              const nextAttempts = prevAttempts + 1;

              if (nextAttempts >= ZALOPAY_MAX_CRON_QUERY_ATTEMPTS) {
                await tx.paymentTransaction.updateMany({
                  where: {
                    id: candidate.id,
                    transactionStatus: TransactionStatus.PENDING,
                  },
                  data: {
                    transactionStatus: TransactionStatus.EXPIRED,
                    failureCode: 'NEED_REVIEW',
                    failureMessage: `Đã chạm ngưỡng tối đa ${ZALOPAY_MAX_CRON_QUERY_ATTEMPTS} lần đối soát /v2/query vẫn trả trạng thái đang xử lý (return_code=3) sau khi hết hạn. Cần Admin kiểm tra.`,
                    providerMetadata: {
                      ...existingMeta,
                      queryAttempts: nextAttempts,
                      needReview: true,
                      reason: 'MAX_CRON_QUERY_ATTEMPTS_EXCEEDED',
                      lastCronCheckedAt: nowIso,
                      flaggedAt: nowIso,
                    },
                  },
                });
                flaggedNeedReview++;
              } else {
                await tx.paymentTransaction.updateMany({
                  where: {
                    id: candidate.id,
                    transactionStatus: TransactionStatus.PENDING,
                  },
                  data: {
                    providerMetadata: {
                      ...existingMeta,
                      queryAttempts: nextAttempts,
                      lastCronCheckedAt: nowIso,
                    },
                  },
                });
                retried++;
              }
            }
          }

          return {
            acquiredLock: true,
            scanned: candidates.length,
            succeeded,
            failedOrExpired,
            retried,
            flaggedNeedReview,
          };
        },
        { timeout: 30000 }
      );
    } finally {
      this.isRunningInProcess = false;
    }
  }

  public start(intervalMs = 60_000): void {
    if (process.env.DISABLE_ZALOPAY_CRON === 'true' || process.env.NODE_ENV === 'test') {
      console.log('⏸️ [ZaloPayReconciliationWorker] Bỏ qua kích hoạt cron (DISABLE_ZALOPAY_CRON=true hoặc NODE_ENV=test).');
      return;
    }
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.runSweepOnce().catch((err) => {
        console.error('❌ [ZaloPayReconciliationWorker] Lỗi khi quét giao dịch PENDING quá hạn:', err);
      });
    }, intervalMs);

    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
    console.log(`⏱️ [ZaloPayReconciliationWorker] Đã kích hoạt chu kỳ quét PENDING quá hạn (${Math.round(intervalMs / 1000)}s).`);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const zaloPayReconciliationWorker = new ZaloPayReconciliationWorker();
