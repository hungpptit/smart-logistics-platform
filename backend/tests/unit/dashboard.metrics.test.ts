import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBuckets,
  bucketKey,
  computeDeliveryKpis,
  normalizeTimeRange,
  percentChange,
  resolvePeriod,
  stageOf,
  startOfVnDay,
  vnWeekdayHour,
} from '../../src/services/analytics/dashboard.metrics';

// 2026-12-12 10:30 Vietnam time = 03:30 UTC
const NOW = new Date('2026-12-12T03:30:00Z');

test('startOfVnDay aligns to Vietnam midnight', () => {
  assert.equal(startOfVnDay(NOW).toISOString(), '2026-12-11T17:00:00.000Z');
  // 23:30 UTC on the 11th is already the 12th in Vietnam
  assert.equal(startOfVnDay(new Date('2026-12-11T23:30:00Z')).toISOString(), '2026-12-11T17:00:00.000Z');
});

test('resolvePeriod 7d covers 7 whole days and an equal previous window', () => {
  const p = resolvePeriod('7d', NOW);
  assert.equal(p.start.toISOString(), '2026-12-05T17:00:00.000Z');
  assert.equal(p.bucket, 'day');
  assert.equal(p.end.getTime() - p.start.getTime(), p.previousEnd.getTime() - p.previousStart.getTime());
  assert.equal(buildBuckets(p).length, 7);
  assert.equal(buildBuckets(p)[6].label, '12/12');
});

test('resolvePeriod today buckets by hour, year by month', () => {
  const today = resolvePeriod('today', NOW);
  assert.equal(today.bucket, 'hour');
  assert.equal(buildBuckets(today).length, 11); // 00h … 10h
  const year = resolvePeriod('year', NOW);
  assert.equal(year.start.toISOString(), '2025-12-31T17:00:00.000Z');
  assert.equal(buildBuckets(year).length, 12);
});

test('bucketKey week groups by Monday in Vietnam time', () => {
  // Sunday 2026-12-13 20:00 VN → week of Monday 2026-12-07
  assert.equal(bucketKey(new Date('2026-12-13T13:00:00Z'), 'week'), '2026-12-07');
  assert.equal(bucketKey(new Date('2026-12-14T01:00:00Z'), 'week'), '2026-12-14');
});

test('vnWeekdayHour uses Monday = 0 and local hour', () => {
  assert.deepEqual(vnWeekdayHour(NOW), { weekday: 5, hour: 10 }); // Saturday
});

test('normalizeTimeRange falls back to 30d', () => {
  assert.equal(normalizeTimeRange('90d'), '90d');
  assert.equal(normalizeTimeRange('bogus'), '30d');
  assert.equal(normalizeTimeRange(undefined), '30d');
});

test('stageOf maps statuses into pipeline stages', () => {
  assert.equal(stageOf('PICKUP_ASSIGNED'), 'AWAITING_PICKUP');
  assert.equal(stageOf('AT_HUB'), 'LINE_HAUL');
  assert.equal(stageOf('COMPLETED'), 'DELIVERED');
  assert.equal(stageOf('RETURNED'), 'RETURNS');
});

test('computeDeliveryKpis: success, on-time and lead time', () => {
  const created = new Date('2026-12-01T00:00:00Z');
  const kpis = computeDeliveryKpis([
    // on time, 24h lead
    { status: 'DELIVERED', createdAt: created, deliveredAt: new Date('2026-12-02T00:00:00Z'), promisedAt: new Date('2026-12-02T12:00:00Z') },
    // late, 48h lead
    { status: 'COMPLETED', createdAt: created, deliveredAt: new Date('2026-12-03T00:00:00Z'), promisedAt: new Date('2026-12-02T00:00:00Z') },
    // delivered, no promise → counts for lead time only
    { status: 'DELIVERED', createdAt: created, deliveredAt: new Date('2026-12-04T00:00:00Z'), promisedAt: null },
    { status: 'DELIVERY_FAILED', createdAt: created, deliveredAt: null, promisedAt: null },
    // open and cancelled orders do not affect rates
    { status: 'IN_TRANSIT', createdAt: created, deliveredAt: null, promisedAt: null },
    { status: 'CANCELLED', createdAt: created, deliveredAt: null, promisedAt: null },
  ]);
  assert.equal(kpis.delivered, 3);
  assert.equal(kpis.unsuccessful, 1);
  assert.equal(kpis.successRate, 75);
  assert.equal(kpis.onTimeRate, 50);
  assert.equal(kpis.onTimeMeasured, 2);
  assert.equal(kpis.avgLeadTimeHours, 48);
});

test('computeDeliveryKpis returns null rates with no finished orders', () => {
  const kpis = computeDeliveryKpis([]);
  assert.equal(kpis.successRate, null);
  assert.equal(kpis.onTimeRate, null);
  assert.equal(kpis.avgLeadTimeHours, null);
});

test('percentChange needs a non-zero baseline', () => {
  assert.equal(percentChange(120, 100), 20);
  assert.equal(percentChange(5, 0), null);
  assert.equal(percentChange(null, 10), null);
});
