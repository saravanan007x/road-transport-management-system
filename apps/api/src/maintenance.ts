import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { lockRows } from './idempotency';
import { formatMoney, mulMicros, toMicros } from './pricing';
import { assertMakerChecker, postJournal } from './ledger';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 1000) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,4})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const workshopSchema = z.object({
  branchId: z.string().uuid().nullish(),
  code: text(40),
  name: text(160),
  category: z.enum(['INTERNAL', 'AUTHORIZED_SERVICE', 'LOCAL_WORKSHOP', 'TYRE_SHOP', 'BATTERY_DEALER']).default('LOCAL_WORKSHOP'),
  contactName: opt(120),
  phone: opt(30),
  email: z.string().email().nullish().or(z.literal('')),
  address: opt(500),
  gstin: opt(30),
  paymentTerms: opt(200),
  active: z.boolean().default(true)
});

const scheduleSchema = z.object({
  branchId: z.string().uuid().nullish(),
  vehicleId: z.string().uuid(),
  title: text(160),
  maintenanceType: z.enum(['PREVENTIVE', 'SCHEDULED_SERVICE', 'TYRE_INSPECTION', 'BATTERY_CHECK', 'PERMIT_CHECK', 'CUSTOM']).default('PREVENTIVE'),
  policySource: opt(160),
  intervalDays: z.number().int().min(1).max(3650).nullish(),
  intervalKm: z.number().int().min(100).max(1000000).nullish(),
  intervalHours: num.nullish(),
  warningDays: z.number().int().min(0).max(180).default(7),
  warningKm: z.number().int().min(0).max(50000).default(500),
  lastServiceDate: dt.nullish(),
  lastServiceOdometer: z.number().int().min(0).max(99999999).nullish(),
  lastServiceHours: num.nullish(),
  nextDueDate: dt.nullish(),
  nextDueOdometer: z.number().int().min(0).max(99999999).nullish(),
  nextDueHours: num.nullish(),
  estimatedCost: num.nullish(),
  notes: opt(1000),
  active: z.boolean().default(true)
});

const partItemSchema = z.object({
  itemType: z.enum(['SPARE_PART', 'TYRE', 'BATTERY', 'CONSUMABLE', 'LABOUR']).default('SPARE_PART'),
  partName: text(160),
  partNumber: opt(80),
  serialNumber: opt(80),
  axlePosition: opt(40),
  quantity: num.default(1),
  unit: text(30).default('PCS'),
  unitCost: num,
  warrantyMonths: z.number().int().min(0).max(120).nullish(),
  notes: opt(500)
});

const createWorkOrderSchema = z.object({
  branchId: z.string().uuid(),
  vehicleId: z.string().uuid(),
  scheduleId: z.string().uuid().nullish(),
  workshopId: z.string().uuid().nullish(),
  incidentId: z.string().uuid().nullish(),
  tripId: z.string().uuid().nullish(),
  maintenanceType: z.enum(['PREVENTIVE', 'CORRECTIVE', 'SCHEDULED_SERVICE', 'UNSCHEDULED_REPAIR', 'BREAKDOWN', 'TYRE', 'BATTERY']).default('CORRECTIVE'),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('MEDIUM'),
  blocksAllocation: z.boolean().default(true),
  reportedAt: dt.optional(),
  odometerAtService: z.number().int().min(0).max(99999999).nullish(),
  operatingHoursAtService: num.nullish(),
  problemDescription: text(2000),
  estimatedCost: num.default(0),
  paidBy: z.enum(['COMPANY_CASH', 'COMPANY_BANK', 'VENDOR']).default('COMPANY_BANK'),
  cashBankAccountId: z.string().uuid().nullish()
});

const inspectSchema = z.object({
  inspectionReport: text(2000),
  estimatedCost: num.optional(),
  workshopId: z.string().uuid().nullish(),
  blocksAllocation: z.boolean().optional()
});

const completeSchema = z.object({
  completedAt: dt.optional(),
  odometerAtService: z.number().int().min(0).max(99999999).nullish(),
  operatingHoursAtService: num.nullish(),
  actualLabourCost: num.default(0),
  taxAmount: num.default(0),
  vendorInvoiceRef: opt(80),
  paidBy: z.enum(['COMPANY_CASH', 'COMPANY_BANK', 'VENDOR']).optional(),
  cashBankAccountId: z.string().uuid().nullish(),
  items: z.array(partItemSchema).default([])
});

const releaseSchema = z.object({
  releaseRemarks: opt(1000)
});

const complianceRuleSchema = z.object({
  documentType: text(80),
  entityScope: z.enum(['VEHICLE', 'DRIVER']),
  ownershipTypes: z.array(z.enum(['OWNED', 'ATTACHED', 'HIRED', 'LEASED', 'TRANSPORTER'])).default([]),
  vehicleCategories: z.array(text(80)).default([]),
  jurisdiction: opt(100),
  mandatory: z.boolean().default(true),
  reminderDays: z.number().int().min(0).max(365).default(30),
  blockOnMissing: z.boolean().default(false),
  blockOnExpired: z.boolean().default(true),
  blockOnUnverified: z.boolean().default(false),
  active: z.boolean().default(true)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

export type ScheduleStatus = 'OVERDUE' | 'DUE' | 'UPCOMING' | 'OK';

export function evaluateScheduleStatus(
  schedule: {
    nextDueDate?: Date | null;
    nextDueOdometer?: number | null;
    nextDueHours?: Prisma.Decimal | number | string | null;
    warningDays: number;
    warningKm: number;
  },
  vehicle: { odometer?: number | null; operatingHours?: Prisma.Decimal | number | string | null },
  now = new Date()
): { status: ScheduleStatus; reasons: string[]; daysRemaining: number | null; kmRemaining: number | null } {
  const reasons: string[] = [];
  let status: ScheduleStatus = 'OK';
  let daysRemaining: number | null = null;
  let kmRemaining: number | null = null;

  const rank: Record<ScheduleStatus, number> = { OK: 0, UPCOMING: 1, DUE: 2, OVERDUE: 3 };
  const promote = (s: ScheduleStatus, reason: string) => {
    reasons.push(reason);
    if (rank[s] > rank[status]) status = s;
  };

  if (schedule.nextDueDate) {
    daysRemaining = Math.ceil((schedule.nextDueDate.getTime() - now.getTime()) / 86400000);
    if (daysRemaining < 0) promote('OVERDUE', `Overdue by ${Math.abs(daysRemaining)} day(s)`);
    else if (daysRemaining === 0) promote('DUE', 'Due today by calendar schedule');
    else if (daysRemaining <= schedule.warningDays) promote('UPCOMING', `Due in ${daysRemaining} day(s)`);
  }

  if (schedule.nextDueOdometer != null && vehicle.odometer != null) {
    kmRemaining = schedule.nextDueOdometer - vehicle.odometer;
    if (kmRemaining < 0) promote('OVERDUE', `Overdue by ${Math.abs(kmRemaining)} km`);
    else if (kmRemaining === 0) promote('DUE', 'Due now by odometer reading');
    else if (kmRemaining <= schedule.warningKm) promote('UPCOMING', `Due in ${kmRemaining} km`);
  }

  if (schedule.nextDueHours != null && vehicle.operatingHours != null) {
    const dueH = Number(schedule.nextDueHours);
    const curH = Number(vehicle.operatingHours);
    const remH = dueH - curH;
    if (remH < 0) promote('OVERDUE', `Overdue by ${Math.abs(remH).toFixed(1)} operating hour(s)`);
    else if (remH <= 25) promote('UPCOMING', `Due in ${remH.toFixed(1)} operating hour(s)`);
  }

  return { status, reasons, daysRemaining, kmRemaining };
}

export interface ComplianceEvaluation {
  compliant: boolean;
  blockingReasons: string[];
  warnings: string[];
  items: Array<{
    documentType: string;
    mandatory: boolean;
    status: 'VALID' | 'EXPIRING_SOON' | 'EXPIRED' | 'MISSING' | 'REJECTED' | 'UNVERIFIED_BLOCKED' | 'QUARANTINED';
    documentId?: string;
    expiryDate?: Date | null;
    verificationStatus?: string;
    blocksAllocation: boolean;
  }>;
}

export async function evaluateEntityCompliance(
  db: Prisma.TransactionClient | Db,
  companyId: string,
  entityScope: 'VEHICLE' | 'DRIVER',
  entity: {
    id: string;
    ownershipType?: string | null;
    vehicleType?: string | null;
    licenceExpiry?: Date | null;
    documents: Array<{
      id: string;
      type: string;
      expiryDate: Date | null;
      isLatestVersion: boolean;
      archivedAt: Date | null;
      quarantined: boolean;
      verificationStatus: string;
    }>;
  },
  now = new Date()
): Promise<ComplianceEvaluation> {
  const rules = await db.complianceRule.findMany({
    where: { companyId, entityScope, active: true },
    orderBy: { documentType: 'asc' }
  });

  const applicableRules = rules.filter(r => {
    if (entityScope === 'VEHICLE') {
      if (r.ownershipTypes.length > 0 && (!entity.ownershipType || !r.ownershipTypes.includes(entity.ownershipType))) return false;
      if (r.vehicleCategories.length > 0 && (!entity.vehicleType || !r.vehicleCategories.includes(entity.vehicleType))) return false;
    }
    return true;
  });

  const latestDocs = entity.documents.filter(d => d.isLatestVersion && !d.archivedAt);
  const blockingReasons: string[] = [];
  const warnings: string[] = [];
  const items: ComplianceEvaluation['items'] = [];

  // Driver licenceExpiry field check
  if (entityScope === 'DRIVER' && entity.licenceExpiry) {
    const days = Math.ceil((entity.licenceExpiry.getTime() - now.getTime()) / 86400000);
    if (entity.licenceExpiry < now) {
      blockingReasons.push(`Driving licence expired on ${entity.licenceExpiry.toISOString().slice(0, 10)}`);
      items.push({ documentType: 'DRIVING_LICENCE', mandatory: true, status: 'EXPIRED', expiryDate: entity.licenceExpiry, blocksAllocation: true });
    } else if (days <= 30) {
      warnings.push(`Driving licence expires in ${days} day(s)`);
      items.push({ documentType: 'DRIVING_LICENCE', mandatory: true, status: 'EXPIRING_SOON', expiryDate: entity.licenceExpiry, blocksAllocation: false });
    }
  }

  const coveredTypes = new Set<string>();
  for (const rule of applicableRules) {
    coveredTypes.add(rule.documentType.toLowerCase());
    const doc = latestDocs.find(d => d.type.toLowerCase() === rule.documentType.toLowerCase());
    if (!doc) {
      const blocks = rule.mandatory && rule.blockOnMissing;
      if (blocks) blockingReasons.push(`Missing mandatory ${rule.documentType} compliance document`);
      else if (rule.mandatory) warnings.push(`Missing recommended ${rule.documentType} compliance document`);
      items.push({ documentType: rule.documentType, mandatory: rule.mandatory, status: 'MISSING', blocksAllocation: blocks });
      continue;
    }
    if (doc.quarantined) {
      const blocks = rule.blockOnMissing || rule.blockOnUnverified;
      if (blocks) blockingReasons.push(`${rule.documentType} document is quarantined pending security scan`);
      else warnings.push(`${rule.documentType} document is quarantined`);
      items.push({ documentType: rule.documentType, mandatory: rule.mandatory, status: 'QUARANTINED', documentId: doc.id, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus, blocksAllocation: blocks });
      continue;
    }
    if (doc.verificationStatus === 'REJECTED') {
      const blocks = rule.mandatory && (rule.blockOnMissing || rule.blockOnUnverified);
      if (blocks) blockingReasons.push(`${rule.documentType} compliance document was rejected`);
      else warnings.push(`${rule.documentType} compliance document was rejected`);
      items.push({ documentType: rule.documentType, mandatory: rule.mandatory, status: 'REJECTED', documentId: doc.id, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus, blocksAllocation: blocks });
      continue;
    }
    if (doc.expiryDate && doc.expiryDate < now) {
      if (rule.blockOnExpired) blockingReasons.push(`${rule.documentType} expired on ${doc.expiryDate.toISOString().slice(0, 10)}`);
      else warnings.push(`${rule.documentType} expired on ${doc.expiryDate.toISOString().slice(0, 10)}`);
      items.push({ documentType: rule.documentType, mandatory: rule.mandatory, status: 'EXPIRED', documentId: doc.id, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus, blocksAllocation: rule.blockOnExpired });
      continue;
    }
    if (rule.blockOnUnverified && !['INTERNALLY_VERIFIED', 'EXTERNALLY_VERIFIED'].includes(doc.verificationStatus)) {
      blockingReasons.push(`${rule.documentType} requires compliance verification before allocation`);
      items.push({ documentType: rule.documentType, mandatory: rule.mandatory, status: 'UNVERIFIED_BLOCKED', documentId: doc.id, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus, blocksAllocation: true });
      continue;
    }
    if (doc.expiryDate) {
      const days = Math.ceil((doc.expiryDate.getTime() - now.getTime()) / 86400000);
      if (days <= rule.reminderDays) {
        warnings.push(`${rule.documentType} expires in ${days} day(s)`);
        items.push({ documentType: rule.documentType, mandatory: rule.mandatory, status: 'EXPIRING_SOON', documentId: doc.id, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus, blocksAllocation: false });
        continue;
      }
    }
    items.push({ documentType: rule.documentType, mandatory: rule.mandatory, status: 'VALID', documentId: doc.id, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus, blocksAllocation: false });
  }

  // Backward-compatible safeguard: any uploaded non-archived latest doc with an expired date not explicitly exempted by a rule blocks allocation
  for (const doc of latestDocs) {
    if (coveredTypes.has(doc.type.toLowerCase())) continue;
    if (doc.expiryDate && doc.expiryDate < now) {
      blockingReasons.push(`Document ${doc.type} expired on ${doc.expiryDate.toISOString().slice(0, 10)}`);
      items.push({ documentType: doc.type, mandatory: false, status: 'EXPIRED', documentId: doc.id, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus, blocksAllocation: true });
    }
  }

  return { compliant: blockingReasons.length === 0, blockingReasons, warnings, items };
}

@Injectable()
export class MaintenanceService {
  constructor(@Inject(Db) private db: Db) {}

  // --- Workshops ---
  async listWorkshops(actor: Actor) {
    requirePermission(actor, 'maintenance.read');
    return this.db.workshop.findMany({ where: { companyId: actor.companyId }, orderBy: { name: 'asc' } });
  }

  async createWorkshop(body: unknown, actor: Actor) {
    requirePermission(actor, 'maintenance.write');
    const d = parse(workshopSchema, body);
    if (d.branchId) {
      const b = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId } });
      if (!b) throw new BadRequestException('Invalid branch');
      requireBranch(actor, b.id);
    }
    const dup = await this.db.workshop.findFirst({ where: { companyId: actor.companyId, code: d.code } });
    if (dup) throw new ConflictException(`Workshop code ${d.code} already exists`);
    return this.db.workshop.create({
      data: {
        companyId: actor.companyId,
        branchId: d.branchId || null,
        code: d.code,
        name: d.name,
        category: d.category,
        contactName: d.contactName || null,
        phone: d.phone || null,
        email: d.email || null,
        address: d.address || null,
        gstin: d.gstin || null,
        paymentTerms: d.paymentTerms || null,
        active: d.active
      }
    });
  }

  // --- Maintenance Schedules ---
  async listSchedules(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'maintenance.read');
    const where: Prisma.MaintenanceScheduleWhereInput = { companyId: actor.companyId, ...(actor.allBranches ? {} : { OR: [{ branchId: null }, { branchId: { in: actor.branchIds } }] }) };
    if (query.vehicleId) { checkUuid(query.vehicleId); where.vehicleId = query.vehicleId; }
    if (query.active === 'true' || query.active === 'false') where.active = query.active === 'true';
    const rows = await this.db.maintenanceSchedule.findMany({
      where,
      include: { vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, ownershipType: true, odometer: true, operatingHours: true, status: true, branchId: true } } },
      orderBy: { createdAt: 'desc' }
    });
    const now = new Date();
    const enriched = rows.map(s => {
      const evalRes = evaluateScheduleStatus(s, s.vehicle, now);
      return { ...s, dueStatus: evalRes.status, dueReasons: evalRes.reasons, daysRemaining: evalRes.daysRemaining, kmRemaining: evalRes.kmRemaining };
    });
    if (query.dueStatus) return enriched.filter(r => r.dueStatus === query.dueStatus);
    return enriched;
  }

  async createSchedule(body: unknown, actor: Actor) {
    requirePermission(actor, 'maintenance.write');
    const d = parse(scheduleSchema, body);
    const vehicle = await this.db.vehicle.findFirst({ where: { id: d.vehicleId, companyId: actor.companyId } });
    if (!vehicle) throw new BadRequestException('Invalid vehicle');
    if (vehicle.branchId) requireBranch(actor, vehicle.branchId);
    if (!d.intervalDays && !d.intervalKm && !d.intervalHours && !d.nextDueDate && d.nextDueOdometer == null) {
      throw new BadRequestException('Specify at least one schedule interval or next due threshold (date, odometer km, or operating hours)');
    }

    const lastDate = d.lastServiceDate ? new Date(d.lastServiceDate) : null;
    const nextDate = d.nextDueDate ? new Date(d.nextDueDate) : (lastDate && d.intervalDays ? new Date(lastDate.getTime() + d.intervalDays * 86400000) : (d.intervalDays ? new Date(Date.now() + d.intervalDays * 86400000) : null));
    const baseOdo = d.lastServiceOdometer ?? vehicle.odometer ?? null;
    const nextOdo = d.nextDueOdometer ?? (baseOdo != null && d.intervalKm ? baseOdo + d.intervalKm : null);
    const baseHours = d.lastServiceHours != null ? Number(d.lastServiceHours) : (vehicle.operatingHours != null ? Number(vehicle.operatingHours) : null);
    const nextHours = d.nextDueHours != null ? String(d.nextDueHours) : (baseHours != null && d.intervalHours != null ? (baseHours + Number(d.intervalHours)).toFixed(2) : null);

    const created = await this.db.maintenanceSchedule.create({
      data: {
        companyId: actor.companyId,
        branchId: d.branchId || vehicle.branchId || null,
        vehicleId: vehicle.id,
        title: d.title,
        maintenanceType: d.maintenanceType,
        policySource: d.policySource || null,
        intervalDays: d.intervalDays ?? null,
        intervalKm: d.intervalKm ?? null,
        intervalHours: d.intervalHours != null ? String(d.intervalHours) : null,
        warningDays: d.warningDays,
        warningKm: d.warningKm,
        lastServiceDate: lastDate,
        lastServiceOdometer: baseOdo,
        lastServiceHours: baseHours != null ? baseHours.toFixed(2) : null,
        nextDueDate: nextDate,
        nextDueOdometer: nextOdo,
        nextDueHours: nextHours,
        estimatedCost: d.estimatedCost != null ? String(d.estimatedCost) : null,
        notes: d.notes || null,
        active: d.active
      },
      include: { vehicle: { select: { id: true, registrationNumber: true, odometer: true, operatingHours: true } } }
    });
    const evalRes = evaluateScheduleStatus(created, created.vehicle);
    return { ...created, dueStatus: evalRes.status, dueReasons: evalRes.reasons, daysRemaining: evalRes.daysRemaining, kmRemaining: evalRes.kmRemaining };
  }

  async calendar(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'maintenance.read');
    const from = query.fromDate ? new Date(query.fromDate) : new Date(Date.now() - 30 * 86400000);
    const to = query.toDate ? new Date(query.toDate) : new Date(Date.now() + 90 * 86400000);
    const [schedules, workOrders] = await Promise.all([
      this.listSchedules(actor, { active: 'true' }),
      this.db.maintenanceWorkOrder.findMany({
        where: { companyId: actor.companyId, ...branchWhere(actor), reportedAt: { gte: from, lte: to } },
        include: { vehicle: { select: { id: true, registrationNumber: true } }, workshop: { select: { id: true, name: true } } },
        orderBy: { reportedAt: 'asc' }
      })
    ]);
    return {
      scheduledItems: schedules.filter(s => !s.nextDueDate || (s.nextDueDate >= from && s.nextDueDate <= to)),
      workOrders
    };
  }

  // --- Maintenance Work Orders ---
  async listWorkOrders(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'maintenance.read');
    const where: Prisma.MaintenanceWorkOrderWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.vehicleId) { checkUuid(query.vehicleId); where.vehicleId = query.vehicleId; }
    if (query.status) where.status = query.status;
    if (query.maintenanceType) where.maintenanceType = query.maintenanceType;
    return this.db.maintenanceWorkOrder.findMany({
      where,
      include: {
        branch: { select: { id: true, code: true, name: true } },
        vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, ownershipType: true, status: true, maintenanceBlocked: true } },
        workshop: { select: { id: true, code: true, name: true } },
        schedule: { select: { id: true, title: true } },
        items: true,
        _count: { select: { documents: true } }
      },
      orderBy: { reportedAt: 'desc' },
      take: 200
    });
  }

  async getWorkOrder(id: string, actor: Actor) {
    requirePermission(actor, 'maintenance.read');
    checkUuid(id);
    const wo = await this.db.maintenanceWorkOrder.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        branch: { select: { id: true, code: true, name: true } },
        vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, odometer: true, status: true, maintenanceBlocked: true } },
        workshop: true,
        schedule: true,
        items: true,
        documents: { select: { id: true, type: true, originalName: true, scanStatus: true, verificationStatus: true, uploadedAt: true } }
      }
    });
    if (!wo) throw new NotFoundException();
    requireBranch(actor, wo.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'MAINTENANCE_WORK_ORDER', entityId: id }, orderBy: { createdAt: 'desc' }, take: 30 });
    return { ...wo, activities };
  }

  async createWorkOrder(body: unknown, actor: Actor) {
    requirePermission(actor, 'maintenance.write');
    const d = parse(createWorkOrderSchema, body);
    const [branch, vehicle] = await Promise.all([
      this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } }),
      this.db.vehicle.findFirst({ where: { id: d.vehicleId, companyId: actor.companyId } })
    ]);
    if (!branch) throw new BadRequestException('Invalid branch');
    if (!vehicle) throw new BadRequestException('Invalid vehicle');
    requireBranch(actor, branch.id);
    if (d.workshopId) {
      const ws = await this.db.workshop.findFirst({ where: { id: d.workshopId, companyId: actor.companyId } });
      if (!ws) throw new BadRequestException('Invalid workshop');
    }
    if (d.scheduleId) {
      const sch = await this.db.maintenanceSchedule.findFirst({ where: { id: d.scheduleId, companyId: actor.companyId, vehicleId: vehicle.id } });
      if (!sch) throw new BadRequestException('Invalid maintenance schedule');
    }
    if (d.incidentId) {
      const inc = await this.db.operationalIncident.findFirst({ where: { id: d.incidentId, companyId: actor.companyId } });
      if (!inc) throw new BadRequestException('Invalid incident reference');
    }
    if (d.tripId) {
      const trp = await this.db.trip.findFirst({ where: { id: d.tripId, companyId: actor.companyId } });
      if (!trp) throw new BadRequestException('Invalid trip reference');
    }
    if (d.cashBankAccountId) {
      const acc = await this.db.cashBankAccount.findFirst({ where: { id: d.cashBankAccountId, companyId: actor.companyId } });
      if (!acc) throw new BadRequestException('Invalid cash/bank account reference');
    }

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'WORK_ORDER', { branchId: branch.id, branchCode: branch.code });
      const wo = await tx.maintenanceWorkOrder.create({
        data: {
          companyId: actor.companyId,
          branchId: branch.id,
          workOrderNumber: seq.number,
          vehicleId: vehicle.id,
          scheduleId: d.scheduleId || null,
          workshopId: d.workshopId || null,
          incidentId: d.incidentId || null,
          tripId: d.tripId || null,
          maintenanceType: d.maintenanceType,
          priority: d.priority,
          status: 'REQUESTED',
          blocksAllocation: d.blocksAllocation,
          reportedAt: d.reportedAt ? new Date(d.reportedAt) : new Date(),
          odometerAtService: d.odometerAtService ?? vehicle.odometer ?? null,
          operatingHoursAtService: d.operatingHoursAtService != null ? String(d.operatingHoursAtService) : (vehicle.operatingHours ? vehicle.operatingHours.toString() : null),
          problemDescription: d.problemDescription,
          estimatedCost: formatMoney(toMicros(d.estimatedCost)),
          paidBy: d.paidBy,
          cashBankAccountId: d.cashBankAccountId || null,
          createdById: actor.id
        },
        include: { vehicle: { select: { id: true, registrationNumber: true } }, workshop: { select: { id: true, name: true } } }
      });

      if (d.blocksAllocation) {
        await tx.vehicle.update({ where: { id: vehicle.id }, data: { status: 'UNDER_MAINTENANCE', maintenanceBlocked: true } });
      }
      await recordActivity(tx, actor, 'MAINTENANCE_WORK_ORDER', wo.id, 'CREATED', { toStatus: 'REQUESTED', note: `Blocked allocation: ${d.blocksAllocation}` });
      return wo;
    });
  }

  async inspectWorkOrder(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'maintenance.write');
    checkUuid(id);
    const d = parse(inspectSchema, body);
    const wo = await this.db.maintenanceWorkOrder.findFirst({ where: { id, companyId: actor.companyId } });
    if (!wo) throw new NotFoundException();
    requireBranch(actor, wo.branchId);
    if (!['REQUESTED', 'INSPECTED'].includes(wo.status)) throw new BadRequestException(`Cannot inspect work order in status ${wo.status}`);
    return this.db.$transaction(async tx => {
      const updated = await tx.maintenanceWorkOrder.update({
        where: { id },
        data: {
          inspectionReport: d.inspectionReport,
          estimatedCost: d.estimatedCost != null ? formatMoney(toMicros(d.estimatedCost)) : wo.estimatedCost,
          workshopId: d.workshopId !== undefined ? d.workshopId : wo.workshopId,
          blocksAllocation: d.blocksAllocation !== undefined ? d.blocksAllocation : wo.blocksAllocation,
          status: 'INSPECTED'
        }
      });
      if (d.blocksAllocation === true) {
        await tx.vehicle.update({ where: { id: wo.vehicleId }, data: { status: 'UNDER_MAINTENANCE', maintenanceBlocked: true } });
      }
      await recordActivity(tx, actor, 'MAINTENANCE_WORK_ORDER', id, 'INSPECTED', { fromStatus: wo.status, toStatus: 'INSPECTED' });
      return updated;
    });
  }

  async approveWorkOrder(id: string, actor: Actor) {
    requirePermission(actor, 'maintenance.approve');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      const wo = await tx.maintenanceWorkOrder.findFirst({ where: { id, companyId: actor.companyId } });
      if (!wo) throw new NotFoundException();
      requireBranch(actor, wo.branchId);
      if (!['REQUESTED', 'INSPECTED'].includes(wo.status)) throw new BadRequestException(`Cannot approve work order in status ${wo.status}`);
      await assertMakerChecker(tx, actor.companyId, actor, wo.createdById);
      const updated = await tx.maintenanceWorkOrder.update({
        where: { id },
        data: { status: 'APPROVED', approvedById: actor.id, approvedAt: new Date() }
      });
      await recordActivity(tx, actor, 'MAINTENANCE_WORK_ORDER', id, 'APPROVED', { fromStatus: wo.status, toStatus: 'APPROVED' });
      return updated;
    });
  }

  async startWorkOrder(id: string, actor: Actor) {
    requirePermission(actor, 'maintenance.write');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      const wo = await tx.maintenanceWorkOrder.findFirst({ where: { id, companyId: actor.companyId } });
      if (!wo) throw new NotFoundException();
      requireBranch(actor, wo.branchId);
      if (wo.status !== 'APPROVED') throw new BadRequestException('Only APPROVED work orders can be started');
      const updated = await tx.maintenanceWorkOrder.update({
        where: { id },
        data: { status: 'IN_PROGRESS', startedAt: new Date() }
      });
      if (wo.blocksAllocation) {
        await tx.vehicle.update({ where: { id: wo.vehicleId }, data: { status: 'UNDER_MAINTENANCE', maintenanceBlocked: true } });
      }
      await recordActivity(tx, actor, 'MAINTENANCE_WORK_ORDER', id, 'STARTED', { fromStatus: 'APPROVED', toStatus: 'IN_PROGRESS' });
      return updated;
    });
  }

  async completeWorkOrder(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'maintenance.write');
    checkUuid(id);
    const d = parse(completeSchema, body);
    return this.db.$transaction(async tx => {
      const wo = await tx.maintenanceWorkOrder.findFirst({ where: { id, companyId: actor.companyId }, include: { schedule: true, vehicle: true } });
      if (!wo) throw new NotFoundException();
      requireBranch(actor, wo.branchId);
      if (!['APPROVED', 'IN_PROGRESS'].includes(wo.status)) throw new BadRequestException(`Cannot complete work order in status ${wo.status}`);

      let partsM = 0n;
      const itemRows = d.items.map(it => {
        const lineM = mulMicros(toMicros(it.quantity), toMicros(it.unitCost));
        partsM += lineM;
        return {
          itemType: it.itemType,
          partName: it.partName,
          partNumber: it.partNumber || null,
          serialNumber: it.serialNumber || null,
          axlePosition: it.axlePosition || null,
          quantity: String(it.quantity),
          unit: it.unit,
          unitCost: String(it.unitCost),
          totalCost: formatMoney(lineM),
          warrantyMonths: it.warrantyMonths ?? null,
          notes: it.notes || null
        };
      });

      const labourM = toMicros(d.actualLabourCost);
      const taxM = toMicros(d.taxAmount);
      const totalM = partsM + labourM + taxM;
      const completedAt = d.completedAt ? new Date(d.completedAt) : new Date();
      const startRef = wo.startedAt || wo.reportedAt;
      const downtimeHours = Math.max(0, (completedAt.getTime() - startRef.getTime()) / 3600000);

      await tx.maintenancePartItem.deleteMany({ where: { workOrderId: id } });
      const updated = await tx.maintenanceWorkOrder.update({
        where: { id },
        data: {
          status: 'COMPLETED',
          completedAt,
          completedById: actor.id,
          odometerAtService: d.odometerAtService ?? wo.odometerAtService ?? wo.vehicle.odometer ?? null,
          operatingHoursAtService: d.operatingHoursAtService != null ? String(d.operatingHoursAtService) : wo.operatingHoursAtService,
          actualLabourCost: formatMoney(labourM),
          actualPartsCost: formatMoney(partsM),
          taxAmount: formatMoney(taxM),
          actualTotalCost: formatMoney(totalM),
          vendorInvoiceRef: d.vendorInvoiceRef ?? wo.vendorInvoiceRef,
          paidBy: d.paidBy ?? wo.paidBy,
          cashBankAccountId: d.cashBankAccountId !== undefined ? d.cashBankAccountId : wo.cashBankAccountId,
          downtimeHours: downtimeHours.toFixed(2),
          items: { create: itemRows }
        },
        include: { items: true }
      });

      // Update vehicle odometer / hours if higher
      const vUpdate: Prisma.VehicleUpdateInput = {};
      if (d.odometerAtService != null && (!wo.vehicle.odometer || d.odometerAtService > wo.vehicle.odometer)) {
        vUpdate.odometer = d.odometerAtService;
      }
      if (d.operatingHoursAtService != null && (!wo.vehicle.operatingHours || Number(d.operatingHoursAtService) > Number(wo.vehicle.operatingHours))) {
        vUpdate.operatingHours = String(d.operatingHoursAtService);
      }
      if (Object.keys(vUpdate).length > 0) {
        await tx.vehicle.update({ where: { id: wo.vehicleId }, data: vUpdate });
      }

      // Roll forward linked preventive schedule
      if (wo.schedule) {
        const s = wo.schedule;
        const odo = updated.odometerAtService ?? wo.vehicle.odometer ?? null;
        const hrs = updated.operatingHoursAtService != null ? Number(updated.operatingHoursAtService) : (wo.vehicle.operatingHours ? Number(wo.vehicle.operatingHours) : null);
        await tx.maintenanceSchedule.update({
          where: { id: s.id },
          data: {
            lastServiceDate: completedAt,
            lastServiceOdometer: odo,
            lastServiceHours: hrs != null ? hrs.toFixed(2) : null,
            nextDueDate: s.intervalDays ? new Date(completedAt.getTime() + s.intervalDays * 86400000) : s.nextDueDate,
            nextDueOdometer: odo != null && s.intervalKm ? odo + s.intervalKm : s.nextDueOdometer,
            nextDueHours: hrs != null && s.intervalHours != null ? (hrs + Number(s.intervalHours)).toFixed(2) : s.nextDueHours
          }
        });
      }

      await recordActivity(tx, actor, 'MAINTENANCE_WORK_ORDER', id, 'COMPLETED', { fromStatus: wo.status, toStatus: 'COMPLETED', metadata: { actualTotalCost: updated.actualTotalCost.toString(), downtimeHours: downtimeHours.toFixed(2) } });
      return updated;
    });
  }

  async releaseVehicle(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'maintenance.release');
    checkUuid(id);
    const d = parse(releaseSchema, body || {});
    return this.db.$transaction(async tx => {
      const wo = await tx.maintenanceWorkOrder.findFirst({ where: { id, companyId: actor.companyId } });
      if (!wo) throw new NotFoundException();
      requireBranch(actor, wo.branchId);
      if (wo.status !== 'COMPLETED') throw new BadRequestException('Work order must be COMPLETED before releasing the vehicle');

      const updated = await tx.maintenanceWorkOrder.update({
        where: { id },
        data: { status: 'RELEASED', releasedAt: new Date(), releasedById: actor.id, releaseRemarks: d.releaseRemarks || null }
      });

      const otherBlocking = await tx.maintenanceWorkOrder.count({
        where: { companyId: actor.companyId, vehicleId: wo.vehicleId, id: { not: id }, blocksAllocation: true, status: { notIn: ['RELEASED', 'CANCELLED'] } }
      });
      if (otherBlocking === 0) {
        await tx.vehicle.update({ where: { id: wo.vehicleId }, data: { status: 'AVAILABLE', maintenanceBlocked: false } });
      }
      await recordActivity(tx, actor, 'MAINTENANCE_WORK_ORDER', id, 'RELEASED', { fromStatus: 'COMPLETED', toStatus: 'RELEASED', note: d.releaseRemarks || undefined });
      return updated;
    });
  }

  async postMaintenanceExpense(id: string, actor: Actor) {
    requirePermission(actor, 'expenses.approve');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'MaintenanceWorkOrder', actor.companyId, [id]);
      const wo = await tx.maintenanceWorkOrder.findFirst({ where: { id, companyId: actor.companyId }, include: { vehicle: true, workshop: true } });
      if (!wo) throw new NotFoundException();
      requireBranch(actor, wo.branchId);
      if (!['COMPLETED', 'RELEASED'].includes(wo.status)) throw new BadRequestException('Only COMPLETED or RELEASED work orders can post maintenance expenses');
      if (wo.expensePosted) throw new ConflictException(`Maintenance expense already posted for ${wo.workOrderNumber}`);
      const totalM = toMicros(wo.actualTotalCost.toString());
      if (totalM <= 0n) throw new BadRequestException('Actual maintenance cost must be greater than zero to post expense');

      const taxM = toMicros(wo.taxAmount.toString());
      const preTaxM = totalM - taxM;
      let creditAccount = '2100';
      if (wo.paidBy === 'COMPANY_CASH') creditAccount = '1100';
      else if (wo.paidBy === 'COMPANY_BANK') creditAccount = '1110';

      if (wo.cashBankAccountId && ['COMPANY_CASH', 'COMPANY_BANK'].includes(wo.paidBy)) {
        const acc = await tx.cashBankAccount.findFirst({ where: { id: wo.cashBankAccountId, companyId: actor.companyId, active: true } });
        if (!acc) throw new BadRequestException('Invalid cash/bank account');
        creditAccount = acc.ledgerAccountCode;
        await tx.cashBankAccount.update({ where: { id: acc.id }, data: { currentBalance: { decrement: formatMoney(totalM) } } });
      }

      const journal = await postJournal(tx, actor, {
        entryDate: wo.completedAt || new Date(),
        sourceType: 'MAINTENANCE_ORDER',
        sourceId: wo.id,
        postingKey: 'MAINT_POST',
        narration: `Maintenance ${wo.workOrderNumber} (${wo.vehicle.registrationNumber})`,
        lines: [
          { accountCode: '5300', debit: formatMoney(preTaxM), branchId: wo.branchId, tripId: wo.tripId, description: `${wo.maintenanceType} - ${wo.problemDescription.slice(0, 80)}` },
          ...(taxM > 0n ? [{ accountCode: '1400', debit: formatMoney(taxM), branchId: wo.branchId, description: `Input tax on ${wo.workOrderNumber}` }] : []),
          { accountCode: creditAccount, credit: formatMoney(totalM), branchId: wo.branchId, partyType: wo.paidBy === 'VENDOR' ? 'WORKSHOP' : undefined, partyId: wo.workshopId || undefined, description: `Maintenance payment (${wo.paidBy})` }
        ]
      });

      const updated = await tx.maintenanceWorkOrder.update({
        where: { id },
        data: { expensePosted: true, journalEntryId: journal.id }
      });
      await recordActivity(tx, actor, 'MAINTENANCE_WORK_ORDER', id, 'EXPENSE_POSTED', { metadata: { journalEntryId: journal.id, amount: formatMoney(totalM) } });
      return { workOrder: updated, journal };
    });
  }

  async maintenanceReportSummary(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'maintenance.read');
    const bFilter = query.branchId ? (() => { checkUuid(query.branchId); requireBranch(actor, query.branchId); return { branchId: query.branchId }; })() : branchWhere(actor);
    const dateFilter = (query.fromDate || query.toDate)
      ? { reportedAt: { ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}), ...(query.toDate ? { lte: new Date(query.toDate) } : {}) } }
      : {};

    const [workOrders, expenses] = await Promise.all([
      this.db.maintenanceWorkOrder.findMany({
        where: { companyId: actor.companyId, ...bFilter, ...dateFilter, status: { not: 'CANCELLED' } },
        include: { vehicle: { select: { id: true, registrationNumber: true, ownershipType: true } }, workshop: { select: { id: true, name: true } } }
      }),
      this.db.tripExpense.findMany({
        where: { companyId: actor.companyId, ...bFilter, status: 'APPROVED', isEstimate: false },
        select: { vehicleId: true, isFuel: true, totalAmount: true }
      })
    ]);

    const byWorkshop = new Map<string, { workshopId: string | null; workshopName: string; orderCount: number; totalCostM: bigint; downtimeHours: number }>();
    const byVehicle = new Map<string, { vehicleId: string; registrationNumber: string; ownershipType: string; workOrderCount: number; maintenanceCostM: bigint; fuelCostM: bigint; otherTripCostM: bigint; downtimeHours: number }>();

    for (const wo of workOrders) {
      const costM = toMicros(wo.actualTotalCost.toString());
      const dtH = Number(wo.downtimeHours || 0);
      const wKey = wo.workshopId || 'INTERNAL';
      const wCur = byWorkshop.get(wKey) || { workshopId: wo.workshopId, workshopName: wo.workshop?.name || 'Internal / Unassigned', orderCount: 0, totalCostM: 0n, downtimeHours: 0 };
      wCur.orderCount += 1;
      wCur.totalCostM += costM;
      wCur.downtimeHours += dtH;
      byWorkshop.set(wKey, wCur);

      const vCur = byVehicle.get(wo.vehicleId) || { vehicleId: wo.vehicleId, registrationNumber: wo.vehicle.registrationNumber, ownershipType: wo.vehicle.ownershipType, workOrderCount: 0, maintenanceCostM: 0n, fuelCostM: 0n, otherTripCostM: 0n, downtimeHours: 0 };
      vCur.workOrderCount += 1;
      vCur.maintenanceCostM += costM;
      vCur.downtimeHours += dtH;
      byVehicle.set(wo.vehicleId, vCur);
    }

    for (const e of expenses) {
      if (!e.vehicleId) continue;
      const vCur = byVehicle.get(e.vehicleId);
      if (!vCur) continue;
      const m = toMicros(e.totalAmount.toString());
      if (e.isFuel) vCur.fuelCostM += m;
      else vCur.otherTripCostM += m;
    }

    return {
      workshopSummary: [...byWorkshop.values()].map(w => ({
        workshopId: w.workshopId,
        workshopName: w.workshopName,
        orderCount: w.orderCount,
        totalCost: formatMoney(w.totalCostM),
        downtimeHours: Number(w.downtimeHours.toFixed(2))
      })),
      vehicleOperatingSummary: [...byVehicle.values()].map(v => ({
        vehicleId: v.vehicleId,
        registrationNumber: v.registrationNumber,
        ownershipType: v.ownershipType,
        workOrderCount: v.workOrderCount,
        downtimeHours: Number(v.downtimeHours.toFixed(2)),
        maintenanceCost: formatMoney(v.maintenanceCostM),
        fuelCost: formatMoney(v.fuelCostM),
        otherTripCost: formatMoney(v.otherTripCostM),
        totalOperatingCost: formatMoney(v.maintenanceCostM + v.fuelCostM + v.otherTripCostM)
      }))
    };
  }

  // --- Fleet Compliance Rules & Dashboard ---
  async listComplianceRules(actor: Actor) {
    requirePermission(actor, 'compliance.read');
    return this.db.complianceRule.findMany({ where: { companyId: actor.companyId }, orderBy: [{ entityScope: 'asc' }, { documentType: 'asc' }] });
  }

  async createComplianceRule(body: unknown, actor: Actor) {
    requirePermission(actor, 'compliance.write');
    const d = parse(complianceRuleSchema, body);
    return this.db.complianceRule.create({
      data: {
        companyId: actor.companyId,
        documentType: d.documentType,
        entityScope: d.entityScope,
        ownershipTypes: d.ownershipTypes,
        vehicleCategories: d.vehicleCategories,
        jurisdiction: d.jurisdiction || null,
        mandatory: d.mandatory,
        reminderDays: d.reminderDays,
        blockOnMissing: d.blockOnMissing,
        blockOnExpired: d.blockOnExpired,
        blockOnUnverified: d.blockOnUnverified,
        active: d.active
      }
    });
  }

  async updateComplianceRule(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'compliance.write');
    checkUuid(id);
    const existing = await this.db.complianceRule.findFirst({ where: { id, companyId: actor.companyId } });
    if (!existing) throw new NotFoundException();
    const d = parse(complianceRuleSchema.partial(), body);
    return this.db.complianceRule.update({ where: { id }, data: d });
  }

  async evaluateVehicle(vehicleId: string, actor: Actor) {
    requirePermission(actor, 'compliance.read');
    checkUuid(vehicleId);
    const vehicle = await this.db.vehicle.findFirst({ where: { id: vehicleId, companyId: actor.companyId }, include: { documents: true } });
    if (!vehicle) throw new NotFoundException();
    if (vehicle.branchId) requireBranch(actor, vehicle.branchId);
    return evaluateEntityCompliance(this.db, actor.companyId, 'VEHICLE', vehicle);
  }

  async evaluateDriver(driverId: string, actor: Actor) {
    requirePermission(actor, 'compliance.read');
    checkUuid(driverId);
    const driver = await this.db.driver.findFirst({ where: { id: driverId, companyId: actor.companyId }, include: { documents: true } });
    if (!driver) throw new NotFoundException();
    if (driver.branchId) requireBranch(actor, driver.branchId);
    return evaluateEntityCompliance(this.db, actor.companyId, 'DRIVER', driver);
  }

  async complianceDashboard(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'compliance.read');
    const days = Math.max(1, Math.min(365, Number(query.withinDays) || 30));
    const now = new Date();
    const cutoff = new Date(now.getTime() + days * 86400000);
    const bFilter = query.branchId ? (() => { checkUuid(query.branchId); requireBranch(actor, query.branchId); return { branchId: query.branchId }; })() : (actor.allBranches ? {} : { OR: [{ branchId: null }, { branchId: { in: actor.branchIds } }] });

    const [vehicles, drivers, pendingDocs, schedules] = await Promise.all([
      this.db.vehicle.findMany({ where: { companyId: actor.companyId, active: true, ...bFilter }, include: { documents: true }, orderBy: { registrationNumber: 'asc' } }),
      this.db.driver.findMany({ where: { companyId: actor.companyId, active: true, ...bFilter }, include: { documents: true }, orderBy: { name: 'asc' } }),
      this.db.document.findMany({
        where: { companyId: actor.companyId, isLatestVersion: true, archivedAt: null, verificationStatus: 'UNVERIFIED', OR: [{ vehicleId: { not: null } }, { driverId: { not: null } }, { transporterId: { not: null } }] },
        include: { vehicle: { select: { id: true, registrationNumber: true, branchId: true } }, driver: { select: { id: true, name: true, branchId: true } } },
        orderBy: { uploadedAt: 'desc' },
        take: 100
      }),
      this.listSchedules(actor, { active: 'true' })
    ]);

    const expiringDocuments: Array<Record<string, unknown>> = [];
    const overdueRenewals: Array<Record<string, unknown>> = [];
    const blockedVehicles: Array<Record<string, unknown>> = [];
    const expiredDriverLicences: Array<Record<string, unknown>> = [];

    for (const v of vehicles) {
      const ev = await evaluateEntityCompliance(this.db, actor.companyId, 'VEHICLE', v, now);
      if (!ev.compliant || v.maintenanceBlocked || v.status === 'UNDER_MAINTENANCE') {
        blockedVehicles.push({
          id: v.id,
          registrationNumber: v.registrationNumber,
          ownershipType: v.ownershipType,
          status: v.status,
          maintenanceBlocked: v.maintenanceBlocked,
          reasons: [...(v.maintenanceBlocked || v.status === 'UNDER_MAINTENANCE' ? ['Vehicle under maintenance / blocked'] : []), ...ev.blockingReasons]
        });
      }
      for (const doc of v.documents.filter(d => d.isLatestVersion && !d.archivedAt && d.expiryDate)) {
        if (doc.expiryDate! < now) overdueRenewals.push({ documentId: doc.id, entityType: 'VEHICLE', entityLabel: v.registrationNumber, type: doc.type, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus });
        else if (doc.expiryDate! <= cutoff) expiringDocuments.push({ documentId: doc.id, entityType: 'VEHICLE', entityLabel: v.registrationNumber, type: doc.type, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus });
      }
    }

    for (const drv of drivers) {
      if (drv.licenceExpiry && drv.licenceExpiry < now) {
        expiredDriverLicences.push({ id: drv.id, code: drv.code, name: drv.name, licenceNumber: drv.licenceNumber, licenceExpiry: drv.licenceExpiry });
      }
      for (const doc of drv.documents.filter(d => d.isLatestVersion && !d.archivedAt && d.expiryDate)) {
        if (doc.expiryDate! < now) overdueRenewals.push({ documentId: doc.id, entityType: 'DRIVER', entityLabel: drv.name, type: doc.type, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus });
        else if (doc.expiryDate! <= cutoff) expiringDocuments.push({ documentId: doc.id, entityType: 'DRIVER', entityLabel: drv.name, type: doc.type, expiryDate: doc.expiryDate, verificationStatus: doc.verificationStatus });
      }
    }

    const upcomingMaintenance = schedules.filter(s => ['OVERDUE', 'DUE', 'UPCOMING'].includes(s.dueStatus));
    const filteredPending = pendingDocs.filter(d => actor.allBranches || actor.branchIds.includes(d.vehicle?.branchId || d.driver?.branchId || d.branchId || ''));

    return {
      summary: {
        expiringDocumentsCount: expiringDocuments.length,
        overdueRenewalsCount: overdueRenewals.length,
        blockedVehiclesCount: blockedVehicles.length,
        expiredDriverLicencesCount: expiredDriverLicences.length,
        pendingVerificationCount: filteredPending.length,
        upcomingMaintenanceCount: upcomingMaintenance.length,
        overdueMaintenanceCount: upcomingMaintenance.filter(s => s.dueStatus === 'OVERDUE').length
      },
      expiringDocuments,
      overdueRenewals,
      blockedVehicles,
      expiredDriverLicences,
      pendingVerifications: filteredPending.map(({ storagePath: _sp, ...rest }) => rest),
      upcomingMaintenance
    };
  }
}

@Controller('api/maintenance')
export class MaintenanceController {
  constructor(@Inject(Db) private db: Db, @Inject(MaintenanceService) private service: MaintenanceService) {}

  @Get('workshops')
  async workshops(@Req() req: Request) { return this.service.listWorkshops(await actorFromRequest(this.db, req)); }

  @Post('workshops')
  async createWorkshop(@Req() req: Request, @Body() body: unknown) { return this.service.createWorkshop(body, await actorFromRequest(this.db, req)); }

  @Get('schedules')
  async schedules(@Req() req: Request, @Query() query: Record<string, string>) { return this.service.listSchedules(await actorFromRequest(this.db, req), query); }

  @Post('schedules')
  async createSchedule(@Req() req: Request, @Body() body: unknown) { return this.service.createSchedule(body, await actorFromRequest(this.db, req)); }

  @Get('calendar')
  async calendar(@Req() req: Request, @Query() query: Record<string, string>) { return this.service.calendar(await actorFromRequest(this.db, req), query); }

  @Get('work-orders')
  async workOrders(@Req() req: Request, @Query() query: Record<string, string>) { return this.service.listWorkOrders(await actorFromRequest(this.db, req), query); }

  @Post('work-orders')
  async createWorkOrder(@Req() req: Request, @Body() body: unknown) { return this.service.createWorkOrder(body, await actorFromRequest(this.db, req)); }

  @Get('work-orders/:id')
  async getWorkOrder(@Req() req: Request, @Param('id') id: string) { return this.service.getWorkOrder(id, await actorFromRequest(this.db, req)); }

  @Patch('work-orders/:id/inspect')
  async inspect(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.inspectWorkOrder(id, body, await actorFromRequest(this.db, req)); }

  @Patch('work-orders/:id/approve')
  async approve(@Req() req: Request, @Param('id') id: string) { return this.service.approveWorkOrder(id, await actorFromRequest(this.db, req)); }

  @Patch('work-orders/:id/start')
  async start(@Req() req: Request, @Param('id') id: string) { return this.service.startWorkOrder(id, await actorFromRequest(this.db, req)); }

  @Patch('work-orders/:id/complete')
  async complete(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.completeWorkOrder(id, body, await actorFromRequest(this.db, req)); }

  @Patch('work-orders/:id/release')
  async release(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.releaseVehicle(id, body, await actorFromRequest(this.db, req)); }

  @Post('work-orders/:id/post-expense')
  async postExpense(@Req() req: Request, @Param('id') id: string) { return this.service.postMaintenanceExpense(id, await actorFromRequest(this.db, req)); }

  @Get('reports/summary')
  async reportSummary(@Req() req: Request, @Query() query: Record<string, string>) { return this.service.maintenanceReportSummary(await actorFromRequest(this.db, req), query); }
}

@Controller('api/compliance')
export class ComplianceController {
  constructor(@Inject(Db) private db: Db, @Inject(MaintenanceService) private service: MaintenanceService) {}

  @Get('rules')
  async rules(@Req() req: Request) { return this.service.listComplianceRules(await actorFromRequest(this.db, req)); }

  @Post('rules')
  async createRule(@Req() req: Request, @Body() body: unknown) { return this.service.createComplianceRule(body, await actorFromRequest(this.db, req)); }

  @Patch('rules/:id')
  async updateRule(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.updateComplianceRule(id, body, await actorFromRequest(this.db, req)); }

  @Get('dashboard')
  async dashboard(@Req() req: Request, @Query() query: Record<string, string>) { return this.service.complianceDashboard(await actorFromRequest(this.db, req), query); }

  @Get('evaluate/vehicle/:vehicleId')
  async evalVehicle(@Req() req: Request, @Param('vehicleId') vehicleId: string) { return this.service.evaluateVehicle(vehicleId, await actorFromRequest(this.db, req)); }

  @Get('evaluate/driver/:driverId')
  async evalDriver(@Req() req: Request, @Param('driverId') driverId: string) { return this.service.evaluateDriver(driverId, await actorFromRequest(this.db, req)); }
}
