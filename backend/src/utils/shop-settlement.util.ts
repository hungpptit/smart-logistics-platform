import { CodCollectionStatus, FeePayer, PaymentStatus, Prisma } from '@prisma/client';

/**
 * Chuẩn hóa tên tiếng Việt (bỏ dấu, viết hoa, gom khoảng trắng) để so khớp chủ tài khoản ngân hàng.
 */
export function normalizeVietnameseName(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Kiểm tra tên chủ tài khoản ngân hàng có khớp với tên chủ Shop (cá nhân hoặc doanh nghiệp) hay không.
 */
export function isBankHolderMatchingCustomer(
  accountHolder: string,
  customer: { fullName?: string | null; companyName?: string | null }
): boolean {
  const normalizedHolder = normalizeVietnameseName(accountHolder);
  if (!normalizedHolder) return false;

  const candidates = [customer.fullName, customer.companyName]
    .map((v) => normalizeVietnameseName(v))
    .filter(Boolean);

  return candidates.includes(normalizedHolder);
}

export interface OrderShopSettlementInput {
  finalCodAmount: Prisma.Decimal | number | string;
  actualCodCollected?: Prisma.Decimal | number | string | null;
  feePayer: FeePayer;
  shippingPaymentStatus: PaymentStatus;
  shippingCollectionStatus?: CodCollectionStatus | string | null;
  finalShippingFee: Prisma.Decimal | number | string;
  finalInsuranceFee: Prisma.Decimal | number | string;
}

export interface OrderShopSettlementAmounts {
  grossCodAmount: Prisma.Decimal;
  deductedShippingAmount: Prisma.Decimal;
  netAmount: Prisma.Decimal;
}

/**
 * Tính tiền COD thu hộ, cước bị khấu trừ (chỉ trừ nếu SENDER chưa thanh toán và tài xế chưa thu tiền mặt), và thực nhận của 1 đơn hàng.
 * Không bao giờ trừ trùng cước đối với đơn PREPAID đã trả online, đơn ON_PICKUP đã thu tiền mặt từ Shop (COLLECTED/REMITTED), hoặc đơn RECEIVER trả phí.
 */
export function computeOrderShopSettlementAmounts(
  input: OrderShopSettlementInput
): OrderShopSettlementAmounts {
  const rawCod = new Prisma.Decimal(input.actualCodCollected ?? input.finalCodAmount ?? 0);
  const grossCodAmount = rawCod.gt(0) ? rawCod : new Prisma.Decimal(0);

  const isShippingSettledOrCollected =
    input.shippingPaymentStatus === PaymentStatus.PAID ||
    input.shippingCollectionStatus === CodCollectionStatus.COLLECTED ||
    input.shippingCollectionStatus === CodCollectionStatus.REMITTED;

  const shouldDeductShipping =
    input.feePayer === FeePayer.SENDER && !isShippingSettledOrCollected;

  const deductedShippingAmount = shouldDeductShipping
    ? Prisma.Decimal.max(
        new Prisma.Decimal(0),
        new Prisma.Decimal(input.finalShippingFee ?? 0).plus(input.finalInsuranceFee ?? 0)
      )
    : new Prisma.Decimal(0);

  const netAmount = grossCodAmount.minus(deductedShippingAmount);

  return {
    grossCodAmount,
    deductedShippingAmount,
    netAmount,
  };
}

/**
 * Tổng hợp cả đợt đối soát trả Shop, tự động xử lý âm quỹ (carry-forward sang kỳ kế tiếp).
 */
export function summarizeShopSettlementBatch(
  items: ReadonlyArray<Pick<OrderShopSettlementAmounts, 'grossCodAmount' | 'deductedShippingAmount'>>,
  carryForwardInAmount: Prisma.Decimal | number | string = 0,
  adjustmentAmount: Prisma.Decimal | number | string = 0
): {
  grossCodAmount: Prisma.Decimal;
  deductedShippingAmount: Prisma.Decimal;
  carryForwardInAmount: Prisma.Decimal;
  adjustmentAmount: Prisma.Decimal;
  netPayoutAmount: Prisma.Decimal;
  carryForwardOutAmount: Prisma.Decimal;
} {
  let grossCodAmount = new Prisma.Decimal(0);
  let deductedShippingAmount = new Prisma.Decimal(0);

  for (const item of items) {
    grossCodAmount = grossCodAmount.plus(item.grossCodAmount);
    deductedShippingAmount = deductedShippingAmount.plus(item.deductedShippingAmount);
  }

  const carryIn = Prisma.Decimal.max(new Prisma.Decimal(0), new Prisma.Decimal(carryForwardInAmount ?? 0));
  const adjustment = new Prisma.Decimal(adjustmentAmount ?? 0);

  const rawNet = grossCodAmount
    .minus(deductedShippingAmount)
    .minus(carryIn)
    .minus(adjustment);

  const zero = new Prisma.Decimal(0);
  if (rawNet.lt(zero)) {
    return {
      grossCodAmount,
      deductedShippingAmount,
      carryForwardInAmount: carryIn,
      adjustmentAmount: adjustment,
      netPayoutAmount: zero,
      carryForwardOutAmount: rawNet.abs(),
    };
  }

  return {
    grossCodAmount,
    deductedShippingAmount,
    carryForwardInAmount: carryIn,
    adjustmentAmount: adjustment,
    netPayoutAmount: rawNet,
    carryForwardOutAmount: zero,
  };
}
