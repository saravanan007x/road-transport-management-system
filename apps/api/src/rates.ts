import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { calculateFreight, calculateMargin, rangesOverlap } from './pricing';

const text = (n = 160) => z.string().trim().min(1).max(n);
const opt = (n = 200) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,4})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const ruleSchema = z.object({
  ruleType: z.enum(['DISTANCE_SLAB', 'WEIGHT_SLAB', 'SURCHARGE', 'DISCOUNT']),
  minValue: num,
  maxValue: num.nullish(),
  rate: num,
  isFlat: z.boolean().default(false),
  chargeName: opt(100),
  sortOrder: z.number().int().min(0).default(0)
});

const otherChargeSchema = z.object({
  name: text(100),
  amount: num,
  isTaxable: z.boolean().default(true)
});

const rateCardSchema = z.object({
  branchId: z.string().uuid().nullish(),
  code: text(40).optional(),
  name: text(160),
  rateScope: z.enum(['COMPANY_STANDARD', 'CUSTOMER', 'TRANSPORTER']),
  side: z.enum(['SELLING', 'PURCHASE']),
  customerId: z.string().uuid().nullish(),
  transporterId: z.string().uuid().nullish(),
  originCity: text(100),
  destinationCity: text(100),
  routeCode: opt(80),
  vehicleCategory: opt(80),
  serviceType: z.enum(['FTL', 'PTL', 'ALL']).default('ALL'),
  pricingMethod: z.enum(['FIXED_TRIP', 'PER_KM', 'PER_KG', 'PER_TONNE', 'PER_PACKAGE', 'VEHICLE_BASED', 'DISTANCE_SLAB', 'WEIGHT_SLAB']),
  baseRate: num,
  minimumFreight: num.default(0),
  minimumChargeableWeight: num.default(0),
  additionalStopCharge: num.default(0),
  loadingCharge: num.default(0),
  unloadingCharge: num.default(0),
  detentionChargePerDay: num.default(0),
  fuelSurchargePct: num.default(0),
  tollCharge: num.default(0),
  handlingCharge: num.default(0),
  discountPct: num.default(0),
  otherCharges: z.array(otherChargeSchema).max(30).default([]),
  effectiveFrom: dt,
  effectiveTo: dt.nullish(),
  paymentTerms: opt(300),
  billingConditions: opt(1000),
  rules: z.array(ruleSchema).max(50).optional()
});

const calcSchema = z.object({
  rateCardId: z.string().uuid(),
  purchaseRateCardId: z.string().uuid().nullish(),
  distanceKm: num.nullish(),
  actualWeightKg: num.nullish(),
  chargeableWeightKg: num.nullish(),
  packageCount: z.number().int().min(0).optional(),
  stopsCount: z.number().int().min(0).optional(),
  detentionDays: z.number().int().min(0).optional(),
  taxRatePct: num.nullish(),
  estimatedDirectExpenses: num.nullish(),
  overrideBaseFreight: num.nullish(),
  overrideDiscountAmount: num.nullish(),
  extraCharges: z.array(otherChargeSchema).optional()
});

const contractSchema = z.object({
  branchId: z.string().uuid().nullish(),
  contractNumber: text(50).optional(),
  title: text(200),
  side: z.enum(['SELLING', 'PURCHASE']),
  customerId: z.string().uuid().nullish(),
  transporterId: z.string().uuid().nullish(),
  effectiveFrom: dt,
  effectiveTo: dt,
  paymentTerms: opt(500),
  billingConditions: opt(2000),
  rateCardIds: z.array(z.string().uuid()).max(50).default([]),
  changeNotes: opt(500)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown, partial = false): z.infer<T> {
  const res = (partial ? (schema as unknown as z.ZodObject<any>).partial() : schema).safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data as z.infer<T>;
}

@Injectable()
export class RatesService {
  constructor(@Inject(Db) private db: Db) {}

  private assertSideAccess(actor: Actor, side: string) {
    if (side === 'PURCHASE' && !actor.permissions.includes('rates.cost')) {
      throw new ForbiddenException('Confidential transporter purchase rates require rates.cost permission');
    }
  }

  private async checkOverlap(companyId: string, candidate: { id?: string; side: string; rateScope: string; customerId?: string | null; transporterId?: string | null; originCity: string; destinationCity: string; vehicleCategory?: string | null; serviceType: string; effectiveFrom: Date; effectiveTo: Date | null }) {
    const existing = await this.db.freightRateCard.findMany({
      where: {
        companyId,
        active: true,
        approvalStatus: { in: ['APPROVED', 'PENDING_APPROVAL', 'DRAFT'] },
        side: candidate.side,
        rateScope: candidate.rateScope,
        customerId: candidate.customerId || null,
        transporterId: candidate.transporterId || null,
        originCity: { equals: candidate.originCity, mode: 'insensitive' },
        destinationCity: { equals: candidate.destinationCity, mode: 'insensitive' },
        vehicleCategory: candidate.vehicleCategory || null,
        serviceType: candidate.serviceType,
        ...(candidate.id ? { id: { not: candidate.id } } : {})
      }
    });
    for (const row of existing) {
      if (rangesOverlap(candidate.effectiveFrom, candidate.effectiveTo, row.effectiveFrom, row.effectiveTo)) {
        throw new ConflictException(`Conflicting active rate card (${row.code}) already covers this route, scope, vehicle category and date range`);
      }
    }
  }

  async listRateCards(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'rates.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.FreightRateCardWhereInput = { companyId: actor.companyId };
    if (!actor.allBranches) where.OR = [{ branchId: null }, { branchId: { in: actor.branchIds } }];
    if (!actor.permissions.includes('rates.cost')) {
      if (query.side === 'PURCHASE') throw new ForbiddenException('Permission denied for purchase rates');
      where.side = 'SELLING';
    } else if (query.side) {
      where.side = query.side;
    }
    if (query.rateScope) where.rateScope = query.rateScope;
    if (query.customerId) { checkUuid(query.customerId); where.customerId = query.customerId; }
    if (query.transporterId) { checkUuid(query.transporterId); where.transporterId = query.transporterId; }
    if (query.originCity) where.originCity = { contains: query.originCity, mode: 'insensitive' };
    if (query.destinationCity) where.destinationCity = { contains: query.destinationCity, mode: 'insensitive' };
    if (query.approvalStatus) where.approvalStatus = query.approvalStatus;
    if (query.active === 'true' || query.active === 'false') where.active = query.active === 'true';
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.AND = [{ OR: [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }, { originCity: { contains: q, mode: 'insensitive' } }, { destinationCity: { contains: q, mode: 'insensitive' } }] }];
    }
    const [items, total] = await Promise.all([
      this.db.freightRateCard.findMany({
        where,
        include: { rules: { orderBy: { sortOrder: 'asc' } }, customer: { select: { id: true, code: true, displayName: true } }, transporter: { select: { id: true, code: true, legalName: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.freightRateCard.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async getRateCard(id: string, actor: Actor) {
    requirePermission(actor, 'rates.read');
    checkUuid(id);
    const row = await this.db.freightRateCard.findFirst({
      where: { id, companyId: actor.companyId },
      include: { rules: { orderBy: { sortOrder: 'asc' } }, customer: { select: { id: true, code: true, displayName: true } }, transporter: { select: { id: true, code: true, legalName: true } } }
    });
    if (!row) throw new NotFoundException();
    if (row.branchId) requireBranch(actor, row.branchId);
    this.assertSideAccess(actor, row.side);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'RATE_CARD', entityId: id }, orderBy: { createdAt: 'desc' }, take: 30 });
    return { ...row, activities };
  }

  async createRateCard(body: unknown, actor: Actor) {
    requirePermission(actor, 'rates.write');
    const d = parse(rateCardSchema, body);
    this.assertSideAccess(actor, d.side);
    if (d.rateScope === 'CUSTOMER' && !d.customerId) throw new BadRequestException('Customer is required for customer-specific rate card');
    if (d.rateScope === 'TRANSPORTER' && !d.transporterId) throw new BadRequestException('Transporter is required for transporter-specific rate card');
    if (d.effectiveTo && new Date(d.effectiveTo) < new Date(d.effectiveFrom)) throw new BadRequestException('Expiry date must be on or after effective start date');

    if (d.branchId) {
      const b = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } });
      if (!b) throw new BadRequestException('Invalid branch');
      requireBranch(actor, b.id);
    }
    if (d.customerId) {
      const c = await this.db.customer.findFirst({ where: { id: d.customerId, companyId: actor.companyId } });
      if (!c) throw new BadRequestException('Invalid customer');
    }
    if (d.transporterId) {
      const t = await this.db.transporter.findFirst({ where: { id: d.transporterId, companyId: actor.companyId } });
      if (!t) throw new BadRequestException('Invalid transporter');
    }

    const effFrom = new Date(d.effectiveFrom);
    const effTo = d.effectiveTo ? new Date(d.effectiveTo) : null;
    await this.checkOverlap(actor.companyId, { side: d.side, rateScope: d.rateScope, customerId: d.customerId, transporterId: d.transporterId, originCity: d.originCity, destinationCity: d.destinationCity, vehicleCategory: d.vehicleCategory, serviceType: d.serviceType, effectiveFrom: effFrom, effectiveTo: effTo });

    try {
      return await this.db.$transaction(async tx => {
        const code = d.code || (await nextDocumentNumber(tx, actor.companyId, 'RATE_CARD', { branchId: d.branchId })).number;
        const row = await tx.freightRateCard.create({
          data: {
            companyId: actor.companyId,
            branchId: d.branchId || null,
            code,
            name: d.name,
            rateScope: d.rateScope,
            side: d.side,
            customerId: d.customerId || null,
            transporterId: d.transporterId || null,
            originCity: d.originCity,
            destinationCity: d.destinationCity,
            routeCode: d.routeCode || null,
            vehicleCategory: d.vehicleCategory || null,
            serviceType: d.serviceType,
            pricingMethod: d.pricingMethod,
            baseRate: String(d.baseRate),
            minimumFreight: String(d.minimumFreight),
            minimumChargeableWeight: String(d.minimumChargeableWeight),
            additionalStopCharge: String(d.additionalStopCharge),
            loadingCharge: String(d.loadingCharge),
            unloadingCharge: String(d.unloadingCharge),
            detentionChargePerDay: String(d.detentionChargePerDay),
            fuelSurchargePct: String(d.fuelSurchargePct),
            tollCharge: String(d.tollCharge),
            handlingCharge: String(d.handlingCharge),
            discountPct: String(d.discountPct),
            otherCharges: d.otherCharges as unknown as Prisma.InputJsonValue,
            effectiveFrom: effFrom,
            effectiveTo: effTo,
            paymentTerms: d.paymentTerms || null,
            billingConditions: d.billingConditions || null,
            rules: d.rules?.length ? { create: d.rules.map((r, i) => ({ ruleType: r.ruleType, minValue: String(r.minValue), maxValue: r.maxValue != null ? String(r.maxValue) : null, rate: String(r.rate), isFlat: r.isFlat, chargeName: r.chargeName || null, sortOrder: r.sortOrder ?? i })) } : undefined
          },
          include: { rules: { orderBy: { sortOrder: 'asc' } } }
        });
        await recordActivity(tx, actor, 'RATE_CARD', row.id, 'CREATE', { toStatus: 'DRAFT', note: `Created rate card ${row.code}` });
        return row;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Rate card code already exists');
      throw e;
    }
  }

  async updateRateCard(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'rates.write');
    const prior = await this.getRateCard(id, actor);
    const d = parse(rateCardSchema, body, true);
    if (d.side) this.assertSideAccess(actor, d.side);
    const effFrom = d.effectiveFrom ? new Date(d.effectiveFrom) : prior.effectiveFrom;
    const effTo = d.effectiveTo !== undefined ? (d.effectiveTo ? new Date(d.effectiveTo) : null) : prior.effectiveTo;
    if (effTo && effTo < effFrom) throw new BadRequestException('Expiry date must be on or after effective start date');
    await this.checkOverlap(actor.companyId, {
      id,
      side: d.side || prior.side,
      rateScope: d.rateScope || prior.rateScope,
      customerId: d.customerId !== undefined ? d.customerId : prior.customerId,
      transporterId: d.transporterId !== undefined ? d.transporterId : prior.transporterId,
      originCity: d.originCity || prior.originCity,
      destinationCity: d.destinationCity || prior.destinationCity,
      vehicleCategory: d.vehicleCategory !== undefined ? d.vehicleCategory : prior.vehicleCategory,
      serviceType: d.serviceType || prior.serviceType,
      effectiveFrom: effFrom,
      effectiveTo: effTo
    });

    const { rules, ...rest } = d;
    const data: Record<string, any> = { ...rest };
    for (const k of ['baseRate', 'minimumFreight', 'minimumChargeableWeight', 'additionalStopCharge', 'loadingCharge', 'unloadingCharge', 'detentionChargePerDay', 'fuelSurchargePct', 'tollCharge', 'handlingCharge', 'discountPct']) {
      if (data[k] !== undefined) data[k] = String(data[k]);
    }
    if (data.effectiveFrom) data.effectiveFrom = effFrom;
    if (data.effectiveTo !== undefined) data.effectiveTo = effTo;
    if (rules) data.rules = { deleteMany: {}, create: rules.map((r, i) => ({ ruleType: r.ruleType, minValue: String(r.minValue), maxValue: r.maxValue != null ? String(r.maxValue) : null, rate: String(r.rate), isFlat: r.isFlat, chargeName: r.chargeName || null, sortOrder: r.sortOrder ?? i })) };

    return this.db.$transaction(async tx => {
      const row = await tx.freightRateCard.update({ where: { id }, data, include: { rules: { orderBy: { sortOrder: 'asc' } } } });
      await recordActivity(tx, actor, 'RATE_CARD', id, 'UPDATE', { note: 'Updated rate card' });
      return row;
    });
  }

  async approveRateCard(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'contracts.approve');
    const prior = await this.getRateCard(id, actor);
    const d = parse(z.object({ approvalStatus: z.enum(['APPROVED', 'REJECTED', 'PENDING_APPROVAL']), note: opt(500) }), body);
    return this.db.$transaction(async tx => {
      const row = await tx.freightRateCard.update({
        where: { id },
        data: { approvalStatus: d.approvalStatus, ...(d.approvalStatus === 'APPROVED' ? { approvedById: actor.id, approvedAt: new Date() } : {}) }
      });
      await recordActivity(tx, actor, 'RATE_CARD', id, 'APPROVAL', { fromStatus: prior.approvalStatus, toStatus: d.approvalStatus, note: d.note || null });
      return row;
    });
  }

  async toggleRateCard(id: string, active: boolean, actor: Actor) {
    requirePermission(actor, 'rates.write');
    await this.getRateCard(id, actor);
    const row = await this.db.freightRateCard.update({ where: { id }, data: { active } });
    await this.db.auditEvent.create({ data: { companyId: actor.companyId, actorId: actor.id, entity: 'rate_card', entityId: id, action: active ? 'ACTIVATE' : 'DEACTIVATE' } });
    return row;
  }

  async calculate(body: unknown, actor: Actor) {
    requirePermission(actor, 'rates.read');
    const d = parse(calcSchema, body);
    const card = await this.getRateCard(d.rateCardId, actor);
    const selling = calculateFreight(card, d);
    let purchase: ReturnType<typeof calculateFreight> | null = null;
    let margin: ReturnType<typeof calculateMargin> | null = null;
    if (d.purchaseRateCardId && actor.permissions.includes('rates.cost')) {
      const pCard = await this.getRateCard(d.purchaseRateCardId, actor);
      purchase = calculateFreight(pCard, d);
      if (actor.permissions.includes('quotations.margin')) {
        margin = calculateMargin(selling.taxableAmount, purchase.taxableAmount, d.estimatedDirectExpenses || 0);
      }
    }
    return { selling, ...(purchase ? { purchase } : {}), ...(margin ? { margin } : {}) };
  }

  // --- Freight Contracts ---
  async listContracts(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'contracts.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.FreightContractWhereInput = { companyId: actor.companyId, ...(actor.allBranches ? {} : branchWhere(actor)) };
    if (!actor.permissions.includes('rates.cost')) {
      if (query.side === 'PURCHASE') throw new ForbiddenException('Permission denied for purchase contracts');
      where.side = 'SELLING';
    } else if (query.side) {
      where.side = query.side;
    }
    if (query.approvalStatus) where.approvalStatus = query.approvalStatus;
    if (query.active === 'true' || query.active === 'false') where.active = query.active === 'true';
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [{ contractNumber: { contains: q, mode: 'insensitive' } }, { title: { contains: q, mode: 'insensitive' } }];
    }
    const [items, total] = await Promise.all([
      this.db.freightContract.findMany({
        where,
        include: { customer: { select: { id: true, code: true, displayName: true } }, transporter: { select: { id: true, code: true, legalName: true } }, _count: { select: { versions: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.freightContract.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async getContract(id: string, actor: Actor) {
    requirePermission(actor, 'contracts.read');
    checkUuid(id);
    const row = await this.db.freightContract.findFirst({
      where: { id, companyId: actor.companyId },
      include: { versions: { orderBy: { versionNumber: 'desc' } }, customer: { select: { id: true, code: true, displayName: true } }, transporter: { select: { id: true, code: true, legalName: true } } }
    });
    if (!row) throw new NotFoundException();
    if (row.branchId) requireBranch(actor, row.branchId);
    this.assertSideAccess(actor, row.side);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'CONTRACT', entityId: id }, orderBy: { createdAt: 'desc' }, take: 30 });
    return { ...row, activities };
  }

  async createContract(body: unknown, actor: Actor) {
    requirePermission(actor, 'contracts.write');
    const d = parse(contractSchema, body);
    this.assertSideAccess(actor, d.side);
    if (new Date(d.effectiveTo) < new Date(d.effectiveFrom)) throw new BadRequestException('Contract expiry must be on or after start date');
    if (d.side === 'SELLING' && !d.customerId) throw new BadRequestException('Customer is required for selling contract');
    if (d.side === 'PURCHASE' && !d.transporterId) throw new BadRequestException('Transporter is required for purchase contract');
    if (d.customerId && !(await this.db.customer.findFirst({ where: { id: d.customerId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid customer');
    if (d.transporterId && !(await this.db.transporter.findFirst({ where: { id: d.transporterId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid transporter');

    const rateCards = d.rateCardIds.length
      ? await this.db.freightRateCard.findMany({ where: { id: { in: d.rateCardIds }, companyId: actor.companyId }, include: { rules: true } })
      : [];
    if (rateCards.length !== d.rateCardIds.length) throw new BadRequestException('One or more rate cards are invalid');

    return this.db.$transaction(async tx => {
      const contractNumber = d.contractNumber || (await nextDocumentNumber(tx, actor.companyId, 'CONTRACT', { branchId: d.branchId })).number;
      const contract = await tx.freightContract.create({
        data: {
          companyId: actor.companyId,
          branchId: d.branchId || null,
          contractNumber,
          title: d.title,
          side: d.side,
          customerId: d.customerId || null,
          transporterId: d.transporterId || null,
          effectiveFrom: new Date(d.effectiveFrom),
          effectiveTo: new Date(d.effectiveTo),
          paymentTerms: d.paymentTerms || null,
          billingConditions: d.billingConditions || null,
          versions: {
            create: {
              versionNumber: 1,
              effectiveFrom: new Date(d.effectiveFrom),
              effectiveTo: new Date(d.effectiveTo),
              termsSnapshot: { paymentTerms: d.paymentTerms || null, billingConditions: d.billingConditions || null },
              rateCardIds: d.rateCardIds,
              rateRulesSnapshot: rateCards as unknown as Prisma.InputJsonValue,
              changeNotes: d.changeNotes || 'Initial contract version',
              createdById: actor.id
            }
          }
        },
        include: { versions: true }
      });
      await recordActivity(tx, actor, 'CONTRACT', contract.id, 'CREATE', { toStatus: 'DRAFT', note: `Created contract ${contract.contractNumber} v1` });
      return contract;
    });
  }

  async addContractVersion(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'contracts.write');
    const prior = await this.getContract(id, actor);
    const d = parse(z.object({ effectiveFrom: dt, effectiveTo: dt, paymentTerms: opt(500), billingConditions: opt(2000), rateCardIds: z.array(z.string().uuid()).max(50).default([]), changeNotes: text(500) }), body);
    if (new Date(d.effectiveTo) < new Date(d.effectiveFrom)) throw new BadRequestException('Contract expiry must be on or after start date');
    const rateCards = d.rateCardIds.length
      ? await this.db.freightRateCard.findMany({ where: { id: { in: d.rateCardIds }, companyId: actor.companyId }, include: { rules: true } })
      : [];
    if (rateCards.length !== d.rateCardIds.length) throw new BadRequestException('One or more rate cards are invalid');
    const nextVersion = prior.currentVersion + 1;

    return this.db.$transaction(async tx => {
      await tx.freightContractVersion.create({
        data: {
          contractId: id,
          versionNumber: nextVersion,
          effectiveFrom: new Date(d.effectiveFrom),
          effectiveTo: new Date(d.effectiveTo),
          termsSnapshot: { paymentTerms: d.paymentTerms || null, billingConditions: d.billingConditions || null },
          rateCardIds: d.rateCardIds,
          rateRulesSnapshot: rateCards as unknown as Prisma.InputJsonValue,
          changeNotes: d.changeNotes,
          createdById: actor.id
        }
      });
      const updated = await tx.freightContract.update({
        where: { id },
        data: { currentVersion: nextVersion, effectiveFrom: new Date(d.effectiveFrom), effectiveTo: new Date(d.effectiveTo), paymentTerms: d.paymentTerms || null, billingConditions: d.billingConditions || null, approvalStatus: 'PENDING_APPROVAL' },
        include: { versions: { orderBy: { versionNumber: 'desc' } } }
      });
      await recordActivity(tx, actor, 'CONTRACT', id, 'NEW_VERSION', { fromStatus: prior.approvalStatus, toStatus: 'PENDING_APPROVAL', note: `Created version ${nextVersion}: ${d.changeNotes}` });
      return updated;
    });
  }

  async approveContract(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'contracts.approve');
    const prior = await this.getContract(id, actor);
    const d = parse(z.object({ approvalStatus: z.enum(['APPROVED', 'REJECTED', 'PENDING_APPROVAL']), note: opt(500) }), body);
    return this.db.$transaction(async tx => {
      const row = await tx.freightContract.update({
        where: { id },
        data: { approvalStatus: d.approvalStatus, ...(d.approvalStatus === 'APPROVED' ? { approvedById: actor.id, approvedAt: new Date() } : {}) }
      });
      await recordActivity(tx, actor, 'CONTRACT', id, 'APPROVAL', { fromStatus: prior.approvalStatus, toStatus: d.approvalStatus, note: d.note || null });
      return row;
    });
  }
}

@Controller('api/rate-cards')
export class RateCardsController {
  constructor(@Inject(RatesService) private service: RatesService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listRateCards(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.createRateCard(body, await actorFromRequest(this.db, req)); }
  @Post('calculate') async calculate(@Req() req: Request, @Body() body: unknown) { return this.service.calculate(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.getRateCard(id, await actorFromRequest(this.db, req)); }
  @Patch(':id') async update(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.updateRateCard(id, body, await actorFromRequest(this.db, req)); }
  @Patch(':id/approve') async approve(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.approveRateCard(id, body, await actorFromRequest(this.db, req)); }
  @Patch(':id/status') async status(@Req() req: Request, @Param('id') id: string, @Body() body: { active: boolean }) { return this.service.toggleRateCard(id, Boolean(body?.active), await actorFromRequest(this.db, req)); }
}

@Controller('api/contracts')
export class ContractsController {
  constructor(@Inject(RatesService) private service: RatesService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listContracts(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.createContract(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.getContract(id, await actorFromRequest(this.db, req)); }
  @Post(':id/versions') async addVersion(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.addContractVersion(id, body, await actorFromRequest(this.db, req)); }
  @Patch(':id/approve') async approve(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.approveContract(id, body, await actorFromRequest(this.db, req)); }
}
