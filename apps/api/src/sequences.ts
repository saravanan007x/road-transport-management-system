import { Prisma } from '@prisma/client';
import { Db } from './db';
import { Actor } from './security';

export type DocType =
  | 'ENQUIRY'
  | 'QUOTATION'
  | 'BOOKING'
  | 'CONSIGNMENT'
  | 'LR'
  | 'CONTRACT'
  | 'RATE_CARD'
  | 'TRIP'
  | 'CHALLAN'
  | 'TRIP_SHEET'
  | 'LOADING_MANIFEST'
  | 'DELIVERY_MANIFEST'
  | 'DELIVERY'
  | 'INCIDENT'
  | 'RETURN'
  | 'EXPENSE'
  | 'ADVANCE'
  | 'SETTLEMENT'
  | 'HIRE_AGREEMENT'
  | 'VENDOR_BILL'
  | 'INVOICE'
  | 'PRO_FORMA'
  | 'CREDIT_NOTE'
  | 'DEBIT_NOTE'
  | 'RECEIPT'
  | 'PAYMENT'
  | 'JOURNAL'
  | 'WORK_ORDER';

const DEFAULT_PREFIXES: Record<DocType, string> = {
  ENQUIRY: 'ENQ',
  QUOTATION: 'QTN',
  BOOKING: 'BKG',
  CONSIGNMENT: 'CN',
  LR: 'LR',
  CONTRACT: 'CTR',
  RATE_CARD: 'RC',
  TRIP: 'TRP',
  CHALLAN: 'CHL',
  TRIP_SHEET: 'TS',
  LOADING_MANIFEST: 'LM',
  DELIVERY_MANIFEST: 'DM',
  DELIVERY: 'DEL',
  INCIDENT: 'INC',
  RETURN: 'RET',
  EXPENSE: 'EXP',
  ADVANCE: 'ADV',
  SETTLEMENT: 'SET',
  HIRE_AGREEMENT: 'VHA',
  VENDOR_BILL: 'VBL',
  INVOICE: 'INV',
  PRO_FORMA: 'PFI',
  CREDIT_NOTE: 'CRN',
  DEBIT_NOTE: 'DBN',
  RECEIPT: 'RCP',
  PAYMENT: 'PAY',
  JOURNAL: 'JRN',
  WORK_ORDER: 'MWO'
};

export function financialYearLabel(date: Date, startMonth = 4): string {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const fyStart = month >= startMonth ? year : year - 1;
  const fyEnd = (fyStart + 1) % 100;
  return `${fyStart}-${String(fyEnd).padStart(2, '0')}`;
}

export function formatSequenceNumber(prefix: string, financialYear: string, seqNum: number, padding: number, suffix?: string | null, branchCode?: string | null): string {
  const padded = String(seqNum).padStart(Math.max(1, padding), '0');
  const parts = [prefix];
  if (branchCode) parts.push(branchCode);
  parts.push(financialYear);
  parts.push(padded);
  const base = parts.join('/');
  return suffix ? `${base}${suffix}` : base;
}

export async function nextDocumentNumber(
  tx: Prisma.TransactionClient,
  companyId: string,
  docType: DocType,
  opts: { branchId?: string | null; branchCode?: string | null; date?: Date; prefixOverride?: string } = {}
): Promise<{ number: string; financialYear: string; terminology: string | null }> {
  const company = await tx.company.findUnique({ where: { id: companyId }, select: { financialYearStart: true, preferences: true } });
  const fy = financialYearLabel(opts.date || new Date(), company?.financialYearStart || 4);
  const branchKey = opts.branchId || 'COMPANY';
  const prefs = (company?.preferences || {}) as Record<string, unknown>;
  const lrTerm = typeof prefs.lrTerminology === 'string' && ['LR', 'GR', 'BILTY'].includes(prefs.lrTerminology) ? prefs.lrTerminology : 'LR';
  const defaultPrefix = opts.prefixOverride || (docType === 'LR' ? lrTerm : DEFAULT_PREFIXES[docType]);

  // Ensure sequence row exists using upsert (safe under concurrency)
  const existing = await tx.documentSequence.findUnique({
    where: { companyId_branchKey_docType_financialYear: { companyId, branchKey, docType, financialYear: fy } }
  });

  if (!existing) {
    try {
      await tx.documentSequence.create({
        data: {
          companyId,
          branchId: opts.branchId || null,
          branchKey,
          docType,
          financialYear: fy,
          prefix: defaultPrefix,
          padding: 4,
          nextNumber: 1,
          terminology: docType === 'LR' ? lrTerm : null
        }
      });
    } catch (e) {
      // Ignore P2002 race when two concurrent transactions initialize the same sequence simultaneously
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }
  }

  // Atomic increment inside transaction guarantees strictly unique, non-reused numbers under concurrency
  const updated = await tx.documentSequence.update({
    where: { companyId_branchKey_docType_financialYear: { companyId, branchKey, docType, financialYear: fy } },
    data: { nextNumber: { increment: 1 } }
  });
  const issuedSeq = updated.nextNumber - 1;
  const formatted = formatSequenceNumber(updated.prefix, fy, issuedSeq, updated.padding, updated.suffix, opts.branchCode);
  return { number: formatted, financialYear: fy, terminology: updated.terminology || (docType === 'LR' ? lrTerm : null) };
}

export async function recordActivity(
  tx: Prisma.TransactionClient,
  actor: Actor,
  entityType: string,
  entityId: string,
  action: string,
  extra: { fromStatus?: string | null; toStatus?: string | null; note?: string | null; metadata?: Record<string, unknown> } = {}
) {
  await tx.recordActivity.create({
    data: {
      companyId: actor.companyId,
      entityType,
      entityId,
      action,
      fromStatus: extra.fromStatus || null,
      toStatus: extra.toStatus || null,
      note: extra.note || null,
      metadata: (extra.metadata || {}) as Prisma.InputJsonValue,
      actorId: actor.id,
      actorName: actor.name
    }
  });
  await tx.auditEvent.create({
    data: {
      companyId: actor.companyId,
      actorId: actor.id,
      entity: entityType.toLowerCase(),
      entityId,
      action,
      detail: { fromStatus: extra.fromStatus || null, toStatus: extra.toStatus || null, note: extra.note || null, ...(extra.metadata || {}) } as Prisma.InputJsonValue
    }
  });
}

export async function runIdempotent<T>(
  db: Db,
  companyId: string,
  operation: string,
  rawKey: string | string[] | undefined,
  fn: () => Promise<T>
): Promise<T> {
  const key = typeof rawKey === 'string' ? rawKey.trim().slice(0, 128) : '';
  if (!key) return fn();
  const existing = await db.idempotencyKey.findUnique({
    where: { companyId_operation_key: { companyId, operation, key } }
  });
  if (existing) return existing.responseBody as unknown as T;
  const result = await fn();
  try {
    await db.idempotencyKey.create({
      data: {
        companyId,
        operation,
        key,
        responseStatus: 200,
        responseBody: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue
      }
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const winner = await db.idempotencyKey.findUnique({
        where: { companyId_operation_key: { companyId, operation, key } }
      });
      if (winner) return winner.responseBody as unknown as T;
    }
    throw e;
  }
  return result;
}
