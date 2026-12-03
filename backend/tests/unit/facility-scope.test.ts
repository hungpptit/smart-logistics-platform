import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException, UnauthorizedException } from '../../src/middlewares/error.middleware';
import { getStaffFacilityScope, resolveScopedFacilityId } from '../../src/utils/facility-scope.util';

function makeMockDb(assignedFacilityId: string | null, managedIds: string[]) {
  return {
    staff: {
      findUnique: async () => (assignedFacilityId === null ? { assignedFacilityId: null } : { assignedFacilityId }),
    },
    facility: {
      findMany: async () => managedIds.map((id) => ({ id })),
    },
  } as any;
}

test('getStaffFacilityScope merges assignedFacilityId and managedFacilities uniquely', async () => {
  const scope = await getStaffFacilityScope('u-1', makeMockDb('fac-a', ['fac-a', 'fac-c']));
  assert.equal(scope.assignedFacilityId, 'fac-a');
  assert.deepEqual(scope.allowedFacilityIds, ['fac-a', 'fac-c']);
});

test('resolveScopedFacilityId lets ADMIN choose any facility or ALL', async () => {
  const admin = { id: 'adm-1', username: 'admin', roles: ['ADMIN'] };
  const db = makeMockDb(null, []);
  assert.equal(await resolveScopedFacilityId(admin, 'ALL', db), undefined);
  assert.equal(await resolveScopedFacilityId(admin, undefined, db), undefined);
  assert.equal(await resolveScopedFacilityId(admin, 'fac-b', db), 'fac-b');
});

test('resolveScopedFacilityId forces STAFF into allowed facilities and defaults unassigned STAFF to 403', async () => {
  const staff = { id: 'stf-1', username: 'stf1', roles: ['STAFF'] };
  const dualDb = makeMockDb('fac-a', ['fac-c']);
  assert.equal(await resolveScopedFacilityId(staff, 'fac-b', dualDb), 'fac-a');
  assert.equal(await resolveScopedFacilityId(staff, 'fac-c', dualDb), 'fac-c');

  const unassignedDb = makeMockDb(null, []);
  await assert.rejects(
    () => resolveScopedFacilityId(staff, 'fac-b', unassignedDb),
    (err) => err instanceof ForbiddenException
  );
});

test('resolveScopedFacilityId rejects unauthenticated or non-staff/non-admin callers', async () => {
  const db = makeMockDb('fac-a', []);
  await assert.rejects(() => resolveScopedFacilityId(undefined, 'fac-a', db), UnauthorizedException);
  await assert.rejects(
    () => resolveScopedFacilityId({ id: 'cust-1', username: 'cust', roles: ['CUSTOMER'] }, 'fac-a', db),
    ForbiddenException
  );
});
