import { HttpException, HttpStatus } from '@nestjs/common';
import { createHmac } from 'crypto';
import { Request, Response } from 'express';
import { Db } from './db';
import { logSecurityEvent, recordAuthFailure, recordAuthLockout } from './logger';

export type LoginScope = 'staff' | 'driver' | 'customer';

const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
let lastCleanupAt = 0;

export interface LockoutSettings { accountThreshold: number; ipThreshold: number; windowMinutes: number }

function setting(env: NodeJS.ProcessEnv, name: string, fallback: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${name} must be a whole number from 1 to ${max}`);
  return value;
}

export function lockoutSettings(scope: LoginScope = 'staff', env: NodeJS.ProcessEnv = process.env): LockoutSettings {
  // Test suites sign in many times from one loopback address.
  const test = env.NODE_ENV === 'test';
  return {
    accountThreshold: setting(env, 'LOGIN_LOCKOUT_THRESHOLD', test ? 50 : scope === 'customer' ? 5 : 10, 1000),
    ipThreshold: setting(env, 'LOGIN_LOCKOUT_IP_THRESHOLD', test ? 5000 : 100, 100000),
    windowMinutes: setting(env, 'LOGIN_LOCKOUT_WINDOW_MINUTES', 15, 1440)
  };
}

/** Keyed hash, so the table never holds email addresses, phone numbers or IP addresses. */
function throttleKey(parts: string[]): string {
  return createHmac('sha256', process.env.DATA_ENCRYPTION_KEY || 'unconfigured').update(JSON.stringify(parts)).digest('hex');
}

/**
 * Counts one attempt and returns the running total. The row lock taken by the upsert makes the count exact across
 * instances. Attempts past the threshold do not extend the lock, so it always ends one window after the last allowed attempt.
 */
async function countAttempt(db: Db, key: string, threshold: number, windowMinutes: number): Promise<{ attempts: number; retryAfter: number }> {
  const rows = await db.$queryRaw<Array<{ attempts: number; retryAfter: number }>>`
    INSERT INTO "LoginThrottle" AS t ("key", "attempts", "expiresAt")
    VALUES (${key}, 1, (now() AT TIME ZONE 'UTC') + make_interval(mins => ${windowMinutes}::int))
    ON CONFLICT ("key") DO UPDATE SET
      "attempts" = CASE WHEN t."expiresAt" <= (now() AT TIME ZONE 'UTC') THEN 1 ELSE LEAST(t."attempts", ${threshold}::int) + 1 END,
      "expiresAt" = CASE
        WHEN t."expiresAt" > (now() AT TIME ZONE 'UTC') AND t."attempts" >= ${threshold}::int THEN t."expiresAt"
        ELSE EXCLUDED."expiresAt" END
    RETURNING "attempts", GREATEST(1, CEIL(EXTRACT(EPOCH FROM "expiresAt" - (now() AT TIME ZONE 'UTC'))))::int AS "retryAfter"`;
  return rows[0];
}

async function removeExpired(db: Db): Promise<void> {
  if (Date.now() - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = Date.now();
  await purgeExpiredLoginThrottles(db).catch(() => undefined);
}

export function purgeExpiredLoginThrottles(db: Db): Promise<number> {
  return db.$executeRaw`DELETE FROM "LoginThrottle" WHERE "expiresAt" <= (now() AT TIME ZONE 'UTC')`;
}

export interface LoginAttempt { failed(): void; succeeded(): Promise<void> }

/**
 * Call before checking a password. The attempt is counted first, so parallel guesses cannot pass the limit together.
 *
 * The account limit applies per address: someone guessing from elsewhere cannot lock the real user out.
 * The address limit covers one source trying many accounts. Unknown accounts are counted exactly like real ones.
 */
export async function beginLoginAttempt(db: Db, scope: LoginScope, identifier: string, req: Request, res: Response): Promise<LoginAttempt> {
  const { accountThreshold, ipThreshold, windowMinutes } = lockoutSettings(scope);
  const ip = req?.ip || 'unknown';
  const accountKey = throttleKey([scope, identifier, ip]);
  const ipKey = throttleKey(['ip', ip]);
  await removeExpired(db);

  const account = await countAttempt(db, accountKey, accountThreshold, windowMinutes);
  const address = account.attempts > accountThreshold ? null : await countAttempt(db, ipKey, ipThreshold, windowMinutes);
  const blocked = account.attempts > accountThreshold ? account : address && address.attempts > ipThreshold ? address : null;
  if (blocked) {
    recordAuthLockout();
    logSecurityEvent('login_locked', { scope, limit: blocked === account ? 'account' : 'address', key: accountKey.slice(0, 12) });
    res?.setHeader?.('Retry-After', String(blocked.retryAfter));
    throw new HttpException('Too many failed sign-in attempts. Please wait before trying again or reset your password.', HttpStatus.TOO_MANY_REQUESTS);
  }

  return {
    failed: () => recordAuthFailure(),
    // A success clears this account's failures but only removes its own attempt from the address total,
    // otherwise an attacker could reset the address limit with an account of their own.
    succeeded: async () => {
      await db.$executeRaw`DELETE FROM "LoginThrottle" WHERE "key" = ${accountKey}`;
      await db.$executeRaw`UPDATE "LoginThrottle" SET "attempts" = GREATEST("attempts" - 1, 0) WHERE "key" = ${ipKey}`;
    }
  };
}
