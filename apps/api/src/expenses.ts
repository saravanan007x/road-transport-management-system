import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { IdempotentClaim, inTransaction, lockRows, lockValue, moveCash, runIdempotent } from './idempotency';
import { formatMoney, mulMicros, toMicros } from './pricing';
import { assertMakerChecker, postJournal, reverseJournal } from './ledger';

const opt = (n = 500) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,4})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

export const EXPENSE_CATEGORIES = [
  'DIESEL', 'PETROL', 'CNG', 'TOLL', 'FASTAG', 'LOADING_UNLOADING',
  'PARKING', 'DRIVER_ALLOWANCE', 'PERMIT', 'VEHICLE_REPAIR',
  'ROUTE_EXPENSE', 'WEIGHBRIDGE', 'MISCELLANEOUS'
] as const;

const createExpenseSchema = z.object({
  tripId: z.string().uuid(),
  vehicleId: z.string().uuid().nullish(),
  driverId: z.string().uuid().nullish(),
  transporterId: z.string().uuid().nullish(),
  consignmentId: z.string().uuid().nullish(),
  category: z.enum(EXPENSE_CATEGORIES),
  isFuel: z.boolean().optional(),
  isEstimate: z.boolean().default(false),
  expenseDate: dt.optional(),
  paidBy: z.enum(['DRIVER', 'COMPANY_CASH', 'COMPANY_BANK', 'FUEL_CARD', 'VENDOR']),
  cashBankAccountId: z.string().uuid().nullish(),
  paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'UPI', 'FUEL_CARD', 'FASTAG', 'CREDIT']).default('CASH'),
  quantity: num.nullish(),
  unit: opt(30),
  unitPrice: num.nullish(),
  taxAmount: num.default(0),
  totalAmount: num.optional(),
  supplierName: opt(160),
  fuelStation: opt(160),
  odometerReading: z.number().int().min(0).max(99999999).nullish(),
  receiptRef: opt(80),
  notes: opt(1000)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

export function calculateFuelEfficiency(readings: Array<{ odometer: number; litres: number }>): {
  distanceKm: number | null;
  totalLitres: number;
  kmPerLitre: string | null;
  note: string;
} {
  const valid = readings.filter(r => r.odometer > 0 && r.litres > 0).sort((a, b) => a.odometer - b.odometer);
  const totalLitres = readings.reduce((s, r) => s + (r.litres > 0 ? r.litres : 0), 0);
  if (valid.length < 2) {
    return { distanceKm: null, totalLitres, kmPerLitre: null, note: 'Insufficient odometer readings (need at least 2 valid fuel fill readings)' };
  }
  const distanceKm = valid[valid.length - 1].odometer - valid[0].odometer;
  // Fuel consumed across the interval is the sum of fills after the initial baseline reading
  const intervalLitres = valid.slice(1).reduce((s, r) => s + r.litres, 0);
  if (distanceKm <= 0 || intervalLitres <= 0) {
    return { distanceKm: null, totalLitres, kmPerLitre: null, note: 'Odometer distance or fuel quantity is non-positive' };
  }
  return {
    distanceKm,
    totalLitres,
    kmPerLitre: (distanceKm / intervalLitres).toFixed(2),
    note: 'Calculated from actual verified odometer interval and fuel fill quantities'
  };
}

@Injectable()
export class ExpensesService {
  constructor(@Inject(Db) private db: Db) {}

  async list(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'expenses.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.TripExpenseWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.tripId) { checkUuid(query.tripId); where.tripId = query.tripId; }
    if (query.vehicleId) { checkUuid(query.vehicleId); where.vehicleId = query.vehicleId; }
    if (query.driverId) { checkUuid(query.driverId); where.driverId = query.driverId; }
    if (query.category) where.category = query.category;
    if (query.paidBy) where.paidBy = query.paidBy;
    if (query.status) where.status = query.status;
    if (query.isFuel === 'true' || query.isFuel === 'false') where.isFuel = query.isFuel === 'true';
    if (query.isEstimate === 'true' || query.isEstimate === 'false') where.isEstimate = query.isEstimate === 'true';
    if (query.fromDate || query.toDate) {
      where.expenseDate = { ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}), ...(query.toDate ? { lte: new Date(query.toDate) } : {}) };
    }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { expenseNumber: { contains: q, mode: 'insensitive' } },
        { supplierName: { contains: q, mode: 'insensitive' } },
        { fuelStation: { contains: q, mode: 'insensitive' } },
        { receiptRef: { contains: q, mode: 'insensitive' } }
      ];
    }

    const [items, total] = await Promise.all([
      this.db.tripExpense.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          trip: { select: { id: true, tripNumber: true, originCity: true, destinationCity: true } },
          vehicle: { select: { id: true, registrationNumber: true } },
          driver: { select: { id: true, name: true } },
          cashBankAccount: { select: { id: true, code: true, name: true } }
        },
        orderBy: { expenseDate: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.tripExpense.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async get(id: string, actor: Actor) {
    requirePermission(actor, 'expenses.read');
    checkUuid(id);
    const row = await this.db.tripExpense.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        branch: { select: { id: true, code: true, name: true } },
        trip: { select: { id: true, tripNumber: true, status: true } },
        vehicle: { select: { id: true, registrationNumber: true } },
        driver: { select: { id: true, name: true } },
        cashBankAccount: { select: { id: true, code: true, name: true } },
        documents: { select: { id: true, type: true, originalName: true, scanStatus: true, uploadedAt: true } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'EXPENSE', entityId: id }, orderBy: { createdAt: 'desc' }, take: 30 });
    return { ...row, activities };
  }

  async create(body: unknown, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'expenses.write');
    const d = parse(createExpenseSchema, body);
    const trip = await this.db.trip.findFirst({ where: { id: d.tripId, companyId: actor.companyId }, include: { branch: true } });
    if (!trip) throw new BadRequestException('Invalid trip');
    requireBranch(actor, trip.branchId);

    const isFuel = d.isFuel ?? ['DIESEL', 'PETROL', 'CNG'].includes(d.category);
    if (isFuel && (!d.quantity || !d.unitPrice)) {
      throw new BadRequestException('Fuel transactions require quantity and unit price');
    }

    const taxM = toMicros(d.taxAmount);
    let totalM: bigint;
    if (d.totalAmount !== undefined) {
      totalM = toMicros(d.totalAmount);
    } else if (d.quantity != null && d.unitPrice != null) {
      totalM = mulMicros(toMicros(d.quantity), toMicros(d.unitPrice)) + taxM;
    } else {
      throw new BadRequestException('Either totalAmount or quantity + unitPrice is required');
    }
    if (totalM <= 0n) throw new BadRequestException('Expense total must be greater than zero');
    if (taxM > totalM) throw new BadRequestException('Tax amount cannot exceed total amount');

    if (['COMPANY_CASH', 'COMPANY_BANK', 'FUEL_CARD'].includes(d.paidBy) && d.cashBankAccountId) {
      const acc = await this.db.cashBankAccount.findFirst({ where: { id: d.cashBankAccountId, companyId: actor.companyId, active: true } });
      if (!acc) throw new BadRequestException('Invalid cash/bank/fuel-card account');
    }

    return inTransaction(this.db, claim, async tx => {
      if (d.receiptRef?.trim()) {
        await lockValue(tx, `expense-receipt:${actor.companyId}:${d.receiptRef.trim()}`);
        const dup = await tx.tripExpense.findFirst({
          where: { companyId: actor.companyId, tripId: trip.id, receiptRef: d.receiptRef.trim(), status: { notIn: ['REJECTED', 'REVERSED'] } }
        });
        if (dup) throw new ConflictException(`Duplicate receipt reference "${d.receiptRef}" already recorded on expense ${dup.expenseNumber}`);
      }

      const expenseDate = d.expenseDate ? new Date(d.expenseDate) : new Date();
      const seq = await nextDocumentNumber(tx, actor.companyId, 'EXPENSE', { branchId: trip.branchId, branchCode: trip.branch.code, date: expenseDate });
      const row = await tx.tripExpense.create({
        data: {
          companyId: actor.companyId,
          branchId: trip.branchId,
          expenseNumber: seq.number,
          tripId: trip.id,
          vehicleId: d.vehicleId || trip.vehicleId || null,
          driverId: d.driverId || trip.driverId || null,
          transporterId: d.transporterId || trip.transporterId || null,
          consignmentId: d.consignmentId || null,
          category: d.category,
          isFuel,
          isEstimate: d.isEstimate,
          expenseDate,
          paidBy: d.paidBy,
          cashBankAccountId: d.cashBankAccountId || null,
          paymentMethod: d.paymentMethod,
          quantity: d.quantity != null ? String(d.quantity) : null,
          unit: d.unit || (isFuel ? 'LITRE' : null),
          unitPrice: d.unitPrice != null ? String(d.unitPrice) : null,
          taxAmount: formatMoney(taxM),
          totalAmount: formatMoney(totalM),
          supplierName: d.supplierName || null,
          fuelStation: d.fuelStation || null,
          odometerReading: d.odometerReading ?? null,
          receiptRef: d.receiptRef?.trim() || null,
          notes: d.notes || null,
          status: d.isEstimate ? 'DRAFT' : 'PENDING_APPROVAL',
          createdById: actor.id
        }
      });
      await recordActivity(tx, actor, 'EXPENSE', row.id, 'CREATE', { toStatus: row.status, note: `${d.isEstimate ? 'Estimated' : 'Actual'} ${d.category} expense ${formatMoney(totalM)} (${d.paidBy})` });
      return row;
    });
  }

  async approve(id: string, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'expenses.approve');
    await this.get(id, actor);
    return inTransaction(this.db, claim, async tx => {
      await lockRows(tx, 'TripExpense', actor.companyId, [id]);
      const exp = await tx.tripExpense.findUniqueOrThrow({ where: { id } });
      if (exp.isEstimate) throw new BadRequestException('Estimated expenses are for comparison only and are not posted as actual approved expenses');
      if (exp.status === 'APPROVED') return exp;
      if (!['DRAFT', 'PENDING_APPROVAL'].includes(exp.status)) throw new BadRequestException(`Cannot approve expense in status ${exp.status}`);

      await assertMakerChecker(tx, actor.companyId, actor, exp.createdById);
      const totalM = toMicros(exp.totalAmount.toString());
      const taxM = toMicros(exp.taxAmount.toString());
      const netM = totalM - taxM;

      let creditCode = '1100';
      let partyType: string | null = null;
      let partyId: string | null = null;
      if (exp.paidBy === 'DRIVER') {
        creditCode = '1300';
        partyType = 'DRIVER';
        partyId = exp.driverId;
      } else if (exp.paidBy === 'VENDOR') {
        creditCode = '2100';
        partyType = 'TRANSPORTER';
        partyId = exp.transporterId;
      } else if (exp.cashBankAccountId) {
        const acc = await tx.cashBankAccount.findUnique({ where: { id: exp.cashBankAccountId } });
        creditCode = acc?.ledgerAccountCode || (exp.paidBy === 'COMPANY_CASH' ? '1100' : '1110');
        await moveCash(tx, actor.companyId, exp.cashBankAccountId, -totalM);
      } else {
        creditCode = exp.paidBy === 'COMPANY_CASH' ? '1100' : '1110';
      }

      const lines = [
        { accountCode: '5100', debit: formatMoney(netM), branchId: exp.branchId, tripId: exp.tripId, description: `${exp.category} (${exp.expenseNumber})` },
        ...(taxM > 0n ? [{ accountCode: '1400', debit: formatMoney(taxM), branchId: exp.branchId, tripId: exp.tripId, description: `Input tax on ${exp.expenseNumber}` }] : []),
        { accountCode: creditCode, credit: formatMoney(totalM), branchId: exp.branchId, tripId: exp.tripId, partyType, partyId, description: `Paid by ${exp.paidBy}` }
      ];

      await postJournal(tx, actor, {
        entryDate: exp.expenseDate,
        sourceType: 'TRIP_EXPENSE',
        sourceId: exp.id,
        postingKey: 'APPROVE',
        narration: `Approved trip expense ${exp.expenseNumber} (${exp.category})`,
        lines
      });

      const updated = await tx.tripExpense.update({
        where: { id },
        data: { status: 'APPROVED', approvedById: actor.id, approvedAt: new Date() }
      });
      await recordActivity(tx, actor, 'EXPENSE', id, 'APPROVE', { fromStatus: exp.status, toStatus: 'APPROVED', note: `Approved and posted ${exp.totalAmount}` });
      return updated;
    });
  }

  async reject(id: string, reason: string, actor: Actor) {
    requirePermission(actor, 'expenses.approve');
    if (!reason?.trim()) throw new BadRequestException('Rejection reason is required');
    await this.get(id, actor);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'TripExpense', actor.companyId, [id]);
      const exp = await tx.tripExpense.findUniqueOrThrow({ where: { id } });
      if (!['DRAFT', 'PENDING_APPROVAL'].includes(exp.status)) throw new BadRequestException(`Cannot reject expense in status ${exp.status}`);

      const updated = await tx.tripExpense.update({ where: { id }, data: { status: 'REJECTED', rejectionReason: reason.trim() } });
      await recordActivity(tx, actor, 'EXPENSE', id, 'REJECT', { fromStatus: exp.status, toStatus: 'REJECTED', note: reason.trim() });
      return updated;
    });
  }

  async reverse(id: string, reason: string, actor: Actor) {
    requirePermission(actor, 'expenses.reverse');
    if (!reason?.trim()) throw new BadRequestException('Reversal reason is required');
    await this.get(id, actor);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'TripExpense', actor.companyId, [id]);
      const exp = await tx.tripExpense.findUniqueOrThrow({ where: { id } });
      if (exp.status !== 'APPROVED') throw new BadRequestException('Only APPROVED expenses can be reversed');

      if (exp.cashBankAccountId && ['COMPANY_CASH', 'COMPANY_BANK', 'FUEL_CARD'].includes(exp.paidBy)) {
        await moveCash(tx, actor.companyId, exp.cashBankAccountId, toMicros(exp.totalAmount.toString()));
      }
      await reverseJournal(tx, actor, 'TRIP_EXPENSE', id, 'APPROVE', 'REVERSE', reason.trim());
      const updated = await tx.tripExpense.update({ where: { id }, data: { status: 'REVERSED', reversalReason: reason.trim() } });
      await recordActivity(tx, actor, 'EXPENSE', id, 'REVERSE', { fromStatus: 'APPROVED', toStatus: 'REVERSED', note: reason.trim() });
      return updated;
    });
  }

  async fuelReport(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'expenses.read');
    const where: Prisma.TripExpenseWhereInput = { companyId: actor.companyId, isFuel: true, isEstimate: false, status: 'APPROVED', ...branchWhere(actor) };
    if (query.vehicleId) { checkUuid(query.vehicleId); where.vehicleId = query.vehicleId; }

    const rows = await this.db.tripExpense.findMany({
      where,
      include: { vehicle: { select: { id: true, registrationNumber: true, vehicleType: true } } },
      orderBy: [{ vehicleId: 'asc' }, { odometerReading: 'asc' }, { expenseDate: 'asc' }]
    });

    const byVehicle = new Map<string, { vehicle: any; totalCostM: bigint; readings: Array<{ odometer: number; litres: number }>; count: number }>();
    for (const r of rows) {
      const key = r.vehicleId || 'UNASSIGNED';
      const entry = byVehicle.get(key) || { vehicle: r.vehicle || { registrationNumber: 'Unassigned' }, totalCostM: 0n, readings: [], count: 0 };
      entry.totalCostM += toMicros(r.totalAmount.toString());
      entry.count++;
      entry.readings.push({ odometer: r.odometerReading || 0, litres: Number(r.quantity || 0) });
      byVehicle.set(key, entry);
    }

    return [...byVehicle.values()].map(v => ({
      vehicle: v.vehicle,
      transactionsCount: v.count,
      totalFuelCost: formatMoney(v.totalCostM),
      ...calculateFuelEfficiency(v.readings)
    }));
  }

  async tripComparison(tripId: string, actor: Actor) {
    requirePermission(actor, 'expenses.read');
    checkUuid(tripId);
    const trip = await this.db.trip.findFirst({ where: { id: tripId, companyId: actor.companyId } });
    if (!trip) throw new NotFoundException();
    requireBranch(actor, trip.branchId);
    const rows = await this.db.tripExpense.findMany({ where: { companyId: actor.companyId, tripId, status: { notIn: ['REJECTED', 'REVERSED'] } } });
    const estM = rows.filter(r => r.isEstimate).reduce((s, r) => s + toMicros(r.totalAmount.toString()), 0n);
    const actualApprovedM = rows.filter(r => !r.isEstimate && r.status === 'APPROVED').reduce((s, r) => s + toMicros(r.totalAmount.toString()), 0n);
    const actualPendingM = rows.filter(r => !r.isEstimate && r.status !== 'APPROVED').reduce((s, r) => s + toMicros(r.totalAmount.toString()), 0n);
    return {
      tripId,
      tripNumber: trip.tripNumber,
      estimatedTotal: formatMoney(estM),
      actualApprovedTotal: formatMoney(actualApprovedM),
      actualPendingTotal: formatMoney(actualPendingM),
      variance: formatMoney(actualApprovedM - estM)
    };
  }
}

@Controller('api/expenses')
export class ExpensesController {
  constructor(@Inject(ExpensesService) private service: ExpensesService, @Inject(Db) private db: Db) {}

  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.list(await actorFromRequest(this.db, req), q); }
  @Get('fuel-report') async fuelReport(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.fuelReport(await actorFromRequest(this.db, req), q); }
  @Get('trip-summary/:tripId') async tripSummary(@Req() req: Request, @Param('tripId') tripId: string) { return this.service.tripComparison(tripId, await actorFromRequest(this.db, req)); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, 'EXPENSE_CREATE', req.headers['idempotency-key'], body, claim => this.service.create(body, actor, claim));
  }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.get(id, await actorFromRequest(this.db, req)); }
  @Patch(':id/approve') async approve(@Req() req: Request, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `EXPENSE_APPROVE:${id}`, req.headers['idempotency-key'], null, claim => this.service.approve(id, actor, claim));
  }
  @Patch(':id/reject') async reject(@Req() req: Request, @Param('id') id: string, @Body() body: { reason?: string }) { return this.service.reject(id, body?.reason || '', await actorFromRequest(this.db, req)); }
  @Post(':id/reverse') async reverse(@Req() req: Request, @Param('id') id: string, @Body() body: { reason?: string }) { return this.service.reverse(id, body?.reason || '', await actorFromRequest(this.db, req)); }
}
