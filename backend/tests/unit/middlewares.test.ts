import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireRoles, requirePermissions, RequestWithUser } from '../../src/middlewares/auth.middleware';
import { rateLimiter } from '../../src/middlewares/rateLimiter.middleware';
import { HttpException } from '../../src/middlewares/error.middleware';

const run = (mw: any, req: any, res: any = {}) =>
  new Promise<unknown>((resolve) => mw(req, res, (err?: unknown) => resolve(err)));

const user = (roles: string[], permissions: string[] = []) =>
  ({ user: { id: 'u1', username: 'u', email: '', roles, permissions } }) as RequestWithUser;

test('requireRoles allows matching role and rejects others', async () => {
  assert.equal(await run(requireRoles(['STAFF']), user(['STAFF'])), undefined);
  const err = (await run(requireRoles(['STAFF']), user(['CUSTOMER']))) as HttpException;
  assert.equal(err.status, 403);
  const unauth = (await run(requireRoles(['STAFF']), {})) as HttpException;
  assert.equal(unauth.status, 401);
});

test('requirePermissions needs all permissions; ADMIN bypasses', async () => {
  assert.equal(await run(requirePermissions(['a', 'b']), user(['STAFF'], ['a', 'b'])), undefined);
  assert.equal(((await run(requirePermissions(['a', 'b']), user(['STAFF'], ['a']))) as HttpException).status, 403);
  assert.equal(await run(requirePermissions(['x']), user(['ADMIN'])), undefined);
});

test('rateLimiter blocks after the limit and sets Retry-After', async () => {
  const limiter = rateLimiter(2, 60_000);
  const req = { ip: '1.2.3.4', socket: {} };
  let status = 0;
  const headers: Record<string, unknown> = {};
  const res = {
    setHeader: (k: string, v: unknown) => (headers[k] = v),
    status(code: number) { status = code; return this; },
    json() { return this; },
  };
  let passed = 0;
  for (let i = 0; i < 3; i++) limiter(req as any, res as any, () => passed++);
  assert.equal(passed, 2);
  assert.equal(status, 429);
  assert.ok(Number(headers['Retry-After']) > 0);

  // A separate limiter instance has its own budget.
  let other = 0;
  rateLimiter(2, 60_000)(req as any, res as any, () => other++);
  assert.equal(other, 1);
});
