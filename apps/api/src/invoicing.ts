import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { DocType, nextDocumentNumber, recordActivity } from './sequences';
import { IdempotentClaim, inTransaction, lockRows, runIdempotent } from './idempotency';
import { formatMoney, pctOf, toMicros } from './pricing';
import { assertMakerChecker, postJournal, reverseJournal } from './ledger';
import { generateInvoicePdf } from './pdf';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 500) => z.string().trim().max(n).nullish();
const money = z.union([z.string().regex(/^\d{1,14}(\.\d{1,2})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const invoiceLineSchema = z.object({
  bookingId: z.string().uuid().nullish(),
  consignmentId: z.string().uuid().nullish(),
  tripId: z.string().uuid().nullish(),
  lrNumber: opt(80),
  description: text(300),
  baseFreight: money,
  additionalCharges: money.default(0),
  discountAmount: money.default(0)
});

const createInvoiceSchema = z.object({
  branchId: z.string().uuid(),
  customerId: z.string().uuid(),
  invoiceType: z.enum(['TAX_INVOICE', 'PRO_FORMA', 'CREDIT_NOTE', 'DEBIT_NOTE']).default('TAX_INVOICE'),
  billingScope: z.enum(['BOOKING', 'CONSIGNMENT', 'TRIP', 'CONSOLIDATED']).default('BOOKING'),
  originalInvoiceId: z.string().uuid().nullish(),
  invoiceDate: dt.optional(),
  dueDate: dt,
  freightPaymentMode: z.enum(['PAID', 'TO_PAY', 'TO_BE_BILLED']).nullish(),
  taxProfileCode: opt(40),
  taxTreatment: z.enum(['FORWARD_CHARGE', 'REVERSE_CHARGE', 'EXEMPT', 'NIL_RATED', 'NON_GST']).default('FORWARD_CHARGE'),
  taxRatePct: money.default(0),
  sacCode: opt(20),
  placeOfSupply: opt(100),
  advanceApplied: money.default(0),
  notes: opt(1000),
  lines: z.array(invoiceLineSchema).min(1).max(200)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

export function computeInvoiceTotals(input: {
  lines: Array<{ baseFreight: string | number; additionalCharges?: string | number; discountAmount?: string | number }>;
  taxTreatment: string;
  taxRatePct: string | number;
  advanceApplied?: string | number;
}) {
  let subtotalM = 0n;
  let discountM = 0n;
  const computedLines = input.lines.map(l => {
    const baseM = toMicros(l.baseFreight);
    const addM = toMicros(l.additionalCharges ?? 0);
    const discM = toMicros(l.discountAmount ?? 0);
    const lineGross = baseM + addM;
    const clampedDisc = discM > lineGross ? lineGross : discM;
    const lineTotal = lineGross - clampedDisc;
    subtotalM += lineGross;
    discountM += clampedDisc;
    return { baseM, addM, discM: clampedDisc, lineTotal };
  });

  const taxableM = subtotalM - discountM;
  const rateM = toMicros(input.taxRatePct);
  // Only FORWARD_CHARGE adds tax onto invoice total; REVERSE_CHARGE / EXEMPT / NIL_RATED / NON_GST record 0 output tax
  const taxM = input.taxTreatment === 'FORWARD_CHARGE' && rateM > 0n ? pctOf(taxableM, rateM) : 0n;
  const grossInvoiceM = taxableM + taxM;
  const advM = toMicros(input.advanceApplied ?? 0);
  if (advM > grossInvoiceM) throw new BadRequestException('Advance applied cannot exceed invoice total');
  const balanceM = grossInvoiceM - advM;

  return {
    computedLines,
    subtotalAmount: formatMoney(subtotalM),
    discountAmount: formatMoney(discountM),
    taxableAmount: formatMoney(taxableM),
    taxRatePct: formatMoney(rateM),
    taxAmount: formatMoney(taxM),
    advanceApplied: formatMoney(advM),
    totalAmount: formatMoney(grossInvoiceM),
    balanceAmount: formatMoney(balanceM)
  };
}

@Injectable()
export class InvoicingService {
  constructor(@Inject(Db) private db: Db) {}

  async list(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'invoices.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.FreightInvoiceWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.customerId) { checkUuid(query.customerId); where.customerId = query.customerId; }
    if (query.invoiceType) where.invoiceType = query.invoiceType;
    if (query.status) where.status = query.status;
    if (query.overdueOnly === 'true') {
      where.dueDate = { lt: new Date() };
      where.status = { in: ['FINALIZED', 'PARTIALLY_PAID'] };
    }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { invoiceNumber: { contains: q, mode: 'insensitive' } },
        { customer: { displayName: { contains: q, mode: 'insensitive' } } }
      ];
    }
    const [items, total] = await Promise.all([
      this.db.freightInvoice.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          customer: { select: { id: true, code: true, displayName: true, gstin: true } },
          _count: { select: { lines: true, allocations: true } }
        },
        orderBy: { invoiceDate: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.freightInvoice.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async get(id: string, actor: Actor) {
    requirePermission(actor, 'invoices.read');
    checkUuid(id);
    const row = await this.db.freightInvoice.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        branch: { select: { id: true, code: true, name: true } },
        customer: { select: { id: true, code: true, displayName: true, legalName: true, gstin: true } },
        lines: true,
        allocations: { include: { payment: { select: { id: true, voucherNumber: true, paymentDate: true, paymentMethod: true } } } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'INVOICE', entityId: id }, orderBy: { createdAt: 'desc' }, take: 40 });
    return { ...row, activities };
  }

  private async checkBillingPolicy(tx: Prisma.TransactionClient, companyId: string, lines: Array<{ consignmentId?: string | null; tripId?: string | null }>) {
    const company = await tx.company.findUnique({ where: { id: companyId }, select: { preferences: true } });
    const prefs = (company?.preferences || {}) as Record<string, any>;
    const trigger = prefs.billingTrigger || 'BEFORE_DISPATCH';
    if (trigger === 'BEFORE_DISPATCH') return;

    const cnIds = lines.map(l => l.consignmentId).filter(Boolean) as string[];
    if (!cnIds.length) return;

    const consignments = await tx.consignment.findMany({
      where: { id: { in: cnIds }, companyId },
      include: { deliveries: true }
    });
    for (const cn of consignments) {
      if (trigger === 'AFTER_DISPATCH' && ['DRAFT', 'READY', 'AWAITING_VEHICLE_ALLOCATION', 'ALLOCATED', 'LOADED'].includes(cn.status)) {
        throw new BadRequestException(`Billing policy requires dispatch before invoicing consignment ${cn.consignmentNumber}`);
      }
      if (trigger === 'AFTER_DELIVERY' && !['DELIVERED', 'PARTIALLY_DELIVERED'].includes(cn.status)) {
        throw new BadRequestException(`Billing policy requires delivery confirmation before invoicing consignment ${cn.consignmentNumber}`);
      }
      if (trigger === 'AFTER_POD' && !cn.deliveries.some(d => d.podStatus === 'VERIFIED')) {
        throw new BadRequestException(`Billing policy requires verified POD before invoicing consignment ${cn.consignmentNumber}`);
      }
    }
  }

  async create(body: unknown, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'invoices.write');
    const d = parse(createInvoiceSchema, body);
    const branch = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } });
    if (!branch) throw new BadRequestException('Invalid branch');
    requireBranch(actor, branch.id);
    const customer = await this.db.customer.findFirst({ where: { id: d.customerId, companyId: actor.companyId } });
    if (!customer) throw new BadRequestException('Invalid customer');

    if (['CREDIT_NOTE', 'DEBIT_NOTE'].includes(d.invoiceType) && !d.originalInvoiceId) {
      throw new BadRequestException(`${d.invoiceType} must reference an originalInvoiceId`);
    }
    if (d.originalInvoiceId) {
      const orig = await this.db.freightInvoice.findFirst({ where: { id: d.originalInvoiceId, companyId: actor.companyId } });
      if (!orig) throw new BadRequestException('Invalid original invoice reference');
    }

    // Strict tenant ownership validation for all line references (blocks cross-tenant ID injection)
    const refBookingIds = [...new Set(d.lines.map(l => l.bookingId).filter(Boolean) as string[])];
    if (refBookingIds.length) {
      const cnt = await this.db.booking.count({ where: { id: { in: refBookingIds }, companyId: actor.companyId } });
      if (cnt !== refBookingIds.length) throw new BadRequestException('Invalid booking reference in invoice lines');
    }
    const refCnIds = [...new Set(d.lines.map(l => l.consignmentId).filter(Boolean) as string[])];
    if (refCnIds.length) {
      const cnt = await this.db.consignment.count({ where: { id: { in: refCnIds }, companyId: actor.companyId } });
      if (cnt !== refCnIds.length) throw new BadRequestException('Invalid consignment reference in invoice lines');
    }
    const refTripIds = [...new Set(d.lines.map(l => l.tripId).filter(Boolean) as string[])];
    if (refTripIds.length) {
      const cnt = await this.db.trip.count({ where: { id: { in: refTripIds }, companyId: actor.companyId } });
      if (cnt !== refTripIds.length) throw new BadRequestException('Invalid trip reference in invoice lines');
    }

    const totals = computeInvoiceTotals({ lines: d.lines, taxTreatment: d.taxTreatment, taxRatePct: d.taxRatePct, advanceApplied: d.advanceApplied });
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const primaryBank = await this.db.cashBankAccount.findFirst({ where: { companyId: actor.companyId, accountType: 'BANK', active: true } });

    const docType: DocType = d.invoiceType === 'PRO_FORMA' ? 'PRO_FORMA' : d.invoiceType === 'CREDIT_NOTE' ? 'CREDIT_NOTE' : d.invoiceType === 'DEBIT_NOTE' ? 'DEBIT_NOTE' : 'INVOICE';
    const invDate = d.invoiceDate ? new Date(d.invoiceDate) : new Date();

    return inTransaction(this.db, claim, async tx => {
      // Prevent duplicate invoicing of the same booking or consignment on active TAX_INVOICEs
      if (d.invoiceType === 'TAX_INVOICE') {
        await lockRows(tx, 'Booking', actor.companyId, refBookingIds);
        await lockRows(tx, 'Consignment', actor.companyId, refCnIds);
        const cnIds = d.lines.map(l => l.consignmentId).filter(Boolean) as string[];
        if (cnIds.length) {
          const dupCn = await tx.freightInvoiceLine.findFirst({
            where: { consignmentId: { in: cnIds }, invoice: { companyId: actor.companyId, invoiceType: 'TAX_INVOICE', status: { not: 'CANCELLED' } } },
            include: { invoice: { select: { invoiceNumber: true } } }
          });
          if (dupCn) throw new ConflictException(`Consignment already invoiced on ${dupCn.invoice.invoiceNumber}`);
        }
        const bkgIds = d.lines.filter(l => l.bookingId && !l.consignmentId).map(l => l.bookingId!) as string[];
        if (bkgIds.length) {
          const dupBkg = await tx.freightInvoiceLine.findFirst({
            where: { bookingId: { in: bkgIds }, consignmentId: null, invoice: { companyId: actor.companyId, invoiceType: 'TAX_INVOICE', status: { not: 'CANCELLED' } } },
            include: { invoice: { select: { invoiceNumber: true } } }
          });
          if (dupBkg) throw new ConflictException(`Booking already invoiced on ${dupBkg.invoice.invoiceNumber}`);
        }
      }

      if (d.invoiceType === 'TAX_INVOICE') {
        await this.checkBillingPolicy(tx, actor.companyId, d.lines);
      }
      const seq = await nextDocumentNumber(tx, actor.companyId, docType, { branchId: branch.id, branchCode: branch.code, date: invDate });
      const row = await tx.freightInvoice.create({
        data: {
          companyId: actor.companyId,
          branchId: branch.id,
          invoiceNumber: seq.number,
          invoiceType: d.invoiceType,
          billingScope: d.billingScope,
          customerId: customer.id,
          originalInvoiceId: d.originalInvoiceId || null,
          invoiceDate: invDate,
          dueDate: new Date(d.dueDate),
          freightPaymentMode: d.freightPaymentMode || null,
          taxProfileCode: d.taxProfileCode || null,
          taxTreatment: d.taxTreatment,
          taxRatePct: totals.taxRatePct,
          sacCode: d.sacCode || null,
          placeOfSupply: d.placeOfSupply || null,
          supplierGstin: company.gstin || null,
          customerGstin: customer.gstin || null,
          subtotalAmount: totals.subtotalAmount,
          discountAmount: totals.discountAmount,
          taxableAmount: totals.taxableAmount,
          taxAmount: totals.taxAmount,
          advanceApplied: totals.advanceApplied,
          totalAmount: totals.totalAmount,
          paidAmount: totals.advanceApplied,
          balanceAmount: totals.balanceAmount,
          taxSnapshot: { taxTreatment: d.taxTreatment, taxRatePct: totals.taxRatePct, sacCode: d.sacCode || null, placeOfSupply: d.placeOfSupply || null, taxProfileCode: d.taxProfileCode || null } as Prisma.InputJsonValue,
          customerSnapshot: { id: customer.id, code: customer.code, legalName: customer.legalName, displayName: customer.displayName, gstin: customer.gstin } as Prisma.InputJsonValue,
          bankDetailsSnapshot: primaryBank ? { bankName: primaryBank.bankName, accountNumber: primaryBank.accountNumber, ifscCode: primaryBank.ifscCode } : {},
          eInvoiceStatus: d.invoiceType === 'TAX_INVOICE' && company.gstin ? 'PENDING_INTEGRATION' : 'NOT_APPLICABLE',
          notes: d.notes || null,
          status: 'DRAFT',
          createdById: actor.id,
          lines: {
            create: d.lines.map((l, i) => ({
              bookingId: l.bookingId || null,
              consignmentId: l.consignmentId || null,
              tripId: l.tripId || null,
              lrNumber: l.lrNumber || null,
              description: l.description,
              baseFreight: formatMoney(totals.computedLines[i].baseM),
              additionalCharges: formatMoney(totals.computedLines[i].addM),
              discountAmount: formatMoney(totals.computedLines[i].discM),
              lineTotal: formatMoney(totals.computedLines[i].lineTotal)
            }))
          }
        },
        include: { lines: true }
      });
      await recordActivity(tx, actor, 'INVOICE', row.id, 'CREATE', { toStatus: 'DRAFT', note: `Created ${d.invoiceType} ${row.invoiceNumber} for ${row.totalAmount}` });
      return row;
    });
  }

  async finalize(id: string, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'invoices.finalize');
    await this.get(id, actor);
    return inTransaction(this.db, claim, async tx => {
      await lockRows(tx, 'FreightInvoice', actor.companyId, [id]);
      const inv = await tx.freightInvoice.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      if (inv.status === 'FINALIZED' || inv.status === 'PAID') return inv;
      if (!['DRAFT', 'PENDING_APPROVAL'].includes(inv.status)) throw new BadRequestException(`Cannot finalize invoice in status ${inv.status}`);

      await assertMakerChecker(tx, actor.companyId, actor, inv.createdById);
      if (inv.invoiceType === 'TAX_INVOICE') {
        await this.checkBillingPolicy(tx, actor.companyId, inv.lines);
      }

      const taxableM = toMicros(inv.taxableAmount.toString());
      const taxM = toMicros(inv.taxAmount.toString());
      const totalM = toMicros(inv.totalAmount.toString());
      const advM = toMicros(inv.advanceApplied.toString());

      // PRO_FORMA does not post to the accounting ledger
      if (inv.invoiceType === 'TAX_INVOICE' || inv.invoiceType === 'DEBIT_NOTE') {
        await postJournal(tx, actor, {
          entryDate: inv.invoiceDate,
          sourceType: 'FREIGHT_INVOICE',
          sourceId: inv.id,
          postingKey: 'FINALIZE',
          narration: `Finalized ${inv.invoiceType} ${inv.invoiceNumber}`,
          lines: [
            { accountCode: '1200', debit: formatMoney(totalM - advM), branchId: inv.branchId, tripId: inv.lines[0]?.tripId || null, partyType: 'CUSTOMER', partyId: inv.customerId, description: `Receivable on ${inv.invoiceNumber}` },
            ...(advM > 0n ? [{ accountCode: '2300', debit: formatMoney(advM), branchId: inv.branchId, partyType: 'CUSTOMER', partyId: inv.customerId, description: `Customer advance applied` }] : []),
            { accountCode: '4100', credit: formatMoney(taxableM), branchId: inv.branchId, tripId: inv.lines[0]?.tripId || null, description: `Freight revenue ${inv.invoiceNumber}` },
            ...(taxM > 0n ? [{ accountCode: '2400', credit: formatMoney(taxM), branchId: inv.branchId, description: `Output tax (${inv.taxTreatment})` }] : [])
          ]
        });
      } else if (inv.invoiceType === 'CREDIT_NOTE') {
        await lockRows(tx, 'FreightInvoice', actor.companyId, [inv.originalInvoiceId]);
        await postJournal(tx, actor, {
          entryDate: inv.invoiceDate,
          sourceType: 'FREIGHT_INVOICE',
          sourceId: inv.id,
          postingKey: 'FINALIZE',
          narration: `Finalized CREDIT_NOTE ${inv.invoiceNumber}`,
          lines: [
            { accountCode: '4100', debit: formatMoney(taxableM), branchId: inv.branchId, description: `Credit note adjustment ${inv.invoiceNumber}` },
            ...(taxM > 0n ? [{ accountCode: '2400', debit: formatMoney(taxM), branchId: inv.branchId, description: `Output tax reversal` }] : []),
            { accountCode: '1200', credit: formatMoney(totalM), branchId: inv.branchId, partyType: 'CUSTOMER', partyId: inv.customerId, description: `Reduce customer receivable` }
          ]
        });
        // Reduce balance on original invoice if linked
        if (inv.originalInvoiceId) {
          const orig = await tx.freightInvoice.findUnique({ where: { id: inv.originalInvoiceId } });
          if (orig) {
            const origBalM = toMicros(orig.balanceAmount.toString());
            const newBalM = origBalM > totalM ? origBalM - totalM : 0n;
            await tx.freightInvoice.update({
              where: { id: orig.id },
              data: { balanceAmount: formatMoney(newBalM), status: newBalM === 0n ? 'PAID' : orig.status }
            });
          }
        }
      }

      const nextStatus = toMicros(inv.balanceAmount.toString()) === 0n && inv.invoiceType !== 'PRO_FORMA' ? 'PAID' : 'FINALIZED';
      const updated = await tx.freightInvoice.update({
        where: { id },
        data: { status: nextStatus, approvedById: actor.id, approvedAt: new Date(), finalizedAt: new Date() }
      });
      await recordActivity(tx, actor, 'INVOICE', id, 'FINALIZE', { fromStatus: inv.status, toStatus: nextStatus, note: `Finalized ${inv.invoiceType} ${inv.invoiceNumber}` });
      return updated;
    });
  }

  async cancel(id: string, reason: string, actor: Actor) {
    requirePermission(actor, 'invoices.cancel');
    if (!reason?.trim()) throw new BadRequestException('Cancellation reason is required');
    await this.get(id, actor);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'FreightInvoice', actor.companyId, [id]);
      const inv = await tx.freightInvoice.findUniqueOrThrow({ where: { id } });
      if (inv.status === 'CANCELLED') throw new BadRequestException('Invoice is already cancelled');
      if (toMicros(inv.paidAmount.toString()) > 0n) {
        throw new BadRequestException('Cannot cancel an invoice with recorded payments; issue a Credit Note instead');
      }

      if (['FINALIZED', 'PARTIALLY_PAID'].includes(inv.status) && inv.invoiceType !== 'PRO_FORMA') {
        await reverseJournal(tx, actor, 'FREIGHT_INVOICE', id, 'FINALIZE', 'CANCEL', reason.trim());
      }
      const updated = await tx.freightInvoice.update({
        where: { id },
        data: { status: 'CANCELLED', balanceAmount: '0.00', cancellationReason: reason.trim() }
      });
      await recordActivity(tx, actor, 'INVOICE', id, 'CANCEL', { fromStatus: inv.status, toStatus: 'CANCELLED', note: reason.trim() });
      return updated;
    });
  }

  async pdf(id: string, actor: Actor, res: Response) {
    const inv = await this.get(id, actor);
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const buf = generateInvoicePdf({ company, invoice: inv });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${inv.invoiceNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }
}

@Controller('api/invoices')
export class InvoicesController {
  constructor(@Inject(InvoicingService) private service: InvoicingService, @Inject(Db) private db: Db) {}

  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.list(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, 'INVOICE_CREATE', req.headers['idempotency-key'], body, claim => this.service.create(body, actor, claim));
  }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.get(id, await actorFromRequest(this.db, req)); }
  @Patch(':id/finalize') async finalize(@Req() req: Request, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `INVOICE_FINALIZE:${id}`, req.headers['idempotency-key'], null, claim => this.service.finalize(id, actor, claim));
  }
  @Patch(':id/cancel') async cancel(@Req() req: Request, @Param('id') id: string, @Body() body: { reason?: string }) { return this.service.cancel(id, body?.reason || '', await actorFromRequest(this.db, req)); }
  @Get(':id/pdf') async pdf(@Req() req: Request, @Param('id') id: string, @Res() res: Response) { return this.service.pdf(id, await actorFromRequest(this.db, req), res); }
}
