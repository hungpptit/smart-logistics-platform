import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CodCollectionStatus,
  FeePayer,
  OrderStatus,
  PaymentStatus,
  RefundStatus,
  RemittanceStatus,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { isCodSettleable } from '../../src/utils/cod-settlement.util';
import {
  computeOrderShopSettlementAmounts,
  isBankHolderMatchingCustomer,
  normalizeVietnameseName,
  summarizeShopSettlementBatch,
} from '../../src/utils/shop-settlement.util';

test('normalizeVietnameseName & isBankHolderMatchingCustomer match Vietnamese accented names cleanly', () => {
  assert.equal(normalizeVietnameseName('Nguyễn Văn Đạt'), 'NGUYEN VAN DAT');
  assert.equal(
    isBankHolderMatchingCustomer('NGUYEN VAN DAT', {
      fullName: 'Nguyễn Văn Đạt',
      companyName: null,
    }),
    true
  );
  assert.equal(
    isBankHolderMatchingCustomer('Cong ty TNHH Hoa Mai', {
      fullName: 'Trần Anh',
      companyName: 'Công Ty TNHH Hoa Mai',
    }),
    true
  );
  assert.equal(
    isBankHolderMatchingCustomer('Người Lạ Khác Tên', {
      fullName: 'Nguyễn Văn Đạt',
      companyName: 'Công Ty TNHH Hoa Mai',
    }),
    false
  );
});

test('computeOrderShopSettlementAmounts never double-deducts PREPAID/PAID shipping or RECEIVER shipping', () => {
  // SENDER + PREPAID (PAID) -> trừ 0đ cước
  const prepaid = computeOrderShopSettlementAmounts({
    finalCodAmount: 200000,
    actualCodCollected: 200000,
    feePayer: FeePayer.SENDER,
    shippingPaymentStatus: PaymentStatus.PAID,
    finalShippingFee: 30000,
    finalInsuranceFee: 1000,
  });
  assert.equal(prepaid.grossCodAmount.toNumber(), 200000);
  assert.equal(prepaid.deductedShippingAmount.toNumber(), 0);
  assert.equal(prepaid.netAmount.toNumber(), 200000);

  // SENDER + UNPAID -> trừ đúng shipping + insurance
  const unpaidSender = computeOrderShopSettlementAmounts({
    finalCodAmount: 200000,
    actualCodCollected: 200000,
    feePayer: FeePayer.SENDER,
    shippingPaymentStatus: PaymentStatus.UNPAID,
    finalShippingFee: 30000,
    finalInsuranceFee: 1000,
  });
  assert.equal(unpaidSender.deductedShippingAmount.toNumber(), 31000);
  assert.equal(unpaidSender.netAmount.toNumber(), 169000);

  // SENDER + ON_PICKUP đã thu tiền mặt từ Shop (COLLECTED nhưng tài xế lấy chưa nộp về kho) -> trừ 0đ
  const collectedOnPickup = computeOrderShopSettlementAmounts({
    finalCodAmount: 2000000,
    actualCodCollected: 2000000,
    feePayer: FeePayer.SENDER,
    shippingPaymentStatus: PaymentStatus.UNPAID,
    shippingCollectionStatus: CodCollectionStatus.COLLECTED,
    finalShippingFee: 115000,
    finalInsuranceFee: 10000,
  });
  assert.equal(collectedOnPickup.deductedShippingAmount.toNumber(), 0);
  assert.equal(collectedOnPickup.netAmount.toNumber(), 2000000);

  // SENDER + đã nộp cước về kho (REMITTED) -> trừ 0đ
  const remittedShipping = computeOrderShopSettlementAmounts({
    finalCodAmount: 800000,
    actualCodCollected: 800000,
    feePayer: FeePayer.SENDER,
    shippingPaymentStatus: PaymentStatus.UNPAID,
    shippingCollectionStatus: CodCollectionStatus.REMITTED,
    finalShippingFee: 45000,
    finalInsuranceFee: 0,
  });
  assert.equal(remittedShipping.deductedShippingAmount.toNumber(), 0);
  assert.equal(remittedShipping.netAmount.toNumber(), 800000);

  // RECEIVER -> trừ 0đ
  const receiverPays = computeOrderShopSettlementAmounts({
    finalCodAmount: 150000,
    actualCodCollected: 150000,
    feePayer: FeePayer.RECEIVER,
    shippingPaymentStatus: PaymentStatus.UNPAID,
    finalShippingFee: 25000,
    finalInsuranceFee: 750,
  });
  assert.equal(receiverPays.deductedShippingAmount.toNumber(), 0);
  assert.equal(receiverPays.netAmount.toNumber(), 150000);
});

test('summarizeShopSettlementBatch carries negative net balance to carryForwardOutAmount', () => {
  const negativeBatch = summarizeShopSettlementBatch(
    [
      {
        grossCodAmount: computeOrderShopSettlementAmounts({
          finalCodAmount: 20000,
          actualCodCollected: 20000,
          feePayer: FeePayer.SENDER,
          shippingPaymentStatus: PaymentStatus.UNPAID,
          finalShippingFee: 30000,
          finalInsuranceFee: 0,
        }).grossCodAmount,
        deductedShippingAmount: computeOrderShopSettlementAmounts({
          finalCodAmount: 20000,
          actualCodCollected: 20000,
          feePayer: FeePayer.SENDER,
          shippingPaymentStatus: PaymentStatus.UNPAID,
          finalShippingFee: 30000,
          finalInsuranceFee: 0,
        }).deductedShippingAmount,
      },
    ],
    5000,
    0
  );

  assert.equal(negativeBatch.grossCodAmount.toNumber(), 20000);
  assert.equal(negativeBatch.deductedShippingAmount.toNumber(), 30000);
  assert.equal(negativeBatch.carryForwardInAmount.toNumber(), 5000);
  assert.equal(negativeBatch.netPayoutAmount.toNumber(), 0);
  assert.equal(negativeBatch.carryForwardOutAmount.toNumber(), 15000);
});

test('isCodSettleable blocks orders not DELIVERED or having refunded COD_COLLECTION', () => {
  const notDelivered = isCodSettleable({
    finalCodAmount: 200000,
    codCollectionStatus: CodCollectionStatus.REMITTED,
    order: { status: OrderStatus.RETURNED },
    remittance: { status: RemittanceStatus.CONFIRMED },
    transactions: [],
  });
  assert.equal(notDelivered, false);

  const refundedOnlineCod = isCodSettleable({
    finalCodAmount: 200000,
    codCollectionStatus: CodCollectionStatus.REMITTED,
    order: { status: OrderStatus.DELIVERED },
    transactions: [
      {
        transactionType: TransactionType.COD_COLLECTION,
        transactionStatus: TransactionStatus.SUCCESS,
        paidAt: new Date(),
        failureCode: null,
        refunds: [{ refundStatus: RefundStatus.SUCCESS }],
      },
    ],
  });
  assert.equal(refundedOnlineCod, false);
});
