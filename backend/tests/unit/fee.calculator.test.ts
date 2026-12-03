import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeShippingFee, ServiceTariff } from '../../src/services/pricing/fee.calculator';

const express: ServiceTariff = {
  serviceCode: 'EXPRESS',
  basePrice: 20000,
  freeDistanceKm: 2,
  pricePerKm: 5000,
  freeWeightKg: 1,
  pricePerKg: 3000,
};

test('within free distance and weight → only base price', () => {
  const fee = computeShippingFee(express, { distanceKm: 1.5, totalWeightKg: 0.5 });
  assert.equal(fee.shippingFee, 20000);
  assert.equal(fee.distanceFee, 0);
  assert.equal(fee.weightFee, 0);
  assert.equal(fee.totalAmount, 20000);
});

test('distance + weight overage are billed and rounded to whole VND', () => {
  const fee = computeShippingFee(express, { distanceKm: 3.27, totalWeightKg: 2.333 });
  assert.equal(fee.distanceFee, 6350); // 1.27 km × 5000
  assert.equal(fee.weightFee, 3999); // 1.333 kg × 3000 = 3999
  assert.ok(Number.isInteger(fee.totalAmount));
});

test('non distance-based services ignore distance', () => {
  const fee = computeShippingFee({ ...express, serviceCode: 'STANDARD' }, { distanceKm: 300, totalWeightKg: 1 });
  assert.equal(fee.distanceFee, 0);
});

test('fragile surcharge and COD insurance (0.5%, capped at 50k)', () => {
  const small = computeShippingFee(express, { distanceKm: 1, totalWeightKg: 1, isFragile: true, codAmount: 1_000_000 });
  assert.equal(small.fragileSurcharge, 15000);
  assert.equal(small.insuranceFee, 5000);
  assert.equal(small.totalAmount, 20000 + 15000 + 5000);

  const capped = computeShippingFee(express, { distanceKm: 1, totalWeightKg: 1, codAmount: 50_000_000 });
  assert.equal(capped.insuranceFee, 50000);
});

test('negative / invalid inputs are clamped to zero', () => {
  const fee = computeShippingFee(express, { distanceKm: -5, totalWeightKg: Number.NaN, codAmount: -100 });
  assert.equal(fee.totalAmount, 20000);
});
