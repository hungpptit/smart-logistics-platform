import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodCollectionStatus, RemittanceStatus, TransactionStatus, TransactionType } from '@prisma/client';
import { isCodSettleable } from '../../src/utils/cod-settlement.util';

const remitted = {
  finalCodAmount: 250000,
  codCollectionStatus: CodCollectionStatus.REMITTED,
  remittance: { status: RemittanceStatus.CONFIRMED },
  transactions: [],
};

test('confirmed remittance with COD > 0 is settleable', () => {
  assert.equal(isCodSettleable(remitted), true);
});

test('zero COD or non-remitted status is not settleable', () => {
  assert.equal(isCodSettleable({ ...remitted, finalCodAmount: 0 }), false);
  assert.equal(isCodSettleable({ ...remitted, codCollectionStatus: CodCollectionStatus.COLLECTED }), false);
});

test('blocking failure codes prevent settlement', () => {
  assert.equal(
    isCodSettleable({
      ...remitted,
      transactions: [
        { transactionType: TransactionType.COD_COLLECTION, transactionStatus: TransactionStatus.FAILED, paidAt: null, failureCode: 'NEED_REVIEW' },
      ],
    }),
    false
  );
});

test('verified online COD payment is settleable without remittance', () => {
  assert.equal(
    isCodSettleable({
      ...remitted,
      remittance: null,
      transactions: [
        { transactionType: TransactionType.COD_COLLECTION, transactionStatus: TransactionStatus.SUCCESS, paidAt: new Date() },
      ],
    }),
    true
  );
});
