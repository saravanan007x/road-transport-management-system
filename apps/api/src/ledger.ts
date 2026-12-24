import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { formatMoney, toMicros } from './pricing';

export const DEFAULT_ACCOUNTS: Array<{ code: string; name: string; accountType: string }> = [
  { code: '1100', name: 'Cash on Hand', accountType: 'ASSET' },
  { code: '1110', name: 'Bank Accounts', accountType: 'ASSET' },
  { code: '1200', name: 'Customer Receivables', accountType: 'ASSET' },
  { code: '1300', name: 'Driver Advances Receivable', accountType: 'ASSET' },
  { code: '1400', name: 'Input Tax / GST Receivable', accountType: 'ASSET' },
  { code: '2100', name: 'Transporter & Vendor Payables', accountType: 'LIABILITY' },
  { code: '2200', name: 'Driver Reimbursements Payable', accountType: 'LIABILITY' },
  { code: '2300', name: 'Customer Advances & Unapplied Receipts', accountType: 'LIABILITY' },
  { code: '2400', name: 'Output Tax / GST Payable', accountType: 'LIABILITY' },
  { code: '2500', name: 'TDS / Withholding Tax Payable', accountType: 'LIABILITY' },
  { code: '4100', name: 'Freight Revenue', accountType: 'INCOME' },
  { code: '5100', name: 'Direct Trip & Fuel Expenses', accountType: 'EXPENSE' },
  { code: '5200', name: 'Vehicle Hire & Transporter Expense', accountType: 'EXPENSE' },
  { code: '5300', name: 'Vehicle Maintenance & Repairs Expense', accountType: 'EXPENSE' }
];

export type JournalLineInput = {
  accountCode: string;
  debit?: string | number;
  credit?: string | number;
  branchId?: string | null;
  tripId?: string | null;
  partyType?: string | null;
  partyId?: string | null;
  description?: string | null;
};

export async function assertMakerChecker(tx: Prisma.TransactionClient, companyId: string, actor: Actor, createdById?: string | null) {
  if (!createdById || createdById !== actor.id) return;
  const company = await tx.company.findUnique({ where: { id: companyId }, select: { preferences: true } });
  const prefs = (company?.preferences || {}) as Record<string, any>;
  if (prefs.enforceMakerChecker === true) {
    throw new ForbiddenException('Maker-checker policy prevents approving your own financial transaction');
  }
}

export async function ensureDefaultAccounts(tx: Prisma.TransactionClient, companyId: string) {
  const existing = await tx.ledgerAccount.findMany({ where: { companyId } });
  const map = new Map(existing.map(a => [a.code, a]));
  for (const def of DEFAULT_ACCOUNTS) {
    if (!map.has(def.code)) {
      const created = await tx.ledgerAccount.create({ data: { companyId, ...def, system: true } });
      map.set(created.code, created);
    }
  }
  return map;
}

export function validateBalancedLines(lines: JournalLineInput[]) {
  if (lines.length < 2) throw new BadRequestException('Journal entry requires at least two balanced lines');
  let totalDebit = 0n;
  let totalCredit = 0n;
  for (const l of lines) {
    const d = toMicros(l.debit ?? 0);
    const c = toMicros(l.credit ?? 0);
    if (d < 0n || c < 0n) throw new BadRequestException('Journal amounts cannot be negative');
    if (d > 0n && c > 0n) throw new BadRequestException('A journal line cannot have both debit and credit');
    if (d === 0n && c === 0n) continue;
    totalDebit += d;
    totalCredit += c;
  }
  if (totalDebit === 0n) throw new BadRequestException('Journal total must be greater than zero');
  if (totalDebit !== totalCredit) {
    throw new BadRequestException(`Unbalanced journal entry: debit ${formatMoney(totalDebit)} != credit ${formatMoney(totalCredit)}`);
  }
  return { totalDebit, totalCredit };
}

export async function postJournal(
  tx: Prisma.TransactionClient,
  actor: Actor,
  input: {
    entryDate: Date;
    sourceType: string;
    sourceId: string;
    postingKey: string;
    narration: string;
    lines: JournalLineInput[];
    isReversal?: boolean;
    reversesEntryId?: string | null;
  }
) {
  const nonZero = input.lines.filter(l => toMicros(l.debit ?? 0) > 0n || toMicros(l.credit ?? 0) > 0n);
  const { totalDebit, totalCredit } = validateBalancedLines(nonZero);

  // Check if already posted (idempotent duplicate prevention)
  const existing = await tx.journalEntry.findUnique({
    where: {
      companyId_sourceType_sourceId_postingKey: {
        companyId: actor.companyId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        postingKey: input.postingKey
      }
    },
    include: { lines: true }
  });
  if (existing) return existing;

  // Enforce locked financial period protection
  const period = await tx.financialPeriod.findFirst({
    where: { companyId: actor.companyId, startDate: { lte: input.entryDate }, endDate: { gte: input.entryDate } }
  });
  if (period?.status === 'LOCKED') {
    throw new BadRequestException(`Financial period "${period.name}" is locked; backdated or new postings are prohibited`);
  }

  const accounts = await ensureDefaultAccounts(tx, actor.companyId);
  const seq = await nextDocumentNumber(tx, actor.companyId, 'JOURNAL', { date: input.entryDate });

  const entry = await tx.journalEntry.create({
    data: {
      companyId: actor.companyId,
      entryNumber: seq.number,
      entryDate: input.entryDate,
      periodId: period?.id || null,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      postingKey: input.postingKey,
      narration: input.narration,
      totalDebit: formatMoney(totalDebit),
      totalCredit: formatMoney(totalCredit),
      isReversal: Boolean(input.isReversal),
      reversesEntryId: input.reversesEntryId || null,
      postedById: actor.id,
      lines: {
        create: nonZero.map(l => {
          const acc = accounts.get(l.accountCode);
          if (!acc) throw new BadRequestException(`Unknown ledger account code: ${l.accountCode}`);
          return {
            ledgerAccountId: acc.id,
            branchId: l.branchId || null,
            tripId: l.tripId || null,
            partyType: l.partyType || null,
            partyId: l.partyId || null,
            debit: formatMoney(toMicros(l.debit ?? 0)),
            credit: formatMoney(toMicros(l.credit ?? 0)),
            description: l.description || null
          };
        })
      }
    },
    include: { lines: true }
  });

  return entry;
}

export async function reverseJournal(
  tx: Prisma.TransactionClient,
  actor: Actor,
  sourceType: string,
  sourceId: string,
  originalPostingKey: string,
  reversalPostingKey: string,
  reason: string,
  reversalDate = new Date()
) {
  const orig = await tx.journalEntry.findUnique({
    where: { companyId_sourceType_sourceId_postingKey: { companyId: actor.companyId, sourceType, sourceId, postingKey: originalPostingKey } },
    include: { lines: { include: { ledgerAccount: true } } }
  });
  if (!orig) return null;
  return postJournal(tx, actor, {
    entryDate: reversalDate,
    sourceType,
    sourceId,
    postingKey: reversalPostingKey,
    narration: `Reversal of ${orig.entryNumber}: ${reason}`,
    isReversal: true,
    reversesEntryId: orig.id,
    lines: orig.lines.map(l => ({
      accountCode: l.ledgerAccount.code,
      debit: l.credit.toString(),
      credit: l.debit.toString(),
      branchId: l.branchId,
      tripId: l.tripId,
      partyType: l.partyType,
      partyId: l.partyId,
      description: `Reversal: ${l.description || orig.narration}`
    }))
  });
}

// Exact PTL cost allocation with penny-accurate remainder assignment to largest weight/share
export function allocatePtlCosts(
  totalCost: string | number,
  method: 'WEIGHT' | 'PACKAGES' | 'REVENUE',
  legs: Array<{ id: string; consignmentNumber: string; weightKg: number; packages: number; revenue: number }>
) {
  if (!legs.length) return [];
  const totalMicros = toMicros(totalCost);
  const totalPaise = BigInt(Math.round(Number(formatMoney(totalMicros)) * 100));
  const basisValues = legs.map(l => {
    const v = method === 'PACKAGES' ? l.packages : method === 'REVENUE' ? l.revenue : l.weightKg;
    return v > 0 ? v : 0;
  });
  const sumBasis = basisValues.reduce((s, v) => s + v, 0);
  const effectiveBasis = sumBasis > 0 ? basisValues : legs.map(() => 1);
  const denom = effectiveBasis.reduce((s, v) => s + v, 0);

  let allocatedPaise = 0n;
  const rawShares = legs.map((leg, i) => {
    const exact = (Number(totalPaise) * effectiveBasis[i]) / denom;
    const floored = BigInt(Math.floor(exact));
    allocatedPaise += floored;
    return { leg, basis: effectiveBasis[i], floored, frac: exact - Math.floor(exact) };
  });

  // Distribute rounding remainder paise deterministically by largest fractional part
  let remainder = totalPaise - allocatedPaise;
  const order = rawShares.map((_, i) => i).sort((a, b) => rawShares[b].frac - rawShares[a].frac);
  let idx = 0;
  while (remainder > 0n && order.length > 0) {
    rawShares[order[idx % order.length]].floored += 1n;
    remainder -= 1n;
    idx++;
  }

  return rawShares.map(s => ({
    tripConsignmentId: s.leg.id,
    consignmentNumber: s.leg.consignmentNumber,
    method,
    sharePct: denom > 0 ? ((s.basis / denom) * 100).toFixed(2) : '0.00',
    allocatedCost: `${s.floored / 100n}.${String(s.floored % 100n).padStart(2, '0')}`
  }));
}

const text = (n = 160) => z.string().trim().min(1).max(n);
const opt = (n = 200) => z.string().trim().max(n).nullish();
const money = z.union([z.string().regex(/^\d{1,14}(\.\d{1,2})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const cashAccountSchema = z.object({
  branchId: z.string().uuid().nullish(),
  code: text(30),
  name: text(160),
  accountType: z.enum(['CASH', 'BANK', 'FUEL_CARD', 'UPI_WALLET']),
  bankName: opt(160),
  accountNumber: opt(60),
  ifscCode: opt(20),
  ledgerAccountCode: z.string().trim().min(2).max(20).optional(),
  openingBalance: money.default(0)
});

const periodSchema = z.object({
  name: text(60),
  startDate: dt,
  endDate: dt
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

@Injectable()
export class LedgerService {
  constructor(@Inject(Db) private db: Db) {}

  async listAccounts(actor: Actor) {
    requirePermission(actor, 'ledger.read');
    await this.db.$transaction(tx => ensureDefaultAccounts(tx, actor.companyId));
    return this.db.ledgerAccount.findMany({ where: { companyId: actor.companyId }, orderBy: { code: 'asc' } });
  }

  async updateAccountMapping(id: string, externalMappingCode: string | null, actor: Actor) {
    requirePermission(actor, 'ledger.post');
    checkUuid(id);
    const acc = await this.db.ledgerAccount.findFirst({ where: { id, companyId: actor.companyId } });
    if (!acc) throw new NotFoundException();
    return this.db.ledgerAccount.update({ where: { id }, data: { externalMappingCode } });
  }

  async listCashBank(actor: Actor) {
    requirePermission(actor, 'accounts.read');
    return this.db.cashBankAccount.findMany({
      where: { companyId: actor.companyId, ...(actor.allBranches ? {} : { OR: [{ branchId: null }, { branchId: { in: actor.branchIds } }] }) },
      include: { branch: { select: { id: true, code: true, name: true } } },
      orderBy: { code: 'asc' }
    });
  }

  async createCashBank(body: unknown, actor: Actor) {
    requirePermission(actor, 'accounts.write');
    const d = parse(cashAccountSchema, body);
    if (d.branchId) {
      const b = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } });
      if (!b) throw new BadRequestException('Invalid branch');
      requireBranch(actor, b.id);
    }
    const ledgerCode = d.ledgerAccountCode || (d.accountType === 'CASH' ? '1100' : '1110');
    const bal = formatMoney(toMicros(d.openingBalance));
    return this.db.$transaction(async tx => {
      await ensureDefaultAccounts(tx, actor.companyId);
      const row = await tx.cashBankAccount.create({
        data: {
          companyId: actor.companyId,
          branchId: d.branchId || null,
          code: d.code,
          name: d.name,
          accountType: d.accountType,
          bankName: d.bankName || null,
          accountNumber: d.accountNumber || null,
          ifscCode: d.ifscCode || null,
          ledgerAccountCode: ledgerCode,
          openingBalance: bal,
          currentBalance: bal
        }
      });
      await recordActivity(tx, actor, 'CASH_BANK_ACCOUNT', row.id, 'CREATE', { note: `Created ${d.accountType} account ${d.code}` });
      return row;
    });
  }

  async listPeriods(actor: Actor) {
    requirePermission(actor, 'ledger.read');
    return this.db.financialPeriod.findMany({ where: { companyId: actor.companyId }, orderBy: { startDate: 'desc' } });
  }

  async createPeriod(body: unknown, actor: Actor) {
    requirePermission(actor, 'ledger.close_period');
    const d = parse(periodSchema, body);
    const start = new Date(d.startDate);
    const end = new Date(d.endDate);
    if (end < start) throw new BadRequestException('End date must be on or after start date');
    return this.db.financialPeriod.create({ data: { companyId: actor.companyId, name: d.name, startDate: start, endDate: end } });
  }

  async togglePeriodLock(id: string, lock: boolean, actor: Actor) {
    requirePermission(actor, 'ledger.close_period');
    checkUuid(id);
    const p = await this.db.financialPeriod.findFirst({ where: { id, companyId: actor.companyId } });
    if (!p) throw new NotFoundException();
    return this.db.financialPeriod.update({
      where: { id },
      data: { status: lock ? 'LOCKED' : 'OPEN', ...(lock ? { lockedById: actor.id, lockedAt: new Date() } : { lockedById: null, lockedAt: null }) }
    });
  }

  async listJournals(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'ledger.read');
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 50));
    const where: Prisma.JournalEntryWhereInput = { companyId: actor.companyId };
    if (query.sourceType) where.sourceType = query.sourceType;
    if (query.fromDate || query.toDate) {
      where.entryDate = { ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}), ...(query.toDate ? { lte: new Date(query.toDate) } : {}) };
    }
    const items = await this.db.journalEntry.findMany({
      where,
      include: { lines: { include: { ledgerAccount: { select: { code: true, name: true, accountType: true, externalMappingCode: true } } } } },
      orderBy: [{ entryDate: 'desc' }, { createdAt: 'desc' }],
      take: limit
    });
    return { items, total: items.length };
  }

  async trialBalance(actor: Actor) {
    requirePermission(actor, 'finance.reports');
    await this.db.$transaction(tx => ensureDefaultAccounts(tx, actor.companyId));
    const accounts = await this.db.ledgerAccount.findMany({
      where: { companyId: actor.companyId },
      include: { lines: { select: { debit: true, credit: true } } },
      orderBy: { code: 'asc' }
    });
    let grandDebit = 0n;
    let grandCredit = 0n;
    const rows = accounts.map(a => {
      const dr = a.lines.reduce((s, l) => s + toMicros(l.debit.toString()), 0n);
      const cr = a.lines.reduce((s, l) => s + toMicros(l.credit.toString()), 0n);
      grandDebit += dr;
      grandCredit += cr;
      return {
        code: a.code,
        name: a.name,
        accountType: a.accountType,
        externalMappingCode: a.externalMappingCode,
        totalDebit: formatMoney(dr),
        totalCredit: formatMoney(cr),
        netBalance: formatMoney(dr - cr)
      };
    });
    return { rows, totalDebit: formatMoney(grandDebit), totalCredit: formatMoney(grandCredit), isBalanced: grandDebit === grandCredit };
  }
}

@Controller('api/ledger')
export class LedgerController {
  constructor(@Inject(LedgerService) private service: LedgerService, @Inject(Db) private db: Db) {}

  @Get('accounts') async accounts(@Req() req: Request) { return this.service.listAccounts(await actorFromRequest(this.db, req)); }
  @Patch('accounts/:id/mapping') async mapAcc(@Req() req: Request, @Param('id') id: string, @Body() body: { externalMappingCode?: string | null }) { return this.service.updateAccountMapping(id, body?.externalMappingCode ?? null, await actorFromRequest(this.db, req)); }
  @Get('cash-bank') async cashBank(@Req() req: Request) { return this.service.listCashBank(await actorFromRequest(this.db, req)); }
  @Post('cash-bank') async createCashBank(@Req() req: Request, @Body() body: unknown) { return this.service.createCashBank(body, await actorFromRequest(this.db, req)); }
  @Get('periods') async periods(@Req() req: Request) { return this.service.listPeriods(await actorFromRequest(this.db, req)); }
  @Post('periods') async createPeriod(@Req() req: Request, @Body() body: unknown) { return this.service.createPeriod(body, await actorFromRequest(this.db, req)); }
  @Patch('periods/:id/lock') async lockPeriod(@Req() req: Request, @Param('id') id: string, @Body() body: { locked: boolean }) { return this.service.togglePeriodLock(id, Boolean(body?.locked), await actorFromRequest(this.db, req)); }
  @Get('journals') async journals(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listJournals(await actorFromRequest(this.db, req), q); }
  @Get('trial-balance') async tb(@Req() req: Request) { return this.service.trialBalance(await actorFromRequest(this.db, req)); }
}
