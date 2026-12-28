import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiInstance, TEST_PASSWORD, TestTenant, call, createTenant, startApiInstance } from './testTenant';
import { purgeExpiredLoginThrottles } from './login-throttle';

let a: ApiInstance;
let b: ApiInstance;
let t: TestTenant;
const env = { ...process.env };
const PATHS = { staff: '/api/auth/login', driver: '/api/driver/auth/login', customer: '/api/customer-portal/auth/login' };

const signIn = (api: ApiInstance, email: string, password: string, path = PATHS.staff) =>
  call(api.url, 'POST', path, { body: path === PATHS.driver ? { identifier: email, password, deviceId: 'test-device', platform: 'android' } : { email, password } });
const expire = () => a.db.$executeRaw`UPDATE "LoginThrottle" SET "expiresAt" = (now() AT TIME ZONE 'UTC') - interval '1 second'`;

describe('Phase 9.2 persistent login lockout', () => {
  beforeAll(async () => {
    [a, b] = [await startApiInstance(), await startApiInstance()];
    t = await createTenant(a, 'p92lock');
  });
  beforeEach(async () => {
    process.env.LOGIN_LOCKOUT_THRESHOLD = '3';
    delete process.env.LOGIN_LOCKOUT_IP_THRESHOLD;
    await a.db.loginThrottle.deleteMany();
  });
  afterAll(async () => {
    process.env = env;
    await a.db.loginThrottle.deleteMany();
    await Promise.all([a.app.close(), b.app.close()]);
  });

  it('shares failures between instances and keeps the lock after a restart', async () => {
    expect((await signIn(a, t.ownerEmail, 'wrong')).status).toBe(401);
    expect((await signIn(b, t.ownerEmail, 'wrong')).status).toBe(401);
    expect((await signIn(a, t.ownerEmail, 'wrong')).status).toBe(401);
    const locked = await signIn(b, t.ownerEmail, TEST_PASSWORD);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(Number(locked.headers.get('retry-after'))).toBeLessThanOrEqual(900);

    const restarted = await startApiInstance();
    try { expect((await signIn(restarted, t.ownerEmail, TEST_PASSWORD)).status).toBe(429); } finally { await restarted.app.close(); }
  });

  it('allows exactly the threshold when guesses arrive in parallel', async () => {
    const replies = await Promise.all(Array.from({ length: 12 }, (_, i) => signIn(i % 2 ? a : b, t.ownerEmail, 'wrong')));
    expect(replies.filter(r => r.status === 401)).toHaveLength(3);
    expect(replies.filter(r => r.status === 429)).toHaveLength(9);
  });

  it('expires, does not extend while locked, and cleans up', async () => {
    for (let i = 0; i < 3; i++) await signIn(a, t.ownerEmail, 'wrong');
    const before = await a.db.loginThrottle.findMany({ orderBy: { key: 'asc' } });
    for (let i = 0; i < 3; i++) expect((await signIn(a, t.ownerEmail, 'wrong')).status).toBe(429);
    const after = await a.db.loginThrottle.findMany({ orderBy: { key: 'asc' } });
    const lockedRow = (rows: typeof before) => rows.find(r => r.key === after.find(x => x.attempts > 3)!.key)!.expiresAt.getTime();
    expect(lockedRow(after)).toBe(lockedRow(before));

    await expire();
    expect((await signIn(a, t.ownerEmail, TEST_PASSWORD)).status).toBe(200);
    await expire();
    await purgeExpiredLoginThrottles(a.db);
    expect(await a.db.loginThrottle.count()).toBe(0);
  });

  it('clears earlier failures after a successful sign-in', async () => {
    for (let round = 0; round < 3; round++) {
      expect((await signIn(a, t.ownerEmail, 'wrong')).status).toBe(401);
      expect((await signIn(a, t.ownerEmail, 'wrong')).status).toBe(401);
      expect((await signIn(b, t.ownerEmail, TEST_PASSWORD)).status).toBe(200);
    }
  });

  it.each(Object.entries(PATHS))('treats unknown and real accounts alike on the %s sign-in', async (_scope, path) => {
    const attempt = async (email: string) => {
      const out = [];
      for (let i = 0; i < 4; i++) { const r = await signIn(a, email, 'wrong', path); out.push([r.status, r.body.message]); }
      return out;
    };
    const real = await attempt(t.ownerEmail);
    expect(real.map(r => r[0])).toEqual([401, 401, 401, 429]);
    expect(await attempt('nobody@example.test')).toEqual(real);
  });

  it('limits one address trying many accounts without locking other accounts for good', async () => {
    process.env.LOGIN_LOCKOUT_IP_THRESHOLD = '5';
    const replies = [];
    for (let i = 0; i < 6; i++) replies.push((await signIn(a, `victim-${i}@example.test`, 'wrong')).status);
    expect(replies).toEqual([401, 401, 401, 401, 401, 429]);
    await expire();
    expect((await signIn(a, t.ownerEmail, TEST_PASSWORD)).status).toBe(200);
  });

  it('stores no email or address, and answers a reset request the same for any account when mail is down', async () => {
    await signIn(a, t.ownerEmail, 'wrong');
    const rows = await a.db.loginThrottle.findMany();
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.key).toMatch(/^[a-f0-9]{64}$/);
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1';
    process.env.SMTP_FROM = 'no-reply@example.test';
    for (const email of [t.ownerEmail, 'nobody@example.test']) {
      expect((await call(a.url, 'POST', '/api/auth/forgot-password', { body: { email } })).status).toBe(200);
    }
  });

  it('still refuses data without a session', async () => {
    expect((await call(a.url, 'GET', '/api/customers')).status).toBe(401);
  });
});
