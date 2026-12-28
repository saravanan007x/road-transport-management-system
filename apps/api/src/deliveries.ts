import { BadRequestException, Body, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { IdempotentClaim, inTransaction, runIdempotent } from './idempotency';
import { generateDeliveryAcknowledgementPdf } from './pdf';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 500) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,3})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const createDeliverySchema = z.object({
  tripId: z.string().uuid(),
  tripConsignmentId: z.string().uuid(),
  tripStopId: z.string().uuid().nullish(),
  arrivalAt: dt.optional(),
  unloadingAt: dt.nullish(),
  deliveredAt: dt.nullish(),
  recipientName: text(160),
  recipientPhone: opt(30),
  recipientAcknowledgement: opt(500),
  remarks: opt(1000),
  attemptedPackages: z.number().int().min(1),
  acceptedPackages: z.number().int().min(0),
  damagedPackages: z.number().int().min(0).default(0),
  shortagePackages: z.number().int().min(0).default(0),
  deliveredWeightKg: num,
  outcome: z.enum(['COMPLETE', 'PARTIAL', 'FAILED', 'DAMAGED', 'REFUSED', 'PENDING_POD'])
});

const podVerifySchema = z.object({
  podStatus: z.enum(['VERIFIED', 'REJECTED']),
  podReviewNotes: opt(500)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

export function reconcileDeliveryQuantities(params: {
  availablePackages: number;
  attemptedPackages: number;
  acceptedPackages: number;
  damagedPackages: number;
  shortagePackages: number;
  outcome: string;
}) {
  if (params.attemptedPackages > params.availablePackages) {
    throw new BadRequestException(`Attempted packages (${params.attemptedPackages}) exceed available undelivered cargo (${params.availablePackages})`);
  }
  const accounted = params.acceptedPackages + params.damagedPackages + params.shortagePackages;
  if (accounted > params.attemptedPackages) {
    throw new BadRequestException(`Accepted + damaged + shortage (${accounted}) cannot exceed attempted packages (${params.attemptedPackages})`);
  }
  if (accounted > params.availablePackages) {
    throw new BadRequestException(`Delivered/damaged/shortage total (${accounted}) exceeds available packages (${params.availablePackages})`);
  }
  if (['FAILED', 'REFUSED'].includes(params.outcome) && params.acceptedPackages > 0) {
    throw new BadRequestException(`Accepted packages must be 0 for ${params.outcome} delivery outcome`);
  }
  const remainingPackages = Math.max(0, params.availablePackages - accounted);
  if (params.outcome === 'COMPLETE' && remainingPackages > 0) {
    throw new BadRequestException(`Cannot mark COMPLETE while ${remainingPackages} package(s) remain undelivered; use PARTIAL instead`);
  }
  return { remainingPackages, accounted };
}

@Injectable()
export class DeliveriesService {
  constructor(@Inject(Db) private db: Db) {}

  async list(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'deliveries.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.DeliveryRecordWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.tripId) { checkUuid(query.tripId); where.tripId = query.tripId; }
    if (query.consignmentId) { checkUuid(query.consignmentId); where.consignmentId = query.consignmentId; }
    if (query.outcome) where.outcome = query.outcome;
    if (query.podStatus) where.podStatus = query.podStatus;
    if (query.pendingPodOnly === 'true') where.podStatus = { in: ['PENDING_UPLOAD', 'SUBMITTED', 'REJECTED', 'RESUBMITTED'] };
    if (query.exceptionsOnly === 'true') where.outcome = { in: ['PARTIAL', 'FAILED', 'DAMAGED', 'REFUSED'] };
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { deliveryNumber: { contains: q, mode: 'insensitive' } },
        { recipientName: { contains: q, mode: 'insensitive' } },
        { consignment: { consignmentNumber: { contains: q, mode: 'insensitive' } } },
        { trip: { tripNumber: { contains: q, mode: 'insensitive' } } }
      ];
    }

    const [items, total] = await Promise.all([
      this.db.deliveryRecord.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          trip: { select: { id: true, tripNumber: true, status: true } },
          consignment: { select: { id: true, consignmentNumber: true, consignorName: true, consigneeName: true, originCity: true, destinationCity: true } },
          _count: { select: { documents: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.deliveryRecord.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async get(id: string, actor: Actor) {
    requirePermission(actor, 'deliveries.read');
    checkUuid(id);
    const row = await this.db.deliveryRecord.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        branch: { select: { id: true, code: true, name: true } },
        trip: { select: { id: true, tripNumber: true, status: true, vehicle: { select: { registrationNumber: true } }, driver: { select: { name: true } } } },
        consignment: { include: { booking: { select: { id: true, bookingNumber: true } }, lorryReceipts: { select: { id: true, lrNumber: true, status: true } } } },
        tripConsignment: true,
        tripStop: true,
        documents: { select: { id: true, type: true, category: true, originalName: true, mimeType: true, scanStatus: true, uploadedAt: true }, orderBy: { uploadedAt: 'desc' } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'DELIVERY', entityId: id }, orderBy: { createdAt: 'desc' }, take: 40 });
    return { ...row, activities };
  }

  async create(body: unknown, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'deliveries.write');
    const d = parse(createDeliverySchema, body);

    return inTransaction(this.db, claim, async tx => {
      // Lock consignment leg row to prevent concurrent over-delivery races
      await tx.$queryRaw`SELECT id FROM "TripConsignment" WHERE id = ${d.tripConsignmentId} AND "companyId" = ${actor.companyId} FOR UPDATE`;

      const leg = await tx.tripConsignment.findFirst({
        where: { id: d.tripConsignmentId, tripId: d.tripId, companyId: actor.companyId },
        include: {
          trip: { include: { branch: true } },
          consignment: true,
          deliveries: { orderBy: { attemptNumber: 'asc' } }
        }
      });
      if (!leg) throw new NotFoundException('Trip consignment allocation not found');
      requireBranch(actor, leg.trip.branchId);

      if (!['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(leg.trip.status)) {
        throw new BadRequestException(`Delivery can only be recorded for dispatched/in-transit trips (current status: ${leg.trip.status})`);
      }
      if (['CANCELLED', 'TRANSFERRED', 'RETURNED'].includes(leg.status)) {
        throw new BadRequestException(`Cannot record delivery for consignment leg in status ${leg.status}`);
      }

      const loadedPackages = leg.loadedPackages ?? leg.plannedPackages;
      const priorAccounted = leg.deliveries.reduce((s, r) => s + r.acceptedPackages + r.damagedPackages + r.shortagePackages, 0);
      const availablePackages = Math.max(0, loadedPackages - priorAccounted);
      if (availablePackages <= 0) {
        throw new BadRequestException('All loaded packages for this consignment leg have already been accounted for');
      }

      const { remainingPackages } = reconcileDeliveryQuantities({
        availablePackages,
        attemptedPackages: d.attemptedPackages,
        acceptedPackages: d.acceptedPackages,
        damagedPackages: d.damagedPackages,
        shortagePackages: d.shortagePackages,
        outcome: d.outcome
      });

      const attemptNumber = leg.deliveries.length + 1;
      const seq = await nextDocumentNumber(tx, actor.companyId, 'DELIVERY', { branchId: leg.trip.branchId, branchCode: leg.trip.branch.code });
      const arrivalAt = d.arrivalAt ? new Date(d.arrivalAt) : new Date();
      const deliveredAt = d.deliveredAt ? new Date(d.deliveredAt) : (['COMPLETE', 'PARTIAL', 'DAMAGED', 'PENDING_POD'].includes(d.outcome) ? new Date() : null);

      const record = await tx.deliveryRecord.create({
        data: {
          companyId: actor.companyId,
          branchId: leg.trip.branchId,
          deliveryNumber: seq.number,
          tripId: leg.tripId,
          consignmentId: leg.consignmentId,
          tripConsignmentId: leg.id,
          tripStopId: d.tripStopId || leg.deliveryStopId || null,
          attemptNumber,
          arrivalAt,
          unloadingAt: d.unloadingAt ? new Date(d.unloadingAt) : null,
          deliveredAt,
          recipientName: d.recipientName,
          recipientPhone: d.recipientPhone || null,
          recipientAcknowledgement: d.recipientAcknowledgement || null,
          remarks: d.remarks || null,
          attemptedPackages: d.attemptedPackages,
          acceptedPackages: d.acceptedPackages,
          damagedPackages: d.damagedPackages,
          shortagePackages: d.shortagePackages,
          remainingPackages,
          deliveredWeightKg: String(d.deliveredWeightKg),
          outcome: d.outcome,
          podStatus: 'PENDING_UPLOAD',
          recordedById: actor.id
        }
      });

      let nextLegStatus = leg.status;
      if (d.outcome === 'REFUSED') nextLegStatus = 'REFUSED';
      else if (d.outcome === 'FAILED') nextLegStatus = 'FAILED_DELIVERY';
      else if (remainingPackages === 0) nextLegStatus = 'DELIVERED';
      else if (d.acceptedPackages > 0 || d.damagedPackages > 0) nextLegStatus = 'PARTIALLY_DELIVERED';

      await tx.tripConsignment.update({ where: { id: leg.id }, data: { status: nextLegStatus } });
      await tx.consignment.update({ where: { id: leg.consignmentId }, data: { status: nextLegStatus } });

      if (record.tripStopId && remainingPackages === 0) {
        await tx.tripStop.updateMany({ where: { id: record.tripStopId, tripId: leg.tripId }, data: { status: 'COMPLETED', actualArrivalAt: arrivalAt, actualDepartureAt: deliveredAt || arrivalAt } });
      }

      await tx.trackingEvent.create({
        data: {
          companyId: actor.companyId,
          tripId: leg.tripId,
          consignmentId: leg.consignmentId,
          tripStopId: record.tripStopId,
          reportedAt: deliveredAt || arrivalAt,
          location: leg.consignment.destinationCity,
          status: nextLegStatus,
          remarks: `Delivery attempt #${attemptNumber} (${d.outcome}): accepted ${d.acceptedPackages}, damaged ${d.damagedPackages}, remaining ${remainingPackages}`,
          source: 'EMPLOYEE_INPUT',
          isGpsVerified: false,
          recordedById: actor.id,
          recordedByName: actor.name
        }
      });

      await recordActivity(tx, actor, 'DELIVERY', record.id, 'RECORD_DELIVERY', { toStatus: d.outcome, note: `Recorded ${d.outcome} delivery (attempt #${attemptNumber}) for ${leg.consignment.consignmentNumber}` });
      await recordActivity(tx, actor, 'TRIP', leg.tripId, 'DELIVERY_RECORDED', { note: `${record.deliveryNumber}: ${d.outcome} (${d.acceptedPackages}/${loadedPackages} pkgs accepted, ${remainingPackages} remaining)` });
      return record;
    });
  }

  async verifyPod(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'pod.verify');
    const prior = await this.get(id, actor);
    const d = parse(podVerifySchema, body);
    if (d.podStatus === 'VERIFIED' && prior.documents.length === 0) {
      throw new BadRequestException('At least one signed LR or POD document must be uploaded before POD can be verified');
    }
    if (d.podStatus === 'REJECTED' && !d.podReviewNotes?.trim()) {
      throw new BadRequestException('Review notes are required when rejecting a POD');
    }
    return this.db.$transaction(async tx => {
      const row = await tx.deliveryRecord.update({
        where: { id },
        data: {
          podStatus: d.podStatus,
          podReviewedById: actor.id,
          podReviewedAt: new Date(),
          podReviewNotes: d.podReviewNotes || null
        }
      });
      await recordActivity(tx, actor, 'DELIVERY', id, 'POD_REVIEW', { fromStatus: prior.podStatus, toStatus: d.podStatus, note: d.podReviewNotes || `POD ${d.podStatus}` });
      return row;
    });
  }

  async pdf(id: string, actor: Actor, res: Response) {
    const delivery = await this.get(id, actor);
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const buf = generateDeliveryAcknowledgementPdf({ company, delivery });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${delivery.deliveryNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }
}

@Controller('api/deliveries')
export class DeliveriesController {
  constructor(@Inject(DeliveriesService) private service: DeliveriesService, @Inject(Db) private db: Db) {}

  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.list(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, 'DELIVERY_CONFIRM', req.headers['idempotency-key'], body, claim => this.service.create(body, actor, claim));
  }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.get(id, await actorFromRequest(this.db, req)); }
  @Patch(':id/pod-verify') async verifyPod(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.verifyPod(id, body, await actorFromRequest(this.db, req)); }
  @Get(':id/pdf') async pdf(@Req() req: Request, @Param('id') id: string, @Res() res: Response) { return this.service.pdf(id, await actorFromRequest(this.db, req), res); }
}
