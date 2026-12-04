import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CodCollectionStatus,
  GatewayProvider,
  OrderStatus,
  RefundStatus,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import {
  canReturnOrderFromDeliveryFailed,
  canStaffManualRefundOrder,
  computeRefundableShippingSummary,
  MAX_MANDATORY_DELIVERY_ATTEMPTS,
  resolveManualRefundReasonCode,
} from '../../src/utils/delivery-recovery.util';

test('canReturnOrderFromDeliveryFailed enforces >= 3 failed delivery attempts', () => {
  assert.equal(MAX_MANDATORY_DELIVERY_ATTEMPTS, 3);
  assert.equal(canReturnOrderFromDeliveryFailed(0), false);
  assert.equal(canReturnOrderFromDeliveryFailed(1), false);
  assert.equal(canReturnOrderFromDeliveryFailed(2), false);
  assert.equal(canReturnOrderFromDeliveryFailed(3), true);
  assert.equal(canReturnOrderFromDeliveryFailed(4), true);
});

test('canStaffManualRefundOrder blocks DELIVERY_FAILED < 3 and allows >= 3 or RETURNING/RETURNED/PICK_FAILED/CANCELLED', () => {
  assert.equal(
    canStaffManualRefundOrder({ orderStatus: OrderStatus.DELIVERY_FAILED, deliveryFailedCount: 1 }).allowed,
    false
  );
  assert.equal(
    canStaffManualRefundOrder({ orderStatus: OrderStatus.DELIVERY_FAILED, deliveryFailedCount: 2 }).allowed,
    false
  );
  assert.equal(
    canStaffManualRefundOrder({ orderStatus: OrderStatus.DELIVERY_FAILED, deliveryFailedCount: 3 }).allowed,
    true
  );
  assert.equal(
    canStaffManualRefundOrder({ orderStatus: OrderStatus.RETURNING, deliveryFailedCount: 3 }).allowed,
    true
  );
  assert.equal(
    canStaffManualRefundOrder({ orderStatus: OrderStatus.RETURNED, deliveryFailedCount: 3 }).allowed,
    true
  );
  assert.equal(
    canStaffManualRefundOrder({ orderStatus: OrderStatus.PICK_FAILED, deliveryFailedCount: 0 }).allowed,
    true
  );
  assert.equal(
    canStaffManualRefundOrder({ orderStatus: OrderStatus.CANCELLED, deliveryFailedCount: 0 }).allowed,
    true
  );
  assert.equal(
    canStaffManualRefundOrder({ orderStatus: OrderStatus.AT_HUB, deliveryFailedCount: 1 }).allowed,
    false
  );
});

test('computeRefundableShippingSummary includes only PREPAY_SHIPPING/cash shipping and never includes COD', () => {
  const unpaidCodOrder = computeRefundableShippingSummary({
    actualShippingCollected: 0,
    shippingCollectionStatus: CodCollectionStatus.PENDING_COLLECTION,
    transactions: [],
  });
  assert.equal(unpaidCodOrder.collectedShippingAmount, 0);
  assert.equal(unpaidCodOrder.refundableShippingAmount, 0);

  const prepaidZaloPayPlusCod = computeRefundableShippingSummary({
    actualShippingCollected: 0,
    shippingCollectionStatus: CodCollectionStatus.NOT_APPLICABLE,
    transactions: [
      {
        id: 'tx-zp-1',
        transactionType: TransactionType.PREPAY_SHIPPING,
        transactionStatus: TransactionStatus.SUCCESS,
        gatewayProvider: GatewayProvider.ZALOPAY,
        amount: 25000,
        failureCode: 'NEED_REFUND',
        refunds: [],
      },
      // Giao dịch COD không được tính vào số cước hoàn
      {
        id: 'tx-cod-1',
        transactionType: TransactionType.COD_COLLECTION,
        transactionStatus: TransactionStatus.PENDING,
        gatewayProvider: GatewayProvider.ZALOPAY,
        amount: 200000,
        refunds: [],
      },
    ],
  });
  assert.equal(prepaidZaloPayPlusCod.collectedShippingAmount, 25000);
  assert.equal(prepaidZaloPayPlusCod.refundableShippingAmount, 25000);
  assert.equal(prepaidZaloPayPlusCod.hasSuccessfulRefund, false);

  const alreadyManualRefunded = computeRefundableShippingSummary({
    actualShippingCollected: 30000,
    shippingCollectionStatus: CodCollectionStatus.COLLECTED,
    transactions: [
      {
        id: 'tx-cash-1',
        transactionType: TransactionType.PREPAY_SHIPPING,
        transactionStatus: TransactionStatus.SUCCESS,
        gatewayProvider: GatewayProvider.CASH,
        amount: 30000,
        failureCode: null,
        refunds: [{ amount: 30000, refundStatus: RefundStatus.SUCCESS }],
      },
    ],
  });
  assert.equal(alreadyManualRefunded.collectedShippingAmount, 30000);
  assert.equal(alreadyManualRefunded.refundableShippingAmount, 0);
  assert.equal(alreadyManualRefunded.hasSuccessfulRefund, true);
});

test('resolveManualRefundReasonCode maps order statuses cleanly', () => {
  assert.equal(resolveManualRefundReasonCode(OrderStatus.CANCELLED), 'CUSTOMER_CANCEL');
  assert.equal(resolveManualRefundReasonCode(OrderStatus.DELIVERY_FAILED), 'DELIVERY_FAILED_REFUND');
  assert.equal(resolveManualRefundReasonCode(OrderStatus.RETURNING), 'DELIVERY_FAILED_REFUND');
  assert.equal(resolveManualRefundReasonCode(OrderStatus.RETURNED), 'DELIVERY_FAILED_REFUND');
  assert.equal(resolveManualRefundReasonCode(OrderStatus.PICK_FAILED), 'OTHER');
});
