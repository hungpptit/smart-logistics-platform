import test from 'node:test';
import assert from 'node:assert/strict';
import { selectPreferredRouteStop } from '../../src/controllers/tracking.controller';

test('selectPreferredRouteStop prefers IN_PROGRESS delivery route over old COMPLETED pickup route', () => {
  const stops = [
    { id: 'rs-old', route: { id: 'rt-pickup', status: 'COMPLETED' } },
    { id: 'rs-active', route: { id: 'rt-delivery', status: 'IN_PROGRESS' } },
  ];

  const picked = selectPreferredRouteStop(stops);
  assert.equal(picked?.route?.id, 'rt-delivery');
});

test('selectPreferredRouteStop falls back from ASSIGNED -> PLANNED -> COMPLETED cleanly', () => {
  const onlyAssigned = [
    { id: 'rs-done', route: { id: 'rt-1', status: 'COMPLETED' } },
    { id: 'rs-assigned', route: { id: 'rt-2', status: 'ASSIGNED' } },
    { id: 'rs-planned', route: { id: 'rt-3', status: 'PLANNED' } },
  ];
  assert.equal(selectPreferredRouteStop(onlyAssigned)?.route?.id, 'rt-2');

  const onlyCompleted = [
    { id: 'rs-done', route: { id: 'rt-1', status: 'COMPLETED' } },
  ];
  assert.equal(selectPreferredRouteStop(onlyCompleted)?.route?.id, 'rt-1');
  assert.equal(selectPreferredRouteStop([]), null);
});

test('selectPreferredRouteStop skips old IN_PROGRESS SKIPPED stop in favor of newly assigned active route', () => {
  const stops = [
    { id: 'rs-old-skipped', status: 'SKIPPED', route: { id: 'rt-old-incident', status: 'IN_PROGRESS' } },
    { id: 'rs-new-assigned', status: 'PENDING', route: { id: 'rt-new-driver', status: 'ASSIGNED' } },
  ];

  const picked = selectPreferredRouteStop(stops);
  assert.equal(picked?.route?.id, 'rt-new-driver');
});

test('selectPreferredRouteStop prefers COMPLETED DELIVERY route over COMPLETED PICKUP route', () => {
  const stops = [
    { id: 'rs-pickup', stopType: 'PICKUP', status: 'DEPARTED', route: { id: 'rt-pickup', status: 'COMPLETED' } },
    { id: 'rs-delivery', stopType: 'DELIVERY', status: 'DEPARTED', route: { id: 'rt-delivery', status: 'COMPLETED' } },
  ];

  const picked = selectPreferredRouteStop(stops);
  assert.equal(picked?.route?.id, 'rt-delivery');
});
