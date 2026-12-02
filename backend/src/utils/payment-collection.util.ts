import { CashCollectionSource, Prisma } from '@prisma/client';
import { BadRequestException } from '../middlewares/error.middleware';
import { isStrictDriverCashCollectionEnabled } from '../config/payment-feature-flags';

export interface ResolvedCashCollectionInput {
  actualAmount: Prisma.Decimal;
  source: CashCollectionSource;
  note: string | null;
  isAutoFallback: boolean;
}

/**
 * Chuẩn hóa số tiền thực thu & nguồn ghi nhận (DRIVER_INPUT vs AUTO_FALLBACK)
 * theo Feature Flag `ENABLE_STRICT_DRIVER_CASH_COLLECTION`.
 */
export function resolveCashCollectionInput(params: {
  orderCode: string;
  orderId: string;
  componentLabel: string;
  expectedAmount: Prisma.Decimal;
  actualAmount?: number | null;
  note?: string | null;
  fallbackReason?: string | null;
  strictMode?: boolean;
}): ResolvedCashCollectionInput {
  const {
    orderCode,
    orderId,
    componentLabel,
    expectedAmount,
    actualAmount,
    note,
    fallbackReason,
    strictMode,
  } = params;

  const isStrict = strictMode ?? isStrictDriverCashCollectionEnabled();

  if (actualAmount === undefined || actualAmount === null) {
    if (isStrict) {
      throw new BadRequestException(
        `REQUIRE_APP_UPDATE: Ứng dụng chưa gửi số tiền ${componentLabel} thực thu cho đơn ${orderCode}. Vui lòng cập nhật app tài xế phiên bản mới.`
      );
    }

    console.warn(
      `⚠️ [CashCollection AUTO_FALLBACK] Đơn hàng ${orderCode} (ID: ${orderId}) thiếu số tiền thực thu cho ${componentLabel}. Tự động ghi nhận = ${expectedAmount.toString()} đ (source=AUTO_FALLBACK).`
    );

    return {
      actualAmount: expectedAmount,
      source: CashCollectionSource.AUTO_FALLBACK,
      note: 'AUTO_FALLBACK',
      isAutoFallback: true,
    };
  }

  const parsedAmount = new Prisma.Decimal(actualAmount);
  if (parsedAmount.lt(0)) {
    throw new BadRequestException(`Số tiền ${componentLabel} thực thu không được nhỏ hơn 0`);
  }

  const trimmedNote = note?.trim() || fallbackReason?.trim() || null;
  if (!parsedAmount.equals(expectedAmount) && !trimmedNote) {
    throw new BadRequestException(
      `Số tiền ${componentLabel} thực thu (${parsedAmount.toString()} đ) khác với số tiền trên đơn (${expectedAmount.toString()} đ), bắt buộc phải có ghi chú giải trình.`
    );
  }

  return {
    actualAmount: parsedAmount,
    source: CashCollectionSource.DRIVER_INPUT,
    note: trimmedNote,
    isAutoFallback: false,
  };
}
