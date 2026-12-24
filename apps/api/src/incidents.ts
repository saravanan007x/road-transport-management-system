import { BadRequestException, Body, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 1000) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,3})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const createIncidentSchema = z.object({
  branchId: z.string().uuid(),
  category: z.enum([
    'VEHICLE_BREAKDOWN', 'ACCIDENT', 'DELAY', 'ROUTE_DISRUPTION',
    'CARGO_SHORTAGE', 'CARGO_DAMAGE', 'DRIVER_UNAVAILABLE',
    'CONSIGNEE_REFUSAL', 'FAILED_DELIVERY', 'DOCUMENT_DISCREPANCY', 'OTHER'
  ]),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('MEDIUM'),
  tripId: z.string().uuid().nullish(),
  vehicleId: z.string().uuid().nullish(),
  driverId: z.string().uuid().nullish(),
  transporterId: z.string().uuid().nullish(),
  consignmentId: z.string().uuid().nullish(),
  bookingId: z.string().uuid().nullish(),
  tripStopId: z.string().uuid().nullish(),
  assignedToId: z.string().uuid().nullish(),
  incidentAt: dt.optional(),
  location: text(200),
  description: text(2000),
  followUpNotes: opt(1000)
});

const updateIncidentSchema = z.object({
  status: z.enum(['OPEN', 'INVESTIGATING', 'ACTION_TAKEN', 'RESOLVED', 'CLOSED']).optional(),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  assignedToId: z.string().uuid().nullish(),
  resolutionActions: opt(2000),
  followUpNotes: opt(1000)
});

const createReturnSchema = z.object({
  returnType: z.enum(['RETURN_TO_ORIGIN', 'RETURN_TO_ALTERNATIVE']),
  originalConsignmentId: z.string().uuid(),
  originalTripId: z.string().uuid().nullish(),
  incidentId: z.string().uuid().nullish(),
  returnPackages: z.number().int().min(1),
  returnWeightKg: num,
  destinationCity: text(100),
  destinationAddress: text(500),
  consigneeName: text(160),
  consigneePhone: opt(30),
  reason: text(1000),
  remarks: opt(1000)
});

const updateReturnStatusSchema = z.object({
  status: z.enum(['REQUESTED', 'APPROVED', 'IN_RETURN_TRANSIT', 'RETURNED_DELIVERED', 'CANCELLED']),
  returnTripId: z.string().uuid().nullish(),
  remarks: opt(1000)
});

const RETURN_TRANSITIONS: Record<string, string[]> = {
  REQUESTED: ['APPROVED', 'CANCELLED'],
  APPROVED: ['IN_RETURN_TRANSIT', 'RETURNED_DELIVERED', 'CANCELLED'],
  IN_RETURN_TRANSIT: ['RETURNED_DELIVERED', 'CANCELLED'],
  RETURNED_DELIVERED: [],
  CANCELLED: []
};

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

@Injectable()
export class IncidentsService {
  constructor(@Inject(Db) private db: Db) {}

  // --- Operational Incidents ---
  async listIncidents(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'incidents.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.OperationalIncidentWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.category) where.category = query.category;
    if (query.severity) where.severity = query.severity;
    if (query.status) where.status = query.status;
    if (query.tripId) { checkUuid(query.tripId); where.tripId = query.tripId; }
    if (query.consignmentId) { checkUuid(query.consignmentId); where.consignmentId = query.consignmentId; }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { incidentNumber: { contains: q, mode: 'insensitive' } },
        { location: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } }
      ];
    }
    const [items, total] = await Promise.all([
      this.db.operationalIncident.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          trip: { select: { id: true, tripNumber: true, status: true } },
          vehicle: { select: { id: true, registrationNumber: true } },
          driver: { select: { id: true, name: true } },
          consignment: { select: { id: true, consignmentNumber: true } }
        },
        orderBy: { incidentAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.operationalIncident.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async getIncident(id: string, actor: Actor) {
    requirePermission(actor, 'incidents.read');
    checkUuid(id);
    const row = await this.db.operationalIncident.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        branch: { select: { id: true, code: true, name: true } },
        trip: { select: { id: true, tripNumber: true, status: true } },
        vehicle: { select: { id: true, registrationNumber: true } },
        driver: { select: { id: true, name: true } },
        transporter: { select: { id: true, legalName: true } },
        consignment: { select: { id: true, consignmentNumber: true } },
        booking: { select: { id: true, bookingNumber: true } },
        documents: { select: { id: true, type: true, originalName: true, scanStatus: true, uploadedAt: true }, orderBy: { uploadedAt: 'desc' } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'INCIDENT', entityId: id }, orderBy: { createdAt: 'desc' }, take: 40 });
    return { ...row, activities };
  }

  async createIncident(body: unknown, actor: Actor) {
    requirePermission(actor, 'incidents.write');
    const d = parse(createIncidentSchema, body);
    const branch = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } });
    if (!branch) throw new BadRequestException('Invalid branch');
    requireBranch(actor, branch.id);

    if (d.tripId && !(await this.db.trip.findFirst({ where: { id: d.tripId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid trip');
    if (d.vehicleId && !(await this.db.vehicle.findFirst({ where: { id: d.vehicleId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid vehicle');
    if (d.driverId && !(await this.db.driver.findFirst({ where: { id: d.driverId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid driver');
    if (d.transporterId && !(await this.db.transporter.findFirst({ where: { id: d.transporterId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid transporter');
    if (d.consignmentId && !(await this.db.consignment.findFirst({ where: { id: d.consignmentId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid consignment');
    if (d.bookingId && !(await this.db.booking.findFirst({ where: { id: d.bookingId, companyId: actor.companyId } }))) throw new BadRequestException('Invalid booking');

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'INCIDENT', { branchId: branch.id, branchCode: branch.code });
      const row = await tx.operationalIncident.create({
        data: {
          companyId: actor.companyId,
          branchId: branch.id,
          incidentNumber: seq.number,
          category: d.category,
          severity: d.severity,
          tripId: d.tripId || null,
          vehicleId: d.vehicleId || null,
          driverId: d.driverId || null,
          transporterId: d.transporterId || null,
          consignmentId: d.consignmentId || null,
          bookingId: d.bookingId || null,
          tripStopId: d.tripStopId || null,
          assignedToId: d.assignedToId || actor.id,
          incidentAt: d.incidentAt ? new Date(d.incidentAt) : new Date(),
          location: d.location,
          description: d.description,
          followUpNotes: d.followUpNotes || null,
          createdById: actor.id
        }
      });

      if (d.tripId && ['VEHICLE_BREAKDOWN', 'ACCIDENT', 'DELAY', 'ROUTE_DISRUPTION'].includes(d.category)) {
        await tx.trip.update({ where: { id: d.tripId }, data: { isDelayed: true, delayReason: `${d.category}: ${d.description.slice(0, 200)}` } });
      }

      await recordActivity(tx, actor, 'INCIDENT', row.id, 'CREATE', { toStatus: 'OPEN', note: `[${d.severity}] ${d.category} at ${d.location}` });
      return row;
    });
  }

  async updateIncident(id: string, body: unknown, actor: Actor) {
    const prior = await this.getIncident(id, actor);
    const d = parse(updateIncidentSchema, body);
    if (d.status && ['RESOLVED', 'CLOSED'].includes(d.status)) {
      requirePermission(actor, 'incidents.resolve');
      if (!d.resolutionActions && !prior.resolutionActions) {
        throw new BadRequestException('Resolution actions must be documented before resolving or closing an incident');
      }
    } else {
      requirePermission(actor, 'incidents.write');
    }

    return this.db.$transaction(async tx => {
      const row = await tx.operationalIncident.update({
        where: { id },
        data: {
          ...(d.status ? { status: d.status } : {}),
          ...(d.severity ? { severity: d.severity } : {}),
          ...(d.assignedToId !== undefined ? { assignedToId: d.assignedToId } : {}),
          ...(d.resolutionActions !== undefined ? { resolutionActions: d.resolutionActions } : {}),
          ...(d.followUpNotes !== undefined ? { followUpNotes: d.followUpNotes } : {}),
          ...(d.status && ['RESOLVED', 'CLOSED'].includes(d.status) ? { resolvedAt: new Date(), resolvedById: actor.id } : {})
        }
      });
      await recordActivity(tx, actor, 'INCIDENT', id, 'UPDATE', { fromStatus: prior.status, toStatus: row.status, note: d.resolutionActions || d.followUpNotes || 'Incident updated' });
      return row;
    });
  }

  // --- Return Movements (Return-to-Origin / Return-to-Alternative) ---
  async listReturns(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'returns.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.ReturnMovementWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.status) where.status = query.status;
    if (query.returnType) where.returnType = query.returnType;
    if (query.originalConsignmentId) { checkUuid(query.originalConsignmentId); where.originalConsignmentId = query.originalConsignmentId; }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { returnNumber: { contains: q, mode: 'insensitive' } },
        { destinationCity: { contains: q, mode: 'insensitive' } },
        { consigneeName: { contains: q, mode: 'insensitive' } }
      ];
    }
    const [items, total] = await Promise.all([
      this.db.returnMovement.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          originalConsignment: { select: { id: true, consignmentNumber: true, consignorName: true, consigneeName: true, status: true } },
          originalBooking: { select: { id: true, bookingNumber: true } },
          returnTrip: { select: { id: true, tripNumber: true, status: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.returnMovement.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async getReturn(id: string, actor: Actor) {
    requirePermission(actor, 'returns.read');
    checkUuid(id);
    const row = await this.db.returnMovement.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        branch: { select: { id: true, code: true, name: true } },
        originalConsignment: { include: { lorryReceipts: { select: { id: true, lrNumber: true, status: true } }, deliveries: true } },
        originalBooking: { select: { id: true, bookingNumber: true } },
        returnTrip: { select: { id: true, tripNumber: true, status: true } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'RETURN', entityId: id }, orderBy: { createdAt: 'desc' }, take: 40 });
    return { ...row, activities };
  }

  async createReturn(body: unknown, actor: Actor) {
    requirePermission(actor, 'returns.write');
    const d = parse(createReturnSchema, body);
    const cn = await this.db.consignment.findFirst({
      where: { id: d.originalConsignmentId, companyId: actor.companyId },
      include: { branch: true, deliveries: true, returnMovements: { where: { status: { not: 'CANCELLED' } } } }
    });
    if (!cn) throw new BadRequestException('Invalid original consignment');
    requireBranch(actor, cn.branchId);

    const deliveredAccepted = cn.deliveries.reduce((s, r) => s + r.acceptedPackages, 0);
    const alreadyReturning = cn.returnMovements.reduce((s, r) => s + r.returnPackages, 0);
    const maxReturnable = Math.max(0, cn.packageCount - deliveredAccepted - alreadyReturning);
    if (d.returnPackages > maxReturnable) {
      throw new BadRequestException(`Return packages (${d.returnPackages}) exceed undelivered returnable quantity (${maxReturnable})`);
    }

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'RETURN', { branchId: cn.branchId, branchCode: cn.branch.code });
      const row = await tx.returnMovement.create({
        data: {
          companyId: actor.companyId,
          branchId: cn.branchId,
          returnNumber: seq.number,
          returnType: d.returnType,
          originalConsignmentId: cn.id,
          originalBookingId: cn.bookingId,
          originalTripId: d.originalTripId || cn.tripId || null,
          incidentId: d.incidentId || null,
          returnPackages: d.returnPackages,
          returnWeightKg: String(d.returnWeightKg),
          destinationCity: d.destinationCity,
          destinationAddress: d.destinationAddress,
          consigneeName: d.consigneeName,
          consigneePhone: d.consigneePhone || null,
          reason: d.reason,
          remarks: d.remarks || null,
          status: 'REQUESTED',
          createdById: actor.id
        }
      });

      // Mark consignment leg as RETURN_INITIATED while preserving original LR, deliveries, and trip history
      await tx.consignment.update({ where: { id: cn.id }, data: { status: 'RETURN_INITIATED' } });
      if (d.originalTripId || cn.tripId) {
        await tx.tripConsignment.updateMany({
          where: { consignmentId: cn.id, tripId: d.originalTripId || cn.tripId!, status: { notIn: ['CANCELLED', 'TRANSFERRED'] } },
          data: { status: 'RETURN_INITIATED' }
        });
      }

      await recordActivity(tx, actor, 'RETURN', row.id, 'CREATE', { toStatus: 'REQUESTED', note: `${d.returnType} (${d.returnPackages} pkgs) to ${d.destinationCity}: ${d.reason}` });
      return row;
    });
  }

  async updateReturnStatus(id: string, body: unknown, actor: Actor) {
    const prior = await this.getReturn(id, actor);
    const d = parse(updateReturnStatusSchema, body);
    if (d.status === 'APPROVED') requirePermission(actor, 'returns.approve');
    else requirePermission(actor, 'returns.write');

    const allowed = RETURN_TRANSITIONS[prior.status] || [];
    if (!allowed.includes(d.status)) throw new BadRequestException(`Cannot transition return from ${prior.status} to ${d.status}`);

    if (d.returnTripId) {
      const rt = await this.db.trip.findFirst({ where: { id: d.returnTripId, companyId: actor.companyId } });
      if (!rt) throw new BadRequestException('Invalid return trip');
    }

    return this.db.$transaction(async tx => {
      const row = await tx.returnMovement.update({
        where: { id },
        data: {
          status: d.status,
          ...(d.returnTripId !== undefined ? { returnTripId: d.returnTripId } : {}),
          ...(d.remarks !== undefined ? { remarks: d.remarks } : {}),
          ...(d.status === 'APPROVED' ? { approvedById: actor.id, approvedAt: new Date() } : {}),
          ...(d.status === 'RETURNED_DELIVERED' ? { completedAt: new Date() } : {})
        }
      });

      if (d.status === 'RETURNED_DELIVERED') {
        await tx.consignment.update({ where: { id: prior.originalConsignmentId }, data: { status: 'RETURNED' } });
        if (prior.originalTripId) {
          await tx.tripConsignment.updateMany({ where: { consignmentId: prior.originalConsignmentId, tripId: prior.originalTripId }, data: { status: 'RETURNED' } });
        }
      }

      await recordActivity(tx, actor, 'RETURN', id, 'STATUS_CHANGE', { fromStatus: prior.status, toStatus: d.status, note: d.remarks || null });
      return row;
    });
  }
}

@Controller('api/incidents')
export class IncidentsController {
  constructor(@Inject(IncidentsService) private service: IncidentsService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listIncidents(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.createIncident(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.getIncident(id, await actorFromRequest(this.db, req)); }
  @Patch(':id') async update(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.updateIncident(id, body, await actorFromRequest(this.db, req)); }
}

@Controller('api/returns')
export class ReturnsController {
  constructor(@Inject(IncidentsService) private service: IncidentsService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listReturns(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.createReturn(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.getReturn(id, await actorFromRequest(this.db, req)); }
  @Patch(':id/status') async status(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.updateReturnStatus(id, body, await actorFromRequest(this.db, req)); }
}
