import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { Db } from './db';
import { Actor } from './security';
import { formatMoney } from './pricing';

const MAX_KEY_LENGTH = 128;
// Requests that wait for another request's row lock need longer than Prisma's 5 second default.
const TX_OPTIONS = { maxWait: 10000, timeout: 20000 };

export interface IdempotentClaim { companyId: string; operation: string; key: string; requestHash: string }

/** Thrown inside a transaction when another request already committed the same key. */
class AlreadyProcessed extends Error {}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]));
  }
  return value;
}

export function hashRequest(actorId: string, payload: unknown): string {
  return createHash('sha256').update(JSON.stringify([actorId, canonical(payload ?? null)])).digest('hex');
}

/**
 * Runs a financial or operational write at most once per company, operation and key.
 *
 * `fn` must pass the claim to `inTransaction`, which stores the key and the response in the same transaction
 * as the work. A failed request therefore leaves no key behind and can be retried, and a concurrent duplicate waits
 * for the first request and returns its response. Reusing a key for a different payload or user is rejected.
 */
export async function runIdempotent<T>(
  db: Db,
  actor: Pick<Actor, 'id' | 'companyId'>,
  operation: string,
  rawKey: string | string[] | null | undefined,
  payload: unknown,
  fn: (claim?: IdempotentClaim) => Promise<T>
): Promise<T> {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) return fn();
  if (key.length > MAX_KEY_LENGTH) throw new BadRequestException(`Idempotency-Key must not exceed ${MAX_KEY_LENGTH} characters`);

  const claim: IdempotentClaim = { companyId: actor.companyId, operation, key, requestHash: hashRequest(actor.id, payload) };
  const stored = async () => {
    const row = await db.idempotencyKey.findUnique({ where: { companyId_operation_key: { companyId: claim.companyId, operation, key } } });
    // Rows written before request hashes existed have no hash to compare.
    if (row?.requestHash && row.requestHash !== claim.requestHash) {
      throw new ConflictException('This Idempotency-Key was already used for a different request');
    }
    return row;
  };

  const existing = await stored();
  if (existing) return existing.responseBody as unknown as T;
  try {
    return await fn(claim);
  } catch (error) {
    // The duplicate may also have failed a check made before its transaction because the first request had just committed.
    const winner = await stored();
    if (winner) return winner.responseBody as unknown as T;
    throw error;
  }
}

/** Opens the transaction that does the work, claiming the idempotency key first when there is one. */
export async function inTransaction<T>(db: Db, claim: IdempotentClaim | undefined, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db.$transaction(async tx => {
    if (!claim) return fn(tx);
    // INSERT ... ON CONFLICT DO NOTHING waits for a concurrent transaction holding the same key.
    const inserted = await tx.idempotencyKey.createMany({ data: [{ ...claim, responseStatus: 200, responseBody: Prisma.JsonNull }], skipDuplicates: true });
    if (inserted.count === 0) throw new AlreadyProcessed('Idempotency key already processed');
    const result = await fn(tx);
    await tx.idempotencyKey.update({
      where: { companyId_operation_key: { companyId: claim.companyId, operation: claim.operation, key: claim.key } },
      data: { responseBody: JSON.parse(JSON.stringify(result ?? null)) ?? Prisma.JsonNull }
    });
    return result;
  }, TX_OPTIONS);
}

type LockableTable =
  | 'Booking' | 'CashBankAccount' | 'Consignment' | 'CustomerPaymentReport' | 'DriverAdvance' | 'DriverSettlement' | 'FreightInvoice'
  | 'ImportJob' | 'MaintenanceWorkOrder' | 'PaymentTransaction' | 'Trip' | 'TripExpense' | 'VehicleHireAgreement' | 'VendorBill';

/**
 * Locks rows until the transaction ends, always in id order so that two requests cannot deadlock on the same set.
 * Read status and balances only after this call. Across tables, lock the source record first, then the cash account,
 * then invoices or bills, and post the journal last.
 */
export async function lockRows(tx: Prisma.TransactionClient, table: LockableTable, companyId: string, ids: Array<string | null | undefined>): Promise<void> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();
  if (!unique.length) return;
  await tx.$queryRaw`SELECT id FROM ${Prisma.raw(`"${table}"`)} WHERE "companyId" = ${companyId} AND id IN (${Prisma.join(unique)}) ORDER BY id FOR NO KEY UPDATE`;
}

/** Serialises requests that share a value with no row of its own to lock, such as a receipt reference. */
export async function lockValue(tx: Prisma.TransactionClient, value: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${value}, 0))`;
}

/** Applies a signed movement in the database, so concurrent movements are never lost. */
export async function moveCash(tx: Prisma.TransactionClient, companyId: string, accountId: string, deltaMicros: bigint): Promise<void> {
  await tx.cashBankAccount.updateMany({ where: { id: accountId, companyId }, data: { currentBalance: { increment: formatMoney(deltaMicros) } } });
}
