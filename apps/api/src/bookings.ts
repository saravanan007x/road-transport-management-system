import { BadRequestException, Body, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { calculateFreight, formatMoney, toMicros } from './pricing';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 200) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,3})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const chargeSchema = z.object({
  chargeType: text(60),
  description: text(200),
  amount: num,
  isTaxable: z.boolean().default(true)
});

const bookingSchema = z.object({
  branchId: z.string().uuid(),
  customerId: z.string().uuid(),
  contractId: z.string().uuid().nullish(),
  rateCardId: z.string().uuid().nullish(),
  bookingDate: dt.optional(),
  customerPoNumber: opt(80),
  transportMode: z.enum(['ROAD', 'MULTIMODAL']).default('ROAD'),
  serviceCategory: z.enum(['FTL', 'PTL', 'EXPRESS', 'PARCEL', 'CONTRACT']),
  loadType: z.enum(['FTL', 'PTL']),
  pickupAddress: text(500),
  pickupCity: text(100),
  pickupState: opt(100),
  pickupPinCode: opt(20),
  pickupContactName: opt(120),
  pickupContactPhone: opt(30),
  deliveryAddress: text(500),
  deliveryCity: text(100),
  deliveryState: opt(100),
  deliveryPinCode: opt(20),
  deliveryContactName: opt(120),
  deliveryContactPhone: opt(30),
  requestedVehicleType: opt(100),
  scheduledPickupDate: dt.nullish(),
  expectedDeliveryDate: dt.nullish(),
  totalPackages: z.number().int().min(1).default(1),
  actualWeight: num,
  chargeableWeight: num,
  distanceKm: num.nullish(),
  stopsCount: z.number().int().min(0).default(0),
  baseFreight: num.nullish(),
  discountAmount: num.default(0),
  taxRatePct: num.default(0),
  charges: z.array(chargeSchema).max(30).default([]),
  paymentTerms: opt(500),
  specialInstructions: opt(2000),
  amendmentReason: opt(500)
});

const statusSchema = z.object({
  status: z.enum(['DRAFT', 'PENDING_CONFIRMATION', 'CONFIRMED', 'AWAITING_VEHICLE_ALLOCATION', 'ON_HOLD', 'CANCELLED']),
  reason: opt(500)
});

export const BOOKING_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['PENDING_CONFIRMATION', 'CONFIRMED', 'ON_HOLD', 'CANCELLED'],
  PENDING_CONFIRMATION: ['CONFIRMED', 'ON_HOLD', 'CANCELLED', 'DRAFT'],
  CONFIRMED: ['AWAITING_VEHICLE_ALLOCATION', 'ON_HOLD', 'CANCELLED'],
  AWAITING_VEHICLE_ALLOCATION: ['ON_HOLD', 'CANCELLED'],
  ON_HOLD: ['PENDING_CONFIRMATION', 'CONFIRMED', 'AWAITING_VEHICLE_ALLOCATION', 'CANCELLED'],
  CANCELLED: []
};

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown, partial = false): z.infer<T> {
  const res = (partial ? (schema as unknown as z.ZodObject<any>).partial() : schema).safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data as z.infer<T>;
}

@Injectable()
export class BookingsService {
  constructor(@Inject(Db) private db: Db) {}

  async list(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'bookings.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.BookingWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.status) where.status = query.status;
    if (query.customerId) { checkUuid(query.customerId); where.customerId = query.customerId; }
    if (query.readyForDispatch === 'true' || query.readyForDispatch === 'false') where.readyForDispatch = query.readyForDispatch === 'true';
    if (query.fromDate || query.toDate) {
      where.bookingDate = {
        ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}),
        ...(query.toDate ? { lte: new Date(query.toDate) } : {})
      };
    }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { bookingNumber: { contains: q, mode: 'insensitive' } },
        { customerPoNumber: { contains: q, mode: 'insensitive' } },
        { pickupCity: { contains: q, mode: 'insensitive' } },
        { deliveryCity: { contains: q, mode: 'insensitive' } }
      ];
    }
    const [items, total] = await Promise.all([
      this.db.booking.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          customer: { select: { id: true, code: true, displayName: true } },
          quotation: { select: { id: true, quotationNumber: true } },
          _count: { select: { consignments: true, lorryReceipts: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.booking.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async get(id: string, actor: Actor) {
    requirePermission(actor, 'bookings.read');
    checkUuid(id);
    const row = await this.db.booking.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        charges: true,
        branch: { select: { id: true, code: true, name: true } },
        customer: { select: { id: true, code: true, displayName: true, legalName: true, creditLimit: true, creditDays: true } },
        quotation: { select: { id: true, quotationNumber: true, versionNumber: true } },
        contract: { select: { id: true, contractNumber: true, title: true } },
        consignments: { include: { _count: { select: { items: true, lorryReceipts: true } } }, orderBy: { createdAt: 'desc' } },
        lorryReceipts: { select: { id: true, lrNumber: true, terminology: true, status: true, freightPaymentMode: true, createdAt: true }, orderBy: { createdAt: 'desc' } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'BOOKING', entityId: id }, orderBy: { createdAt: 'desc' }, take: 50 });
    return { ...row, activities };
  }

  async create(body: unknown, actor: Actor) {
    requirePermission(actor, 'bookings.write');
    const d = parse(bookingSchema, body);
    const branch = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } });
    if (!branch) throw new BadRequestException('Invalid branch');
    requireBranch(actor, branch.id);
    const customer = await this.db.customer.findFirst({ where: { id: d.customerId, companyId: actor.companyId } });
    if (!customer) throw new BadRequestException('Invalid customer');
    requireBranch(actor, customer.branchId);

    let rateCard: any = null;
    if (d.rateCardId) {
      rateCard = await this.db.freightRateCard.findFirst({ where: { id: d.rateCardId, companyId: actor.companyId, active: true }, include: { rules: true } });
      if (!rateCard) throw new BadRequestException('Invalid rate card');
    }
    if (d.contractId) {
      const ctr = await this.db.freightContract.findFirst({ where: { id: d.contractId, companyId: actor.companyId, active: true } });
      if (!ctr) throw new BadRequestException('Invalid contract');
    }

    const calc = rateCard
      ? calculateFreight(rateCard, {
          distanceKm: d.distanceKm,
          actualWeightKg: d.actualWeight,
          chargeableWeightKg: d.chargeableWeight,
          packageCount: d.totalPackages,
          stopsCount: d.stopsCount,
          taxRatePct: d.taxRatePct,
          overrideBaseFreight: d.baseFreight,
          overrideDiscountAmount: d.discountAmount,
          extraCharges: d.charges.map(c => ({ name: c.description, amount: c.amount, isTaxable: c.isTaxable }))
        })
      : calculateFreight(
          { pricingMethod: 'FIXED_TRIP', baseRate: d.baseFreight ?? 0 },
          {
            actualWeightKg: d.actualWeight,
            chargeableWeightKg: d.chargeableWeight,
            packageCount: d.totalPackages,
            taxRatePct: d.taxRatePct,
            overrideDiscountAmount: d.discountAmount,
            extraCharges: d.charges.map(c => ({ name: c.description, amount: c.amount, isTaxable: c.isTaxable }))
          }
        );

    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const prefs = (company.preferences || {}) as Record<string, any>;
    let creditCheckStatus = 'NOT_APPLICABLE';
    let creditWarningNote: string | null = null;
    if (customer.creditLimit) {
      const openInvoices = await this.db.freightInvoice.findMany({
        where: { companyId: actor.companyId, customerId: customer.id, invoiceType: { in: ['TAX_INVOICE', 'DEBIT_NOTE'] }, status: { in: ['FINALIZED', 'PARTIALLY_PAID'] } },
        select: { balanceAmount: true }
      });
      const existingOutstandingM = openInvoices.reduce((s, inv) => s + toMicros(inv.balanceAmount.toString()), 0n);
      const projectedExposureM = existingOutstandingM + toMicros(calc.totalAmount);
      if (projectedExposureM > toMicros(customer.creditLimit.toString())) {
        creditCheckStatus = prefs.creditCheckMode === 'APPROVAL_REQUIRED' ? 'APPROVAL_REQUIRED' : 'WARNING';
        creditWarningNote = `Projected exposure (${formatMoney(projectedExposureM)}: existing receivables ${formatMoney(existingOutstandingM)} + booking ${calc.totalAmount}) exceeds customer configured credit limit (${customer.creditLimit}).`;
      } else {
        creditCheckStatus = 'WITHIN_LIMIT';
      }
    }

    const customerSnapshot = { id: customer.id, code: customer.code, legalName: customer.legalName, displayName: customer.displayName, gstin: customer.gstin, phone: customer.phone, email: customer.email, paymentTerms: customer.paymentTerms };
    const rateSnapshot = rateCard ? { id: rateCard.id, code: rateCard.code, name: rateCard.name, pricingMethod: rateCard.pricingMethod, baseRate: rateCard.baseRate.toString(), charges: calc.charges } : { manual: true, charges: calc.charges };

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'BOOKING', { branchId: branch.id, branchCode: branch.code });
      const chargeRows = calc.charges.map(c => ({ chargeType: c.code, description: c.description, amount: c.amount, isTaxable: c.isTaxable }));
      const row = await tx.booking.create({
        data: {
          companyId: actor.companyId,
          branchId: branch.id,
          bookingNumber: seq.number,
          bookingDate: d.bookingDate ? new Date(d.bookingDate) : new Date(),
          customerId: customer.id,
          contractId: d.contractId || null,
          rateCardId: rateCard?.id || null,
          customerPoNumber: d.customerPoNumber || null,
          transportMode: d.transportMode,
          serviceCategory: d.serviceCategory,
          loadType: d.loadType,
          pickupAddress: d.pickupAddress,
          pickupCity: d.pickupCity,
          pickupState: d.pickupState || null,
          pickupPinCode: d.pickupPinCode || null,
          pickupContactName: d.pickupContactName || null,
          pickupContactPhone: d.pickupContactPhone || null,
          deliveryAddress: d.deliveryAddress,
          deliveryCity: d.deliveryCity,
          deliveryState: d.deliveryState || null,
          deliveryPinCode: d.deliveryPinCode || null,
          deliveryContactName: d.deliveryContactName || null,
          deliveryContactPhone: d.deliveryContactPhone || null,
          requestedVehicleType: d.requestedVehicleType || null,
          scheduledPickupDate: d.scheduledPickupDate ? new Date(d.scheduledPickupDate) : null,
          expectedDeliveryDate: d.expectedDeliveryDate ? new Date(d.expectedDeliveryDate) : null,
          totalPackages: d.totalPackages,
          actualWeight: String(d.actualWeight),
          chargeableWeight: String(d.chargeableWeight),
          baseFreight: calc.baseFreight,
          additionalChargesTotal: calc.additionalChargesTotal,
          discountAmount: calc.discountAmount,
          taxAmount: calc.taxAmount,
          totalFreight: calc.totalAmount,
          paymentTerms: d.paymentTerms || customer.paymentTerms || null,
          specialInstructions: d.specialInstructions || null,
          creditCheckStatus,
          creditWarningNote,
          customerSnapshot: customerSnapshot as Prisma.InputJsonValue,
          rateSnapshot: rateSnapshot as Prisma.InputJsonValue,
          status: 'DRAFT',
          createdById: actor.id,
          charges: chargeRows.length ? { create: chargeRows } : undefined
        },
        include: { charges: true }
      });
      await recordActivity(tx, actor, 'BOOKING', row.id, 'CREATE', { toStatus: 'DRAFT', note: `Created direct booking ${row.bookingNumber}` });
      return row;
    });
  }

  async amend(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'bookings.write');
    const prior = await this.get(id, actor);
    if (prior.status === 'CANCELLED') throw new BadRequestException('Cancelled bookings cannot be amended');
    const d = parse(bookingSchema, body, true);
    const data: Record<string, any> = { amendmentCount: prior.amendmentCount + 1 };
    for (const k of ['customerPoNumber', 'pickupAddress', 'pickupCity', 'pickupState', 'pickupPinCode', 'pickupContactName', 'pickupContactPhone', 'deliveryAddress', 'deliveryCity', 'deliveryState', 'deliveryPinCode', 'deliveryContactName', 'deliveryContactPhone', 'requestedVehicleType', 'totalPackages', 'paymentTerms', 'specialInstructions']) {
      if ((d as any)[k] !== undefined) data[k] = (d as any)[k];
    }
    if (d.scheduledPickupDate) data.scheduledPickupDate = new Date(d.scheduledPickupDate);
    if (d.expectedDeliveryDate) data.expectedDeliveryDate = new Date(d.expectedDeliveryDate);
    if (d.actualWeight !== undefined) data.actualWeight = String(d.actualWeight);
    if (d.chargeableWeight !== undefined) data.chargeableWeight = String(d.chargeableWeight);
    if (d.baseFreight !== undefined) {
      const baseM = toMicros(d.baseFreight);
      const addM = toMicros(prior.additionalChargesTotal.toString());
      const discM = toMicros(d.discountAmount !== undefined ? d.discountAmount : prior.discountAmount.toString());
      const taxM = toMicros(prior.taxAmount.toString());
      data.baseFreight = formatMoney(baseM);
      data.discountAmount = formatMoney(discM);
      data.totalFreight = formatMoney(baseM + addM - discM + taxM);
    }

    return this.db.$transaction(async tx => {
      const row = await tx.booking.update({ where: { id }, data, include: { charges: true } });
      await recordActivity(tx, actor, 'BOOKING', id, 'AMEND', { note: d.amendmentReason || `Booking amended (#${row.amendmentCount})` });
      return row;
    });
  }

  async updateStatus(id: string, body: unknown, actor: Actor) {
    const prior = await this.get(id, actor);
    const d = parse(statusSchema, body);
    if (['CONFIRMED', 'AWAITING_VEHICLE_ALLOCATION'].includes(d.status)) requirePermission(actor, 'bookings.confirm');
    else if (d.status === 'CANCELLED') requirePermission(actor, 'bookings.cancel');
    else requirePermission(actor, 'bookings.write');

    const allowed = BOOKING_TRANSITIONS[prior.status] || [];
    if (!allowed.includes(d.status)) throw new BadRequestException(`Cannot transition booking from ${prior.status} to ${d.status}`);
    if (['ON_HOLD', 'CANCELLED'].includes(d.status) && !d.reason) throw new BadRequestException('Reason is required for hold or cancellation');

    const readyForDispatch = ['CONFIRMED', 'AWAITING_VEHICLE_ALLOCATION'].includes(d.status);
    return this.db.$transaction(async tx => {
      const row = await tx.booking.update({
        where: { id },
        data: {
          status: d.status,
          readyForDispatch,
          ...(d.status === 'CONFIRMED' ? { confirmedById: actor.id, confirmedAt: new Date() } : {}),
          ...(d.status === 'ON_HOLD' ? { holdReason: d.reason } : {}),
          ...(d.status === 'CANCELLED' ? { cancellationReason: d.reason } : {})
        }
      });
      await recordActivity(tx, actor, 'BOOKING', id, 'STATUS_CHANGE', { fromStatus: prior.status, toStatus: d.status, note: d.reason || null });
      return row;
    });
  }
}

@Controller('api/bookings')
export class BookingsController {
  constructor(@Inject(BookingsService) private service: BookingsService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.list(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.create(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.get(id, await actorFromRequest(this.db, req)); }
  @Patch(':id') async amend(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.amend(id, body, await actorFromRequest(this.db, req)); }
  @Patch(':id/status') async status(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.updateStatus(id, body, await actorFromRequest(this.db, req)); }
}
