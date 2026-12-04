import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveRemittanceItemBreakdown,
  summarizeRemittanceItems,
} from '../../src/utils/cod-settlement.util';

test('resolveRemittanceItemBreakdown parses combined COD + shipping item cleanly', () => {
  const b = resolveRemittanceItemBreakdown({
    amount: 241750,
    codAmount: 200000,
    shippingAmount: 41750,
  });

  assert.equal(b.isLegacyItem, false);
  assert.equal(b.includesCod, true);
  assert.equal(b.includesShipping, true);
  assert.equal(b.codAmount.toNumber(), 200000);
  assert.equal(b.shippingAmount.toNumber(), 41750);
  assert.equal(b.totalAmount.toNumber(), 241750);
});

test('resolveRemittanceItemBreakdown isolates shipping-only vs COD-only split items', () => {
  const shippingOnly = resolveRemittanceItemBreakdown({
    amount: 41750,
    codAmount: 0,
    shippingAmount: 41750,
  });
  assert.equal(shippingOnly.isLegacyItem, false);
  assert.equal(shippingOnly.includesCod, false);
  assert.equal(shippingOnly.includesShipping, true);
  assert.equal(shippingOnly.codAmount.toNumber(), 0);
  assert.equal(shippingOnly.shippingAmount.toNumber(), 41750);

  const codOnly = resolveRemittanceItemBreakdown({
    amount: 200000,
    codAmount: 200000,
    shippingAmount: 0,
  });
  assert.equal(codOnly.isLegacyItem, false);
  assert.equal(codOnly.includesCod, true);
  assert.equal(codOnly.includesShipping, false);
  assert.equal(codOnly.codAmount.toNumber(), 200000);
  assert.equal(codOnly.shippingAmount.toNumber(), 0);
});

test('resolveRemittanceItemBreakdown maps legacy Phase A.1 item (cod=0, ship=0, amount>0) to COD', () => {
  const legacy = resolveRemittanceItemBreakdown({
    amount: 150000,
    codAmount: 0,
    shippingAmount: 0,
  });

  assert.equal(legacy.isLegacyItem, true);
  assert.equal(legacy.includesCod, true);
  assert.equal(legacy.includesShipping, false);
  assert.equal(legacy.codAmount.toNumber(), 150000);
  assert.equal(legacy.shippingAmount.toNumber(), 0);
  assert.equal(legacy.totalAmount.toNumber(), 150000);
});

test('summarizeRemittanceItems totals COD and shipping across multiple orders accurately', () => {
  const summary = summarizeRemittanceItems([
    { amount: 241750, codAmount: 200000, shippingAmount: 41750 },
    { amount: 150000, codAmount: 150000, shippingAmount: 0 },
  ]);

  assert.equal(summary.codAmount.toNumber(), 350000);
  assert.equal(summary.shippingAmount.toNumber(), 41750);
  assert.equal(summary.totalAmount.toNumber(), 391750);
});
