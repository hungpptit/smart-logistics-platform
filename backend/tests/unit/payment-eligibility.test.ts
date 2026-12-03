import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FeePayer, ShippingPaymentTiming } from '@prisma/client';
import {
  resolveAndValidateShippingPaymentTiming,
  evaluatePrepayShippingEligibility,
} from '../../src/utils/payment-eligibility';

test('default timing depends on fee payer', () => {
  assert.equal(resolveAndValidateShippingPaymentTiming(FeePayer.SENDER), ShippingPaymentTiming.PREPAID);
  assert.equal(resolveAndValidateShippingPaymentTiming(FeePayer.RECEIVER), ShippingPaymentTiming.ON_DELIVERY);
});

test('invalid fee payer × timing combinations are rejected', () => {
  assert.throws(() => resolveAndValidateShippingPaymentTiming(FeePayer.SENDER, ShippingPaymentTiming.ON_DELIVERY));
  assert.throws(() => resolveAndValidateShippingPaymentTiming(FeePayer.RECEIVER, ShippingPaymentTiming.PREPAID));
});

const unpaidSender = {
  status: 'CREATED',
  payment: {
    feePayer: 'SENDER',
    shippingPaymentStatus: 'UNPAID',
    paymentStatus: 'UNPAID',
    shippingPaymentTiming: 'PREPAID',
  },
};

test('unpaid SENDER order in an allowed status can prepay', () => {
  assert.equal(evaluatePrepayShippingEligibility(unpaidSender).allowed, true);
});

test('prepay is blocked for RECEIVER, ON_PICKUP, paid, or terminal status', () => {
  assert.equal(evaluatePrepayShippingEligibility({ ...unpaidSender, payment: { ...unpaidSender.payment, feePayer: 'RECEIVER' } }).allowed, false);
  assert.equal(evaluatePrepayShippingEligibility({ ...unpaidSender, payment: { ...unpaidSender.payment, shippingPaymentTiming: 'ON_PICKUP' } }).allowed, false);
  assert.equal(evaluatePrepayShippingEligibility({ ...unpaidSender, payment: { ...unpaidSender.payment, shippingPaymentStatus: 'PAID' } }).allowed, false);
  assert.equal(evaluatePrepayShippingEligibility({ ...unpaidSender, status: 'DELIVERED' }).allowed, false);
  assert.equal(evaluatePrepayShippingEligibility(null).allowed, false);
});
