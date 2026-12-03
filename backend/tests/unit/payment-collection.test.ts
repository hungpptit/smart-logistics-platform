import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma, CashCollectionSource } from '@prisma/client';
import { resolveCashCollectionInput } from '../../src/utils/payment-collection.util';

const base = {
  orderCode: 'ORD-1',
  orderId: 'id-1',
  componentLabel: 'COD',
  expectedAmount: new Prisma.Decimal(250000),
};

test('missing amount falls back to expected amount when not strict', () => {
  const r = resolveCashCollectionInput({ ...base, strictMode: false });
  assert.equal(r.source, CashCollectionSource.AUTO_FALLBACK);
  assert.ok(r.actualAmount.equals(250000));
});

test('missing amount is rejected in strict mode', () => {
  assert.throws(() => resolveCashCollectionInput({ ...base, strictMode: true }), /REQUIRE_APP_UPDATE/);
});

test('mismatched amount requires a note', () => {
  assert.throws(() => resolveCashCollectionInput({ ...base, actualAmount: 200000, strictMode: true }));
  const r = resolveCashCollectionInput({ ...base, actualAmount: 200000, note: ' khách trả thiếu ', strictMode: true });
  assert.equal(r.note, 'khách trả thiếu');
  assert.equal(r.source, CashCollectionSource.DRIVER_INPUT);
});

test('negative amount is rejected', () => {
  assert.throws(() => resolveCashCollectionInput({ ...base, actualAmount: -1, strictMode: true }));
});
