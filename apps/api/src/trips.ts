import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { DocType, nextDocumentNumber, recordActivity } from './sequences';
import { IdempotentClaim, inTransaction, runIdempotent } from './idempotency';
import { generateTripDocumentPdf } from './pdf';
import { evaluateEntityCompliance } from './maintenance';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 200) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,3})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

export const ACTIVE_TRIP_STATUSES = [
  'PLANNED', 'VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH',
  'DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD'
];

export const TRIP_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['PLANNED', 'VEHICLE_ALLOCATED', 'CANCELLED'],
  PLANNED: ['VEHICLE_ALLOCATED', 'ON_HOLD', 'CANCELLED'],
  VEHICLE_ALLOCATED: ['LOADING', 'ON_HOLD', 'CANCELLED'],
  LOADING: ['READY_FOR_DISPATCH', 'ON_HOLD', 'CANCELLED'],
  READY_FOR_DISPATCH: ['DISPATCHED', 'LOADING', 'ON_HOLD', 'CANCELLED'],
  DISPATCHED: ['IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD', 'CANCELLED'],
  IN_TRANSIT: ['AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD', 'COMPLETED', 'CANCELLED'],
  AT_STOP: ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'ON_HOLD', 'COMPLETED', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['IN_TRANSIT', 'AT_STOP', 'ON_HOLD', 'COMPLETED', 'CANCELLED'],
  ON_HOLD: ['PLANNED', 'VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: []
};

export const DEFAULT_CHECKLIST_ITEMS = [
  { code: 'DRIVER_DOCS', label: 'Driver licence and identity verified', mandatory: true },
  { code: 'VEHICLE_DOCS', label: 'Vehicle RC, insurance, fitness and permit valid', mandatory: true },
  { code: 'CAPACITY_OK', label: 'Loaded weight within permissible vehicle capacity', mandatory: true },
  { code: 'CONSIGNMENT_DOCS', label: 'Consignment notes, customer invoices and e-way bill refs recorded', mandatory: true },
  { code: 'SEAL_INSPECTION', label: 'Vehicle inspection passed and cargo properly secured/sealed', mandatory: true }
];

const stopSchema = z.object({
  sequenceOrder: z.number().int().min(1).max(100),
  stopType: z.enum(['PICKUP', 'INTERMEDIATE', 'TRANSSHIPMENT', 'DELIVERY']),
  locationName: text(160),
  city: text(100),
  address: text(500),
  contactName: opt(120),
  contactPhone: opt(30),
  plannedArrivalAt: dt.nullish(),
  plannedDepartureAt: dt.nullish(),
  remarks: opt(500)
});

const tripConsignmentInput = z.object({
  consignmentId: z.string().uuid(),
  plannedPackages: z.number().int().min(1).optional(),
  plannedWeightKg: num.optional()
});

const createTripSchema = z.object({
  branchId: z.string().uuid(),
  tripType: z.enum(['FTL', 'PTL']).default('FTL'),
  serviceMode: z.enum(['OWNED', 'ATTACHED', 'HIRED', 'TRANSPORTER']).default('OWNED'),
  originCity: text(100),
  originAddress: text(500),
  destinationCity: text(100),
  destinationAddress: text(500),
  plannedDepartureAt: dt,
  plannedArrivalAt: dt,
  estimatedDistanceKm: num.nullish(),
  vehicleCapacityKg: num.nullish(),
  operationalInstructions: opt(2000),
  transporterId: z.string().uuid().nullish(),
  hiredRateCardId: z.string().uuid().nullish(),
  hiredContractId: z.string().uuid().nullish(),
  agreedHireFreight: num.nullish(),
  vehicleId: z.string().uuid().nullish(),
  driverId: z.string().uuid().nullish(),
  stops: z.array(stopSchema).max(50).optional(),
  consignments: z.array(tripConsignmentInput).min(1).max(200)
});

const allocateSchema = z.object({
  vehicleId: z.string().uuid(),
  driverId: z.string().uuid(),
  transporterId: z.string().uuid().nullish(),
  hiredRateCardId: z.string().uuid().nullish(),
  hiredContractId: z.string().uuid().nullish(),
  agreedHireFreight: num.nullish(),
  reason: opt(500)
});

const loadingSchema = z.object({
  loadingDate: dt.optional(),
  loadingSupervisor: text(120),
  sealNumber: opt(80),
  vehicleInspectionPassed: z.boolean(),
  vehicleInspectionNotes: opt(1000),
  items: z.array(z.object({
    tripConsignmentId: z.string().uuid(),
    loadedPackages: z.number().int().min(0),
    loadedWeightKg: num,
    shortagePackages: z.number().int().min(0).default(0),
    damagedPackages: z.number().int().min(0).default(0),
    loadingRemarks: opt(500),
    sealNumber: opt(80),
    customerInvoiceNumber: opt(80),
    ewayBillNumber: opt(40)
  })).min(1)
});

const checklistSchema = z.object({
  items: z.array(z.object({
    code: text(60),
    label: text(200),
    mandatory: z.boolean().default(true),
    checked: z.boolean(),
    remarks: opt(300)
  })).min(1)
});

const dispatchSchema = z.object({
  actualDepartureAt: dt.optional(),
  dispatchOdometer: z.number().int().min(0).max(99999999),
  dispatchRemarks: opt(1000)
});

const docGenSchema = z.object({
  documentType: z.enum(['CHALLAN', 'TRIP_SHEET', 'LOADING_MANIFEST', 'DELIVERY_MANIFEST']),
  remarks: opt(500)
});

const rescheduleSchema = z.object({
  plannedDepartureAt: dt,
  plannedArrivalAt: dt,
  reason: text(500)
});

const transferSchema = z.object({
  tripConsignmentId: z.string().uuid(),
  targetTripId: z.string().uuid().nullish(),
  reason: text(500)
});

const cancelTripSchema = z.object({
  reason: text(500)
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

export function windowsOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}

export function validateCapacity(plannedWeightKg: number, capacityKg?: number | null) {
  if (capacityKg != null && capacityKg > 0 && plannedWeightKg > capacityKg) {
    throw new BadRequestException(`Planned weight (${plannedWeightKg} kg) exceeds vehicle capacity (${capacityKg} kg)`);
  }
}

@Injectable()
export class TripsService {
  constructor(@Inject(Db) private db: Db) {}

  async planningQueue(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'trips.read');
    const bFilter = query.branchId ? (() => { checkUuid(query.branchId); requireBranch(actor, query.branchId); return { branchId: query.branchId }; })() : branchWhere(actor);

    const [bookings, consignments, vehicles, drivers] = await Promise.all([
      this.db.booking.findMany({
        where: { companyId: actor.companyId, ...bFilter, readyForDispatch: true, status: { in: ['CONFIRMED', 'AWAITING_VEHICLE_ALLOCATION'] } },
        include: { customer: { select: { id: true, code: true, displayName: true } }, branch: { select: { id: true, code: true, name: true } }, _count: { select: { consignments: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100
      }),
      this.db.consignment.findMany({
        where: { companyId: actor.companyId, ...bFilter, status: { in: ['DRAFT', 'READY', 'AWAITING_VEHICLE_ALLOCATION', 'PARTIALLY_DELIVERED'] } },
        include: {
          booking: { select: { id: true, bookingNumber: true, serviceCategory: true, loadType: true, status: true, readyForDispatch: true } },
          customer: { select: { id: true, code: true, displayName: true } },
          branch: { select: { id: true, code: true, name: true } },
          tripLegs: { where: { status: { notIn: ['CANCELLED', 'TRANSFERRED'] } }, select: { id: true, tripId: true, status: true, plannedPackages: true } }
        },
        orderBy: { createdAt: 'desc' },
        take: 150
      }),
      this.db.vehicle.findMany({
        where: { companyId: actor.companyId, ...bFilter, active: true, maintenanceBlocked: false, status: { in: ['AVAILABLE', 'RESERVED'] } },
        include: { transporter: { select: { id: true, code: true, legalName: true } }, documents: { where: { isLatestVersion: true, archivedAt: null }, select: { id: true, type: true, expiryDate: true, verificationStatus: true } } },
        orderBy: { registrationNumber: 'asc' },
        take: 150
      }),
      this.db.driver.findMany({
        where: { companyId: actor.companyId, ...bFilter, active: true, status: { in: ['AVAILABLE', 'ASSIGNED'] } },
        include: { transporter: { select: { id: true, code: true, legalName: true } }, documents: { select: { id: true, type: true, expiryDate: true } } },
        orderBy: { name: 'asc' },
        take: 150
      })
    ]);

    const unallocatedConsignments = consignments.filter(c => {
      const allocatedPkgs = c.tripLegs.reduce((s, l) => s + l.plannedPackages, 0);
      return allocatedPkgs < c.packageCount;
    });

    return { bookings, unallocatedConsignments, availableVehicles: vehicles, availableDrivers: drivers };
  }

  async list(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'trips.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.TripWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.status) where.status = query.status;
    if (query.tripType) where.tripType = query.tripType;
    if (query.serviceMode) where.serviceMode = query.serviceMode;
    if (query.vehicleId) { checkUuid(query.vehicleId); where.vehicleId = query.vehicleId; }
    if (query.driverId) { checkUuid(query.driverId); where.driverId = query.driverId; }
    if (query.delayedOnly === 'true') where.isDelayed = true;
    if (query.fromDate || query.toDate) {
      where.plannedDepartureAt = {
        ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}),
        ...(query.toDate ? { lte: new Date(query.toDate) } : {})
      };
    }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { tripNumber: { contains: q, mode: 'insensitive' } },
        { originCity: { contains: q, mode: 'insensitive' } },
        { destinationCity: { contains: q, mode: 'insensitive' } },
        { lastReportedLocation: { contains: q, mode: 'insensitive' } }
      ];
    }
    const [items, total] = await Promise.all([
      this.db.trip.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, ownershipType: true, loadCapacity: true } },
          driver: { select: { id: true, code: true, name: true, phone: true } },
          transporter: { select: { id: true, code: true, legalName: true } },
          _count: { select: { consignments: true, stops: true, deliveries: true, incidents: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.trip.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async get(id: string, actor: Actor) {
    requirePermission(actor, 'trips.read');
    checkUuid(id);
    const row = await this.db.trip.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        branch: { select: { id: true, code: true, name: true } },
        vehicle: { include: { documents: { select: { id: true, type: true, expiryDate: true } } } },
        driver: { include: { documents: { select: { id: true, type: true, expiryDate: true } } } },
        transporter: { select: { id: true, code: true, legalName: true } },
        stops: { orderBy: { sequenceOrder: 'asc' } },
        consignments: {
          include: {
            consignment: {
              include: {
                booking: { select: { id: true, bookingNumber: true, serviceCategory: true } },
                customer: { select: { id: true, code: true, displayName: true } },
                lorryReceipts: { select: { id: true, lrNumber: true, terminology: true, status: true, vehicleNumber: true, driverName: true } }
              }
            },
            deliveries: { orderBy: { attemptNumber: 'desc' } }
          },
          orderBy: { createdAt: 'asc' }
        },
        vehicleAssignments: { include: { vehicle: { select: { id: true, registrationNumber: true, vehicleType: true } } }, orderBy: { assignedAt: 'desc' } },
        driverAssignments: { include: { driver: { select: { id: true, code: true, name: true, phone: true } } }, orderBy: { assignedAt: 'desc' } },
        challans: { orderBy: { issuedAt: 'desc' } },
        trackingEvents: { orderBy: { reportedAt: 'desc' }, take: 100 },
        incidents: { orderBy: { incidentAt: 'desc' } },
        documents: { select: { id: true, type: true, category: true, originalName: true, scanStatus: true, uploadedAt: true }, orderBy: { uploadedAt: 'desc' } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({
      where: { companyId: actor.companyId, entityType: 'TRIP', entityId: id },
      orderBy: { createdAt: 'desc' },
      take: 60
    });
    return { ...row, activities };
  }

  private async validateVehicleAndDriverLocked(
    tx: Prisma.TransactionClient,
    actor: Actor,
    params: {
      tripId?: string;
      vehicleId: string;
      driverId: string;
      plannedDepartureAt: Date;
      plannedArrivalAt: Date;
      plannedWeightKg: number;
    }
  ) {
    // Row-level locks serialize concurrent allocation attempts on the same vehicle or driver
    await tx.$queryRaw`SELECT id FROM "Vehicle" WHERE id = ${params.vehicleId} AND "companyId" = ${actor.companyId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Driver" WHERE id = ${params.driverId} AND "companyId" = ${actor.companyId} FOR UPDATE`;

    const vehicle = await tx.vehicle.findFirst({
      where: { id: params.vehicleId, companyId: actor.companyId, active: true },
      include: { documents: true }
    });
    if (!vehicle) throw new BadRequestException('Invalid or inactive vehicle');
    if (vehicle.branchId) requireBranch(actor, vehicle.branchId);
    if (['UNDER_MAINTENANCE', 'INACTIVE'].includes(vehicle.status) || vehicle.maintenanceBlocked) {
      throw new BadRequestException(`Vehicle ${vehicle.registrationNumber} is currently ${vehicle.maintenanceBlocked ? 'blocked for maintenance' : vehicle.status}`);
    }
    const blockingWo = await tx.maintenanceWorkOrder.findFirst({
      where: { companyId: actor.companyId, vehicleId: vehicle.id, blocksAllocation: true, status: { notIn: ['RELEASED', 'CANCELLED'] } },
      select: { workOrderNumber: true }
    });
    if (blockingWo) {
      throw new BadRequestException(`Vehicle ${vehicle.registrationNumber} is blocked by open maintenance work order ${blockingWo.workOrderNumber}`);
    }

    const driver = await tx.driver.findFirst({
      where: { id: params.driverId, companyId: actor.companyId, active: true },
      include: { documents: true }
    });
    if (!driver) throw new BadRequestException('Invalid or inactive driver');
    if (driver.branchId) requireBranch(actor, driver.branchId);
    if (driver.status === 'INACTIVE') throw new BadRequestException(`Driver ${driver.name} is inactive`);

    const now = new Date();
    const driverCompliance = await evaluateEntityCompliance(tx, actor.companyId, 'DRIVER', driver, now);
    if (!driverCompliance.compliant) {
      throw new BadRequestException(`Driver ${driver.name} compliance check failed: ${driverCompliance.blockingReasons.join('; ')}`);
    }
    const vehicleCompliance = await evaluateEntityCompliance(tx, actor.companyId, 'VEHICLE', vehicle, now);
    if (!vehicleCompliance.compliant) {
      throw new BadRequestException(`Vehicle ${vehicle.registrationNumber} compliance check failed: ${vehicleCompliance.blockingReasons.join('; ')}`);
    }

    if (vehicle.loadCapacity) {
      validateCapacity(params.plannedWeightKg, Number(vehicle.loadCapacity));
    }

    // Check overlapping trips for vehicle
    const vehicleTrips = await tx.trip.findMany({
      where: {
        companyId: actor.companyId,
        vehicleId: vehicle.id,
        status: { in: ACTIVE_TRIP_STATUSES },
        ...(params.tripId ? { id: { not: params.tripId } } : {})
      },
      select: { id: true, tripNumber: true, plannedDepartureAt: true, plannedArrivalAt: true }
    });
    for (const other of vehicleTrips) {
      if (windowsOverlap(params.plannedDepartureAt, params.plannedArrivalAt, other.plannedDepartureAt, other.plannedArrivalAt)) {
        throw new ConflictException(`Vehicle ${vehicle.registrationNumber} is already allocated to overlapping trip ${other.tripNumber}`);
      }
    }

    // Check overlapping trips for driver
    const driverTrips = await tx.trip.findMany({
      where: {
        companyId: actor.companyId,
        driverId: driver.id,
        status: { in: ACTIVE_TRIP_STATUSES },
        ...(params.tripId ? { id: { not: params.tripId } } : {})
      },
      select: { id: true, tripNumber: true, plannedDepartureAt: true, plannedArrivalAt: true }
    });
    for (const other of driverTrips) {
      if (windowsOverlap(params.plannedDepartureAt, params.plannedArrivalAt, other.plannedDepartureAt, other.plannedArrivalAt)) {
        throw new ConflictException(`Driver ${driver.name} is already assigned to overlapping trip ${other.tripNumber}`);
      }
    }

    return { vehicle, driver };
  }

  async create(body: unknown, actor: Actor) {
    requirePermission(actor, 'trips.write');
    const d = parse(createTripSchema, body);
    const dep = new Date(d.plannedDepartureAt);
    const arr = new Date(d.plannedArrivalAt);
    if (arr <= dep) throw new BadRequestException('Planned arrival must be after planned departure');

    const branch = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId, active: true } });
    if (!branch) throw new BadRequestException('Invalid branch');
    requireBranch(actor, branch.id);

    if (d.transporterId) {
      const tr = await this.db.transporter.findFirst({ where: { id: d.transporterId, companyId: actor.companyId, active: true } });
      if (!tr) throw new BadRequestException('Invalid transporter');
    }
    if (d.hiredRateCardId) {
      const rc = await this.db.freightRateCard.findFirst({ where: { id: d.hiredRateCardId, companyId: actor.companyId, active: true } });
      if (!rc) throw new BadRequestException('Invalid hired rate card reference');
    }
    if (d.hiredContractId) {
      const ctr = await this.db.freightContract.findFirst({ where: { id: d.hiredContractId, companyId: actor.companyId, active: true } });
      if (!ctr) throw new BadRequestException('Invalid hired contract reference');
    }

    const cnIds = [...new Set(d.consignments.map(c => c.consignmentId))];
    const consignments = await this.db.consignment.findMany({
      where: { id: { in: cnIds }, companyId: actor.companyId },
      include: { booking: true, tripLegs: { where: { status: { notIn: ['CANCELLED', 'TRANSFERRED'] } } } }
    });
    if (consignments.length !== cnIds.length) throw new BadRequestException('One or more consignments do not belong to your company');

    let totalPlannedWeight = 0;
    const legInputs = d.consignments.map(item => {
      const cn = consignments.find(c => c.id === item.consignmentId)!;
      requireBranch(actor, cn.branchId);
      if (cn.status === 'CANCELLED') throw new BadRequestException(`Consignment ${cn.consignmentNumber} is cancelled`);
      if (cn.booking.status === 'CANCELLED') throw new BadRequestException(`Booking ${cn.booking.bookingNumber} is cancelled`);
      const pkgs = item.plannedPackages ?? cn.packageCount;
      const wt = item.plannedWeightKg != null ? Number(item.plannedWeightKg) : Number(cn.chargeableWeight);
      totalPlannedWeight += wt;
      const maxLeg = cn.tripLegs.reduce((m, l) => Math.max(m, l.legNumber), 0);
      return { consignment: cn, plannedPackages: pkgs, plannedWeightKg: wt, legNumber: maxLeg + 1 };
    });

    if (d.vehicleCapacityKg != null) validateCapacity(totalPlannedWeight, Number(d.vehicleCapacityKg));
    if ((d.vehicleId && !d.driverId) || (!d.vehicleId && d.driverId)) {
      throw new BadRequestException('Both vehicle and driver must be provided when allocating during trip creation');
    }
    if (d.vehicleId && d.driverId) requirePermission(actor, 'trips.allocate');

    return this.db.$transaction(async tx => {
      let vehicle: any = null;
      let driver: any = null;
      if (d.vehicleId && d.driverId) {
        const res = await this.validateVehicleAndDriverLocked(tx, actor, {
          vehicleId: d.vehicleId,
          driverId: d.driverId,
          plannedDepartureAt: dep,
          plannedArrivalAt: arr,
          plannedWeightKg: totalPlannedWeight
        });
        vehicle = res.vehicle;
        driver = res.driver;
      }

      const seq = await nextDocumentNumber(tx, actor.companyId, 'TRIP', { branchId: branch.id, branchCode: branch.code, date: dep });
      const initialStatus = vehicle && driver ? 'VEHICLE_ALLOCATED' : 'PLANNED';
      const defaultStops: Array<z.infer<typeof stopSchema>> = d.stops?.length
        ? d.stops
        : [
            { sequenceOrder: 1, stopType: 'PICKUP', locationName: `${d.originCity} Pickup`, city: d.originCity, address: d.originAddress, plannedDepartureAt: d.plannedDepartureAt },
            { sequenceOrder: 2, stopType: 'DELIVERY', locationName: `${d.destinationCity} Delivery`, city: d.destinationCity, address: d.destinationAddress, plannedArrivalAt: d.plannedArrivalAt }
          ];

      const trip = await tx.trip.create({
        data: {
          companyId: actor.companyId,
          branchId: branch.id,
          tripNumber: seq.number,
          tripType: d.tripType,
          serviceMode: d.serviceMode,
          status: initialStatus,
          vehicleId: vehicle?.id || null,
          driverId: driver?.id || null,
          transporterId: d.transporterId || vehicle?.transporterId || null,
          hiredRateCardId: d.hiredRateCardId || null,
          hiredContractId: d.hiredContractId || null,
          agreedHireFreight: d.agreedHireFreight != null ? String(d.agreedHireFreight) : null,
          originCity: d.originCity,
          originAddress: d.originAddress,
          destinationCity: d.destinationCity,
          destinationAddress: d.destinationAddress,
          plannedDepartureAt: dep,
          plannedArrivalAt: arr,
          estimatedDistanceKm: d.estimatedDistanceKm != null ? String(d.estimatedDistanceKm) : null,
          vehicleCapacityKg: d.vehicleCapacityKg != null ? String(d.vehicleCapacityKg) : vehicle?.loadCapacity ? vehicle.loadCapacity.toString() : null,
          plannedWeightKg: String(totalPlannedWeight),
          operationalInstructions: d.operationalInstructions || null,
          checklist: DEFAULT_CHECKLIST_ITEMS.map(item => ({ ...item, checked: false })) as unknown as Prisma.InputJsonValue,
          createdById: actor.id,
          stops: {
            create: defaultStops.map(s => ({
              sequenceOrder: s.sequenceOrder,
              stopType: s.stopType,
              locationName: s.locationName,
              city: s.city,
              address: s.address,
              contactName: s.contactName || null,
              contactPhone: s.contactPhone || null,
              plannedArrivalAt: s.plannedArrivalAt ? new Date(s.plannedArrivalAt) : null,
              plannedDepartureAt: s.plannedDepartureAt ? new Date(s.plannedDepartureAt) : null,
              remarks: s.remarks || null
            }))
          }
        },
        include: { stops: true }
      });

      const pickupStop = trip.stops.find(s => s.stopType === 'PICKUP') || trip.stops[0];
      const deliveryStop = [...trip.stops].reverse().find(s => s.stopType === 'DELIVERY') || trip.stops[trip.stops.length - 1];

      for (const leg of legInputs) {
        await tx.tripConsignment.create({
          data: {
            companyId: actor.companyId,
            tripId: trip.id,
            consignmentId: leg.consignment.id,
            legNumber: leg.legNumber,
            pickupStopId: pickupStop?.id || null,
            deliveryStopId: deliveryStop?.id || null,
            status: 'PLANNED',
            plannedPackages: leg.plannedPackages,
            plannedWeightKg: String(leg.plannedWeightKg)
          }
        });
        await tx.consignment.update({
          where: { id: leg.consignment.id },
          data: { tripId: trip.id, status: initialStatus === 'VEHICLE_ALLOCATED' ? 'ALLOCATED' : 'READY' }
        });
      }

      if (vehicle && driver) {
        await tx.tripVehicleAssignment.create({ data: { companyId: actor.companyId, tripId: trip.id, vehicleId: vehicle.id, transporterId: d.transporterId || vehicle.transporterId || null, assignedById: actor.id, reason: 'Initial allocation' } });
        await tx.tripDriverAssignment.create({ data: { companyId: actor.companyId, tripId: trip.id, driverId: driver.id, assignedById: actor.id, reason: 'Initial allocation' } });
        await tx.vehicle.update({ where: { id: vehicle.id }, data: { status: 'RESERVED' } });
        await tx.driver.update({ where: { id: driver.id }, data: { status: 'ASSIGNED' } });
      }

      await recordActivity(tx, actor, 'TRIP', trip.id, 'CREATE', { toStatus: initialStatus, note: `Planned ${d.tripType} trip ${trip.tripNumber} with ${legInputs.length} consignment(s)` });
      return tx.trip.findUniqueOrThrow({ where: { id: trip.id }, include: { stops: true, consignments: true, vehicle: true, driver: true } });
    });
  }

  async allocate(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'trips.allocate');
    const d = parse(allocateSchema, body);
    const existing = await this.get(id, actor);
    if (!['DRAFT', 'PLANNED', 'VEHICLE_ALLOCATED', 'ON_HOLD'].includes(existing.status)) {
      throw new BadRequestException(`Cannot allocate vehicle/driver for trip in status ${existing.status}; use vehicle replacement after dispatch`);
    }

    return this.db.$transaction(async tx => {
      const { vehicle, driver } = await this.validateVehicleAndDriverLocked(tx, actor, {
        tripId: id,
        vehicleId: d.vehicleId,
        driverId: d.driverId,
        plannedDepartureAt: existing.plannedDepartureAt,
        plannedArrivalAt: existing.plannedArrivalAt,
        plannedWeightKg: Number(existing.plannedWeightKg)
      });

      // End any previous active assignments without deleting history
      if (existing.vehicleId && existing.vehicleId !== vehicle.id) {
        await tx.tripVehicleAssignment.updateMany({ where: { tripId: id, isActive: true }, data: { isActive: false, endedAt: new Date(), reason: d.reason || 'Reallocated before dispatch' } });
        await tx.vehicle.update({ where: { id: existing.vehicleId }, data: { status: 'AVAILABLE' } });
      }
      if (existing.driverId && existing.driverId !== driver.id) {
        await tx.tripDriverAssignment.updateMany({ where: { tripId: id, isActive: true }, data: { isActive: false, endedAt: new Date(), reason: d.reason || 'Reassigned before dispatch' } });
        await tx.driver.update({ where: { id: existing.driverId }, data: { status: 'AVAILABLE' } });
      }

      if (existing.vehicleId !== vehicle.id) {
        await tx.tripVehicleAssignment.create({ data: { companyId: actor.companyId, tripId: id, vehicleId: vehicle.id, transporterId: d.transporterId || vehicle.transporterId || null, assignedById: actor.id, reason: d.reason || 'Vehicle allocated' } });
      }
      if (existing.driverId !== driver.id) {
        await tx.tripDriverAssignment.create({ data: { companyId: actor.companyId, tripId: id, driverId: driver.id, assignedById: actor.id, reason: d.reason || 'Driver allocated' } });
      }

      await tx.vehicle.update({ where: { id: vehicle.id }, data: { status: 'RESERVED' } });
      await tx.driver.update({ where: { id: driver.id }, data: { status: 'ASSIGNED' } });

      const updated = await tx.trip.update({
        where: { id },
        data: {
          vehicleId: vehicle.id,
          driverId: driver.id,
          transporterId: d.transporterId ?? vehicle.transporterId ?? existing.transporterId,
          hiredRateCardId: d.hiredRateCardId !== undefined ? d.hiredRateCardId : existing.hiredRateCardId,
          hiredContractId: d.hiredContractId !== undefined ? d.hiredContractId : existing.hiredContractId,
          agreedHireFreight: d.agreedHireFreight !== undefined ? String(d.agreedHireFreight) : existing.agreedHireFreight,
          vehicleCapacityKg: vehicle.loadCapacity ?? existing.vehicleCapacityKg,
          status: 'VEHICLE_ALLOCATED'
        },
        include: { vehicle: true, driver: true }
      });

      const activeLegCnIds = existing.consignments.filter((l: any) => !['CANCELLED', 'TRANSFERRED'].includes(l.status)).map((l: any) => l.consignmentId);
      if (activeLegCnIds.length) {
        await tx.consignment.updateMany({ where: { id: { in: activeLegCnIds } }, data: { status: 'ALLOCATED', tripId: id } });
      }

      await recordActivity(tx, actor, 'TRIP', id, 'ALLOCATE_VEHICLE', {
        fromStatus: existing.status,
        toStatus: 'VEHICLE_ALLOCATED',
        note: `Allocated vehicle ${vehicle.registrationNumber} and driver ${driver.name}`
      });
      return updated;
    });
  }

  async recordLoading(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'loading.write');
    const d = parse(loadingSchema, body);
    const trip = await this.get(id, actor);
    if (!['VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH'].includes(trip.status)) {
      throw new BadRequestException(`Loading can only be recorded after vehicle allocation (current status: ${trip.status})`);
    }

    let totalLoadedWeight = 0;
    const cap = trip.vehicleCapacityKg ? Number(trip.vehicleCapacityKg) : trip.vehicle?.loadCapacity ? Number(trip.vehicle.loadCapacity) : null;
    for (const item of d.items) totalLoadedWeight += Number(item.loadedWeightKg);
    validateCapacity(totalLoadedWeight, cap);

    return this.db.$transaction(async tx => {
      const loadingDate = d.loadingDate ? new Date(d.loadingDate) : new Date();
      for (const item of d.items) {
        const leg = trip.consignments.find((c: any) => c.id === item.tripConsignmentId);
        if (!leg) throw new BadRequestException(`Consignment leg ${item.tripConsignmentId} does not belong to this trip`);
        if (item.loadedPackages > leg.plannedPackages) {
          throw new BadRequestException(`Loaded packages (${item.loadedPackages}) cannot exceed planned packages (${leg.plannedPackages})`);
        }
        await tx.tripConsignment.update({
          where: { id: leg.id },
          data: {
            loadedPackages: item.loadedPackages,
            loadedWeightKg: String(item.loadedWeightKg),
            shortagePackages: item.shortagePackages,
            damagedPackages: item.damagedPackages,
            loadingRemarks: item.loadingRemarks || null,
            sealNumber: item.sealNumber || d.sealNumber || null,
            loadedAt: loadingDate,
            loadedBy: d.loadingSupervisor,
            status: 'LOADED'
          }
        });
        await tx.consignment.update({
          where: { id: leg.consignmentId },
          data: {
            status: 'LOADED',
            ...(item.customerInvoiceNumber ? { customerInvoiceNumber: item.customerInvoiceNumber } : {}),
            ...(item.ewayBillNumber ? { ewayBillNumber: item.ewayBillNumber } : {})
          }
        });
      }

      const updated = await tx.trip.update({
        where: { id },
        data: {
          status: 'LOADING',
          loadingDate,
          loadingSupervisor: d.loadingSupervisor,
          sealNumber: d.sealNumber || trip.sealNumber,
          vehicleInspectionPassed: d.vehicleInspectionPassed,
          vehicleInspectionNotes: d.vehicleInspectionNotes || null,
          loadedWeightKg: String(totalLoadedWeight)
        },
        include: { consignments: true }
      });

      await recordActivity(tx, actor, 'TRIP', id, 'RECORD_LOADING', {
        fromStatus: trip.status,
        toStatus: 'LOADING',
        note: `Loaded ${d.items.length} consignment(s), ${totalLoadedWeight} kg by ${d.loadingSupervisor}`
      });
      return updated;
    });
  }

  async saveChecklist(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'loading.write');
    const d = parse(checklistSchema, body);
    const trip = await this.get(id, actor);
    if (!['VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH'].includes(trip.status)) {
      throw new BadRequestException(`Checklist can only be updated before dispatch (current status: ${trip.status})`);
    }
    const allMandatoryChecked = d.items.filter(x => x.mandatory).every(x => x.checked);
    const nextStatus = allMandatoryChecked && trip.vehicleInspectionPassed && trip.loadingDate ? 'READY_FOR_DISPATCH' : trip.status;

    return this.db.$transaction(async tx => {
      const updated = await tx.trip.update({
        where: { id },
        data: {
          checklist: d.items as unknown as Prisma.InputJsonValue,
          checklistCompleted: allMandatoryChecked,
          status: nextStatus
        }
      });
      await recordActivity(tx, actor, 'TRIP', id, 'CHECKLIST_UPDATE', {
        fromStatus: trip.status,
        toStatus: nextStatus,
        note: allMandatoryChecked ? 'All mandatory pre-dispatch checks completed' : 'Pre-dispatch checklist saved (pending mandatory items)'
      });
      return updated;
    });
  }

  async issueTripLrs(id: string, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'lorry_receipts.issue');
    const trip = await this.get(id, actor);
    if (!trip.vehicle || !trip.driver) {
      throw new BadRequestException('Vehicle and driver must be allocated before issuing final Lorry Receipts');
    }
    const activeLegs = trip.consignments.filter((l: any) => !['CANCELLED', 'TRANSFERRED'].includes(l.status));
    if (!activeLegs.length) throw new BadRequestException('No active consignments on this trip');

    return inTransaction(this.db, claim, async tx => {
      const issued: any[] = [];
      for (const leg of activeLegs) {
        const lrs = await tx.lorryReceipt.findMany({
          where: { companyId: actor.companyId, consignmentId: leg.consignmentId, status: { in: ['DRAFT', 'AWAITING_VEHICLE_ALLOCATION'] } }
        });
        for (const lr of lrs) {
          const nextVersion = lr.versionNumber + 1;
          const snap = {
            ...(lr.documentSnapshot as Record<string, any>),
            tripNumber: trip.tripNumber,
            vehicleNumber: trip.vehicle!.registrationNumber,
            driverName: trip.driver!.name,
            driverPhone: trip.driver!.phone
          };
          const row = await tx.lorryReceipt.update({
            where: { id: lr.id },
            data: {
              status: 'ISSUED',
              vehicleNumber: trip.vehicle!.registrationNumber,
              driverName: trip.driver!.name,
              driverPhone: trip.driver!.phone,
              versionNumber: nextVersion,
              issuedById: actor.id,
              issuedAt: new Date(),
              documentSnapshot: snap as Prisma.InputJsonValue,
              versions: {
                create: { versionNumber: nextVersion, status: 'ISSUED', snapshot: snap as Prisma.InputJsonValue, reason: `Issued for trip ${trip.tripNumber}`, createdById: actor.id }
              }
            }
          });
          await recordActivity(tx, actor, 'LORRY_RECEIPT', lr.id, 'ISSUE', { fromStatus: lr.status, toStatus: 'ISSUED', note: `Finalized with vehicle ${trip.vehicle!.registrationNumber} on trip ${trip.tripNumber}` });
          issued.push(row);
        }
      }
      await recordActivity(tx, actor, 'TRIP', id, 'ISSUE_LRS', { note: `Issued ${issued.length} final Lorry Receipt(s)` });
      return { issuedCount: issued.length, lorryReceipts: issued };
    });
  }

  async generateDocument(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'loading.write');
    const d = parse(docGenSchema, body);
    const trip = await this.get(id, actor);
    if (!trip.vehicle || !trip.driver) throw new BadRequestException('Allocate vehicle and driver before generating trip documents');

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, d.documentType as DocType, { branchId: trip.branchId, branchCode: trip.branch.code });
      const doc = await tx.tripChallan.create({
        data: {
          companyId: actor.companyId,
          branchId: trip.branchId,
          tripId: id,
          documentType: d.documentType,
          documentNumber: seq.number,
          issuedById: actor.id,
          remarks: d.remarks || null,
          snapshot: {
            tripNumber: trip.tripNumber,
            tripType: trip.tripType,
            serviceMode: trip.serviceMode,
            status: trip.status,
            originCity: trip.originCity,
            destinationCity: trip.destinationCity,
            plannedDepartureAt: trip.plannedDepartureAt,
            vehicle: trip.vehicle ? { registrationNumber: trip.vehicle.registrationNumber, vehicleType: trip.vehicle.vehicleType } : null,
            driver: trip.driver ? { name: trip.driver.name, phone: trip.driver.phone } : null,
            transporter: trip.transporter,
            sealNumber: trip.sealNumber,
            dispatchOdometer: trip.dispatchOdometer,
            plannedWeightKg: trip.plannedWeightKg.toString(),
            loadedWeightKg: trip.loadedWeightKg.toString(),
            stops: trip.stops,
            consignments: trip.consignments
          } as unknown as Prisma.InputJsonValue
        }
      });
      await recordActivity(tx, actor, 'TRIP', id, 'GENERATE_DOCUMENT', { note: `Generated ${d.documentType} ${doc.documentNumber}` });
      return doc;
    });
  }

  async downloadDocumentPdf(tripId: string, docId: string, actor: Actor, res: Response) {
    const trip = await this.get(tripId, actor);
    checkUuid(docId);
    const doc = await this.db.tripChallan.findFirst({ where: { id: docId, tripId, companyId: actor.companyId } });
    if (!doc) throw new NotFoundException();
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const buf = generateTripDocumentPdf({
      company,
      documentType: doc.documentType as any,
      documentNumber: doc.documentNumber,
      trip: (doc.snapshot as Record<string, any>) || trip
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${doc.documentNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }

  async dispatch(id: string, body: unknown, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'trips.dispatch');
    const d = parse(dispatchSchema, body);
    const trip = await this.get(id, actor);
    if (!['LOADING', 'READY_FOR_DISPATCH'].includes(trip.status)) {
      throw new BadRequestException(`Trip cannot be dispatched from status ${trip.status}`);
    }
    if (!trip.vehicleId || !trip.driverId) throw new BadRequestException('Vehicle and driver must be allocated before dispatch');
    if (!trip.vehicleInspectionPassed) throw new BadRequestException('Vehicle inspection must pass before dispatch');
    if (!trip.checklistCompleted) throw new BadRequestException('All mandatory pre-dispatch checklist items must be completed before dispatch');

    const activeLegs = trip.consignments.filter((l: any) => !['CANCELLED', 'TRANSFERRED'].includes(l.status));
    if (!activeLegs.length) throw new BadRequestException('Trip must have at least one active consignment');
    if (activeLegs.some((l: any) => l.loadedPackages == null)) throw new BadRequestException('All active consignments must have actual loading quantities recorded before dispatch');

    const now = new Date();
    const [freshVehicle, freshDriver] = await Promise.all([
      this.db.vehicle.findFirst({ where: { id: trip.vehicleId, companyId: actor.companyId }, include: { documents: true } }),
      this.db.driver.findFirst({ where: { id: trip.driverId, companyId: actor.companyId }, include: { documents: true } })
    ]);
    if (!freshVehicle || freshVehicle.maintenanceBlocked || freshVehicle.status === 'UNDER_MAINTENANCE') {
      throw new BadRequestException('Allocated vehicle is blocked for maintenance; cannot dispatch');
    }
    if (!freshDriver) throw new BadRequestException('Allocated driver not found');
    const drvComp = await evaluateEntityCompliance(this.db, actor.companyId, 'DRIVER', freshDriver, now);
    if (!drvComp.compliant) throw new BadRequestException(`Driver compliance check failed: ${drvComp.blockingReasons.join('; ')}`);
    const vehComp = await evaluateEntityCompliance(this.db, actor.companyId, 'VEHICLE', freshVehicle, now);
    if (!vehComp.compliant) throw new BadRequestException(`Vehicle compliance check failed: ${vehComp.blockingReasons.join('; ')}`);

    return inTransaction(this.db, claim, async tx => {
      const depAt = d.actualDepartureAt ? new Date(d.actualDepartureAt) : new Date();
      const updated = await tx.trip.update({
        where: { id },
        data: {
          status: 'DISPATCHED',
          actualDepartureAt: depAt,
          dispatchOdometer: d.dispatchOdometer,
          dispatchedById: actor.id,
          dispatchRemarks: d.dispatchRemarks || null,
          lastReportedLocation: trip.originCity,
          lastReportedAt: depAt,
          lastLocationSource: 'EMPLOYEE_INPUT'
        }
      });

      await tx.vehicle.update({ where: { id: trip.vehicleId! }, data: { status: 'ON_TRIP', odometer: d.dispatchOdometer } });
      await tx.driver.update({ where: { id: trip.driverId! }, data: { status: 'ON_TRIP' } });
      await tx.tripConsignment.updateMany({ where: { tripId: id, status: 'LOADED' }, data: { status: 'IN_TRANSIT' } });
      await tx.consignment.updateMany({ where: { id: { in: activeLegs.map((l: any) => l.consignmentId) } }, data: { status: 'IN_TRANSIT' } });

      // Mark pickup stop departed
      const pickupStop = trip.stops.find((s: any) => s.stopType === 'PICKUP');
      if (pickupStop) {
        await tx.tripStop.update({ where: { id: pickupStop.id }, data: { status: 'DEPARTED', actualDepartureAt: depAt } });
      }

      // Append initial dispatch tracking event
      await tx.trackingEvent.create({
        data: {
          companyId: actor.companyId,
          tripId: id,
          reportedAt: depAt,
          location: trip.originCity,
          status: 'DISPATCHED',
          remarks: d.dispatchRemarks || `Dispatched from ${trip.originCity} (Odometer: ${d.dispatchOdometer} km)`,
          source: 'EMPLOYEE_INPUT',
          isGpsVerified: false,
          recordedById: actor.id,
          recordedByName: actor.name
        }
      });

      // Ensure a transport challan exists for the dispatched trip
      if (!trip.challans.some((c: any) => c.documentType === 'CHALLAN')) {
        const seq = await nextDocumentNumber(tx, actor.companyId, 'CHALLAN', { branchId: trip.branchId, branchCode: trip.branch.code, date: depAt });
        await tx.tripChallan.create({
          data: {
            companyId: actor.companyId,
            branchId: trip.branchId,
            tripId: id,
            documentType: 'CHALLAN',
            documentNumber: seq.number,
            issuedById: actor.id,
            snapshot: { tripNumber: trip.tripNumber, originCity: trip.originCity, destinationCity: trip.destinationCity, vehicle: trip.vehicle, driver: trip.driver, dispatchOdometer: d.dispatchOdometer, stops: trip.stops, consignments: trip.consignments } as unknown as Prisma.InputJsonValue
          }
        });
      }

      await recordActivity(tx, actor, 'TRIP', id, 'DISPATCH', { fromStatus: trip.status, toStatus: 'DISPATCHED', note: `Dispatched at odometer ${d.dispatchOdometer} km` });
      return updated;
    });
  }

  // --- Module 17 Controlled Trip Exception Operations ---
  async replaceVehicle(id: string, body: unknown, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'trips.allocate');
    const d = parse(z.object({ vehicleId: z.string().uuid(), transporterId: z.string().uuid().nullish(), reason: text(500) }), body);
    const trip = await this.get(id, actor);
    if (['COMPLETED', 'CANCELLED'].includes(trip.status)) throw new BadRequestException('Cannot replace vehicle on completed or cancelled trip');
    if (!trip.driverId) throw new BadRequestException('Trip has no assigned driver');

    return inTransaction(this.db, claim, async tx => {
      await tx.$queryRaw`SELECT id FROM "Vehicle" WHERE id = ${d.vehicleId} AND "companyId" = ${actor.companyId} FOR UPDATE`;
      const newVehicle = await tx.vehicle.findFirst({ where: { id: d.vehicleId, companyId: actor.companyId, active: true }, include: { documents: true } });
      if (!newVehicle) throw new BadRequestException('Invalid or inactive replacement vehicle');
      if (newVehicle.branchId) requireBranch(actor, newVehicle.branchId);
      if (['UNDER_MAINTENANCE', 'INACTIVE'].includes(newVehicle.status)) throw new BadRequestException(`Vehicle ${newVehicle.registrationNumber} is ${newVehicle.status}`);
      const now = new Date();
      if (newVehicle.documents.some(doc => doc.expiryDate && doc.expiryDate < now)) throw new BadRequestException('Replacement vehicle has expired compliance document');
      if (newVehicle.loadCapacity) validateCapacity(Number(trip.loadedWeightKg || trip.plannedWeightKg), Number(newVehicle.loadCapacity));

      const overlapping = await tx.trip.findMany({ where: { companyId: actor.companyId, vehicleId: newVehicle.id, status: { in: ACTIVE_TRIP_STATUSES }, id: { not: id } } });
      for (const o of overlapping) {
        if (windowsOverlap(trip.plannedDepartureAt, trip.plannedArrivalAt, o.plannedDepartureAt, o.plannedArrivalAt)) {
          throw new ConflictException(`Replacement vehicle ${newVehicle.registrationNumber} overlaps trip ${o.tripNumber}`);
        }
      }

      if (trip.vehicleId) {
        await tx.tripVehicleAssignment.updateMany({ where: { tripId: id, isActive: true }, data: { isActive: false, endedAt: now, reason: d.reason } });
        await tx.vehicle.update({ where: { id: trip.vehicleId }, data: { status: 'AVAILABLE' } });
      }
      await tx.tripVehicleAssignment.create({ data: { companyId: actor.companyId, tripId: id, vehicleId: newVehicle.id, transporterId: d.transporterId || newVehicle.transporterId || null, assignedById: actor.id, reason: d.reason } });
      const inFlight = ['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(trip.status);
      await tx.vehicle.update({ where: { id: newVehicle.id }, data: { status: inFlight ? 'ON_TRIP' : 'RESERVED' } });

      const updated = await tx.trip.update({
        where: { id },
        data: { vehicleId: newVehicle.id, transporterId: d.transporterId ?? newVehicle.transporterId ?? trip.transporterId, vehicleCapacityKg: newVehicle.loadCapacity ?? trip.vehicleCapacityKg },
        include: { vehicle: true, vehicleAssignments: { orderBy: { assignedAt: 'desc' } } }
      });
      await recordActivity(tx, actor, 'TRIP', id, 'REPLACE_VEHICLE', { note: `Replaced vehicle with ${newVehicle.registrationNumber}: ${d.reason}` });
      return updated;
    });
  }

  async reassignDriver(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'trips.allocate');
    const d = parse(z.object({ driverId: z.string().uuid(), reason: text(500) }), body);
    const trip = await this.get(id, actor);
    if (['COMPLETED', 'CANCELLED'].includes(trip.status)) throw new BadRequestException('Cannot reassign driver on completed or cancelled trip');

    return this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Driver" WHERE id = ${d.driverId} AND "companyId" = ${actor.companyId} FOR UPDATE`;
      const newDriver = await tx.driver.findFirst({ where: { id: d.driverId, companyId: actor.companyId, active: true }, include: { documents: true } });
      if (!newDriver) throw new BadRequestException('Invalid or inactive driver');
      if (newDriver.branchId) requireBranch(actor, newDriver.branchId);
      const now = new Date();
      if (newDriver.licenceExpiry && newDriver.licenceExpiry < now) throw new BadRequestException('Replacement driver licence is expired');

      const overlapping = await tx.trip.findMany({ where: { companyId: actor.companyId, driverId: newDriver.id, status: { in: ACTIVE_TRIP_STATUSES }, id: { not: id } } });
      for (const o of overlapping) {
        if (windowsOverlap(trip.plannedDepartureAt, trip.plannedArrivalAt, o.plannedDepartureAt, o.plannedArrivalAt)) {
          throw new ConflictException(`Driver ${newDriver.name} overlaps trip ${o.tripNumber}`);
        }
      }

      if (trip.driverId) {
        await tx.tripDriverAssignment.updateMany({ where: { tripId: id, isActive: true }, data: { isActive: false, endedAt: now, reason: d.reason } });
        await tx.driver.update({ where: { id: trip.driverId }, data: { status: 'AVAILABLE' } });
      }
      await tx.tripDriverAssignment.create({ data: { companyId: actor.companyId, tripId: id, driverId: newDriver.id, assignedById: actor.id, reason: d.reason } });
      const inFlight = ['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(trip.status);
      await tx.driver.update({ where: { id: newDriver.id }, data: { status: inFlight ? 'ON_TRIP' : 'ASSIGNED' } });

      const updated = await tx.trip.update({ where: { id }, data: { driverId: newDriver.id }, include: { driver: true, driverAssignments: { orderBy: { assignedAt: 'desc' } } } });
      await recordActivity(tx, actor, 'TRIP', id, 'REASSIGN_DRIVER', { note: `Reassigned driver to ${newDriver.name}: ${d.reason}` });
      return updated;
    });
  }

  async reschedule(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'trips.write');
    const d = parse(rescheduleSchema, body);
    const trip = await this.get(id, actor);
    if (['COMPLETED', 'CANCELLED'].includes(trip.status)) throw new BadRequestException('Cannot reschedule completed or cancelled trip');
    const dep = new Date(d.plannedDepartureAt);
    const arr = new Date(d.plannedArrivalAt);
    if (arr <= dep) throw new BadRequestException('Planned arrival must be after planned departure');

    return this.db.$transaction(async tx => {
      const updated = await tx.trip.update({ where: { id }, data: { plannedDepartureAt: dep, plannedArrivalAt: arr } });
      await recordActivity(tx, actor, 'TRIP', id, 'RESCHEDULE', { note: `Rescheduled trip: ${d.reason}` });
      return updated;
    });
  }

  async transferConsignment(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'trips.allocate');
    const d = parse(transferSchema, body);
    const sourceTrip = await this.get(id, actor);
    const leg = sourceTrip.consignments.find((l: any) => l.id === d.tripConsignmentId);
    if (!leg) throw new NotFoundException('Trip consignment leg not found');
    if (['DELIVERED', 'CANCELLED', 'TRANSFERRED'].includes(leg.status)) {
      throw new BadRequestException(`Cannot transfer consignment leg in status ${leg.status}`);
    }

    return this.db.$transaction(async tx => {
      // Preserve historical leg record as TRANSFERRED rather than overwriting
      await tx.tripConsignment.update({ where: { id: leg.id }, data: { status: 'TRANSFERRED', transferReason: d.reason } });

      let newLeg: any = null;
      if (d.targetTripId) {
        const target = await tx.trip.findFirst({ where: { id: d.targetTripId, companyId: actor.companyId }, include: { stops: true } });
        if (!target || ['COMPLETED', 'CANCELLED'].includes(target.status)) throw new BadRequestException('Invalid target trip for transfer');
        requireBranch(actor, target.branchId);
        const addedWt = Number(leg.loadedWeightKg || leg.plannedWeightKg);
        const newTotalWt = Number(target.plannedWeightKg) + addedWt;
        if (target.vehicleCapacityKg) validateCapacity(newTotalWt, Number(target.vehicleCapacityKg));

        const maxExisting = await tx.tripConsignment.aggregate({ where: { consignmentId: leg.consignmentId }, _max: { legNumber: true } });
        newLeg = await tx.tripConsignment.create({
          data: {
            companyId: actor.companyId,
            tripId: target.id,
            consignmentId: leg.consignmentId,
            legNumber: (maxExisting._max.legNumber || leg.legNumber) + 1,
            status: 'PLANNED',
            plannedPackages: leg.loadedPackages ?? leg.plannedPackages,
            plannedWeightKg: String(addedWt),
            transferredFromLegId: leg.id,
            transferReason: d.reason
          }
        });
        await tx.trip.update({ where: { id: target.id }, data: { plannedWeightKg: String(newTotalWt) } });
        await tx.consignment.update({ where: { id: leg.consignmentId }, data: { tripId: target.id, status: 'ALLOCATED' } });
        await recordActivity(tx, actor, 'TRIP', target.id, 'CONSIGNMENT_TRANSFERRED_IN', { note: `Received transshipped consignment leg from ${sourceTrip.tripNumber}: ${d.reason}` });
      } else {
        await tx.consignment.update({ where: { id: leg.consignmentId }, data: { tripId: null, status: 'AWAITING_VEHICLE_ALLOCATION' } });
      }

      await recordActivity(tx, actor, 'TRIP', id, 'CONSIGNMENT_TRANSFERRED_OUT', { note: `Transferred consignment leg #${leg.legNumber}: ${d.reason}` });
      return { transferredLegId: leg.id, newLeg };
    });
  }

  async completeTrip(id: string, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'trips.complete');
    const trip = await this.get(id, actor);
    if (!['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(trip.status)) {
      throw new BadRequestException(`Trip cannot be completed from status ${trip.status}`);
    }
    const unresolvedLegs = trip.consignments.filter((l: any) => !['DELIVERED', 'TRANSFERRED', 'RETURNED', 'RETURN_INITIATED', 'CANCELLED'].includes(l.status));
    if (unresolvedLegs.length > 0) {
      throw new BadRequestException(`${unresolvedLegs.length} consignment(s) still have unresolved delivery or return obligations; resolve deliveries or initiate returns before completing the trip`);
    }

    return inTransaction(this.db, claim, async tx => {
      const now = new Date();
      const updated = await tx.trip.update({
        where: { id },
        data: {
          status: 'COMPLETED',
          actualArrivalAt: now,
          completedAt: now,
          completedById: actor.id
          // financialSettlementStatus remains PENDING — explicitly distinct from operational completion!
        }
      });
      if (trip.vehicleId) {
        await tx.tripVehicleAssignment.updateMany({ where: { tripId: id, isActive: true }, data: { isActive: false, endedAt: now, reason: 'Trip completed' } });
        await tx.vehicle.update({ where: { id: trip.vehicleId }, data: { status: 'AVAILABLE' } });
      }
      if (trip.driverId) {
        await tx.tripDriverAssignment.updateMany({ where: { tripId: id, isActive: true }, data: { isActive: false, endedAt: now, reason: 'Trip completed' } });
        await tx.driver.update({ where: { id: trip.driverId }, data: { status: 'AVAILABLE' } });
      }
      await tx.trackingEvent.create({
        data: { companyId: actor.companyId, tripId: id, reportedAt: now, location: trip.destinationCity, status: 'COMPLETED', remarks: 'Operational trip completed (POD verification & financial settlement tracked independently)', source: 'EMPLOYEE_INPUT', isGpsVerified: false, recordedById: actor.id, recordedByName: actor.name }
      });
      await recordActivity(tx, actor, 'TRIP', id, 'COMPLETE', { fromStatus: trip.status, toStatus: 'COMPLETED', note: 'Trip operationally completed' });
      return updated;
    });
  }

  async cancelTrip(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'trips.cancel');
    const d = parse(cancelTripSchema, body);
    const trip = await this.get(id, actor);
    if (trip.status === 'COMPLETED' || trip.status === 'CANCELLED') throw new BadRequestException(`Cannot cancel trip in status ${trip.status}`);
    if (trip.consignments.some((l: any) => l.status === 'DELIVERED' || l.status === 'PARTIALLY_DELIVERED')) {
      throw new BadRequestException('Cannot cancel trip after deliveries have already been recorded; handle remaining cargo via transfer or return');
    }

    const preDispatch = ['DRAFT', 'PLANNED', 'VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH'].includes(trip.status);
    const cancellationType = preDispatch ? 'PRE_DISPATCH' : 'POST_DISPATCH';

    return this.db.$transaction(async tx => {
      const now = new Date();
      const updated = await tx.trip.update({
        where: { id },
        data: { status: 'CANCELLED', cancellationType, cancellationReason: d.reason, cancelledById: actor.id, cancelledAt: now }
      });
      if (trip.vehicleId) {
        await tx.tripVehicleAssignment.updateMany({ where: { tripId: id, isActive: true }, data: { isActive: false, endedAt: now, reason: `Trip cancelled (${cancellationType})` } });
        await tx.vehicle.update({ where: { id: trip.vehicleId }, data: { status: 'AVAILABLE' } });
      }
      if (trip.driverId) {
        await tx.tripDriverAssignment.updateMany({ where: { tripId: id, isActive: true }, data: { isActive: false, endedAt: now, reason: `Trip cancelled (${cancellationType})` } });
        await tx.driver.update({ where: { id: trip.driverId }, data: { status: 'AVAILABLE' } });
      }

      const activeLegs = trip.consignments.filter((l: any) => !['TRANSFERRED', 'RETURNED', 'CANCELLED'].includes(l.status));
      for (const leg of activeLegs) {
        await tx.tripConsignment.update({ where: { id: leg.id }, data: { status: 'CANCELLED' } });
        await tx.consignment.update({ where: { id: leg.consignmentId }, data: { tripId: null, status: 'AWAITING_VEHICLE_ALLOCATION' } });
      }

      await recordActivity(tx, actor, 'TRIP', id, 'CANCEL', { fromStatus: trip.status, toStatus: 'CANCELLED', note: `${cancellationType} cancellation: ${d.reason}` });
      return updated;
    });
  }
}

@Controller('api/trips')
export class TripsController {
  constructor(@Inject(TripsService) private service: TripsService, @Inject(Db) private db: Db) {}

  @Get('planning-queue') async queue(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.planningQueue(await actorFromRequest(this.db, req), q); }
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.list(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.create(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.get(id, await actorFromRequest(this.db, req)); }
  @Post(':id/allocate') async allocate(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.allocate(id, body, await actorFromRequest(this.db, req)); }
  @Post(':id/loading') async loading(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.recordLoading(id, body, await actorFromRequest(this.db, req)); }
  @Post(':id/checklist') async checklist(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.saveChecklist(id, body, await actorFromRequest(this.db, req)); }
  @Post(':id/issue-lrs') async issueLrs(@Req() req: Request, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `TRIP_ISSUE_LRS:${id}`, req.headers['idempotency-key'], null, claim => this.service.issueTripLrs(id, actor, claim));
  }
  @Post(':id/documents') async genDoc(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.generateDocument(id, body, await actorFromRequest(this.db, req)); }
  @Get(':id/documents/:docId/pdf') async docPdf(@Req() req: Request, @Param('id') id: string, @Param('docId') docId: string, @Res() res: Response) { return this.service.downloadDocumentPdf(id, docId, await actorFromRequest(this.db, req), res); }
  @Post(':id/dispatch') async dispatch(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `TRIP_DISPATCH:${id}`, req.headers['idempotency-key'], body, claim => this.service.dispatch(id, body, actor, claim));
  }
  @Post(':id/replace-vehicle') async replaceVehicle(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `TRIP_REPLACE_VEH:${id}`, req.headers['idempotency-key'], body, claim => this.service.replaceVehicle(id, body, actor, claim));
  }
  @Post(':id/reassign-driver') async reassignDriver(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.reassignDriver(id, body, await actorFromRequest(this.db, req)); }
  @Patch(':id/reschedule') async reschedule(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.reschedule(id, body, await actorFromRequest(this.db, req)); }
  @Post(':id/transfer-consignment') async transfer(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.transferConsignment(id, body, await actorFromRequest(this.db, req)); }
  @Post(':id/complete') async complete(@Req() req: Request, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `TRIP_COMPLETE:${id}`, req.headers['idempotency-key'], null, claim => this.service.completeTrip(id, actor, claim));
  }
  @Post(':id/cancel') async cancel(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.cancelTrip(id, body, await actorFromRequest(this.db, req)); }
}
