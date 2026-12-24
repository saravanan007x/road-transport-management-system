import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { calculateFreight, calculateMargin, toMicros } from './pricing';
import { generateQuotationPdf } from './pdf';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 200) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,3})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const itemSchema = z.object({
  description: text(300),
  goodsCategory: opt(100),
  packagingType: opt(100),
  packageCount: z.number().int().min(1).default(1),
  actualWeight: num,
  chargeableWeight: num,
  dimensions: opt(100),
  declaredValue: num.nullish()
});

const extraChargeSchema = z.object({
  name: text(100),
  amount: num,
  isTaxable: z.boolean().default(true)
});

const quotationSchema = z.object({
  branchId: z.string().uuid(),
  enquiryId: z.string().uuid().nullish(),
  customerId: z.string().uuid(),
  contractId: z.string().uuid().nullish(),
  rateCardId: z.string().uuid().nullish(),
  purchaseRateCardId: z.string().uuid().nullish(),
  issueDate: dt.optional(),
  validUntil: dt,
  originAddress: text(500),
  originCity: text(100),
  destinationAddress: text(500),
  destinationCity: text(100),
  serviceType: z.enum(['FTL', 'PTL', 'EXPRESS', 'PARCEL', 'CONTRACT']),
  loadType: z.enum(['FTL', 'PTL']),
  requiredVehicleType: opt(100),
  distanceKm: num.nullish(),
  stopsCount: z.number().int().min(0).default(0),
  detentionDays: z.number().int().min(0).default(0),
  baseFreight: num.nullish(),
  discountAmount: num.nullish(),
  extraCharges: z.array(extraChargeSchema).max(30).default([]),
  taxProfileCode: opt(40),
  taxRatePct: num.default(0),
  estimatedTransporterCost: num.nullish(),
  estimatedDirectExpenses: num.nullish(),
  paymentTerms: opt(500),
  operationalConditions: opt(2000),
  signatoryName: opt(160),
  signatoryDesignation: opt(160),
  changeSummary: opt(500),
  items: z.array(itemSchema).min(1).max(100)
});

const statusSchema = z.object({
  status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED']),
  reason: opt(500)
});

const shareSchema = z.object({
  channel: z.enum(['EMAIL', 'WHATSAPP', 'PHONE', 'MANUAL_PDF', 'OTHER']),
  recipient: text(200),
  notes: opt(500)
});

const convertBookingSchema = z.object({
  customerPoNumber: opt(80),
  pickupContactName: opt(120),
  pickupContactPhone: opt(30),
  deliveryContactName: opt(120),
  deliveryContactPhone: opt(30),
  scheduledPickupDate: dt.nullish(),
  expectedDeliveryDate: dt.nullish(),
  specialInstructions: opt(2000)
});

export const QUOTATION_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['PENDING_APPROVAL', 'APPROVED', 'SENT', 'CANCELLED'],
  PENDING_APPROVAL: ['APPROVED', 'REJECTED', 'CANCELLED', 'DRAFT'],
  APPROVED: ['SENT', 'CANCELLED', 'EXPIRED'],
  SENT: ['ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED'],
  ACCEPTED: ['CANCELLED'],
  REJECTED: ['DRAFT'],
  EXPIRED: ['DRAFT'],
  CANCELLED: [],
  CONVERTED: []
};

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown, partial = false): z.infer<T> {
  const res = (partial ? (schema as unknown as z.ZodObject<any>).partial() : schema).safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data as z.infer<T>;
}

@Injectable()
export class QuotationsService {
  constructor(@Inject(Db) private db: Db) {}

  private redact(actor: Actor, row: any) {
    if (actor.permissions.includes('quotations.margin')) return row;
    const {
      estimatedTransporterCost: _a,
      estimatedDirectExpenses: _b,
      estimatedGrossProfit: _c,
      estimatedMarginPct: _d,
      purchaseRateCardId: _e,
      ...rest
    } = row;
    return rest;
  }

  private isExpired(row: { validUntil: Date; status: string }): boolean {
    if (['CONVERTED', 'CANCELLED', 'REJECTED', 'ACCEPTED'].includes(row.status)) return false;
    return row.validUntil.getTime() < Date.now();
  }

  async list(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'quotations.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.QuotationWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.status) where.status = query.status;
    if (query.customerId) { checkUuid(query.customerId); where.customerId = query.customerId; }
    if (query.fromDate || query.toDate) {
      where.issueDate = {
        ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}),
        ...(query.toDate ? { lte: new Date(query.toDate) } : {})
      };
    }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { quotationNumber: { contains: q, mode: 'insensitive' } },
        { originCity: { contains: q, mode: 'insensitive' } },
        { destinationCity: { contains: q, mode: 'insensitive' } }
      ];
    }
    const [items, total] = await Promise.all([
      this.db.quotation.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          customer: { select: { id: true, code: true, displayName: true } },
          booking: { select: { id: true, bookingNumber: true, status: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.quotation.count({ where })
    ]);
    return {
      items: items.map(it => this.redact(actor, { ...it, isExpired: this.isExpired(it) })),
      page,
      limit,
      total
    };
  }

  async get(id: string, actor: Actor, includeConfidential = false) {
    requirePermission(actor, 'quotations.read');
    checkUuid(id);
    const row = await this.db.quotation.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        items: true,
        versions: { orderBy: { versionNumber: 'desc' } },
        shareLogs: { orderBy: { sharedAt: 'desc' } },
        branch: { select: { id: true, code: true, name: true } },
        customer: { select: { id: true, code: true, displayName: true, legalName: true, gstin: true } },
        enquiry: { select: { id: true, enquiryNumber: true, status: true } },
        booking: { select: { id: true, bookingNumber: true, status: true } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'QUOTATION', entityId: id }, orderBy: { createdAt: 'desc' }, take: 50 });
    const full = { ...row, isExpired: this.isExpired(row), activities };
    return includeConfidential ? full : this.redact(actor, full);
  }

  private async computePricing(actor: Actor, d: z.infer<typeof quotationSchema>) {
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const prefs = (company.preferences || {}) as Record<string, any>;
    const minMarginPct = prefs.minQuotationMarginPct != null ? Number(prefs.minQuotationMarginPct) : null;

    let rateCard: any = null;
    if (d.rateCardId) {
      rateCard = await this.db.freightRateCard.findFirst({ where: { id: d.rateCardId, companyId: actor.companyId, active: true }, include: { rules: true } });
      if (!rateCard) throw new BadRequestException('Invalid rate card');
    }
    let purchaseCard: any = null;
    if (d.purchaseRateCardId) {
      if (!actor.permissions.includes('rates.cost')) throw new ForbiddenException('Permission denied for purchase rate card');
      purchaseCard = await this.db.freightRateCard.findFirst({ where: { id: d.purchaseRateCardId, companyId: actor.companyId, side: 'PURCHASE', active: true }, include: { rules: true } });
      if (!purchaseCard) throw new BadRequestException('Invalid purchase rate card');
    }

    const totalPackages = d.items.reduce((s, it) => s + it.packageCount, 0);
    const totalActualW = d.items.reduce((s, it) => s + Number(it.actualWeight), 0);
    const totalChgW = d.items.reduce((s, it) => s + Number(it.chargeableWeight), 0);

    const calc = rateCard
      ? calculateFreight(rateCard, {
          distanceKm: d.distanceKm,
          actualWeightKg: totalActualW,
          chargeableWeightKg: totalChgW,
          packageCount: totalPackages,
          stopsCount: d.stopsCount,
          detentionDays: d.detentionDays,
          taxRatePct: d.taxRatePct,
          overrideBaseFreight: d.baseFreight,
          overrideDiscountAmount: d.discountAmount,
          extraCharges: d.extraCharges
        })
      : calculateFreight(
          { pricingMethod: 'FIXED_TRIP', baseRate: d.baseFreight ?? 0 },
          {
            actualWeightKg: totalActualW,
            chargeableWeightKg: totalChgW,
            packageCount: totalPackages,
            taxRatePct: d.taxRatePct,
            overrideDiscountAmount: d.discountAmount,
            extraCharges: d.extraCharges
          }
        );

    const hasPricingOverride = Boolean(rateCard && (d.baseFreight !== undefined && d.baseFreight !== null));
    let estCost: string | null = d.estimatedTransporterCost != null ? String(d.estimatedTransporterCost) : null;
    if (!estCost && purchaseCard) {
      estCost = calculateFreight(purchaseCard, {
        distanceKm: d.distanceKm,
        actualWeightKg: totalActualW,
        chargeableWeightKg: totalChgW,
        packageCount: totalPackages,
        stopsCount: d.stopsCount,
        detentionDays: d.detentionDays
      }).taxableAmount;
    }
    const estExp = d.estimatedDirectExpenses != null ? String(d.estimatedDirectExpenses) : null;
    const margin = estCost !== null ? calculateMargin(calc.taxableAmount, estCost, estExp || '0') : null;
    const belowMargin = Boolean(margin && minMarginPct !== null && toMicros(margin.estimatedMarginPct) < toMicros(minMarginPct));
    const requiresApproval = Boolean(hasPricingOverride || belowMargin);
    const approvalReason = [
      hasPricingOverride ? 'Manual pricing override applied' : '',
      belowMargin ? `Estimated margin (${margin?.estimatedMarginPct}%) is below minimum (${minMarginPct}%)` : ''
    ].filter(Boolean).join('; ') || null;

    const rateSnapshot = rateCard
      ? { id: rateCard.id, code: rateCard.code, name: rateCard.name, pricingMethod: rateCard.pricingMethod, baseRate: rateCard.baseRate.toString(), effectiveFrom: rateCard.effectiveFrom, effectiveTo: rateCard.effectiveTo, charges: calc.charges }
      : { manual: true, charges: calc.charges };

    return { company, rateCard, calc, estCost, estExp, margin, hasPricingOverride, requiresApproval, approvalReason, rateSnapshot };
  }

  async create(body: unknown, actor: Actor) {
    requirePermission(actor, 'quotations.write');
    const d = parse(quotationSchema, body);
    const branch = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } });
    if (!branch) throw new BadRequestException('Invalid branch');
    requireBranch(actor, branch.id);
    const customer = await this.db.customer.findFirst({ where: { id: d.customerId, companyId: actor.companyId } });
    if (!customer) throw new BadRequestException('Invalid customer');
    requireBranch(actor, customer.branchId);
    if (d.enquiryId) {
      const enq = await this.db.enquiry.findFirst({ where: { id: d.enquiryId, companyId: actor.companyId } });
      if (!enq) throw new BadRequestException('Invalid enquiry');
    }
    if (d.contractId) {
      const ctr = await this.db.freightContract.findFirst({ where: { id: d.contractId, companyId: actor.companyId } });
      if (!ctr) throw new BadRequestException('Invalid contract');
    }

    const { company, calc, estCost, estExp, margin, hasPricingOverride, requiresApproval, approvalReason, rateSnapshot } = await this.computePricing(actor, d);
    const customerSnapshot = { id: customer.id, code: customer.code, legalName: customer.legalName, displayName: customer.displayName, gstin: customer.gstin, phone: customer.phone, email: customer.email, paymentTerms: customer.paymentTerms };

    const created = await this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'QUOTATION', { branchId: branch.id, branchCode: branch.code });
      const row = await tx.quotation.create({
        data: {
          companyId: actor.companyId,
          branchId: branch.id,
          quotationNumber: seq.number,
          enquiryId: d.enquiryId || null,
          customerId: customer.id,
          contractId: d.contractId || null,
          rateCardId: d.rateCardId || null,
          purchaseRateCardId: d.purchaseRateCardId || null,
          issueDate: d.issueDate ? new Date(d.issueDate) : new Date(),
          validUntil: new Date(d.validUntil),
          originAddress: d.originAddress,
          originCity: d.originCity,
          destinationAddress: d.destinationAddress,
          destinationCity: d.destinationCity,
          serviceType: d.serviceType,
          loadType: d.loadType,
          requiredVehicleType: d.requiredVehicleType || null,
          distanceKm: d.distanceKm != null ? String(d.distanceKm) : null,
          stopsCount: d.stopsCount,
          currency: company.currency,
          baseFreight: calc.baseFreight,
          additionalChargesTotal: calc.additionalChargesTotal,
          discountAmount: calc.discountAmount,
          taxableAmount: calc.taxableAmount,
          taxProfileCode: d.taxProfileCode || null,
          taxRatePct: calc.taxRatePct,
          taxAmount: calc.taxAmount,
          totalAmount: calc.totalAmount,
          chargeBreakdown: calc.charges as unknown as Prisma.InputJsonValue,
          estimatedTransporterCost: estCost,
          estimatedDirectExpenses: estExp,
          estimatedGrossProfit: margin?.estimatedGrossProfit ?? null,
          estimatedMarginPct: margin?.estimatedMarginPct ?? null,
          hasPricingOverride,
          requiresApproval,
          approvalReason,
          paymentTerms: d.paymentTerms || customer.paymentTerms || null,
          operationalConditions: d.operationalConditions || null,
          signatoryName: d.signatoryName || actor.name,
          signatoryDesignation: d.signatoryDesignation || actor.roleName || null,
          customerSnapshot: customerSnapshot as Prisma.InputJsonValue,
          rateSnapshot: rateSnapshot as Prisma.InputJsonValue,
          status: 'DRAFT',
          createdById: actor.id,
          items: { create: d.items.map(it => ({ ...it, actualWeight: String(it.actualWeight), chargeableWeight: String(it.chargeableWeight), declaredValue: it.declaredValue != null ? String(it.declaredValue) : null })) }
        },
        include: { items: true }
      });

      await tx.quotationVersion.create({
        data: { quotationId: row.id, versionNumber: 1, snapshot: row as unknown as Prisma.InputJsonValue, changeSummary: d.changeSummary || 'Initial quotation', createdById: actor.id }
      });
      await recordActivity(tx, actor, 'QUOTATION', row.id, 'CREATE', { toStatus: 'DRAFT', note: `Created quotation ${row.quotationNumber}` });
      return row;
    });

    return this.redact(actor, created);
  }

  async revise(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'quotations.write');
    const prior = await this.get(id, actor, true);
    if (['CONVERTED', 'CANCELLED', 'ACCEPTED'].includes(prior.status)) throw new BadRequestException(`Cannot revise quotation in status ${prior.status}`);
    const d = parse(quotationSchema, {
      branchId: prior.branchId,
      enquiryId: prior.enquiryId,
      customerId: prior.customerId,
      contractId: prior.contractId,
      rateCardId: prior.rateCardId,
      purchaseRateCardId: prior.purchaseRateCardId,
      validUntil: prior.validUntil.toISOString(),
      originAddress: prior.originAddress,
      originCity: prior.originCity,
      destinationAddress: prior.destinationAddress,
      destinationCity: prior.destinationCity,
      serviceType: prior.serviceType,
      loadType: prior.loadType,
      requiredVehicleType: prior.requiredVehicleType,
      distanceKm: prior.distanceKm ? prior.distanceKm.toString() : null,
      stopsCount: prior.stopsCount,
      baseFreight: prior.baseFreight.toString(),
      discountAmount: prior.discountAmount.toString(),
      taxProfileCode: prior.taxProfileCode,
      taxRatePct: prior.taxRatePct.toString(),
      paymentTerms: prior.paymentTerms,
      operationalConditions: prior.operationalConditions,
      signatoryName: prior.signatoryName,
      signatoryDesignation: prior.signatoryDesignation,
      items: prior.items.map((it: any) => ({ description: it.description, goodsCategory: it.goodsCategory, packagingType: it.packagingType, packageCount: it.packageCount, actualWeight: it.actualWeight.toString(), chargeableWeight: it.chargeableWeight.toString(), dimensions: it.dimensions, declaredValue: it.declaredValue ? it.declaredValue.toString() : null })),
      ...(typeof body === 'object' && body ? body : {})
    });

    const { calc, estCost, estExp, margin, hasPricingOverride, requiresApproval, approvalReason, rateSnapshot } = await this.computePricing(actor, d);
    const nextVersion = prior.versionNumber + 1;

    const updated = await this.db.$transaction(async tx => {
      const row = await tx.quotation.update({
        where: { id },
        data: {
          versionNumber: nextVersion,
          validUntil: new Date(d.validUntil),
          originAddress: d.originAddress,
          originCity: d.originCity,
          destinationAddress: d.destinationAddress,
          destinationCity: d.destinationCity,
          serviceType: d.serviceType,
          loadType: d.loadType,
          requiredVehicleType: d.requiredVehicleType || null,
          distanceKm: d.distanceKm != null ? String(d.distanceKm) : null,
          stopsCount: d.stopsCount,
          baseFreight: calc.baseFreight,
          additionalChargesTotal: calc.additionalChargesTotal,
          discountAmount: calc.discountAmount,
          taxableAmount: calc.taxableAmount,
          taxProfileCode: d.taxProfileCode || null,
          taxRatePct: calc.taxRatePct,
          taxAmount: calc.taxAmount,
          totalAmount: calc.totalAmount,
          chargeBreakdown: calc.charges as unknown as Prisma.InputJsonValue,
          estimatedTransporterCost: estCost,
          estimatedDirectExpenses: estExp,
          estimatedGrossProfit: margin?.estimatedGrossProfit ?? null,
          estimatedMarginPct: margin?.estimatedMarginPct ?? null,
          hasPricingOverride,
          requiresApproval,
          approvalReason,
          paymentTerms: d.paymentTerms || null,
          operationalConditions: d.operationalConditions || null,
          signatoryName: d.signatoryName || null,
          signatoryDesignation: d.signatoryDesignation || null,
          rateSnapshot: rateSnapshot as Prisma.InputJsonValue,
          status: requiresApproval ? 'PENDING_APPROVAL' : 'DRAFT',
          approvedById: null,
          approvedAt: null,
          items: { deleteMany: {}, create: d.items.map(it => ({ ...it, actualWeight: String(it.actualWeight), chargeableWeight: String(it.chargeableWeight), declaredValue: it.declaredValue != null ? String(it.declaredValue) : null })) }
        },
        include: { items: true }
      });
      await tx.quotationVersion.create({
        data: { quotationId: id, versionNumber: nextVersion, snapshot: row as unknown as Prisma.InputJsonValue, changeSummary: d.changeSummary || `Revision ${nextVersion}`, createdById: actor.id }
      });
      await recordActivity(tx, actor, 'QUOTATION', id, 'REVISE', { fromStatus: prior.status, toStatus: row.status, note: d.changeSummary || `Revised to v${nextVersion}` });
      return row;
    });

    return this.redact(actor, updated);
  }

  async updateStatus(id: string, body: unknown, actor: Actor) {
    const prior = await this.get(id, actor, true);
    const d = parse(statusSchema, body);
    if (d.status === 'APPROVED') {
      requirePermission(actor, 'quotations.approve');
    } else {
      requirePermission(actor, 'quotations.write');
    }
    const allowed = QUOTATION_TRANSITIONS[prior.status] || [];
    if (!allowed.includes(d.status)) throw new BadRequestException(`Cannot transition quotation from ${prior.status} to ${d.status}`);
    if (['APPROVED', 'SENT', 'ACCEPTED'].includes(d.status) && this.isExpired(prior)) {
      throw new BadRequestException('Quotation has expired; revise validity date before proceeding');
    }
    if (d.status === 'SENT' && prior.requiresApproval && prior.status !== 'APPROVED') {
      throw new ForbiddenException('This quotation requires pricing approval before it can be sent');
    }
    if (['REJECTED', 'CANCELLED'].includes(d.status) && !d.reason) throw new BadRequestException('Reason is required');

    const row = await this.db.$transaction(async tx => {
      const updated = await tx.quotation.update({
        where: { id },
        data: {
          status: d.status,
          ...(d.status === 'APPROVED' ? { approvedById: actor.id, approvedAt: new Date() } : {}),
          ...(d.status === 'REJECTED' ? { rejectionReason: d.reason } : {}),
          ...(d.status === 'CANCELLED' ? { cancellationReason: d.reason } : {})
        }
      });
      await recordActivity(tx, actor, 'QUOTATION', id, 'STATUS_CHANGE', { fromStatus: prior.status, toStatus: d.status, note: d.reason || null });
      return updated;
    });
    return this.redact(actor, row);
  }

  async recordShare(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'quotations.write');
    const prior = await this.get(id, actor, true);
    const d = parse(shareSchema, body);
    // Explicitly never claim confirmed email/WhatsApp delivery without a configured integration
    return this.db.$transaction(async tx => {
      const log = await tx.quotationShareLog.create({
        data: {
          quotationId: id,
          channel: d.channel,
          recipient: d.recipient,
          deliveryStatus: 'RECORDED_EXTERNALLY',
          notes: d.notes || 'Manually recorded external share (no automated delivery confirmation)',
          sharedById: actor.id
        }
      });
      await recordActivity(tx, actor, 'QUOTATION', id, 'SHARE_RECORDED', { note: `Recorded share via ${d.channel} to ${d.recipient}`, metadata: { channel: d.channel, deliveryStatus: 'RECORDED_EXTERNALLY' } });
      return { ...log, quotationNumber: prior.quotationNumber };
    });
  }

  async pdf(id: string, actor: Actor, res: Response) {
    const q = await this.get(id, actor, false);
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const buf = generateQuotationPdf({ company, quotation: q });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${q.quotationNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }

  async convertToBooking(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'quotations.write');
    requirePermission(actor, 'bookings.write');
    const q = await this.get(id, actor, true);
    if (q.status === 'CONVERTED' || q.booking) throw new ConflictException('Quotation has already been converted to a booking');
    if (q.status !== 'ACCEPTED') throw new BadRequestException('Only ACCEPTED quotations can be converted into a booking');
    if (this.isExpired(q)) throw new BadRequestException('Cannot convert an expired quotation');

    const d = parse(convertBookingSchema, body || {});
    const totalPackages = q.items.reduce((s: number, it: any) => s + it.packageCount, 0) || 1;
    const actualWeight = q.items.reduce((s: number, it: any) => s + Number(it.actualWeight), 0);
    const chargeableWeight = q.items.reduce((s: number, it: any) => s + Number(it.chargeableWeight), 0);
    const customer = await this.db.customer.findFirst({ where: { id: q.customerId, companyId: actor.companyId } });

    let creditCheckStatus = 'NOT_APPLICABLE';
    let creditWarningNote: string | null = null;
    if (customer?.creditLimit) {
      if (toMicros(q.totalAmount.toString()) > toMicros(customer.creditLimit.toString())) {
        creditCheckStatus = 'WARNING';
        creditWarningNote = `Booking freight (${q.totalAmount}) exceeds customer configured credit limit (${customer.creditLimit}). Outstanding ledger balance is not yet tracked until Finance module is enabled.`;
      } else {
        creditCheckStatus = 'WITHIN_LIMIT';
      }
    }

    try {
      return await this.db.$transaction(async tx => {
        const seq = await nextDocumentNumber(tx, actor.companyId, 'BOOKING', { branchId: q.branchId, branchCode: q.branch.code });
        const charges = Array.isArray(q.chargeBreakdown)
          ? (q.chargeBreakdown as any[]).map(c => ({ chargeType: String(c.code || 'OTHER'), description: String(c.description || 'Charge'), amount: String(c.amount || '0.00'), isTaxable: c.isTaxable !== false }))
          : [];

        const booking = await tx.booking.create({
          data: {
            companyId: actor.companyId,
            branchId: q.branchId,
            bookingNumber: seq.number,
            customerId: q.customerId,
            quotationId: q.id,
            contractId: q.contractId,
            rateCardId: q.rateCardId,
            customerPoNumber: d.customerPoNumber || null,
            transportMode: 'ROAD',
            serviceCategory: q.serviceType,
            loadType: q.loadType,
            pickupAddress: q.originAddress,
            pickupCity: q.originCity,
            pickupContactName: d.pickupContactName || null,
            pickupContactPhone: d.pickupContactPhone || null,
            deliveryAddress: q.destinationAddress,
            deliveryCity: q.destinationCity,
            deliveryContactName: d.deliveryContactName || null,
            deliveryContactPhone: d.deliveryContactPhone || null,
            requestedVehicleType: q.requiredVehicleType,
            scheduledPickupDate: d.scheduledPickupDate ? new Date(d.scheduledPickupDate) : null,
            expectedDeliveryDate: d.expectedDeliveryDate ? new Date(d.expectedDeliveryDate) : null,
            totalPackages,
            actualWeight: String(actualWeight),
            chargeableWeight: String(chargeableWeight),
            baseFreight: q.baseFreight,
            additionalChargesTotal: q.additionalChargesTotal,
            discountAmount: q.discountAmount,
            taxAmount: q.taxAmount,
            totalFreight: q.totalAmount,
            paymentTerms: q.paymentTerms,
            specialInstructions: d.specialInstructions || q.operationalConditions,
            creditCheckStatus,
            creditWarningNote,
            customerSnapshot: q.customerSnapshot as Prisma.InputJsonValue,
            rateSnapshot: q.rateSnapshot as Prisma.InputJsonValue,
            status: 'DRAFT',
            createdById: actor.id,
            charges: charges.length ? { create: charges } : undefined
          },
          include: { charges: true }
        });

        await tx.quotation.update({ where: { id: q.id }, data: { status: 'CONVERTED' } });
        if (q.enquiryId) {
          await tx.enquiry.update({ where: { id: q.enquiryId }, data: { status: 'CONVERTED' } });
          await recordActivity(tx, actor, 'ENQUIRY', q.enquiryId, 'CONVERTED', { toStatus: 'CONVERTED', note: `Converted via quotation ${q.quotationNumber} into booking ${booking.bookingNumber}` });
        }
        await recordActivity(tx, actor, 'QUOTATION', q.id, 'CONVERT_TO_BOOKING', { fromStatus: 'ACCEPTED', toStatus: 'CONVERTED', note: `Converted to booking ${booking.bookingNumber}`, metadata: { bookingId: booking.id } });
        await recordActivity(tx, actor, 'BOOKING', booking.id, 'CREATE', { toStatus: 'DRAFT', note: `Created from quotation ${q.quotationNumber}` });
        return booking;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Quotation has already been converted to a booking');
      throw e;
    }
  }
}

@Controller('api/quotations')
export class QuotationsController {
  constructor(@Inject(QuotationsService) private service: QuotationsService, @Inject(Db) private db: Db) {}

  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.list(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.create(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.get(id, await actorFromRequest(this.db, req)); }
  @Patch(':id') async revise(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.revise(id, body, await actorFromRequest(this.db, req)); }
  @Patch(':id/status') async status(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.updateStatus(id, body, await actorFromRequest(this.db, req)); }
  @Post(':id/share') async share(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.recordShare(id, body, await actorFromRequest(this.db, req)); }
  @Get(':id/pdf') async pdf(@Req() req: Request, @Param('id') id: string, @Res() res: Response) { return this.service.pdf(id, await actorFromRequest(this.db, req), res); }
  @Post(':id/convert-to-booking') async convert(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.convertToBooking(id, body, await actorFromRequest(this.db, req)); }
}
