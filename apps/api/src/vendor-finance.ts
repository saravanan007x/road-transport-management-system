import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { lockRows } from './idempotency';
import { formatMoney, pctOf, toMicros } from './pricing';
import { assertMakerChecker, postJournal } from './ledger';
import { generateVoucherPdf } from './pdf';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 500) => z.string().trim().max(n).nullish();
const money = z.union([z.string().regex(/^\d{1,14}(\.\d{1,2})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const createHireSchema = z.object({
  tripId: z.string().uuid(),
  transporterId: z.string().uuid().optional(),
  rateCardId: z.string().uuid().nullish(),
  contractId: z.string().uuid().nullish(),
  pricingMethod: z.enum(['FIXED_TRIP', 'PER_KM', 'PER_KG', 'PER_TONNE', 'VEHICLE_BASED', 'CONTRACT']).default('FIXED_TRIP'),
  baseHireAmount: money,
  additionalCharges: money.default(0),
  detentionAmount: money.default(0),
  extraCharges: money.default(0),
  discountAmount: money.default(0),
  deductionAmount: money.default(0),
  deductionReason: opt(500),
  paymentTerms: opt(300)
});

const amendHireSchema = z.object({
  reason: text(500),
  baseHireAmount: money.optional(),
  additionalCharges: money.optional(),
  detentionAmount: money.optional(),
  extraCharges: money.optional(),
  discountAmount: money.optional(),
  deductionAmount: money.optional(),
  deductionReason: opt(500)
});

const createVendorBillSchema = z.object({
  branchId: z.string().uuid(),
  transporterId: z.string().uuid(),
  vendorInvoiceNumber: text(80),
  billDate: dt.optional(),
  dueDate: dt,
  taxRatePct: money.default(0),
  tdsRatePct: money.default(0),
  paymentTerms: opt(300),
  notes: opt(1000),
  lines: z.array(z.object({
    tripId: z.string().uuid().nullish(),
    hireAgreementId: z.string().uuid().nullish(),
    description: text(300),
    amount: money
  })).min(1).max(100)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

@Injectable()
export class VendorFinanceService {
  constructor(@Inject(Db) private db: Db) {}

  // --- Vehicle Hire Agreements ---
  async listHire(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'hire.read');
    const where: Prisma.VehicleHireAgreementWhereInput = { companyId: actor.companyId, ...(actor.allBranches ? {} : { branchId: { in: actor.branchIds } }) };
    if (query.transporterId) { checkUuid(query.transporterId); where.transporterId = query.transporterId; }
    if (query.status) where.status = query.status;
    const items = await this.db.vehicleHireAgreement.findMany({
      where,
      include: {
        trip: { select: { id: true, tripNumber: true, originCity: true, destinationCity: true, status: true } },
        transporter: { select: { id: true, code: true, legalName: true } },
        vehicle: { select: { id: true, registrationNumber: true } }
      },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    return { items, total: items.length };
  }

  async createHire(body: unknown, actor: Actor) {
    requirePermission(actor, 'hire.write');
    const d = parse(createHireSchema, body);
    const trip = await this.db.trip.findFirst({ where: { id: d.tripId, companyId: actor.companyId }, include: { branch: true } });
    if (!trip) throw new BadRequestException('Invalid trip');
    requireBranch(actor, trip.branchId);
    const transporterId = d.transporterId || trip.transporterId;
    if (!transporterId) throw new BadRequestException('Transporter is required for vehicle hire agreement');
    const transporter = await this.db.transporter.findFirst({ where: { id: transporterId, companyId: actor.companyId } });
    if (!transporter) throw new BadRequestException('Invalid transporter');

    const dedM = toMicros(d.deductionAmount);
    if (dedM > 0n && !d.deductionReason?.trim()) {
      throw new BadRequestException('Approved deduction reason is required when recording a deduction');
    }

    let rateSnap: Record<string, any> = { manual: true, baseHireAmount: formatMoney(toMicros(d.baseHireAmount)) };
    if (d.rateCardId) {
      const rc = await this.db.freightRateCard.findFirst({ where: { id: d.rateCardId, companyId: actor.companyId } });
      if (!rc) throw new BadRequestException('Invalid rate card');
      rateSnap = { id: rc.id, code: rc.code, name: rc.name, pricingMethod: rc.pricingMethod, baseRate: rc.baseRate.toString() };
    }

    const totalM =
      toMicros(d.baseHireAmount) +
      toMicros(d.additionalCharges) +
      toMicros(d.detentionAmount) +
      toMicros(d.extraCharges) -
      toMicros(d.discountAmount) -
      dedM;
    if (totalM < 0n) throw new BadRequestException('Agreed hire total cannot be negative');

    try {
      return await this.db.$transaction(async tx => {
        const seq = await nextDocumentNumber(tx, actor.companyId, 'HIRE_AGREEMENT', { branchId: trip.branchId, branchCode: trip.branch.code });
        const row = await tx.vehicleHireAgreement.create({
          data: {
            companyId: actor.companyId,
            branchId: trip.branchId,
            agreementNumber: seq.number,
            tripId: trip.id,
            transporterId: transporter.id,
            vehicleId: trip.vehicleId || null,
            rateCardId: d.rateCardId || trip.hiredRateCardId || null,
            contractId: d.contractId || trip.hiredContractId || null,
            pricingMethod: d.pricingMethod,
            baseHireAmount: formatMoney(toMicros(d.baseHireAmount)),
            additionalCharges: formatMoney(toMicros(d.additionalCharges)),
            detentionAmount: formatMoney(toMicros(d.detentionAmount)),
            extraCharges: formatMoney(toMicros(d.extraCharges)),
            discountAmount: formatMoney(toMicros(d.discountAmount)),
            deductionAmount: formatMoney(dedM),
            deductionReason: d.deductionReason || null,
            agreedTotal: formatMoney(totalM),
            paymentTerms: d.paymentTerms || transporter.paymentTerms || null,
            rateSnapshot: rateSnap as Prisma.InputJsonValue,
            status: 'DRAFT',
            createdById: actor.id
          }
        });
        await recordActivity(tx, actor, 'HIRE_AGREEMENT', row.id, 'CREATE', { toStatus: 'DRAFT', note: `Hire agreement ${row.agreementNumber} for ${trip.tripNumber}: ${row.agreedTotal}` });
        return row;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('A vehicle hire agreement already exists for this trip');
      }
      throw e;
    }
  }

  async amendHire(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'hire.write');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'VehicleHireAgreement', actor.companyId, [id]);
      const prior = await tx.vehicleHireAgreement.findFirst({ where: { id, companyId: actor.companyId } });
      if (!prior) throw new NotFoundException();
      requireBranch(actor, prior.branchId);
      if (prior.status === 'SETTLED' || prior.status === 'CANCELLED') throw new BadRequestException('Cannot amend settled or cancelled agreement');
      const d = parse(amendHireSchema, body);
      const baseM = toMicros(d.baseHireAmount ?? prior.baseHireAmount.toString());
      const addM = toMicros(d.additionalCharges ?? prior.additionalCharges.toString());
      const detM = toMicros(d.detentionAmount ?? prior.detentionAmount.toString());
      const extM = toMicros(d.extraCharges ?? prior.extraCharges.toString());
      const discM = toMicros(d.discountAmount ?? prior.discountAmount.toString());
      const dedM = toMicros(d.deductionAmount ?? prior.deductionAmount.toString());
      if (dedM > 0n && !(d.deductionReason || prior.deductionReason)) throw new BadRequestException('Deduction reason is required');
      const totalM = baseM + addM + detM + extM - discM - dedM;
      const history = [...(Array.isArray(prior.amendments) ? (prior.amendments as any[]) : []), { at: new Date().toISOString(), by: actor.name, reason: d.reason, previousTotal: prior.agreedTotal.toString(), newTotal: formatMoney(totalM) }];

      const updated = await tx.vehicleHireAgreement.update({
        where: { id },
        data: {
          baseHireAmount: formatMoney(baseM),
          additionalCharges: formatMoney(addM),
          detentionAmount: formatMoney(detM),
          extraCharges: formatMoney(extM),
          discountAmount: formatMoney(discM),
          deductionAmount: formatMoney(dedM),
          deductionReason: d.deductionReason ?? prior.deductionReason,
          agreedTotal: formatMoney(totalM),
          amendments: history as unknown as Prisma.InputJsonValue,
          status: 'DRAFT'
        }
      });
      await recordActivity(tx, actor, 'HIRE_AGREEMENT', id, 'AMEND', { note: d.reason });
      return updated;
    });
  }

  async approveHire(id: string, actor: Actor) {
    requirePermission(actor, 'hire.approve');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'VehicleHireAgreement', actor.companyId, [id]);
      const prior = await tx.vehicleHireAgreement.findFirst({ where: { id, companyId: actor.companyId } });
      if (!prior) throw new NotFoundException();
      requireBranch(actor, prior.branchId);
      if (['SETTLED', 'CANCELLED'].includes(prior.status)) throw new BadRequestException(`Cannot approve agreement in status ${prior.status}`);

      await assertMakerChecker(tx, actor.companyId, actor, prior.createdById);
      const updated = await tx.vehicleHireAgreement.update({ where: { id }, data: { status: 'APPROVED', approvedById: actor.id, approvedAt: new Date() } });
      await recordActivity(tx, actor, 'HIRE_AGREEMENT', id, 'APPROVE', { fromStatus: prior.status, toStatus: 'APPROVED' });
      return updated;
    });
  }

  // --- Vendor Bills ---
  async listBills(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'vendor_bills.read');
    const where: Prisma.VendorBillWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.transporterId) { checkUuid(query.transporterId); where.transporterId = query.transporterId; }
    if (query.status) where.status = query.status;
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [{ billNumber: { contains: q, mode: 'insensitive' } }, { vendorInvoiceNumber: { contains: q, mode: 'insensitive' } }];
    }
    const items = await this.db.vendorBill.findMany({
      where,
      include: {
        transporter: { select: { id: true, code: true, legalName: true } },
        lines: { include: { trip: { select: { id: true, tripNumber: true } } } }
      },
      orderBy: { billDate: 'desc' },
      take: 100
    });
    return { items, total: items.length };
  }

  async createBill(body: unknown, actor: Actor) {
    requirePermission(actor, 'vendor_bills.write');
    const d = parse(createVendorBillSchema, body);
    const branch = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } });
    if (!branch) throw new BadRequestException('Invalid branch');
    requireBranch(actor, branch.id);
    const tr = await this.db.transporter.findFirst({ where: { id: d.transporterId, companyId: actor.companyId } });
    if (!tr) throw new BadRequestException('Invalid transporter');

    // Strict tenant validation for every referenced trip and hire agreement
    const refTrips = [...new Set(d.lines.map(l => l.tripId).filter(Boolean) as string[])];
    if (refTrips.length) {
      const cnt = await this.db.trip.count({ where: { id: { in: refTrips }, companyId: actor.companyId } });
      if (cnt !== refTrips.length) throw new BadRequestException('Invalid trip reference in vendor bill lines');
    }
    const refHires = [...new Set(d.lines.map(l => l.hireAgreementId).filter(Boolean) as string[])];
    if (refHires.length) {
      const cnt = await this.db.vehicleHireAgreement.count({ where: { id: { in: refHires }, companyId: actor.companyId } });
      if (cnt !== refHires.length) throw new BadRequestException('Invalid hire agreement reference in vendor bill lines');
    }

    const subtotalM = d.lines.reduce((s, l) => s + toMicros(l.amount), 0n);
    const taxRateM = toMicros(d.taxRatePct);
    const tdsRateM = toMicros(d.tdsRatePct);
    const taxM = taxRateM > 0n ? pctOf(subtotalM, taxRateM) : 0n;
    const tdsM = tdsRateM > 0n ? pctOf(subtotalM, tdsRateM) : 0n;
    const netPayableM = subtotalM + taxM - tdsM;
    if (netPayableM <= 0n) throw new BadRequestException('Vendor bill net payable must be positive');

    try {
      return await this.db.$transaction(async tx => {
        // Prevent duplicate vendor payable for the same hire agreement
        const hireIds = d.lines.map(l => l.hireAgreementId).filter(Boolean) as string[];
        if (hireIds.length) {
          await lockRows(tx, 'VehicleHireAgreement', actor.companyId, hireIds);
          const alreadyBilled = await tx.vendorBillLine.findFirst({
            where: { hireAgreementId: { in: hireIds }, vendorBill: { companyId: actor.companyId, status: { not: 'CANCELLED' } } }
          });
          if (alreadyBilled) throw new ConflictException('One or more vehicle hire agreements are already billed on an active vendor bill');
        }

        const billDate = d.billDate ? new Date(d.billDate) : new Date();
        const seq = await nextDocumentNumber(tx, actor.companyId, 'VENDOR_BILL', { branchId: branch.id, branchCode: branch.code, date: billDate });
        const row = await tx.vendorBill.create({
          data: {
            companyId: actor.companyId,
            branchId: branch.id,
            billNumber: seq.number,
            vendorInvoiceNumber: d.vendorInvoiceNumber,
            transporterId: tr.id,
            billDate,
            dueDate: new Date(d.dueDate),
            subtotalAmount: formatMoney(subtotalM),
            taxRatePct: formatMoney(taxRateM),
            taxAmount: formatMoney(taxM),
            tdsRatePct: formatMoney(tdsRateM),
            tdsAmount: formatMoney(tdsM),
            netPayable: formatMoney(netPayableM),
            paidAmount: '0.00',
            balanceAmount: formatMoney(netPayableM),
            paymentTerms: d.paymentTerms || tr.paymentTerms || null,
            notes: d.notes || null,
            status: 'PENDING_APPROVAL',
            createdById: actor.id,
            lines: {
              create: d.lines.map(l => ({
                tripId: l.tripId || null,
                hireAgreementId: l.hireAgreementId || null,
                description: l.description,
                amount: formatMoney(toMicros(l.amount))
              }))
            }
          },
          include: { lines: true }
        });
        await recordActivity(tx, actor, 'VENDOR_BILL', row.id, 'CREATE', { toStatus: 'PENDING_APPROVAL', note: `Recorded vendor bill ${d.vendorInvoiceNumber} for ${formatMoney(netPayableM)}` });
        return row;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`Duplicate vendor invoice number "${d.vendorInvoiceNumber}" for this transporter`);
      }
      throw e;
    }
  }

  async approveBill(id: string, actor: Actor) {
    requirePermission(actor, 'vendor_bills.approve');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'VendorBill', actor.companyId, [id]);
      const bill = await tx.vendorBill.findFirst({ where: { id, companyId: actor.companyId }, include: { lines: true } });
      if (!bill) throw new NotFoundException();
      requireBranch(actor, bill.branchId);
      if (bill.status === 'APPROVED') return bill;
      if (!['DRAFT', 'PENDING_APPROVAL', 'DISPUTED'].includes(bill.status)) throw new BadRequestException(`Cannot approve bill in status ${bill.status}`);

      await assertMakerChecker(tx, actor.companyId, actor, bill.createdById);
      const subM = toMicros(bill.subtotalAmount.toString());
      const taxM = toMicros(bill.taxAmount.toString());
      const tdsM = toMicros(bill.tdsAmount.toString());
      const netM = toMicros(bill.netPayable.toString());

      await postJournal(tx, actor, {
        entryDate: bill.billDate,
        sourceType: 'VENDOR_BILL',
        sourceId: bill.id,
        postingKey: 'APPROVE',
        narration: `Approved vendor bill ${bill.billNumber} (Inv ${bill.vendorInvoiceNumber})`,
        lines: [
          { accountCode: '5200', debit: formatMoney(subM), branchId: bill.branchId, tripId: bill.lines[0]?.tripId || null, description: `Vehicle hire bill ${bill.billNumber}` },
          ...(taxM > 0n ? [{ accountCode: '1400', debit: formatMoney(taxM), branchId: bill.branchId, description: `Input tax on ${bill.billNumber}` }] : []),
          ...(tdsM > 0n ? [{ accountCode: '2500', credit: formatMoney(tdsM), branchId: bill.branchId, description: `TDS withheld on ${bill.billNumber}` }] : []),
          { accountCode: '2100', credit: formatMoney(netM), branchId: bill.branchId, partyType: 'TRANSPORTER', partyId: bill.transporterId, description: `Payable to transporter` }
        ]
      });

      // A disputed bill may already have payments against it
      const nextStatus = toMicros(bill.balanceAmount.toString()) === 0n ? 'PAID' : toMicros(bill.paidAmount.toString()) > 0n ? 'PARTIALLY_PAID' : 'APPROVED';
      const updated = await tx.vendorBill.update({ where: { id }, data: { status: nextStatus, approvedById: actor.id, approvedAt: new Date() } });
      await recordActivity(tx, actor, 'VENDOR_BILL', id, 'APPROVE', { fromStatus: bill.status, toStatus: nextStatus, note: `Approved net payable ${bill.netPayable}` });
      return updated;
    });
  }

  async disputeBill(id: string, reason: string, actor: Actor) {
    requirePermission(actor, 'vendor_bills.write');
    if (!reason?.trim()) throw new BadRequestException('Dispute reason is required');
    checkUuid(id);
    const bill = await this.db.vendorBill.findFirst({ where: { id, companyId: actor.companyId } });
    if (!bill) throw new NotFoundException();
    requireBranch(actor, bill.branchId);
    return this.db.vendorBill.update({ where: { id }, data: { status: 'DISPUTED', disputeReason: reason.trim() } });
  }

  async billPdf(id: string, actor: Actor, res: Response) {
    requirePermission(actor, 'vendor_bills.read');
    checkUuid(id);
    const bill = await this.db.vendorBill.findFirst({ where: { id, companyId: actor.companyId }, include: { transporter: true, lines: { include: { trip: true } } } });
    if (!bill) throw new NotFoundException();
    requireBranch(actor, bill.branchId);
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const buf = generateVoucherPdf({
      company,
      title: 'TRANSPORTER SETTLEMENT STATEMENT',
      voucherNumber: bill.billNumber,
      date: bill.billDate,
      partyLabel: 'Transporter',
      partyName: `${bill.transporter.legalName} (${bill.transporter.code})`,
      rows: [
        ['Vendor Invoice #', bill.vendorInvoiceNumber],
        ['Status / Due Date', `${bill.status} / ${bill.dueDate.toISOString().slice(0, 10)}`],
        ...bill.lines.map((l, i): [string, string] => [`Line ${i + 1}`, `${l.description}${l.trip ? ` [${l.trip.tripNumber}]` : ''} — INR ${l.amount}`]),
        ['Subtotal', `INR ${bill.subtotalAmount}`],
        ['Tax / TDS', `+INR ${bill.taxAmount} / -INR ${bill.tdsAmount}`],
        ['Net Payable', `INR ${bill.netPayable}`],
        ['Paid / Balance', `INR ${bill.paidAmount} / INR ${bill.balanceAmount}`]
      ]
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${bill.billNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }

  async payablesAging(actor: Actor) {
    requirePermission(actor, 'finance.reports');
    const bills = await this.db.vendorBill.findMany({
      where: { companyId: actor.companyId, ...branchWhere(actor), status: { in: ['APPROVED', 'PARTIALLY_PAID'] } },
      include: { transporter: { select: { id: true, code: true, legalName: true } } }
    });
    const now = Date.now();
    const buckets = { current: 0n, d1_30: 0n, d31_60: 0n, d61_90: 0n, d90Plus: 0n, total: 0n };
    for (const b of bills) {
      const bal = toMicros(b.balanceAmount.toString());
      buckets.total += bal;
      const overdueDays = Math.floor((now - b.dueDate.getTime()) / 86400000);
      if (overdueDays <= 0) buckets.current += bal;
      else if (overdueDays <= 30) buckets.d1_30 += bal;
      else if (overdueDays <= 60) buckets.d31_60 += bal;
      else if (overdueDays <= 90) buckets.d61_90 += bal;
      else buckets.d90Plus += bal;
    }
    return {
      summary: {
        current: formatMoney(buckets.current),
        days1To30: formatMoney(buckets.d1_30),
        days31To60: formatMoney(buckets.d31_60),
        days61To90: formatMoney(buckets.d61_90),
        days90Plus: formatMoney(buckets.d90Plus),
        totalOutstanding: formatMoney(buckets.total)
      },
      bills
    };
  }
}

@Controller('api/vehicle-hire')
export class VehicleHireController {
  constructor(@Inject(VendorFinanceService) private service: VendorFinanceService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listHire(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.createHire(body, await actorFromRequest(this.db, req)); }
  @Patch(':id/amend') async amend(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.amendHire(id, body, await actorFromRequest(this.db, req)); }
  @Patch(':id/approve') async approve(@Req() req: Request, @Param('id') id: string) { return this.service.approveHire(id, await actorFromRequest(this.db, req)); }
}

@Controller('api/vendor-bills')
export class VendorBillsController {
  constructor(@Inject(VendorFinanceService) private service: VendorFinanceService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listBills(await actorFromRequest(this.db, req), q); }
  @Get('aging') async aging(@Req() req: Request) { return this.service.payablesAging(await actorFromRequest(this.db, req)); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.createBill(body, await actorFromRequest(this.db, req)); }
  @Patch(':id/approve') async approve(@Req() req: Request, @Param('id') id: string) { return this.service.approveBill(id, await actorFromRequest(this.db, req)); }
  @Patch(':id/dispute') async dispute(@Req() req: Request, @Param('id') id: string, @Body() body: { reason?: string }) { return this.service.disputeBill(id, body?.reason || '', await actorFromRequest(this.db, req)); }
  @Get(':id/pdf') async pdf(@Req() req: Request, @Param('id') id: string, @Res() res: Response) { return this.service.billPdf(id, await actorFromRequest(this.db, req), res); }
}
