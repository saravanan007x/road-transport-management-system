import { BadRequestException, Body, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { calculateFreight, calculateMargin, toMicros } from './pricing';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 200) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,12}(\.\d{1,3})?$/), z.number().nonnegative()]);
const optDate = z.string().datetime({ offset: true }).nullish();

const itemSchema = z.object({
  description: text(300),
  goodsCategory: opt(100),
  packagingType: opt(100),
  packageCount: z.number().int().min(1).max(100000).default(1),
  actualWeight: num,
  chargeableWeight: num,
  dimensions: opt(100),
  declaredValue: num.nullish(),
  specialHandling: opt(300)
});

const enquirySchema = z.object({
  branchId: z.string().uuid(),
  customerId: z.string().uuid().nullish(),
  customerName: text(160),
  contactPerson: text(160),
  contactPhone: opt(30),
  contactEmail: z.string().email().nullish(),
  enquiryDate: optDate,
  source: z.enum(['TELEPHONE', 'EMAIL', 'WHATSAPP', 'DIRECT_VISIT', 'EXISTING_CUSTOMER', 'OTHER']),
  assignedToId: z.string().uuid().nullish(),
  pickupAddress: text(500),
  pickupCity: text(100),
  pickupState: opt(100),
  pickupPinCode: opt(20),
  deliveryAddress: text(500),
  deliveryCity: text(100),
  deliveryState: opt(100),
  deliveryPinCode: opt(20),
  routeCode: opt(80),
  expectedPickupDate: optDate,
  expectedDeliveryDate: optDate,
  pickupWindowStart: opt(20),
  pickupWindowEnd: opt(20),
  deliveryWindowStart: opt(20),
  deliveryWindowEnd: opt(20),
  serviceType: z.enum(['FTL', 'PTL', 'EXPRESS', 'PARCEL', 'CONTRACT']),
  loadType: z.enum(['FTL', 'PTL']),
  goodsCategory: opt(100),
  cargoDescription: text(500),
  totalPackages: z.number().int().min(1).max(100000).optional(),
  actualWeight: num.optional(),
  chargeableWeight: num.optional(),
  dimensions: opt(100),
  requiredVehicleType: opt(100),
  specialHandling: opt(500),
  customerNotes: opt(2000),
  followUpDate: optDate,
  followUpNotes: opt(1000),
  items: z.array(itemSchema).max(100).optional()
});

const statusSchema = z.object({
  status: z.enum(['NEW', 'UNDER_REVIEW', 'QUOTATION_PENDING', 'QUOTED', 'CONVERTED', 'REJECTED', 'CANCELLED']),
  reason: opt(500)
});

const convertSchema = z.object({
  customerId: z.string().uuid().optional(),
  rateCardId: z.string().uuid().nullish(),
  purchaseRateCardId: z.string().uuid().nullish(),
  contractId: z.string().uuid().nullish(),
  validUntil: z.string().datetime({ offset: true }).optional(),
  distanceKm: num.nullish(),
  stopsCount: z.number().int().min(0).max(100).optional(),
  taxProfileCode: opt(40),
  taxRatePct: num.nullish(),
  baseFreight: num.nullish(),
  discountAmount: num.nullish(),
  estimatedTransporterCost: num.nullish(),
  estimatedDirectExpenses: num.nullish(),
  paymentTerms: opt(500),
  operationalConditions: opt(2000),
  signatoryName: opt(160),
  signatoryDesignation: opt(160)
});

export const ENQUIRY_TRANSITIONS: Record<string, string[]> = {
  NEW: ['UNDER_REVIEW', 'QUOTATION_PENDING', 'QUOTED', 'REJECTED', 'CANCELLED'],
  UNDER_REVIEW: ['QUOTATION_PENDING', 'QUOTED', 'REJECTED', 'CANCELLED'],
  QUOTATION_PENDING: ['UNDER_REVIEW', 'QUOTED', 'REJECTED', 'CANCELLED'],
  QUOTED: ['CONVERTED', 'REJECTED', 'CANCELLED'],
  CONVERTED: [],
  REJECTED: ['UNDER_REVIEW'],
  CANCELLED: []
};

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown, partial = false): z.infer<T> {
  const res = (partial ? (schema as unknown as z.ZodObject<any>).partial() : schema).safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data as z.infer<T>;
}

@Injectable()
export class EnquiriesService {
  constructor(@Inject(Db) private db: Db) {}

  private async validateRefs(actor: Actor, data: { branchId?: string; customerId?: string | null; assignedToId?: string | null }) {
    let branchCode: string | null = null;
    if (data.branchId) {
      const b = await this.db.branch.findFirst({ where: { id: data.branchId, companyId: actor.companyId, active: true } });
      if (!b) throw new BadRequestException('Invalid branch');
      requireBranch(actor, b.id);
      branchCode = b.code;
    }
    if (data.customerId) {
      const c = await this.db.customer.findFirst({ where: { id: data.customerId, companyId: actor.companyId } });
      if (!c) throw new BadRequestException('Invalid customer');
      requireBranch(actor, c.branchId);
    }
    if (data.assignedToId) {
      const u = await this.db.user.findFirst({ where: { id: data.assignedToId, companyId: actor.companyId, active: true } });
      if (!u) throw new BadRequestException('Invalid assigned user');
    }
    return { branchCode };
  }

  async list(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'enquiries.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const q = (query.q || '').trim().slice(0, 100);
    const where: Prisma.EnquiryWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.status) where.status = query.status;
    if (query.source) where.source = query.source;
    if (query.serviceType) where.serviceType = query.serviceType;
    if (query.loadType) where.loadType = query.loadType;
    if (query.customerId) { checkUuid(query.customerId); where.customerId = query.customerId; }
    if (query.assignedToId) { checkUuid(query.assignedToId); where.assignedToId = query.assignedToId; }
    if (query.fromDate || query.toDate) {
      where.enquiryDate = {
        ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}),
        ...(query.toDate ? { lte: new Date(query.toDate) } : {})
      };
    }
    if (query.followUpOnly === 'true') where.followUpDate = { not: null };
    if (q) {
      where.OR = [
        { enquiryNumber: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { contactPerson: { contains: q, mode: 'insensitive' } },
        { pickupCity: { contains: q, mode: 'insensitive' } },
        { deliveryCity: { contains: q, mode: 'insensitive' } },
        { cargoDescription: { contains: q, mode: 'insensitive' } }
      ];
    }
    const [items, total] = await Promise.all([
      this.db.enquiry.findMany({
        where,
        include: { branch: { select: { id: true, code: true, name: true } }, assignedTo: { select: { id: true, name: true } }, _count: { select: { items: true, quotations: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.enquiry.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async get(id: string, actor: Actor) {
    requirePermission(actor, 'enquiries.read');
    checkUuid(id);
    const row = await this.db.enquiry.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        items: true,
        branch: { select: { id: true, code: true, name: true } },
        customer: { select: { id: true, code: true, displayName: true, legalName: true, gstin: true } },
        assignedTo: { select: { id: true, name: true, email: true } },
        quotations: { select: { id: true, quotationNumber: true, status: true, totalAmount: true, createdAt: true }, orderBy: { createdAt: 'desc' } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({
      where: { companyId: actor.companyId, entityType: 'ENQUIRY', entityId: id },
      orderBy: { createdAt: 'desc' },
      take: 50
    });
    return { ...row, activities };
  }

  async create(body: unknown, actor: Actor) {
    requirePermission(actor, 'enquiries.write');
    const d = parse(enquirySchema, body);
    const { branchCode } = await this.validateRefs(actor, d);
    const items = d.items?.length ? d.items : [];
    const totalPackages = d.totalPackages ?? (items.length ? items.reduce((s, it) => s + it.packageCount, 0) : 1);
    const actualWeight = d.actualWeight ?? (items.length ? items.reduce((s, it) => s + Number(it.actualWeight), 0) : 0);
    const chargeableWeight = d.chargeableWeight ?? (items.length ? items.reduce((s, it) => s + Number(it.chargeableWeight), 0) : actualWeight);

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'ENQUIRY', { branchId: d.branchId, branchCode, date: d.enquiryDate ? new Date(d.enquiryDate) : new Date() });
      const row = await tx.enquiry.create({
        data: {
          companyId: actor.companyId,
          branchId: d.branchId,
          enquiryNumber: seq.number,
          customerId: d.customerId || null,
          customerName: d.customerName,
          contactPerson: d.contactPerson,
          contactPhone: d.contactPhone || null,
          contactEmail: d.contactEmail || null,
          enquiryDate: d.enquiryDate ? new Date(d.enquiryDate) : new Date(),
          source: d.source,
          assignedToId: d.assignedToId || actor.id,
          pickupAddress: d.pickupAddress,
          pickupCity: d.pickupCity,
          pickupState: d.pickupState || null,
          pickupPinCode: d.pickupPinCode || null,
          deliveryAddress: d.deliveryAddress,
          deliveryCity: d.deliveryCity,
          deliveryState: d.deliveryState || null,
          deliveryPinCode: d.deliveryPinCode || null,
          routeCode: d.routeCode || null,
          expectedPickupDate: d.expectedPickupDate ? new Date(d.expectedPickupDate) : null,
          expectedDeliveryDate: d.expectedDeliveryDate ? new Date(d.expectedDeliveryDate) : null,
          pickupWindowStart: d.pickupWindowStart || null,
          pickupWindowEnd: d.pickupWindowEnd || null,
          deliveryWindowStart: d.deliveryWindowStart || null,
          deliveryWindowEnd: d.deliveryWindowEnd || null,
          serviceType: d.serviceType,
          loadType: d.loadType,
          goodsCategory: d.goodsCategory || null,
          cargoDescription: d.cargoDescription,
          totalPackages,
          actualWeight: String(actualWeight),
          chargeableWeight: String(chargeableWeight),
          dimensions: d.dimensions || null,
          requiredVehicleType: d.requiredVehicleType || null,
          specialHandling: d.specialHandling || null,
          customerNotes: d.customerNotes || null,
          followUpDate: d.followUpDate ? new Date(d.followUpDate) : null,
          followUpNotes: d.followUpNotes || null,
          createdById: actor.id,
          items: items.length ? { create: items.map(it => ({ ...it, actualWeight: String(it.actualWeight), chargeableWeight: String(it.chargeableWeight), declaredValue: it.declaredValue != null ? String(it.declaredValue) : null })) } : undefined
        },
        include: { items: true }
      });
      await recordActivity(tx, actor, 'ENQUIRY', row.id, 'CREATE', { toStatus: 'NEW', note: `Created enquiry ${row.enquiryNumber}` });
      return row;
    });
  }

  async update(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'enquiries.write');
    const prior = await this.get(id, actor);
    if (['CONVERTED', 'CANCELLED'].includes(prior.status)) throw new BadRequestException('Converted or cancelled enquiries cannot be edited');
    const d = parse(enquirySchema, body, true);
    await this.validateRefs(actor, d);
    const { items, ...rest } = d;
    const data: Record<string, any> = { ...rest };
    for (const k of ['enquiryDate', 'expectedPickupDate', 'expectedDeliveryDate', 'followUpDate']) {
      if (data[k]) data[k] = new Date(data[k]);
    }
    if (data.actualWeight !== undefined) data.actualWeight = String(data.actualWeight);
    if (data.chargeableWeight !== undefined) data.chargeableWeight = String(data.chargeableWeight);
    if (items) {
      data.items = { deleteMany: {}, create: items.map(it => ({ ...it, actualWeight: String(it.actualWeight), chargeableWeight: String(it.chargeableWeight), declaredValue: it.declaredValue != null ? String(it.declaredValue) : null })) };
      if (data.totalPackages === undefined && items.length) data.totalPackages = items.reduce((s, it) => s + it.packageCount, 0);
    }
    return this.db.$transaction(async tx => {
      const row = await tx.enquiry.update({ where: { id }, data, include: { items: true } });
      await recordActivity(tx, actor, 'ENQUIRY', id, 'UPDATE', { note: 'Updated enquiry details' });
      return row;
    });
  }

  async updateStatus(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'enquiries.write');
    const prior = await this.get(id, actor);
    const d = parse(statusSchema, body);
    if (prior.status === d.status) return prior;
    const allowed = ENQUIRY_TRANSITIONS[prior.status] || [];
    if (!allowed.includes(d.status)) throw new BadRequestException(`Cannot transition enquiry from ${prior.status} to ${d.status}`);
    if (['REJECTED', 'CANCELLED'].includes(d.status) && !d.reason) throw new BadRequestException('Reason is required for rejection or cancellation');
    return this.db.$transaction(async tx => {
      const row = await tx.enquiry.update({
        where: { id },
        data: {
          status: d.status,
          ...(d.status === 'REJECTED' ? { rejectionReason: d.reason } : {}),
          ...(d.status === 'CANCELLED' ? { cancellationReason: d.reason } : {})
        }
      });
      await recordActivity(tx, actor, 'ENQUIRY', id, 'STATUS_CHANGE', { fromStatus: prior.status, toStatus: d.status, note: d.reason || null });
      return row;
    });
  }

  async convertToQuotation(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'enquiries.write');
    requirePermission(actor, 'quotations.write');
    const enquiry = await this.get(id, actor);
    if (['REJECTED', 'CANCELLED', 'CONVERTED'].includes(enquiry.status)) throw new BadRequestException(`Cannot convert enquiry in status ${enquiry.status}`);
    const d = parse(convertSchema, body || {});
    const customerId = d.customerId || enquiry.customerId;
    if (!customerId) throw new BadRequestException('A registered customer must be selected before creating a quotation');
    const customer = await this.db.customer.findFirst({ where: { id: customerId, companyId: actor.companyId } });
    if (!customer) throw new BadRequestException('Invalid customer');
    requireBranch(actor, customer.branchId);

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
      purchaseCard = await this.db.freightRateCard.findFirst({ where: { id: d.purchaseRateCardId, companyId: actor.companyId, side: 'PURCHASE', active: true }, include: { rules: true } });
      if (!purchaseCard) throw new BadRequestException('Invalid purchase rate card');
    }

    const calc = rateCard
      ? calculateFreight(rateCard, {
          distanceKm: d.distanceKm,
          actualWeightKg: enquiry.actualWeight.toString(),
          chargeableWeightKg: enquiry.chargeableWeight.toString(),
          packageCount: enquiry.totalPackages,
          stopsCount: d.stopsCount || 0,
          taxRatePct: d.taxRatePct ?? 0,
          overrideBaseFreight: d.baseFreight,
          overrideDiscountAmount: d.discountAmount
        })
      : calculateFreight(
          { pricingMethod: 'FIXED_TRIP', baseRate: d.baseFreight ?? 0 },
          {
            actualWeightKg: enquiry.actualWeight.toString(),
            chargeableWeightKg: enquiry.chargeableWeight.toString(),
            packageCount: enquiry.totalPackages,
            taxRatePct: d.taxRatePct ?? 0,
            overrideDiscountAmount: d.discountAmount
          }
        );

    const hasPricingOverride = Boolean(rateCard && d.baseFreight !== undefined && d.baseFreight !== null);
    let estCost: string | null = d.estimatedTransporterCost != null ? String(d.estimatedTransporterCost) : null;
    if (!estCost && purchaseCard) {
      estCost = calculateFreight(purchaseCard, {
        distanceKm: d.distanceKm,
        actualWeightKg: enquiry.actualWeight.toString(),
        chargeableWeightKg: enquiry.chargeableWeight.toString(),
        packageCount: enquiry.totalPackages,
        stopsCount: d.stopsCount || 0
      }).taxableAmount;
    }
    const estExp = d.estimatedDirectExpenses != null ? String(d.estimatedDirectExpenses) : null;
    const margin = estCost !== null ? calculateMargin(calc.taxableAmount, estCost, estExp || '0') : null;
    const belowMargin = margin && minMarginPct !== null && toMicros(margin.estimatedMarginPct) < toMicros(minMarginPct);
    const requiresApproval = Boolean(hasPricingOverride || belowMargin);
    const approvalReason = [
      hasPricingOverride ? 'Manual pricing override applied' : '',
      belowMargin ? `Estimated margin (${margin?.estimatedMarginPct}%) is below configured minimum (${minMarginPct}%)` : ''
    ].filter(Boolean).join('; ') || null;

    const validUntil = d.validUntil ? new Date(d.validUntil) : new Date(Date.now() + 15 * 86400000);
    const customerSnapshot = { id: customer.id, code: customer.code, legalName: customer.legalName, displayName: customer.displayName, gstin: customer.gstin, phone: customer.phone, email: customer.email, paymentTerms: customer.paymentTerms };
    const rateSnapshot = rateCard ? { id: rateCard.id, code: rateCard.code, name: rateCard.name, pricingMethod: rateCard.pricingMethod, baseRate: rateCard.baseRate.toString(), effectiveFrom: rateCard.effectiveFrom, effectiveTo: rateCard.effectiveTo } : { manual: true };

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'QUOTATION', { branchId: enquiry.branchId, branchCode: enquiry.branch.code });
      const itemsData = enquiry.items.length
        ? enquiry.items.map(it => ({ description: it.description, goodsCategory: it.goodsCategory, packagingType: it.packagingType, packageCount: it.packageCount, actualWeight: it.actualWeight, chargeableWeight: it.chargeableWeight, dimensions: it.dimensions, declaredValue: it.declaredValue }))
        : [{ description: enquiry.cargoDescription, goodsCategory: enquiry.goodsCategory, packageCount: enquiry.totalPackages, actualWeight: enquiry.actualWeight, chargeableWeight: enquiry.chargeableWeight, dimensions: enquiry.dimensions }];

      const quotation = await tx.quotation.create({
        data: {
          companyId: actor.companyId,
          branchId: enquiry.branchId,
          quotationNumber: seq.number,
          enquiryId: enquiry.id,
          customerId: customer.id,
          contractId: d.contractId || null,
          rateCardId: rateCard?.id || null,
          purchaseRateCardId: purchaseCard?.id || null,
          validUntil,
          originAddress: enquiry.pickupAddress,
          originCity: enquiry.pickupCity,
          destinationAddress: enquiry.deliveryAddress,
          destinationCity: enquiry.deliveryCity,
          serviceType: enquiry.serviceType,
          loadType: enquiry.loadType,
          requiredVehicleType: enquiry.requiredVehicleType,
          distanceKm: d.distanceKm != null ? String(d.distanceKm) : null,
          stopsCount: d.stopsCount || 0,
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
          paymentTerms: d.paymentTerms || customer.paymentTerms || rateCard?.paymentTerms || null,
          operationalConditions: d.operationalConditions || null,
          signatoryName: d.signatoryName || actor.name,
          signatoryDesignation: d.signatoryDesignation || actor.roleName || null,
          customerSnapshot: customerSnapshot as Prisma.InputJsonValue,
          rateSnapshot: rateSnapshot as Prisma.InputJsonValue,
          status: 'DRAFT',
          createdById: actor.id,
          items: { create: itemsData }
        },
        include: { items: true }
      });

      await tx.quotationVersion.create({
        data: {
          quotationId: quotation.id,
          versionNumber: 1,
          snapshot: quotation as unknown as Prisma.InputJsonValue,
          changeSummary: `Created from enquiry ${enquiry.enquiryNumber}`,
          createdById: actor.id
        }
      });

      await tx.enquiry.update({ where: { id: enquiry.id }, data: { status: 'QUOTED', customerId: customer.id } });
      await recordActivity(tx, actor, 'ENQUIRY', enquiry.id, 'CONVERT_TO_QUOTATION', { fromStatus: enquiry.status, toStatus: 'QUOTED', note: `Generated quotation ${quotation.quotationNumber}`, metadata: { quotationId: quotation.id } });
      await recordActivity(tx, actor, 'QUOTATION', quotation.id, 'CREATE', { toStatus: 'DRAFT', note: `Created from enquiry ${enquiry.enquiryNumber}` });
      return quotation;
    });
  }
}

@Controller('api/enquiries')
export class EnquiriesController {
  constructor(@Inject(EnquiriesService) private service: EnquiriesService, @Inject(Db) private db: Db) {}

  @Get() async list(@Req() req: Request, @Query() query: Record<string, string>) { return this.service.list(await actorFromRequest(this.db, req), query); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.create(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.get(id, await actorFromRequest(this.db, req)); }
  @Patch(':id') async update(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.update(id, body, await actorFromRequest(this.db, req)); }
  @Patch(':id/status') async status(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.updateStatus(id, body, await actorFromRequest(this.db, req)); }
  @Post(':id/convert-to-quotation') async convert(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.convertToQuotation(id, body, await actorFromRequest(this.db, req)); }
}
