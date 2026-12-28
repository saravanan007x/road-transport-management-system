import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { IdempotentClaim, inTransaction, lockRows, moveCash, runIdempotent } from './idempotency';
import { formatMoney, toMicros } from './pricing';
import { assertMakerChecker, postJournal, reverseJournal } from './ledger';
import { generateVoucherPdf } from './pdf';

const opt = (n = 500) => z.string().trim().max(n).nullish();
const money = z.union([z.string().regex(/^\d{1,14}(\.\d{1,2})?$/), z.number().positive()]);
const dt = z.string().datetime({ offset: true });

const createAdvanceSchema = z.object({
  tripId: z.string().uuid(),
  driverId: z.string().uuid().optional(),
  requestedAmount: money,
  paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'UPI', 'FUEL_CARD']).default('CASH'),
  cashBankAccountId: z.string().uuid().nullish(),
  notes: opt(500)
});

const disburseSchema = z.object({
  cashBankAccountId: z.string().uuid().nullish(),
  paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'UPI', 'FUEL_CARD']).optional(),
  paymentDate: dt.optional(),
  paymentRef: opt(80),
  disbursedAmount: money.optional()
});

const settlementTxSchema = z.object({
  transactionType: z.enum(['CASH_RETURNED', 'REIMBURSEMENT_PAID', 'ADJUSTMENT']),
  amount: money,
  paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'UPI', 'ADJUSTMENT']).default('CASH'),
  cashBankAccountId: z.string().uuid().nullish(),
  paymentRef: opt(80),
  transactionDate: dt.optional(),
  notes: opt(500)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

@Injectable()
export class DriversFinanceService {
  constructor(@Inject(Db) private db: Db) {}

  // --- Driver Advances ---
  async listAdvances(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'advances.read');
    const where: Prisma.DriverAdvanceWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.tripId) { checkUuid(query.tripId); where.tripId = query.tripId; }
    if (query.driverId) { checkUuid(query.driverId); where.driverId = query.driverId; }
    if (query.status) where.status = query.status;
    const items = await this.db.driverAdvance.findMany({
      where,
      include: {
        trip: { select: { id: true, tripNumber: true, originCity: true, destinationCity: true } },
        driver: { select: { id: true, code: true, name: true, phone: true } },
        cashBankAccount: { select: { id: true, code: true, name: true } }
      },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    return { items, total: items.length };
  }

  async createAdvance(body: unknown, actor: Actor) {
    requirePermission(actor, 'advances.write');
    const d = parse(createAdvanceSchema, body);
    const trip = await this.db.trip.findFirst({ where: { id: d.tripId, companyId: actor.companyId }, include: { branch: true } });
    if (!trip) throw new BadRequestException('Invalid trip');
    requireBranch(actor, trip.branchId);
    const driverId = d.driverId || trip.driverId;
    if (!driverId) throw new BadRequestException('Driver must be specified or assigned to the trip');
    const drv = await this.db.driver.findFirst({ where: { id: driverId, companyId: actor.companyId } });
    if (!drv) throw new BadRequestException('Invalid driver');

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'ADVANCE', { branchId: trip.branchId, branchCode: trip.branch.code });
      const row = await tx.driverAdvance.create({
        data: {
          companyId: actor.companyId,
          branchId: trip.branchId,
          advanceNumber: seq.number,
          tripId: trip.id,
          driverId: drv.id,
          requestedAmount: formatMoney(toMicros(d.requestedAmount)),
          paymentMethod: d.paymentMethod,
          cashBankAccountId: d.cashBankAccountId || null,
          notes: d.notes || null,
          status: 'REQUESTED',
          createdById: actor.id
        }
      });
      await recordActivity(tx, actor, 'DRIVER_ADVANCE', row.id, 'REQUEST', { toStatus: 'REQUESTED', note: `Requested advance ${row.requestedAmount} for ${drv.name}` });
      return row;
    });
  }

  async approveAdvance(id: string, body: { approvedAmount?: string | number; approve?: boolean; reason?: string }, actor: Actor) {
    requirePermission(actor, 'advances.approve');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'DriverAdvance', actor.companyId, [id]);
      const adv = await tx.driverAdvance.findFirst({ where: { id, companyId: actor.companyId } });
      if (!adv) throw new NotFoundException();
      requireBranch(actor, adv.branchId);
      if (adv.status !== 'REQUESTED') throw new BadRequestException(`Cannot approve/reject advance in status ${adv.status}`);

      await assertMakerChecker(tx, actor.companyId, actor, adv.createdById);
      if (body.approve === false) {
        if (!body.reason?.trim()) throw new BadRequestException('Rejection reason is required');
        const rej = await tx.driverAdvance.update({ where: { id }, data: { status: 'REJECTED', rejectionReason: body.reason.trim() } });
        await recordActivity(tx, actor, 'DRIVER_ADVANCE', id, 'REJECT', { fromStatus: 'REQUESTED', toStatus: 'REJECTED', note: body.reason.trim() });
        return rej;
      }
      const amt = body.approvedAmount != null ? formatMoney(toMicros(body.approvedAmount)) : adv.requestedAmount.toString();
      const row = await tx.driverAdvance.update({
        where: { id },
        data: { status: 'APPROVED', approvedAmount: amt, approvedById: actor.id, approvedAt: new Date() }
      });
      await recordActivity(tx, actor, 'DRIVER_ADVANCE', id, 'APPROVE', { fromStatus: 'REQUESTED', toStatus: 'APPROVED', note: `Approved advance ${amt}` });
      return row;
    });
  }

  async disburseAdvance(id: string, body: unknown, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'advances.disburse');
    checkUuid(id);
    const d = parse(disburseSchema, body || {});
    return inTransaction(this.db, claim, async tx => {
      await lockRows(tx, 'DriverAdvance', actor.companyId, [id]);
      const adv = await tx.driverAdvance.findFirst({ where: { id, companyId: actor.companyId } });
      if (!adv) throw new NotFoundException();
      requireBranch(actor, adv.branchId);
      if (adv.status !== 'APPROVED') throw new BadRequestException(`Advance must be APPROVED before disbursement (current: ${adv.status})`);

      const amountM = toMicros(d.disbursedAmount ?? adv.approvedAmount?.toString() ?? adv.requestedAmount.toString());
      if (adv.approvedAmount && amountM > toMicros(adv.approvedAmount.toString())) {
        throw new BadRequestException('Disbursed amount cannot exceed approved advance amount');
      }
      const accountId = d.cashBankAccountId || adv.cashBankAccountId;

      let creditCode = (d.paymentMethod || adv.paymentMethod) === 'CASH' ? '1100' : '1110';
      if (accountId) {
        const acc = await tx.cashBankAccount.findFirst({ where: { id: accountId, companyId: actor.companyId, active: true } });
        if (!acc) throw new BadRequestException('Invalid cash/bank account');
        creditCode = acc.ledgerAccountCode;
        await moveCash(tx, actor.companyId, acc.id, -amountM);
      }

      const payDate = d.paymentDate ? new Date(d.paymentDate) : new Date();
      // Advance is an ASSET (1300 Driver Advances Receivable), NOT a trip expense!
      await postJournal(tx, actor, {
        entryDate: payDate,
        sourceType: 'DRIVER_ADVANCE',
        sourceId: adv.id,
        postingKey: 'DISBURSE',
        narration: `Disbursed driver advance ${adv.advanceNumber}`,
        lines: [
          { accountCode: '1300', debit: formatMoney(amountM), branchId: adv.branchId, tripId: adv.tripId, partyType: 'DRIVER', partyId: adv.driverId, description: `Advance ${adv.advanceNumber}` },
          { accountCode: creditCode, credit: formatMoney(amountM), branchId: adv.branchId, tripId: adv.tripId, description: `Disbursed via ${d.paymentMethod || adv.paymentMethod}` }
        ]
      });

      const updated = await tx.driverAdvance.update({
        where: { id },
        data: {
          status: 'DISBURSED',
          disbursedAmount: formatMoney(amountM),
          cashBankAccountId: accountId || null,
          paymentMethod: d.paymentMethod || adv.paymentMethod,
          paymentDate: payDate,
          paymentRef: d.paymentRef || null,
          disbursedById: actor.id,
          disbursedAt: new Date()
        }
      });
      await recordActivity(tx, actor, 'DRIVER_ADVANCE', id, 'DISBURSE', { fromStatus: 'APPROVED', toStatus: 'DISBURSED', note: `Disbursed ${formatMoney(amountM)}` });
      return updated;
    });
  }

  async reverseAdvance(id: string, reason: string, actor: Actor) {
    requirePermission(actor, 'advances.approve');
    if (!reason?.trim()) throw new BadRequestException('Reversal reason is required');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'DriverAdvance', actor.companyId, [id]);
      const adv = await tx.driverAdvance.findFirst({ where: { id, companyId: actor.companyId } });
      if (!adv) throw new NotFoundException();
      requireBranch(actor, adv.branchId);
      if (adv.status !== 'DISBURSED') throw new BadRequestException('Only DISBURSED advances can be reversed');

      if (adv.cashBankAccountId) await moveCash(tx, actor.companyId, adv.cashBankAccountId, toMicros(adv.disbursedAmount.toString()));
      await reverseJournal(tx, actor, 'DRIVER_ADVANCE', id, 'DISBURSE', 'REVERSE', reason.trim());
      const updated = await tx.driverAdvance.update({ where: { id }, data: { status: 'REVERSED', reversalReason: reason.trim() } });
      await recordActivity(tx, actor, 'DRIVER_ADVANCE', id, 'REVERSE', { fromStatus: 'DISBURSED', toStatus: 'REVERSED', note: reason.trim() });
      return updated;
    });
  }

  async advancePdf(id: string, actor: Actor, res: Response) {
    requirePermission(actor, 'advances.read');
    checkUuid(id);
    const adv = await this.db.driverAdvance.findFirst({ where: { id, companyId: actor.companyId }, include: { driver: true, trip: true } });
    if (!adv) throw new NotFoundException();
    requireBranch(actor, adv.branchId);
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const buf = generateVoucherPdf({
      company,
      title: 'DRIVER ADVANCE VOUCHER',
      voucherNumber: adv.advanceNumber,
      date: adv.paymentDate || adv.createdAt,
      partyLabel: 'Driver',
      partyName: `${adv.driver.name} (${adv.driver.code})`,
      rows: [
        ['Trip #', adv.trip.tripNumber],
        ['Status', adv.status],
        ['Requested Amount', `INR ${adv.requestedAmount}`],
        ['Approved Amount', `INR ${adv.approvedAmount || '0.00'}`],
        ['Disbursed Amount', `INR ${adv.disbursedAmount}`],
        ['Payment Method / Ref', `${adv.paymentMethod} / ${adv.paymentRef || '-'}`],
        ['Notes', adv.notes || '-']
      ],
      footerNote: 'Accounting Treatment: Recorded as Driver Advance Receivable (Asset); settled against verified Module 18 driver-paid expenses.'
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${adv.advanceNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }

  // --- Driver Settlements ---
  async listSettlements(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'settlements.read');
    const where: Prisma.DriverSettlementWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.driverId) { checkUuid(query.driverId); where.driverId = query.driverId; }
    if (query.tripId) { checkUuid(query.tripId); where.tripId = query.tripId; }
    if (query.status) where.status = query.status;
    const items = await this.db.driverSettlement.findMany({
      where,
      include: {
        trip: { select: { id: true, tripNumber: true, status: true } },
        driver: { select: { id: true, code: true, name: true } },
        transactions: { orderBy: { transactionDate: 'desc' } }
      },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    return { items, total: items.length };
  }

  async createSettlement(body: { tripId: string; driverId?: string; notes?: string }, actor: Actor) {
    requirePermission(actor, 'settlements.write');
    if (!body?.tripId) throw new BadRequestException('tripId is required');
    checkUuid(body.tripId);
    const trip = await this.db.trip.findFirst({ where: { id: body.tripId, companyId: actor.companyId }, include: { branch: true } });
    if (!trip) throw new BadRequestException('Invalid trip');
    requireBranch(actor, trip.branchId);
    const driverId = body.driverId || trip.driverId;
    if (!driverId) throw new BadRequestException('Driver is required');

    return this.db.$transaction(async tx => {
      await lockRows(tx, 'Trip', actor.companyId, [trip.id]);
      // Reconcile genuinely disbursed advances vs approved driver-paid Module 18 expenses (zero double-counting!)
      const advances = await tx.driverAdvance.findMany({ where: { companyId: actor.companyId, tripId: trip.id, driverId, status: 'DISBURSED' } });
      const expenses = await tx.tripExpense.findMany({ where: { companyId: actor.companyId, tripId: trip.id, driverId, paidBy: 'DRIVER', isEstimate: false, status: 'APPROVED' } });
      const previous = await tx.driverSettlement.findMany({ where: { companyId: actor.companyId, tripId: trip.id, driverId, status: { not: 'CANCELLED' } } });
      const open = previous.find(p => p.status !== 'SETTLED');
      if (open) throw new ConflictException(`Settlement ${open.settlementNumber} is still open for this trip and driver`);

      // Amounts covered by an earlier completed settlement must not be recovered or reimbursed again
      const totalAdvM = advances.reduce((s, a) => s + toMicros(a.disbursedAmount.toString()), 0n) - previous.reduce((s, p) => s + toMicros(p.totalAdvancesDisbursed.toString()), 0n);
      const totalExpM = expenses.reduce((s, e) => s + toMicros(e.totalAmount.toString()), 0n) - previous.reduce((s, p) => s + toMicros(p.totalApprovedExpenses.toString()), 0n);
      if (previous.length && totalAdvM === 0n && totalExpM === 0n) throw new ConflictException('All advances and expenses for this trip and driver are already settled');
      // netBalance > 0 => driver owes unspent cash back; netBalance < 0 => company owes reimbursement to driver
      const netM = totalAdvM - totalExpM;

      const seq = await nextDocumentNumber(tx, actor.companyId, 'SETTLEMENT', { branchId: trip.branchId, branchCode: trip.branch.code });
      const row = await tx.driverSettlement.create({
        data: {
          companyId: actor.companyId,
          branchId: trip.branchId,
          settlementNumber: seq.number,
          tripId: trip.id,
          driverId,
          totalAdvancesDisbursed: formatMoney(totalAdvM),
          totalApprovedExpenses: formatMoney(totalExpM),
          netBalance: formatMoney(netM),
          settledAmount: '0.00',
          outstandingBalance: formatMoney(netM),
          status: 'DRAFT',
          notes: body.notes || null,
          createdById: actor.id
        }
      });
      await recordActivity(tx, actor, 'DRIVER_SETTLEMENT', row.id, 'CREATE', { toStatus: 'DRAFT', note: `Advances ${formatMoney(totalAdvM)} - Driver Expenses ${formatMoney(totalExpM)} = Net ${formatMoney(netM)}` });
      return row;
    });
  }

  async approveSettlement(id: string, actor: Actor) {
    requirePermission(actor, 'settlements.approve');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'DriverSettlement', actor.companyId, [id]);
      const st = await tx.driverSettlement.findFirst({ where: { id, companyId: actor.companyId } });
      if (!st) throw new NotFoundException();
      requireBranch(actor, st.branchId);
      if (st.status !== 'DRAFT' && st.status !== 'DISPUTED') throw new BadRequestException(`Cannot approve settlement in status ${st.status}`);

      await assertMakerChecker(tx, actor.companyId, actor, st.createdById);
      const outM = toMicros(st.outstandingBalance.toString());
      const nextStatus = outM === 0n ? 'SETTLED' : 'APPROVED';
      const updated = await tx.driverSettlement.update({
        where: { id },
        data: { status: nextStatus, approvedById: actor.id, approvedAt: new Date() }
      });
      await recordActivity(tx, actor, 'DRIVER_SETTLEMENT', id, 'APPROVE', { fromStatus: st.status, toStatus: nextStatus, note: `Approved settlement (outstanding ${st.outstandingBalance})` });
      return updated;
    });
  }

  async recordSettlementTransaction(id: string, body: unknown, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'settlements.write');
    checkUuid(id);
    const d = parse(settlementTxSchema, body);
    return inTransaction(this.db, claim, async tx => {
      await lockRows(tx, 'DriverSettlement', actor.companyId, [id]);
      const st = await tx.driverSettlement.findFirst({ where: { id, companyId: actor.companyId } });
      if (!st) throw new NotFoundException();
      requireBranch(actor, st.branchId);
      if (!['APPROVED', 'PARTIALLY_SETTLED'].includes(st.status)) {
        throw new BadRequestException(`Settlement must be APPROVED before recording cash returns or reimbursements (current: ${st.status})`);
      }

      const amtM = toMicros(d.amount);
      const outM = toMicros(st.outstandingBalance.toString());
      const absOut = outM < 0n ? -outM : outM;
      if (amtM > absOut) throw new BadRequestException(`Transaction amount (${formatMoney(amtM)}) exceeds outstanding balance (${formatMoney(absOut)})`);
      if (d.transactionType === 'CASH_RETURNED' && outM <= 0n) throw new BadRequestException('No recoverable advance balance to return');
      if (d.transactionType === 'REIMBURSEMENT_PAID' && outM >= 0n) throw new BadRequestException('No reimbursement payable to driver');

      let cashCode = d.paymentMethod === 'CASH' ? '1100' : '1110';
      if (d.cashBankAccountId) {
        const acc = await tx.cashBankAccount.findFirst({ where: { id: d.cashBankAccountId, companyId: actor.companyId, active: true } });
        if (!acc) throw new BadRequestException('Invalid cash/bank account');
        cashCode = acc.ledgerAccountCode;
        const delta = d.transactionType === 'CASH_RETURNED' ? amtM : -amtM;
        await moveCash(tx, actor.companyId, acc.id, delta);
      }

      const txDate = d.transactionDate ? new Date(d.transactionDate) : new Date();
      const rec = await tx.driverSettlementTransaction.create({
        data: {
          settlementId: st.id,
          transactionType: d.transactionType,
          amount: formatMoney(amtM),
          paymentMethod: d.paymentMethod,
          cashBankAccountId: d.cashBankAccountId || null,
          paymentRef: d.paymentRef || null,
          transactionDate: txDate,
          notes: d.notes || null,
          recordedById: actor.id
        }
      });

      if (d.transactionType === 'CASH_RETURNED') {
        await postJournal(tx, actor, {
          entryDate: txDate,
          sourceType: 'DRIVER_SETTLEMENT',
          sourceId: rec.id,
          postingKey: 'CASH_RETURN',
          narration: `Driver returned unspent advance on ${st.settlementNumber}`,
          lines: [
            { accountCode: cashCode, debit: formatMoney(amtM), branchId: st.branchId, tripId: st.tripId, description: `Unspent advance returned` },
            { accountCode: '1300', credit: formatMoney(amtM), branchId: st.branchId, tripId: st.tripId, partyType: 'DRIVER', partyId: st.driverId, description: `Clear driver advance` }
          ]
        });
      } else if (d.transactionType === 'REIMBURSEMENT_PAID') {
        await postJournal(tx, actor, {
          entryDate: txDate,
          sourceType: 'DRIVER_SETTLEMENT',
          sourceId: rec.id,
          postingKey: 'REIMBURSE',
          narration: `Reimbursement paid to driver on ${st.settlementNumber}`,
          lines: [
            { accountCode: '1300', debit: formatMoney(amtM), branchId: st.branchId, tripId: st.tripId, partyType: 'DRIVER', partyId: st.driverId, description: `Driver reimbursement` },
            { accountCode: cashCode, credit: formatMoney(amtM), branchId: st.branchId, tripId: st.tripId, description: `Paid via ${d.paymentMethod}` }
          ]
        });
      }

      const newOutM = outM > 0n ? outM - amtM : outM + amtM;
      const newSettledM = toMicros(st.settledAmount.toString()) + amtM;
      const nextStatus = newOutM === 0n ? 'SETTLED' : 'PARTIALLY_SETTLED';

      const updated = await tx.driverSettlement.update({
        where: { id: st.id },
        data: { settledAmount: formatMoney(newSettledM), outstandingBalance: formatMoney(newOutM), status: nextStatus },
        include: { transactions: true }
      });
      await recordActivity(tx, actor, 'DRIVER_SETTLEMENT', st.id, d.transactionType, { fromStatus: st.status, toStatus: nextStatus, note: `Recorded ${d.transactionType} of ${formatMoney(amtM)}` });
      return updated;
    });
  }

  async settlementPdf(id: string, actor: Actor, res: Response) {
    requirePermission(actor, 'settlements.read');
    checkUuid(id);
    const st = await this.db.driverSettlement.findFirst({ where: { id, companyId: actor.companyId }, include: { driver: true, trip: true, transactions: true } });
    if (!st) throw new NotFoundException();
    requireBranch(actor, st.branchId);
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const netNum = Number(st.netBalance);
    const buf = generateVoucherPdf({
      company,
      title: 'DRIVER SETTLEMENT STATEMENT',
      voucherNumber: st.settlementNumber,
      date: st.createdAt,
      partyLabel: 'Driver',
      partyName: `${st.driver.name} (${st.driver.code})`,
      rows: [
        ['Trip #', st.trip.tripNumber],
        ['Status', st.status],
        ['Total Advances Disbursed', `INR ${st.totalAdvancesDisbursed}`],
        ['Total Approved Driver-Paid Expenses', `INR ${st.totalApprovedExpenses}`],
        ['Net Balance', `INR ${st.netBalance} (${netNum > 0 ? 'Recoverable from Driver' : netNum < 0 ? 'Reimbursable to Driver' : 'Balanced'})`],
        ['Settled So Far', `INR ${st.settledAmount}`],
        ['Outstanding Balance', `INR ${st.outstandingBalance}`]
      ]
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${st.settlementNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }
}

@Controller('api/driver-advances')
export class DriverAdvancesController {
  constructor(@Inject(DriversFinanceService) private service: DriversFinanceService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listAdvances(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.createAdvance(body, await actorFromRequest(this.db, req)); }
  @Patch(':id/approve') async approve(@Req() req: Request, @Param('id') id: string, @Body() body: any) { return this.service.approveAdvance(id, body || {}, await actorFromRequest(this.db, req)); }
  @Post(':id/disburse') async disburse(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `ADVANCE_DISBURSE:${id}`, req.headers['idempotency-key'], body, claim => this.service.disburseAdvance(id, body, actor, claim));
  }
  @Post(':id/reverse') async reverse(@Req() req: Request, @Param('id') id: string, @Body() body: { reason?: string }) { return this.service.reverseAdvance(id, body?.reason || '', await actorFromRequest(this.db, req)); }
  @Get(':id/pdf') async pdf(@Req() req: Request, @Param('id') id: string, @Res() res: Response) { return this.service.advancePdf(id, await actorFromRequest(this.db, req), res); }
}

@Controller('api/driver-settlements')
export class DriverSettlementsController {
  constructor(@Inject(DriversFinanceService) private service: DriversFinanceService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listSettlements(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: any) { return this.service.createSettlement(body, await actorFromRequest(this.db, req)); }
  @Patch(':id/approve') async approve(@Req() req: Request, @Param('id') id: string) { return this.service.approveSettlement(id, await actorFromRequest(this.db, req)); }
  @Post(':id/transactions') async tx(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `SETTLEMENT_TX:${id}`, req.headers['idempotency-key'], body, claim => this.service.recordSettlementTransaction(id, body, actor, claim));
  }
  @Get(':id/pdf') async pdf(@Req() req: Request, @Param('id') id: string, @Res() res: Response) { return this.service.settlementPdf(id, await actorFromRequest(this.db, req), res); }
}
