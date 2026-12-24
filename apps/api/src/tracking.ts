import { BadRequestException, Body, Controller, Get, Inject, Injectable, NotFoundException, Param, Post, Query, Req, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, hashToken, newToken, requireBranch, requirePermission } from './security';
import { recordActivity } from './sequences';
import { TRIP_TRANSITIONS } from './trips';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 500) => z.string().trim().max(n).nullish();
const dt = z.string().datetime({ offset: true });

const manualEventSchema = z.object({
  reportedAt: dt.optional(),
  location: text(200),
  status: z.enum(['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD']),
  source: z.enum(['MANUAL_CALL', 'DRIVER_UPDATE', 'EMPLOYEE_INPUT']).default('MANUAL_CALL'),
  consignmentId: z.string().uuid().nullish(),
  tripStopId: z.string().uuid().nullish(),
  eta: dt.nullish(),
  isDelayed: z.boolean().optional(),
  delayReason: opt(300),
  remarks: opt(1000)
});

const webhookEventSchema = z.object({
  tripNumber: text(60),
  externalEventId: text(120),
  reportedAt: dt,
  location: text(200),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  status: z.enum(['IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY']).default('IN_TRANSIT'),
  eta: dt.nullish(),
  remarks: opt(500)
});

const integrationSchema = z.object({
  provider: z.string().trim().regex(/^[a-z0-9_-]{2,40}$/i),
  name: text(120),
  active: z.boolean().default(true)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

@Injectable()
export class TrackingService {
  constructor(@Inject(Db) private db: Db) {}

  async controlTower(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'tracking.read');
    const bFilter = query.branchId ? (() => { checkUuid(query.branchId); requireBranch(actor, query.branchId); return { branchId: query.branchId }; })() : branchWhere(actor);

    const [activeTrips, delayedTrips, awaitingDispatch, consignmentsInTransit, awaitingDelivery, openIncidents, recentEvents] = await Promise.all([
      this.db.trip.findMany({
        where: { companyId: actor.companyId, ...bFilter, status: { in: ['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD'] } },
        include: {
          branch: { select: { id: true, code: true, name: true } },
          vehicle: { select: { id: true, registrationNumber: true, vehicleType: true } },
          driver: { select: { id: true, name: true, phone: true } },
          stops: { orderBy: { sequenceOrder: 'asc' } },
          _count: { select: { consignments: true, incidents: true } }
        },
        orderBy: { updatedAt: 'desc' },
        take: 100
      }),
      this.db.trip.count({ where: { companyId: actor.companyId, ...bFilter, isDelayed: true, status: { notIn: ['COMPLETED', 'CANCELLED'] } } }),
      this.db.trip.count({ where: { companyId: actor.companyId, ...bFilter, status: { in: ['PLANNED', 'VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH'] } } }),
      this.db.consignment.count({ where: { companyId: actor.companyId, ...bFilter, status: { in: ['IN_TRANSIT', 'OUT_FOR_DELIVERY'] } } }),
      this.db.trip.count({ where: { companyId: actor.companyId, ...bFilter, status: { in: ['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'] } } }),
      this.db.operationalIncident.count({ where: { companyId: actor.companyId, ...bFilter, status: { in: ['OPEN', 'INVESTIGATING', 'ACTION_TAKEN'] } } }),
      this.db.trackingEvent.findMany({
        where: { companyId: actor.companyId, trip: bFilter },
        include: { trip: { select: { id: true, tripNumber: true, originCity: true, destinationCity: true } } },
        orderBy: { recordedAt: 'desc' },
        take: 30
      })
    ]);

    const tripIds = activeTrips.map(t => t.id);
    const recentDriverObs = tripIds.length > 0
      ? await this.db.driverLocationObservation.findMany({
          where: { companyId: actor.companyId, tripId: { in: tripIds } },
          orderBy: { recordedAt: 'desc' },
          take: 200
        })
      : [];
    const latestByTrip = new Map<string, typeof recentDriverObs[number]>();
    for (const obs of recentDriverObs) {
      if (!latestByTrip.has(obs.tripId)) latestByTrip.set(obs.tripId, obs);
    }
    const nowMs = Date.now();
    const STALE_THRESHOLD_MS = 15 * 60 * 1000;
    const enrichedTrips = activeTrips.map(t => {
      const obs = latestByTrip.get(t.id);
      return {
        ...t,
        driverAppLocation: obs ? {
          latitude: Number(obs.latitude),
          longitude: Number(obs.longitude),
          accuracyMeters: obs.accuracyMeters != null ? Number(obs.accuracyMeters) : null,
          speedKmh: obs.speedKmh != null ? Number(obs.speedKmh) : null,
          recordedAt: obs.recordedAt,
          receivedAt: obs.receivedAt,
          isOfflineBuffered: obs.isOfflineBuffered,
          source: obs.source,
          isStale: nowMs - obs.recordedAt.getTime() > STALE_THRESHOLD_MS
        } : null
      };
    });

    return {
      metrics: {
        activeTrips: activeTrips.length,
        delayedTrips,
        vehiclesAwaitingDispatch: awaitingDispatch,
        consignmentsInTransit,
        tripsAwaitingDelivery: awaitingDelivery,
        openExceptions: openIncidents
      },
      activeTrips: enrichedTrips,
      recentEvents
    };
  }

  async listEvents(tripId: string, actor: Actor) {
    requirePermission(actor, 'tracking.read');
    checkUuid(tripId);
    const trip = await this.db.trip.findFirst({ where: { id: tripId, companyId: actor.companyId } });
    if (!trip) throw new NotFoundException();
    requireBranch(actor, trip.branchId);
    return this.db.trackingEvent.findMany({ where: { companyId: actor.companyId, tripId }, orderBy: { reportedAt: 'desc' } });
  }

  async addManualEvent(tripId: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'tracking.write');
    checkUuid(tripId);
    const d = parse(manualEventSchema, body);
    const trip = await this.db.trip.findFirst({
      where: { id: tripId, companyId: actor.companyId },
      include: { consignments: { where: { status: { notIn: ['CANCELLED', 'TRANSFERRED', 'DELIVERED', 'RETURNED'] } } } }
    });
    if (!trip) throw new NotFoundException();
    requireBranch(actor, trip.branchId);

    if (trip.status !== d.status) {
      const allowed = TRIP_TRANSITIONS[trip.status] || [];
      if (!allowed.includes(d.status)) {
        throw new BadRequestException(`Cannot transition trip from ${trip.status} to ${d.status}`);
      }
    }

    const reportedAt = d.reportedAt ? new Date(d.reportedAt) : new Date();
    const isDelayed = d.isDelayed ?? (d.eta ? new Date(d.eta) > trip.plannedArrivalAt : trip.isDelayed);

    return this.db.$transaction(async tx => {
      const event = await tx.trackingEvent.create({
        data: {
          companyId: actor.companyId,
          tripId,
          consignmentId: d.consignmentId || null,
          tripStopId: d.tripStopId || null,
          reportedAt,
          location: d.location,
          status: d.status,
          remarks: d.remarks || null,
          source: d.source,
          isGpsVerified: false, // Manually reported location — never marked GPS verified
          eta: d.eta ? new Date(d.eta) : null,
          recordedById: actor.id,
          recordedByName: actor.name
        }
      });

      await tx.trip.update({
        where: { id: tripId },
        data: {
          status: d.status,
          lastReportedLocation: d.location,
          lastReportedAt: reportedAt,
          lastLocationSource: d.source,
          reportedEta: d.eta ? new Date(d.eta) : trip.reportedEta,
          isDelayed,
          delayReason: d.delayReason !== undefined ? d.delayReason : trip.delayReason
        }
      });

      if (d.tripStopId && d.status === 'AT_STOP') {
        await tx.tripStop.updateMany({ where: { id: d.tripStopId, tripId }, data: { status: 'ARRIVED', actualArrivalAt: reportedAt } });
      }
      if (d.status === 'OUT_FOR_DELIVERY' && trip.consignments.length) {
        const cnIds = trip.consignments.map(c => c.consignmentId);
        await tx.tripConsignment.updateMany({ where: { tripId, status: 'IN_TRANSIT' }, data: { status: 'OUT_FOR_DELIVERY' } });
        await tx.consignment.updateMany({ where: { id: { in: cnIds }, status: 'IN_TRANSIT' }, data: { status: 'OUT_FOR_DELIVERY' } });
      }

      await recordActivity(tx, actor, 'TRIP', tripId, 'TRACKING_UPDATE', {
        fromStatus: trip.status,
        toStatus: d.status,
        note: `[${d.source}] ${d.location}${d.remarks ? ` — ${d.remarks}` : ''}`
      });
      return event;
    });
  }

  async listIntegrations(actor: Actor) {
    requirePermission(actor, 'tracking.webhook_manage');
    return this.db.trackingIntegration.findMany({
      where: { companyId: actor.companyId },
      select: { id: true, provider: true, name: true, active: true, createdAt: true, updatedAt: true },
      orderBy: { provider: 'asc' }
    });
  }

  async upsertIntegration(body: unknown, actor: Actor) {
    requirePermission(actor, 'tracking.webhook_manage');
    const d = parse(integrationSchema, body);
    const provider = d.provider.toLowerCase();
    const rawSecret = newToken();
    const secretHash = hashToken(rawSecret);

    const row = await this.db.trackingIntegration.upsert({
      where: { companyId_provider: { companyId: actor.companyId, provider } },
      create: { companyId: actor.companyId, provider, name: d.name, secretHash, active: d.active },
      update: { name: d.name, secretHash, active: d.active },
      select: { id: true, provider: true, name: true, active: true, updatedAt: true }
    });
    await this.db.auditEvent.create({ data: { companyId: actor.companyId, actorId: actor.id, entity: 'tracking_integration', entityId: row.id, action: 'UPSERT' } });
    // Return raw secret ONCE for caller configuration; only its SHA-256 hash is persisted
    return { ...row, webhookSecret: rawSecret };
  }

  async ingestWebhook(providerParam: string, req: Request, body: unknown) {
    const companyId = String(req.headers['x-company-id'] || '').trim();
    const secret = String(req.headers['x-webhook-secret'] || '').trim();
    if (!companyId || !secret) throw new UnauthorizedException('Missing webhook authentication headers');
    const provider = providerParam.toLowerCase();

    const integration = await this.db.trackingIntegration.findFirst({
      where: { companyId, provider, active: true }
    });
    if (!integration || integration.secretHash !== hashToken(secret)) {
      throw new UnauthorizedException('Invalid webhook credentials');
    }

    const d = parse(webhookEventSchema, body);
    const trip = await this.db.trip.findFirst({ where: { companyId, tripNumber: d.tripNumber } });
    if (!trip) throw new NotFoundException('Trip not found for tenant');
    if (['COMPLETED', 'CANCELLED', 'DRAFT', 'PLANNED'].includes(trip.status)) {
      throw new BadRequestException(`Trip ${trip.tripNumber} is not active for live tracking (${trip.status})`);
    }

    // Duplicate-event prevention via unique (companyId, tripId, externalEventId)
    const dup = await this.db.trackingEvent.findUnique({
      where: { companyId_tripId_externalEventId: { companyId, tripId: trip.id, externalEventId: d.externalEventId } }
    });
    if (dup) return { ok: true, duplicate: true, eventId: dup.id };

    const reportedAt = new Date(d.reportedAt);
    try {
      const event = await this.db.$transaction(async tx => {
        const created = await tx.trackingEvent.create({
          data: {
            companyId,
            tripId: trip.id,
            reportedAt,
            location: d.location,
            latitude: String(d.latitude),
            longitude: String(d.longitude),
            status: d.status,
            remarks: d.remarks || null,
            source: 'GPS_WEBHOOK',
            isGpsVerified: true,
            externalEventId: d.externalEventId,
            eta: d.eta ? new Date(d.eta) : null,
            recordedByName: integration.name
          }
        });
        await tx.trip.update({
          where: { id: trip.id },
          data: {
            status: d.status,
            lastReportedLocation: d.location,
            lastReportedAt: reportedAt,
            lastLatitude: String(d.latitude),
            lastLongitude: String(d.longitude),
            lastLocationSource: 'GPS_WEBHOOK',
            reportedEta: d.eta ? new Date(d.eta) : trip.reportedEta
          }
        });
        return created;
      });
      return { ok: true, duplicate: false, eventId: event.id };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        return { ok: true, duplicate: true };
      }
      throw e;
    }
  }
}

@Controller('api/tracking')
export class TrackingController {
  constructor(@Inject(TrackingService) private service: TrackingService, @Inject(Db) private db: Db) {}

  @Get('control-tower') async tower(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.controlTower(await actorFromRequest(this.db, req), q); }
  @Get('trips/:id/events') async events(@Req() req: Request, @Param('id') id: string) { return this.service.listEvents(id, await actorFromRequest(this.db, req)); }
  @Post('trips/:id/events') async addEvent(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.addManualEvent(id, body, await actorFromRequest(this.db, req)); }
  @Get('integrations') async integrations(@Req() req: Request) { return this.service.listIntegrations(await actorFromRequest(this.db, req)); }
  @Post('integrations') async upsertIntegration(@Req() req: Request, @Body() body: unknown) { return this.service.upsertIntegration(body, await actorFromRequest(this.db, req)); }
  @Post('webhooks/:provider') async webhook(@Param('provider') provider: string, @Req() req: Request, @Body() body: unknown) { return this.service.ingestWebhook(provider, req, body); }
}
