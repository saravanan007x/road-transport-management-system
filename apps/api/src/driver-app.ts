import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, HttpException, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res, UnauthorizedException, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, defaults, extractSessionToken, hashToken, newToken, requireBranch, requirePermission } from './security';
import { financialYearLabel, nextDocumentNumber, recordActivity } from './sequences';
import { IdempotentClaim, inTransaction, lockValue, runIdempotent } from './idempotency';
import { formatMoney, mulMicros, toMicros } from './pricing';
import { reconcileDeliveryQuantities } from './deliveries';
import { getStorageProvider, sanitizeFilename, scanUploadedBuffer, sha256Hex, validateDocumentFile } from './storage';
import { recordQuarantinedUpload } from './logger';
import { beginLoginAttempt } from './login-throttle';
import { MailService } from './mail';
import { generateVoucherPdf } from './pdf';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 1000) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,4})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const DUMMY_HASH = bcrypt.hashSync('driver-timing-equalization-2026!', 10);
function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) {
    // The driver sees this text on the phone, so name the field instead of answering only "Bad Request"
    const message = res.error.issues.slice(0, 3).map(i => `${i.path.join('.') || 'request'}: ${i.message}`).join('; ');
    throw new BadRequestException({ ...res.error.flatten(), message });
  }
  return res.data;
}

const driverLoginSchema = z.object({
  identifier: text(160), // email or mobile number
  password: z.string().min(1).max(200),
  deviceId: text(120).default('android-device'),
  deviceName: opt(120),
  platform: z.enum(['android', 'ios']).default('android'),
  appVersion: opt(40)
});

const activateDriverAccountSchema = z.object({
  token: text(128),
  password: z.string().min(12).max(200)
});

const adminActivateDriverSchema = z.object({
  email: z.string().email().optional(),
  phone: opt(30),
  initialPassword: z.string().min(12).max(200).optional(),
  preferredLanguage: z.enum(['en', 'ta']).default('en')
});

const registerDeviceSchema = z.object({
  deviceId: text(120),
  deviceName: opt(120),
  platform: z.enum(['android', 'ios']).default('android'),
  appVersion: opt(40),
  pushToken: opt(300),
  pushProvider: z.enum(['EXPO', 'FCM']).nullish()
});

const correctionRequestSchema = z.object({
  fieldName: z.enum(['name', 'phone', 'address', 'emergencyContact', 'licenceNumber', 'licenceExpiry']),
  requestedValue: text(300),
  reason: opt(500)
});

const reviewCorrectionSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  reviewNotes: opt(500)
});

const ackTripSchema = z.object({
  status: z.enum(['ACKNOWLEDGED', 'ACCEPTED', 'REJECTED']),
  reason: opt(500),
  deviceTimestamp: dt.optional(),
  clientOperationId: opt(120)
});

const driverTripEventSchema = z.object({
  eventType: z.enum([
    'ARRIVED_AT_PICKUP',
    'LOADING_ACKNOWLEDGED',
    'READY_FOR_DISPATCH_REQUEST',
    'JOURNEY_STARTED',
    'ARRIVED_AT_STOP',
    'DEPARTED_STOP',
    'ARRIVED_AT_DELIVERY',
    'UNLOADING_STARTED',
    'COMPLETION_REQUESTED',
    'DELAY_REPORTED'
  ]),
  location: text(200),
  tripStopId: z.string().uuid().nullish(),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
  accuracyMeters: z.number().min(0).max(50000).nullish(),
  remarks: opt(1000),
  delayReason: opt(300),
  deviceTimestamp: dt.optional(),
  clientOperationId: opt(120)
});

const locationPointSchema = z.object({
  clientEventId: text(120),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyMeters: z.number().min(0).max(50000).nullish(),
  speedKmh: z.number().min(0).max(250).nullish(),
  headingDeg: z.number().min(0).max(360).nullish(),
  recordedAt: dt,
  isOfflineBuffered: z.boolean().default(false)
});

const locationBatchSchema = z.object({
  // Points are checked one by one so a single bad reading cannot cost the rest of the batch.
  // An empty batch asks only whether tracking is still authorized.
  points: z.array(z.unknown()).max(100)
});

const TRACKING_STATUSES = new Set(['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD']);
// Allows for device clocks that run slow; the app itself records nothing before tracking starts
const TRACKING_START_TOLERANCE_MS = 30 * 60 * 1000;
type LocationRejection = { clientEventId: string | null; reason: 'INVALID' | 'FUTURE_TIMESTAMP' | 'OUTSIDE_TRIP' | 'NOT_ASSIGNED' };

const loadingAckSchema = z.object({
  sealNumber: opt(80),
  remarks: opt(1000),
  items: z.array(z.object({
    tripConsignmentId: z.string().uuid(),
    observedPackages: z.number().int().min(0),
    damagedPackages: z.number().int().min(0).default(0),
    shortagePackages: z.number().int().min(0).default(0),
    notes: opt(500)
  })).min(1),
  deviceTimestamp: dt.optional(),
  clientOperationId: opt(120)
});

const driverDeliverySchema = z.object({
  tripConsignmentId: z.string().uuid(),
  tripStopId: z.string().uuid().nullish(),
  outcome: z.enum(['COMPLETE', 'PARTIAL', 'FAILED', 'DAMAGED', 'REFUSED', 'PENDING_POD']),
  attemptedPackages: z.number().int().min(1),
  acceptedPackages: z.number().int().min(0),
  damagedPackages: z.number().int().min(0).default(0),
  shortagePackages: z.number().int().min(0).default(0),
  deliveredWeightKg: num,
  recipientName: text(160),
  recipientPhone: opt(30),
  recipientAcknowledgement: opt(500),
  signatureData: opt(25000),
  remarks: opt(1000),
  arrivalAt: dt.optional(),
  unloadingAt: dt.nullish(),
  deliveredAt: dt.nullish(),
  deviceCapturedAt: dt.optional(),
  captureLatitude: z.number().min(-90).max(90).nullish(),
  captureLongitude: z.number().min(-180).max(180).nullish(),
  clientOperationId: opt(120)
});

const driverExpenseSchema = z.object({
  tripId: z.string().uuid(),
  category: z.enum([
    'DIESEL', 'PETROL', 'CNG', 'TOLL', 'FASTAG', 'LOADING_UNLOADING',
    'PARKING', 'DRIVER_ALLOWANCE', 'PERMIT', 'VEHICLE_REPAIR',
    'ROUTE_EXPENSE', 'WEIGHBRIDGE', 'MISC'
  ]),
  paidBy: z.enum(['DRIVER', 'COMPANY_CASH', 'FUEL_CARD']).default('DRIVER'),
  expenseDate: dt.optional(),
  quantity: num.nullish(),
  unitPrice: num.nullish(),
  totalAmount: num.optional(),
  supplierName: opt(160),
  fuelStation: opt(160),
  odometerReading: z.number().int().min(0).max(99999999).nullish(),
  receiptRef: opt(80),
  notes: opt(1000),
  isDraft: z.boolean().default(false),
  clientOperationId: opt(120)
});

const advanceRequestSchema = z.object({
  tripId: z.string().uuid(),
  requestedAmount: num,
  paymentMethod: z.enum(['CASH', 'BANK_TRANSFER', 'UPI', 'FUEL_CARD']).default('UPI'),
  notes: opt(500),
  clientOperationId: opt(120)
});

const settlementResponseSchema = z.object({
  action: z.enum(['ACKNOWLEDGE', 'CLARIFICATION_REQUESTED']),
  notes: opt(1000)
});

const driverIncidentSchema = z.object({
  tripId: z.string().uuid(),
  consignmentId: z.string().uuid().nullish(),
  tripStopId: z.string().uuid().nullish(),
  category: z.enum([
    'VEHICLE_BREAKDOWN', 'ACCIDENT', 'DELAY', 'ROUTE_DISRUPTION',
    'CARGO_SHORTAGE', 'CARGO_DAMAGE', 'CONSIGNEE_REFUSAL',
    'FAILED_DELIVERY', 'DOCUMENT_DISCREPANCY', 'OTHER'
  ]),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('MEDIUM'),
  location: text(200),
  description: text(2000),
  incidentAt: dt.optional(),
  clientOperationId: opt(120)
});

const incidentFollowUpSchema = z.object({
  note: text(1000)
});

/** Runs a create that has its own unique key, and returns the existing row when a repeated request was first. */
async function createOnce<T>(create: () => Promise<T>, findExisting: () => Promise<T | null>): Promise<T> {
  try {
    return await create();
  } catch (err) {
    const existing = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' ? await findExisting() : null;
    if (existing) return existing;
    throw err;
  }
}

function isTransientDatabaseError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientInitializationError
    || err instanceof Prisma.PrismaClientUnknownRequestError
    || (err instanceof Prisma.PrismaClientKnownRequestError && (err.code.startsWith('P1') || ['P2024', 'P2028', 'P2034'].includes(err.code)));
}

const syncBatchSchema = z.object({
  operations: z.array(z.object({
    clientOperationId: text(120),
    operationType: z.enum([
      'TRIP_ACKNOWLEDGE',
      'TRIP_EVENT',
      'LOCATION_BATCH',
      'LOADING_ACK',
      'DELIVERY_SUBMIT',
      'EXPENSE_SUBMIT',
      'ADVANCE_REQUEST',
      'INCIDENT_REPORT'
    ]),
    tripId: z.string().uuid().optional(),
    deviceTimestamp: dt.optional(),
    payload: z.record(z.string(), z.unknown())
  })).min(1).max(50)
});

const DRIVER_EXPENSE_FUEL_CATS = new Set(['DIESEL', 'PETROL', 'CNG']);

export function computeDriverMobileStaleFlag(recordedAt: Date, nowMs = Date.now(), thresholdMs = 15 * 60 * 1000): boolean {
  return nowMs - recordedAt.getTime() > thresholdMs;
}

export function sanitizeDriverTripSummary(trip: any) {
  return {
    id: trip.id,
    tripNumber: trip.tripNumber,
    tripType: trip.tripType,
    serviceMode: trip.serviceMode,
    status: trip.status,
    originCity: trip.originCity,
    originAddress: trip.originAddress,
    destinationCity: trip.destinationCity,
    destinationAddress: trip.destinationAddress,
    plannedDepartureAt: trip.plannedDepartureAt,
    plannedArrivalAt: trip.plannedArrivalAt,
    actualDepartureAt: trip.actualDepartureAt,
    estimatedDistanceKm: trip.estimatedDistanceKm != null ? Number(trip.estimatedDistanceKm) : null,
    operationalInstructions: trip.operationalInstructions,
    isDelayed: trip.isDelayed,
    delayReason: trip.delayReason,
    lastReportedLocation: trip.lastReportedLocation,
    lastReportedAt: trip.lastReportedAt,
    lastLocationSource: trip.lastLocationSource,
    branch: trip.branch ? { id: trip.branch.id, code: trip.branch.code, name: trip.branch.name, phone: trip.branch.phone } : null,
    vehicle: trip.vehicle ? { id: trip.vehicle.id, registrationNumber: trip.vehicle.registrationNumber, vehicleType: trip.vehicle.vehicleType, loadCapacity: trip.vehicle.loadCapacity, odometer: trip.vehicle.odometer } : null,
    stopsCount: trip._count?.stops ?? trip.stops?.length ?? 0,
    consignmentsCount: trip._count?.consignments ?? trip.consignments?.length ?? 0,
    latestAcknowledgement: trip.acknowledgements?.[0] || null
  };
}

@Injectable()
export class DriverAppService {
  constructor(@Inject(Db) private db: Db, @Inject(MailService) private mail: MailService) {}

  private async requireDriverActor(req: Request): Promise<Actor & { driverId: string }> {
    const actor = await actorFromRequest(this.db, req);
    if (!actor.companyId || !actor.driverId || !actor.permissions.includes('driver_app.access')) {
      throw new ForbiddenException('Active driver mobile account required');
    }
    if (actor.sessionId) {
      await this.db.mobileDeviceSession.updateMany({
        where: { sessionId: actor.sessionId, revokedAt: null },
        data: { lastSeenAt: new Date() }
      }).catch(() => {});
    }
    return actor as Actor & { driverId: string };
  }

  private async requireAssignedTrip(actor: Actor & { driverId: string }, tripId: string) {
    checkUuid(tripId);
    const trip = await this.db.trip.findFirst({
      where: { id: tripId, companyId: actor.companyId, driverId: actor.driverId },
      include: {
        branch: { select: { id: true, code: true, name: true, phone: true } },
        vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, loadCapacity: true, odometer: true, maintenanceBlocked: true, status: true } }
      }
    });
    if (!trip) throw new NotFoundException('Assigned trip not found');
    return trip;
  }

  private async notifyDispatchers(companyId: string, branchId: string | null, eventType: string, title: string, message: string, entityType: string, entityId: string, dedupKey: string) {
    const users = await this.db.user.findMany({
      where: {
        companyId,
        active: true,
        driverId: null,
        role: { name: { in: ['Owner', 'Administrator', 'Branch Manager', 'Transport Manager', 'Dispatcher'] } }
      },
      include: { branches: true, role: true },
      take: 30
    });
    for (const u of users) {
      const allB = ['Owner', 'Administrator'].includes(u.role?.name || '');
      if (!allB && branchId && !u.branches.some(b => b.branchId === branchId)) continue;
      await this.db.inAppNotification.createMany({
        data: [{
          companyId,
          branchId,
          userId: u.id,
          eventType,
          title,
          message,
          entityType,
          entityId,
          targetSection: entityType === 'INCIDENT' ? 'incidents_returns' : entityType === 'DELIVERY' ? 'delivery_management' : 'trip_planning',
          severity: eventType === 'TRIP_INCIDENT' ? 'CRITICAL' : 'INFO',
          dedupKey: `${dedupKey}:${u.id}`
        }],
        skipDuplicates: true
      }).catch(() => {});
    }
  }

  // --- Module 26: Driver Auth, Activation, Refresh, Logout & Device Registration ---
  async login(body: unknown, req: Request, res: Response) {
    const d = parse(driverLoginSchema, body);
    const rawId = d.identifier.trim();
    const normalizedEmail = rawId.toLowerCase();
    const normalizedPhone = rawId.replace(/[\s-]/g, '');
    const attempt = await beginLoginAttempt(this.db, 'driver', normalizedEmail.replace(/[\s-]/g, ''), req, res);

    // Phone numbers are not unique: relatives share phones and a driver may work for two companies
    const candidates = await this.db.user.findMany({
      where: {
        driverId: { not: null },
        OR: [{ email: normalizedEmail }, { phone: normalizedPhone }]
      },
      include: { company: true, driver: { include: { branch: true, vehicle: true } }, role: true },
      orderBy: { createdAt: 'desc' },
      take: 10
    });
    if (!candidates.length) await bcrypt.compare(d.password, DUMMY_HASH);
    const matching: typeof candidates = [];
    for (const u of candidates) {
      if (await bcrypt.compare(d.password, u.passwordHash) && u.active && u.driver?.active && (!u.company || u.company.active)) matching.push(u);
    }
    // Two accounts with the same phone and password cannot be told apart; the driver must use the email
    const user = matching.length === 1 ? matching[0] : null;
    if (!user?.driver) {
      attempt.failed();
      throw new UnauthorizedException('Invalid driver credentials');
    }

    await attempt.succeeded();
    const accessToken = newToken();
    const ttlDays = Math.min(30, Math.max(1, Number(process.env.DRIVER_SESSION_TTL_DAYS || 14)));
    const expiresAt = new Date(Date.now() + ttlDays * 86400000);

    const session = await this.db.$transaction(async tx => {
      const s = await tx.session.create({
        data: {
          userId: user.id,
          companyId: user.companyId,
          tokenHash: hashToken(accessToken),
          expiresAt,
          ip: req.ip,
          userAgent: req.headers['user-agent']?.slice(0, 255) || 'WebD3DriverApp'
        }
      });
      await tx.mobileDeviceSession.create({
        data: {
          companyId: user.companyId!,
          userId: user.id,
          driverId: user.driverId!,
          sessionId: s.id,
          deviceId: d.deviceId,
          deviceName: d.deviceName || null,
          platform: d.platform,
          appVersion: d.appVersion || null,
          lastSeenAt: new Date()
        }
      });
      await tx.auditEvent.create({
        data: {
          companyId: user.companyId!,
          actorId: user.id,
          action: 'DRIVER_LOGIN_SUCCESS',
          entity: 'mobile_session',
          entityId: s.id,
          detail: { deviceId: d.deviceId, platform: d.platform }
        }
      });
      return s;
    });

    return {
      accessToken,
      expiresAt: expiresAt.toISOString(),
      sessionId: session.id,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone || user.driver.phone,
        preferredLanguage: user.preferredLanguage
      },
      driver: {
        id: user.driver.id,
        code: user.driver.code,
        name: user.driver.name,
        phone: user.driver.phone,
        status: user.driver.status,
        licenceNumber: user.driver.licenceNumber,
        licenceExpiry: user.driver.licenceExpiry,
        branch: user.driver.branch ? { id: user.driver.branch.id, code: user.driver.branch.code, name: user.driver.branch.name } : null,
        vehicle: user.driver.vehicle ? { id: user.driver.vehicle.id, registrationNumber: user.driver.vehicle.registrationNumber, vehicleType: user.driver.vehicle.vehicleType } : null
      },
      company: user.company ? { id: user.company.id, name: user.company.name, phone: user.company.phone } : null
    };
  }

  async activateAccount(body: unknown) {
    const d = parse(activateDriverAccountSchema, body);
    const reset = await this.db.passwordReset.findUnique({ where: { tokenHash: hashToken(d.token) }, include: { user: { include: { driver: true } } } });
    if (!reset || reset.usedAt || reset.expiresAt <= new Date() || !reset.user.driverId) {
      throw new BadRequestException('Invalid or expired activation token');
    }
    const passwordHash = await bcrypt.hash(d.password, 12);
    await this.db.$transaction(async tx => {
      await tx.user.update({ where: { id: reset.userId }, data: { passwordHash, active: true } });
      await tx.passwordReset.update({ where: { id: reset.id }, data: { usedAt: new Date() } });
      await tx.session.updateMany({ where: { userId: reset.userId }, data: { revokedAt: new Date() } });
    });
    return { ok: true, message: 'Driver account activated. You can now sign in.' };
  }

  async refreshToken(req: Request) {
    const raw = extractSessionToken(req);
    if (!raw) throw new UnauthorizedException();
    const session = await this.db.session.findUnique({
      where: { tokenHash: hashToken(raw) },
      include: { user: { include: { company: true, driver: true } }, mobileDeviceSession: true }
    });
    if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.active || !session.user.driverId || !session.user.driver?.active || (session.user.company && !session.user.company.active)) {
      throw new UnauthorizedException();
    }
    const nextToken = newToken();
    const ttlDays = Math.min(30, Math.max(1, Number(process.env.DRIVER_SESSION_TTL_DAYS || 14)));
    const expiresAt = new Date(Date.now() + ttlDays * 86400000);
    await this.db.$transaction(async tx => {
      await tx.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      const created = await tx.session.create({
        data: {
          userId: session.userId,
          companyId: session.companyId,
          tokenHash: hashToken(nextToken),
          expiresAt,
          ip: req.ip,
          userAgent: req.headers['user-agent']?.slice(0, 255) || session.userAgent
        }
      });
      if (session.mobileDeviceSession) {
        await tx.mobileDeviceSession.update({
          where: { id: session.mobileDeviceSession.id },
          data: { sessionId: created.id, lastSeenAt: new Date() }
        });
      }
    });
    return { accessToken: nextToken, expiresAt: expiresAt.toISOString(), rotated: true };
  }

  async logout(req: Request) {
    const raw = extractSessionToken(req);
    if (raw) {
      const session = await this.db.session.findUnique({ where: { tokenHash: hashToken(raw) } });
      if (session) {
        await this.db.$transaction(async tx => {
          await tx.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
          await tx.mobileDeviceSession.updateMany({ where: { sessionId: session.id }, data: { revokedAt: new Date(), pushToken: null } });
        });
      }
    }
    return { ok: true };
  }

  async registerDevice(req: Request, body: unknown) {
    const actor = await this.requireDriverActor(req);
    const d = parse(registerDeviceSchema, body);
    if (!actor.sessionId) throw new UnauthorizedException();
    const updated = await this.db.mobileDeviceSession.upsert({
      where: { sessionId: actor.sessionId },
      update: {
        deviceId: d.deviceId,
        deviceName: d.deviceName || null,
        platform: d.platform,
        appVersion: d.appVersion || null,
        pushToken: d.pushToken ?? undefined,
        pushProvider: d.pushProvider ?? undefined,
        lastSeenAt: new Date()
      },
      create: {
        companyId: actor.companyId,
        userId: actor.id,
        driverId: actor.driverId,
        sessionId: actor.sessionId,
        deviceId: d.deviceId,
        deviceName: d.deviceName || null,
        platform: d.platform,
        appVersion: d.appVersion || null,
        pushToken: d.pushToken || null,
        pushProvider: d.pushProvider || null,
        lastSeenAt: new Date()
      }
    });
    return { id: updated.id, deviceId: updated.deviceId, pushRegistered: Boolean(updated.pushToken), lastSeenAt: updated.lastSeenAt };
  }

  async getProfile(req: Request) {
    const actor = await this.requireDriverActor(req);
    const [user, driver, company, docs, corrections] = await Promise.all([
      this.db.user.findUniqueOrThrow({ where: { id: actor.id }, select: { id: true, name: true, email: true, phone: true, preferredLanguage: true } }),
      this.db.driver.findFirstOrThrow({
        where: { id: actor.driverId, companyId: actor.companyId },
        include: {
          branch: { select: { id: true, code: true, name: true, phone: true, address: true } },
          vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, loadCapacity: true, status: true, odometer: true } }
        }
      }),
      this.db.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { id: true, name: true, phone: true, address: true, preferences: true } }),
      this.db.document.findMany({
        where: { companyId: actor.companyId, driverId: actor.driverId, isLatestVersion: true, archivedAt: null },
        select: { id: true, type: true, referenceNumber: true, expiryDate: true, verificationStatus: true, scanStatus: true, quarantined: true, uploadedAt: true },
        orderBy: { uploadedAt: 'desc' }
      }),
      this.db.driverProfileCorrectionRequest.findMany({
        where: { companyId: actor.companyId, driverId: actor.driverId },
        orderBy: { createdAt: 'desc' },
        take: 15
      })
    ]);
    const prefs = (company.preferences || {}) as Record<string, any>;
    const emergencyContacts = Array.isArray(prefs.emergencyContacts) && prefs.emergencyContacts.length > 0
      ? prefs.emergencyContacts
      : [{ label: `${company.name} Dispatch Control`, phone: company.phone, role: 'TRANSPORT_OFFICE' }];

    return {
      user,
      driver: {
        id: driver.id,
        code: driver.code,
        name: driver.name,
        phone: driver.phone,
        address: driver.address,
        emergencyContact: driver.emergencyContact,
        employmentType: driver.employmentType,
        licenceNumber: driver.licenceNumber,
        licenceCategories: driver.licenceCategories,
        licenceExpiry: driver.licenceExpiry,
        status: driver.status,
        branch: driver.branch,
        vehicle: driver.vehicle
      },
      company: { id: company.id, name: company.name, phone: company.phone, address: company.address },
      emergencyContacts,
      complianceDocuments: docs,
      correctionRequests: corrections
    };
  }

  async updateLanguage(req: Request, body: { preferredLanguage?: string }) {
    const actor = await this.requireDriverActor(req);
    const lang = body?.preferredLanguage === 'ta' ? 'ta' : 'en';
    await this.db.user.update({ where: { id: actor.id }, data: { preferredLanguage: lang } });
    return { preferredLanguage: lang };
  }

  async submitCorrectionRequest(req: Request, body: unknown) {
    const actor = await this.requireDriverActor(req);
    const d = parse(correctionRequestSchema, body);
    const driver = await this.db.driver.findFirstOrThrow({ where: { id: actor.driverId, companyId: actor.companyId } });
    const currentVal = (driver as any)[d.fieldName];
    const row = await this.db.driverProfileCorrectionRequest.create({
      data: {
        companyId: actor.companyId,
        driverId: actor.driverId,
        requestedByUserId: actor.id,
        fieldName: d.fieldName,
        currentValue: currentVal instanceof Date ? currentVal.toISOString().slice(0, 10) : (currentVal != null ? String(currentVal) : null),
        requestedValue: d.requestedValue,
        reason: d.reason || null
      }
    });
    return row;
  }

  // --- Module 27: Driver Dashboard & Assigned Trips ---
  async dashboard(req: Request) {
    const actor = await this.requireDriverActor(req);
    const [driver, trips, unreadNotifications, pendingPodCount, advances, driverExpenses, deviceSession] = await Promise.all([
      this.db.driver.findFirstOrThrow({
        where: { id: actor.driverId, companyId: actor.companyId },
        include: { vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, status: true } }, branch: { select: { id: true, code: true, name: true } } }
      }),
      this.db.trip.findMany({
        where: { companyId: actor.companyId, driverId: actor.driverId, status: { notIn: ['CANCELLED'] } },
        include: {
          branch: { select: { id: true, code: true, name: true, phone: true } },
          vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, loadCapacity: true, odometer: true } },
          stops: { orderBy: { sequenceOrder: 'asc' } },
          acknowledgements: { where: { driverId: actor.driverId }, orderBy: { respondedAt: 'desc' }, take: 1 },
          _count: { select: { stops: true, consignments: true } }
        },
        orderBy: { plannedDepartureAt: 'asc' },
        take: 30
      }),
      this.db.inAppNotification.count({ where: { companyId: actor.companyId, userId: actor.id, readAt: null } }),
      this.db.deliveryRecord.count({ where: { companyId: actor.companyId, trip: { driverId: actor.driverId }, podStatus: { in: ['PENDING_UPLOAD', 'REJECTED'] } } }),
      this.db.driverAdvance.findMany({ where: { companyId: actor.companyId, driverId: actor.driverId, status: { in: ['REQUESTED', 'APPROVED', 'DISBURSED'] } } }),
      this.db.tripExpense.findMany({ where: { companyId: actor.companyId, driverId: actor.driverId, paidBy: 'DRIVER', status: { in: ['SUBMITTED', 'APPROVED'] } } }),
      actor.sessionId ? this.db.mobileDeviceSession.findUnique({ where: { sessionId: actor.sessionId }, select: { lastSyncAt: true, lastSeenAt: true } }) : null
    ]);

    const activeStatuses = new Set(['LOADING', 'READY_FOR_DISPATCH', 'DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD']);
    const upcomingStatuses = new Set(['DRAFT', 'PLANNED', 'VEHICLE_ALLOCATED']);
    const activeTrip = trips.find(t => activeStatuses.has(t.status)) || null;
    const nextTrip = trips.find(t => upcomingStatuses.has(t.status)) || null;

    const disbursedM = advances.filter(a => a.status === 'DISBURSED').reduce((s, a) => s + toMicros(a.disbursedAmount.toString()), 0n);
    const approvedExpM = driverExpenses.filter(e => e.status === 'APPROVED').reduce((s, e) => s + toMicros(e.totalAmount.toString()), 0n);
    const pendingExpCount = driverExpenses.filter(e => e.status === 'SUBMITTED').length;
    const unacknowledgedCount = trips.filter(t => ['PLANNED', 'VEHICLE_ALLOCATED'].includes(t.status) && t.acknowledgements.length === 0).length;

    return {
      driver: {
        id: driver.id,
        code: driver.code,
        name: driver.name,
        status: driver.status,
        branch: driver.branch,
        vehicle: driver.vehicle
      },
      activeTrip: activeTrip ? { ...sanitizeDriverTripSummary(activeTrip), stops: activeTrip.stops } : null,
      nextScheduledTrip: nextTrip ? sanitizeDriverTripSummary(nextTrip) : null,
      pendingActions: {
        unacknowledgedTrips: unacknowledgedCount,
        pendingPodUploads: pendingPodCount,
        pendingExpenseApprovals: pendingExpCount
      },
      financeSnapshot: {
        totalAdvancesDisbursed: formatMoney(disbursedM),
        approvedDriverExpenses: formatMoney(approvedExpM),
        estimatedUnsettledBalance: formatMoney(disbursedM - approvedExpM)
      },
      unreadNotifications,
      lastSyncAt: deviceSession?.lastSyncAt || null,
      hasAssignedTrips: trips.length > 0
    };
  }

  async listTrips(req: Request, query: Record<string, string>) {
    const actor = await this.requireDriverActor(req);
    const bucket = (query.bucket || 'all').toLowerCase();
    const where: Prisma.TripWhereInput = { companyId: actor.companyId, driverId: actor.driverId };
    if (bucket === 'upcoming') where.status = { in: ['DRAFT', 'PLANNED', 'VEHICLE_ALLOCATED'] };
    else if (bucket === 'active') where.status = { in: ['LOADING', 'READY_FOR_DISPATCH', 'DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD'] };
    else if (bucket === 'completed') where.status = 'COMPLETED';
    else if (bucket === 'cancelled') where.status = 'CANCELLED';

    const rows = await this.db.trip.findMany({
      where,
      include: {
        branch: { select: { id: true, code: true, name: true, phone: true } },
        vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, loadCapacity: true, odometer: true } },
        acknowledgements: { where: { driverId: actor.driverId }, orderBy: { respondedAt: 'desc' }, take: 1 },
        _count: { select: { stops: true, consignments: true } }
      },
      orderBy: { plannedDepartureAt: 'desc' },
      take: 100
    });
    return { items: rows.map(sanitizeDriverTripSummary), total: rows.length };
  }

  async getTripDetail(req: Request, tripId: string) {
    const actor = await this.requireDriverActor(req);
    await this.requireAssignedTrip(actor, tripId);
    const trip = await this.db.trip.findFirstOrThrow({
      where: { id: tripId, companyId: actor.companyId, driverId: actor.driverId },
      include: {
        branch: { select: { id: true, code: true, name: true, phone: true } },
        vehicle: { select: { id: true, registrationNumber: true, vehicleType: true, loadCapacity: true, odometer: true } },
        stops: { orderBy: { sequenceOrder: 'asc' } },
        consignments: {
          include: {
            consignment: {
              select: {
                id: true,
                consignmentNumber: true,
                consignorName: true,
                consignorPhone: true,
                consignorAddress: true,
                consigneeName: true,
                consigneePhone: true,
                consigneeAddress: true,
                originCity: true,
                originAddress: true,
                destinationCity: true,
                destinationAddress: true,
                goodsDescription: true,
                packagingType: true,
                packageCount: true,
                actualWeight: true,
                handlingInstructions: true,
                freightPaymentMode: true,
                customerInvoiceNumber: true,
                ewayBillNumber: true,
                status: true,
                lorryReceipts: { select: { id: true, lrNumber: true, terminology: true, status: true } }
              }
            }
          }
        },
        challans: { select: { id: true, documentType: true, documentNumber: true, issuedAt: true, status: true } },
        acknowledgements: { where: { driverId: actor.driverId }, orderBy: { respondedAt: 'desc' } },
        trackingEvents: { orderBy: { reportedAt: 'desc' }, take: 30 },
        deliveries: {
          include: { documents: { select: { id: true, type: true, originalName: true, scanStatus: true, quarantined: true, verificationStatus: true, uploadedAt: true } } },
          orderBy: { createdAt: 'desc' }
        },
        incidents: { orderBy: { incidentAt: 'desc' } }
      }
    });
    return {
      ...sanitizeDriverTripSummary(trip),
      stops: trip.stops,
      consignments: trip.consignments,
      challans: trip.challans,
      acknowledgements: trip.acknowledgements,
      trackingEvents: trip.trackingEvents,
      deliveries: trip.deliveries,
      incidents: trip.incidents
    };
  }

  async acknowledgeTrip(req: Request, tripId: string, body: unknown) {
    const actor = await this.requireDriverActor(req);
    return this.acknowledgeTripInternal(actor, tripId, body);
  }

  private async acknowledgeTripInternal(actor: Actor & { driverId: string }, tripId: string, body: unknown) {
    const trip = await this.requireAssignedTrip(actor, tripId);
    const d = parse(ackTripSchema, body);
    if (d.status === 'REJECTED' && !d.reason?.trim()) {
      throw new BadRequestException('A valid reason is required when rejecting an assignment');
    }
    if (d.clientOperationId) {
      const existing = await this.db.tripAssignmentAcknowledgement.findUnique({
        where: { companyId_clientOperationId: { companyId: actor.companyId, clientOperationId: d.clientOperationId } }
      });
      if (existing) return existing;
    }

    const row = await createOnce(() => this.db.$transaction(async tx => {
      const created = await tx.tripAssignmentAcknowledgement.create({
        data: {
          companyId: actor.companyId,
          tripId: trip.id,
          driverId: actor.driverId,
          status: d.status,
          reason: d.reason || null,
          deviceTimestamp: d.deviceTimestamp ? new Date(d.deviceTimestamp) : null,
          clientOperationId: d.clientOperationId || null
        }
      });
      await recordActivity(tx, actor, 'TRIP', trip.id, `DRIVER_${d.status}`, {
        note: d.reason || `Driver ${d.status.toLowerCase()} trip assignment`
      });
      return created;
    }), () => this.db.tripAssignmentAcknowledgement.findUnique({
      where: { companyId_clientOperationId: { companyId: actor.companyId, clientOperationId: d.clientOperationId || '' } }
    }));

    await this.notifyDispatchers(
      actor.companyId,
      trip.branchId,
      'VEHICLE_ALLOCATED',
      `Driver ${d.status.toLowerCase()} trip ${trip.tripNumber}`,
      `${actor.name} ${d.status.toLowerCase()} trip ${trip.tripNumber}${d.reason ? `: ${d.reason}` : ''}.`,
      'TRIP',
      trip.id,
      `DRV_ACK:${row.id}`
    );
    return row;
  }

  // --- Module 28: Guided Trip Execution Events ---
  async submitTripEvent(req: Request, tripId: string, body: unknown) {
    const actor = await this.requireDriverActor(req);
    return this.submitTripEventInternal(actor, tripId, body);
  }

  private async submitTripEventInternal(actor: Actor & { driverId: string }, tripId: string, body: unknown) {
    const trip = await this.requireAssignedTrip(actor, tripId);
    const d = parse(driverTripEventSchema, body);

    if (['CANCELLED', 'COMPLETED'].includes(trip.status)) {
      throw new ConflictException(`Trip ${trip.tripNumber} is already ${trip.status}; cannot record ${d.eventType}`);
    }
    // Drivers cannot bypass office dispatch approval (READY_FOR_DISPATCH -> DISPATCHED requires office dispatch)
    if (d.eventType === 'JOURNEY_STARTED' && !['DISPATCHED', 'IN_TRANSIT', 'AT_STOP'].includes(trip.status)) {
      throw new BadRequestException(`Office dispatch confirmation is required before starting journey (current status: ${trip.status})`);
    }
    if (d.eventType === 'ARRIVED_AT_DELIVERY' && !['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(trip.status)) {
      throw new BadRequestException(`Trip must be dispatched before recording delivery arrival (current status: ${trip.status})`);
    }

    const nextTripStatus: Record<string, string | null> = {
      ARRIVED_AT_PICKUP: null,
      LOADING_ACKNOWLEDGED: null,
      READY_FOR_DISPATCH_REQUEST: null,
      JOURNEY_STARTED: 'IN_TRANSIT',
      ARRIVED_AT_STOP: 'AT_STOP',
      DEPARTED_STOP: 'IN_TRANSIT',
      ARRIVED_AT_DELIVERY: 'OUT_FOR_DELIVERY',
      UNLOADING_STARTED: 'OUT_FOR_DELIVERY',
      COMPLETION_REQUESTED: null,
      DELAY_REPORTED: null
    };
    const targetStatus = nextTripStatus[d.eventType] || trip.status;
    const reportedAt = d.deviceTimestamp ? new Date(d.deviceTimestamp) : new Date();

    if (d.clientOperationId) {
      const dup = await this.db.trackingEvent.findUnique({
        where: { companyId_tripId_externalEventId: { companyId: actor.companyId, tripId: trip.id, externalEventId: d.clientOperationId } }
      });
      if (dup) return dup;
    }

    const ev = await createOnce(() => this.db.$transaction(async tx => {
      const created = await tx.trackingEvent.create({
        data: {
          companyId: actor.companyId,
          tripId: trip.id,
          tripStopId: d.tripStopId || null,
          driverId: actor.driverId,
          reportedAt,
          location: d.location,
          latitude: d.latitude != null ? String(d.latitude) : null,
          longitude: d.longitude != null ? String(d.longitude) : null,
          accuracyMeters: d.accuracyMeters != null ? String(d.accuracyMeters) : null,
          status: targetStatus,
          remarks: `[${d.eventType}] ${d.remarks || ''}`.trim(),
          source: d.latitude != null && d.longitude != null ? 'DRIVER_APP_GPS' : 'DRIVER_UPDATE',
          isGpsVerified: false,
          externalEventId: d.clientOperationId || null,
          recordedById: actor.id,
          recordedByName: actor.name
        }
      });

      // An event recorded offline can arrive after newer positions and must not move the live position back
      const isNewest = !trip.lastReportedAt || reportedAt >= trip.lastReportedAt;
      const tripUpdate: Prisma.TripUpdateInput = isNewest ? {
        lastReportedLocation: d.location,
        lastReportedAt: reportedAt,
        lastLocationSource: d.latitude != null ? 'DRIVER_APP_GPS' : 'DRIVER_UPDATE'
      } : {};
      if (isNewest && d.latitude != null && d.longitude != null) {
        tripUpdate.lastLatitude = String(d.latitude);
        tripUpdate.lastLongitude = String(d.longitude);
      }
      if (targetStatus !== trip.status) tripUpdate.status = targetStatus;
      if (d.eventType === 'DELAY_REPORTED') {
        tripUpdate.isDelayed = true;
        tripUpdate.delayReason = d.delayReason || d.remarks || 'Delay reported by driver';
      }
      await tx.trip.update({ where: { id: trip.id }, data: tripUpdate });

      if (d.tripStopId && ['ARRIVED_AT_STOP', 'ARRIVED_AT_PICKUP', 'ARRIVED_AT_DELIVERY'].includes(d.eventType)) {
        await tx.tripStop.updateMany({ where: { id: d.tripStopId, tripId: trip.id }, data: { actualArrivalAt: reportedAt, status: 'ARRIVED' } });
      }
      if (d.tripStopId && d.eventType === 'DEPARTED_STOP') {
        await tx.tripStop.updateMany({ where: { id: d.tripStopId, tripId: trip.id }, data: { actualDepartureAt: reportedAt, status: 'COMPLETED' } });
      }

      await recordActivity(tx, actor, 'TRIP', trip.id, `DRIVER_${d.eventType}`, {
        fromStatus: trip.status,
        toStatus: targetStatus,
        note: d.remarks || d.location
      });
      return created;
    }), () => this.db.trackingEvent.findUnique({
      where: { companyId_tripId_externalEventId: { companyId: actor.companyId, tripId: trip.id, externalEventId: d.clientOperationId || '' } }
    }));

    if (d.eventType === 'DELAY_REPORTED' || d.eventType === 'COMPLETION_REQUESTED') {
      await this.notifyDispatchers(
        actor.companyId,
        trip.branchId,
        d.eventType === 'DELAY_REPORTED' ? 'TRIP_DELAYED' : 'DELIVERY_COMPLETED',
        `${d.eventType === 'DELAY_REPORTED' ? 'Delay reported' : 'Completion requested'}: ${trip.tripNumber}`,
        `${actor.name} at ${d.location}${d.remarks ? ` — ${d.remarks}` : ''}`,
        'TRIP',
        trip.id,
        `DRV_EVT:${ev.id}`
      );
    }
    return ev;
  }

  // --- Module 29: Authorized Live & Offline-Buffered GPS Batch Ingestion ---
  async ingestLocationBatch(req: Request, tripId: string, body: unknown) {
    const actor = await this.requireDriverActor(req);
    return this.ingestLocationBatchInternal(actor, tripId, body);
  }

  /**
   * Every point gets an explicit answer, because the device deletes a point only once it is inserted, a duplicate or
   * rejected here. Points recorded during the driver's own part of the trip are accepted even when they arrive after
   * completion or reassignment; anything recorded later is refused as private movement.
   */
  private async ingestLocationBatchInternal(actor: Actor & { driverId: string }, tripId: string, body: unknown) {
    checkUuid(tripId);
    const d = parse(locationBatchSchema, body);
    const [trip, assignments] = await Promise.all([
      this.db.trip.findFirst({ where: { id: tripId, companyId: actor.companyId } }),
      this.db.tripDriverAssignment.findMany({ where: { tripId, companyId: actor.companyId, driverId: actor.driverId } })
    ]);
    const isCurrentDriver = trip?.driverId === actor.driverId;
    const trackingAllowed = isCurrentDriver && TRACKING_STATUSES.has(trip.status);
    const trackingEndedReason = trackingAllowed ? null : isCurrentDriver ? 'TRIP_NOT_ACTIVE' : 'NOT_ASSIGNED';

    const inserted: string[] = [];
    const duplicates: string[] = [];
    const rejected: LocationRejection[] = [];
    const accepted: Array<z.infer<typeof locationPointSchema>> = [];
    // A departure time entered in the future must not cost real points
    const tripStart = trip?.actualDepartureAt ? Math.min(trip.actualDepartureAt.getTime(), Date.now()) : null;
    const tripEnd = (trip?.completedAt ?? trip?.cancelledAt)?.getTime() ?? null;

    for (const raw of d.points) {
      const parsed = locationPointSchema.safeParse(raw);
      const rawId = (raw as { clientEventId?: unknown } | null)?.clientEventId;
      const reject = (reason: LocationRejection['reason']) => rejected.push({ clientEventId: typeof rawId === 'string' ? rawId : null, reason });
      if (!parsed.success) { reject('INVALID'); continue; }
      const at = new Date(parsed.data.recordedAt).getTime();
      if (at > Date.now() + 5 * 60 * 1000) { reject('FUTURE_TIMESTAMP'); continue; }
      if (!trip || (!isCurrentDriver && !assignments.length)) { reject('NOT_ASSIGNED'); continue; }
      const duringTrip = tripStart === null
        ? trackingAllowed
        : at >= tripStart - TRACKING_START_TOLERANCE_MS && (tripEnd === null ? trackingAllowed || !isCurrentDriver : at <= tripEnd);
      const duringAssignment = trackingAllowed || assignments.some(a =>
        at >= a.assignedAt.getTime() - TRACKING_START_TOLERANCE_MS && (!a.endedAt || at <= a.endedAt.getTime()));
      if (!duringTrip || !duringAssignment) { reject('OUTSIDE_TRIP'); continue; }
      accepted.push(parsed.data);
    }
    const answer = () => ({
      accepted: inserted.length, duplicates: duplicates.length, insertedIds: inserted, duplicateIds: duplicates,
      rejected, trackingAllowed, trackingEndedReason
    });
    if (!trip || !accepted.length) return answer();

    let newestPoint: typeof accepted[number] | null = null;

    for (const pt of accepted) {
      const recAt = new Date(pt.recordedAt);
      try {
        await this.db.driverLocationObservation.create({
          data: {
            companyId: actor.companyId,
            tripId: trip.id,
            driverId: actor.driverId,
            vehicleId: isCurrentDriver ? trip.vehicleId : null,
            clientEventId: pt.clientEventId,
            latitude: String(pt.latitude),
            longitude: String(pt.longitude),
            accuracyMeters: pt.accuracyMeters != null ? String(pt.accuracyMeters) : null,
            speedKmh: pt.speedKmh != null ? String(pt.speedKmh) : null,
            headingDeg: pt.headingDeg != null ? String(pt.headingDeg) : null,
            recordedAt: recAt,
            isOfflineBuffered: pt.isOfflineBuffered,
            source: 'DRIVER_APP_GPS'
          }
        });
        inserted.push(pt.clientEventId);
        if (!newestPoint || recAt.getTime() > new Date(newestPoint.recordedAt).getTime()) {
          newestPoint = pt;
        }
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          duplicates.push(pt.clientEventId);
        } else {
          throw e;
        }
      }
    }

    // Late points are kept as history but never move the live position of a finished or reassigned trip
    if (newestPoint && trackingAllowed) {
      const newestDate = new Date(newestPoint.recordedAt);
      const isNewerThanTrip = !trip.lastReportedAt || newestDate.getTime() >= trip.lastReportedAt.getTime();
      if (isNewerThanTrip) {
        const locLabel = `Driver GPS (${newestPoint.latitude.toFixed(5)}, ${newestPoint.longitude.toFixed(5)})`;
        await this.db.$transaction(async tx => {
          await tx.trip.update({
            where: { id: trip.id },
            data: {
              lastReportedLocation: locLabel,
              lastReportedAt: newestDate,
              lastLatitude: String(newestPoint!.latitude),
              lastLongitude: String(newestPoint!.longitude),
              lastLocationSource: 'DRIVER_APP_GPS'
            }
          });
          await tx.trackingEvent.createMany({
            data: [{
              companyId: actor.companyId,
              tripId: trip.id,
              driverId: actor.driverId,
              reportedAt: newestDate,
              location: locLabel,
              latitude: String(newestPoint!.latitude),
              longitude: String(newestPoint!.longitude),
              accuracyMeters: newestPoint!.accuracyMeters != null ? String(newestPoint!.accuracyMeters) : null,
              speedKmh: newestPoint!.speedKmh != null ? String(newestPoint!.speedKmh) : null,
              headingDeg: newestPoint!.headingDeg != null ? String(newestPoint!.headingDeg) : null,
              status: trip.status,
              remarks: newestPoint!.isOfflineBuffered ? 'Offline-buffered driver GPS observation' : 'Live driver-device GPS observation',
              source: 'DRIVER_APP_GPS',
              isGpsVerified: false,
              externalEventId: `GPS:${newestPoint!.clientEventId}`,
              recordedById: actor.id,
              recordedByName: actor.name
            }],
            skipDuplicates: true
          });
        });
      }
    }

    return answer();
  }

  // --- Module 30: Loading Acknowledgement & Delivery Submission ---
  async submitLoadingAck(req: Request, tripId: string, body: unknown) {
    const actor = await this.requireDriverActor(req);
    return this.submitLoadingAckInternal(actor, tripId, body);
  }

  private async submitLoadingAckInternal(actor: Actor & { driverId: string }, tripId: string, body: unknown) {
    const d = parse(loadingAckSchema, body);
    return runIdempotent(this.db, actor, `DRIVER_LOADING_ACK:${actor.driverId}`, d.clientOperationId, { tripId, ...d, deviceTimestamp: undefined }, claim => this.recordLoadingAck(actor, tripId, d, claim));
  }

  private async recordLoadingAck(actor: Actor & { driverId: string }, tripId: string, d: z.infer<typeof loadingAckSchema>, claim?: IdempotentClaim) {
    const trip = await this.requireAssignedTrip(actor, tripId);
    if (!['PLANNED', 'VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH'].includes(trip.status)) {
      throw new BadRequestException(`Loading acknowledgement is not permitted in trip status ${trip.status}`);
    }
    const legIds = d.items.map(i => i.tripConsignmentId);
    const legs = await this.db.tripConsignment.findMany({ where: { tripId: trip.id, id: { in: legIds } } });
    if (legs.length !== legIds.length) throw new BadRequestException('One or more consignments do not belong to this assigned trip');

    const result = { ok: true, tripId: trip.id, acknowledgedItems: d.items.length, officeDispatchApprovalRequired: true };
    await inTransaction(this.db, claim, async tx => {
      await recordActivity(tx, actor, 'TRIP', trip.id, 'DRIVER_LOADING_ACK', {
        note: d.remarks || `Driver loading acknowledgement (${d.items.length} consignment(s))`,
        metadata: { sealNumber: d.sealNumber || null, items: d.items }
      });
      return result;
    });

    await this.notifyDispatchers(
      actor.companyId,
      trip.branchId,
      'TRIP_DISPATCHED',
      `Driver loading ack on ${trip.tripNumber}`,
      `${actor.name} acknowledged loading for ${d.items.length} consignment(s)${d.sealNumber ? ` (Seal ${d.sealNumber})` : ''}. Office verification & dispatch approval remain required.`,
      'TRIP',
      trip.id,
      `DRV_LOAD:${d.clientOperationId || Date.now()}`
    );
    return result;
  }

  async submitDelivery(req: Request, tripId: string, body: unknown) {
    const actor = await this.requireDriverActor(req);
    return this.submitDeliveryInternal(actor, tripId, body);
  }

  private async submitDeliveryInternal(actor: Actor & { driverId: string }, tripId: string, body: unknown) {
    const d = parse(driverDeliverySchema, body);
    return runIdempotent(this.db, actor, `DRIVER_DELIVERY:${actor.driverId}`, d.clientOperationId, { tripId, ...d }, claim => this.createDriverDelivery(actor, tripId, d, claim));
  }

  private async createDriverDelivery(actor: Actor & { driverId: string }, tripId: string, d: z.infer<typeof driverDeliverySchema>, claim?: IdempotentClaim) {
    const trip = await this.requireAssignedTrip(actor, tripId);
    if (!['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(trip.status)) {
      throw new BadRequestException(`Cannot submit delivery while trip is ${trip.status}`);
    }

    const row = await inTransaction(this.db, claim, async tx => {
      await tx.$queryRaw`SELECT id FROM "TripConsignment" WHERE id = ${d.tripConsignmentId} AND "tripId" = ${trip.id} FOR UPDATE`;
      const leg = await tx.tripConsignment.findFirst({ where: { id: d.tripConsignmentId, tripId: trip.id }, include: { consignment: true, deliveries: { orderBy: { attemptNumber: 'asc' } } } });
      if (!leg) throw new BadRequestException('Invalid consignment leg for this trip');

      const totalLoaded = leg.loadedPackages ?? leg.plannedPackages;
      const priorAccounted = leg.deliveries.reduce((s, r) => s + r.acceptedPackages + r.damagedPackages + r.shortagePackages, 0);
      const available = Math.max(0, totalLoaded - priorAccounted);
      if (available <= 0) throw new ConflictException('All packages for this consignment leg have already been accounted for');

      const { remainingPackages } = reconcileDeliveryQuantities({
        availablePackages: available,
        attemptedPackages: d.attemptedPackages,
        acceptedPackages: d.acceptedPackages,
        damagedPackages: d.damagedPackages,
        shortagePackages: d.shortagePackages,
        outcome: d.outcome
      });

      const prevCount = await tx.deliveryRecord.count({ where: { companyId: actor.companyId, consignmentId: leg.consignmentId } });
      const seq = await nextDocumentNumber(tx, actor.companyId, 'DELIVERY', { branchId: trip.branchId, branchCode: trip.branch.code });

      const rec = await tx.deliveryRecord.create({
        data: {
          companyId: actor.companyId,
          branchId: trip.branchId,
          deliveryNumber: seq.number,
          tripId: trip.id,
          consignmentId: leg.consignmentId,
          tripConsignmentId: leg.id,
          tripStopId: d.tripStopId || null,
          attemptNumber: prevCount + 1,
          arrivalAt: d.arrivalAt ? new Date(d.arrivalAt) : new Date(),
          unloadingAt: d.unloadingAt ? new Date(d.unloadingAt) : null,
          deliveredAt: d.deliveredAt ? new Date(d.deliveredAt) : new Date(),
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
          submittedViaMobile: true,
          signatureData: d.signatureData || null,
          deviceCapturedAt: d.deviceCapturedAt ? new Date(d.deviceCapturedAt) : new Date(),
          captureLatitude: d.captureLatitude != null ? String(d.captureLatitude) : null,
          captureLongitude: d.captureLongitude != null ? String(d.captureLongitude) : null,
          recordedById: actor.id
        }
      });

      const legStatus = remainingPackages === 0 ? 'DELIVERED' : (d.outcome === 'REFUSED' ? 'REFUSED' : d.outcome === 'FAILED' ? 'FAILED_DELIVERY' : 'PARTIALLY_DELIVERED');
      await tx.tripConsignment.update({
        where: { id: leg.id },
        data: { status: legStatus }
      });
      await tx.consignment.update({ where: { id: leg.consignmentId }, data: { status: legStatus } });
      await recordActivity(tx, actor, 'DELIVERY', rec.id, 'DRIVER_DELIVERY_SUBMITTED', { toStatus: d.outcome, note: `Submitted via Driver App (${d.acceptedPackages}/${d.attemptedPackages} pkgs)` });
      return rec;
    });

    await this.notifyDispatchers(
      actor.companyId,
      trip.branchId,
      'DELIVERY_ATTEMPTED',
      `Driver submitted delivery ${row.deliveryNumber}`,
      `${actor.name} submitted ${d.outcome} delivery (${d.acceptedPackages} pkgs) on ${trip.tripNumber}. Pending POD upload & office verification.`,
      'DELIVERY',
      row.id,
      `DRV_DEL:${row.id}`
    );
    return row;
  }

  // --- Module 31: Digital POD & Evidence Document Upload / Download ---
  async uploadDocument(req: Request, file?: Express.Multer.File) {
    const actor = await this.requireDriverActor(req);
    const body = req.body as Record<string, string>;
    if (!file) throw new BadRequestException('PDF, PNG or JPEG file required (maximum 10 MB)');
    const check = validateDocumentFile(file.mimetype, file.buffer);
    if (!check.ok) throw new BadRequestException(check.error);

    const kind = body.kind;
    const recordId = body.recordId;
    const docType = (body.type || 'POD_DOCUMENT').trim().slice(0, 80);
    if (!kind || !['trip', 'delivery', 'expense', 'incident', 'driver'].includes(kind) || !recordId) {
      throw new BadRequestException('kind (trip|delivery|expense|incident|driver) and recordId are required');
    }
    checkUuid(recordId);
    // The phone repeats an upload when the answer was lost; the same id must not store the photo twice
    return runIdempotent(this.db, actor, `DRIVER_UPLOAD:${actor.driverId}`, body.clientUploadId, { kind, recordId, docType, sha256: sha256Hex(file.buffer) },
      claim => this.storeDriverDocument(req, actor, file, { kind, recordId, docType, category: body.category }, claim));
  }

  private async storeDriverDocument(req: Request, actor: Actor & { driverId: string }, file: Express.Multer.File, d: { kind: string; recordId: string; docType: string; category?: string }, claim?: IdempotentClaim) {
    const { kind, recordId, docType } = d;
    // Strictly validate driver ownership of target record
    let branchId: string | null = null;
    let deliveryRow: { id: string; podStatus: string } | null = null;
    if (kind === 'driver') {
      if (recordId !== actor.driverId) throw new ForbiddenException('Cannot upload document for another driver');
      const drv = await this.db.driver.findFirstOrThrow({ where: { id: actor.driverId, companyId: actor.companyId } });
      branchId = drv.branchId;
    } else if (kind === 'trip') {
      const t = await this.requireAssignedTrip(actor, recordId);
      branchId = t.branchId;
    } else if (kind === 'delivery') {
      const del = await this.db.deliveryRecord.findFirst({ where: { id: recordId, companyId: actor.companyId, trip: { driverId: actor.driverId } } });
      if (!del) throw new NotFoundException('Assigned delivery not found');
      branchId = del.branchId;
      deliveryRow = { id: del.id, podStatus: del.podStatus };
    } else if (kind === 'expense') {
      const exp = await this.db.tripExpense.findFirst({ where: { id: recordId, companyId: actor.companyId, driverId: actor.driverId } });
      if (!exp) throw new NotFoundException('Driver expense not found');
      branchId = exp.branchId;
    } else if (kind === 'incident') {
      const inc = await this.db.operationalIncident.findFirst({ where: { id: recordId, companyId: actor.companyId, OR: [{ driverId: actor.driverId }, { trip: { driverId: actor.driverId } }] } });
      if (!inc) throw new NotFoundException('Assigned incident not found');
      branchId = inc.branchId;
    }

    const safeName = sanitizeFilename(file.originalname);
    const scan = await scanUploadedBuffer(file.buffer, safeName);
    const company = await this.db.company.findUnique({ where: { id: actor.companyId }, select: { financialYearStart: true, preferences: true } });
    const prefs = (company?.preferences || {}) as Record<string, any>;
    const scannerConfigured = Boolean(process.env.CLAMAV_HOST || process.env.MALWARE_SCANNER_URL);

    let quarantined = false;
    let quarantineReason: string | null = null;
    if (scan.status === 'INFECTED') {
      quarantined = true;
      quarantineReason = scan.detail || 'Flagged as unsafe by malware scanner';
      recordQuarantinedUpload();
    } else if (scan.status === 'SCAN_FAILED') {
      quarantined = true;
      quarantineReason = scan.detail || 'Malware scanner unavailable; quarantined until rescanned';
      recordQuarantinedUpload();
    } else if ((prefs.requireMalwareScanForRelease === true || scannerConfigured) && scan.status !== 'CLEAN') {
      quarantined = true;
      quarantineReason = scan.detail || 'Pending mandatory malware scan verification';
      recordQuarantinedUpload();
    }

    const storage = getStorageProvider();
    const storagePath = await storage.put(actor.companyId, file.buffer, file.mimetype);
    const fy = financialYearLabel(new Date(), company?.financialYearStart || 4);

    const docData: any = {
      companyId: actor.companyId,
      branchId,
      type: docType,
      category: d.category?.trim().slice(0, 60) || (kind === 'delivery' ? 'POD_SCAN' : 'DRIVER_MOBILE_UPLOAD'),
      financialYear: fy,
      scanStatus: scan.status,
      quarantined,
      quarantineReason,
      storageProvider: storage.providerName,
      fileSize: file.buffer.length,
      sha256: sha256Hex(file.buffer),
      originalName: safeName,
      mimeType: file.mimetype,
      storagePath,
      verificationStatus: 'PENDING_VERIFICATION',
      uploadedById: actor.id
    };
    if (kind === 'driver') docData.driverId = recordId;
    if (kind === 'trip') docData.tripId = recordId;
    if (kind === 'delivery') docData.deliveryId = recordId;
    if (kind === 'expense') docData.expenseId = recordId;
    if (kind === 'incident') docData.incidentId = recordId;

    return inTransaction(this.db, claim, async tx => {
      const doc = await tx.document.create({ data: docData });
      // Transition POD to SUBMITTED or RESUBMITTED — NEVER auto-VERIFIED!
      if (deliveryRow && !quarantined) {
        const nextPod = deliveryRow.podStatus === 'REJECTED' ? 'RESUBMITTED' : 'SUBMITTED';
        await tx.deliveryRecord.update({ where: { id: deliveryRow.id }, data: { podStatus: nextPod } });
      }
      await tx.documentAccessLog.create({
        data: { companyId: actor.companyId, documentId: doc.id, actorId: actor.id, actorName: actor.name, action: 'UPLOAD', ip: req.ip || null }
      });
      return {
        id: doc.id,
        type: doc.type,
        originalName: doc.originalName,
        fileSize: doc.fileSize,
        scanStatus: doc.scanStatus,
        quarantined: doc.quarantined,
        quarantineReason: doc.quarantineReason,
        verificationStatus: doc.verificationStatus,
        uploadedAt: doc.uploadedAt
      };
    });
  }

  async downloadDocument(req: Request, docId: string, res: Response) {
    const actor = await this.requireDriverActor(req);
    checkUuid(docId);
    const doc = await this.db.document.findFirst({
      where: {
        id: docId,
        companyId: actor.companyId,
        OR: [
          { driverId: actor.driverId },
          { trip: { driverId: actor.driverId } },
          { delivery: { trip: { driverId: actor.driverId } } },
          { expense: { driverId: actor.driverId } },
          { incident: { OR: [{ driverId: actor.driverId }, { trip: { driverId: actor.driverId } }] } }
        ]
      }
    });
    if (!doc) throw new NotFoundException();
    if (doc.quarantined) throw new ForbiddenException('Quarantined document cannot be downloaded until security review clears it');
    const buf = await getStorageProvider().getBuffer(doc.storagePath);
    await this.db.documentAccessLog.create({
      data: { companyId: actor.companyId, documentId: doc.id, actorId: actor.id, actorName: actor.name, action: 'DOWNLOAD', ip: req.ip || null }
    }).catch(() => {});
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeFilename(doc.originalName)}"`);
    res.send(buf);
  }

  // --- Module 32: Driver Trip Expenses & Fuel Claims ---
  async listExpenses(req: Request, query: Record<string, string>) {
    const actor = await this.requireDriverActor(req);
    const where: Prisma.TripExpenseWhereInput = { companyId: actor.companyId, driverId: actor.driverId };
    if (query.tripId) { checkUuid(query.tripId); where.tripId = query.tripId; }
    if (query.status) where.status = query.status;
    const rows = await this.db.tripExpense.findMany({
      where,
      include: {
        trip: { select: { id: true, tripNumber: true, originCity: true, destinationCity: true } },
        documents: { select: { id: true, originalName: true, scanStatus: true, quarantined: true, uploadedAt: true } }
      },
      orderBy: { expenseDate: 'desc' },
      take: 100
    });
    return { items: rows, total: rows.length };
  }

  async submitExpense(req: Request, body: unknown) {
    const actor = await this.requireDriverActor(req);
    return this.submitExpenseInternal(actor, body);
  }

  private async submitExpenseInternal(actor: Actor & { driverId: string }, body: unknown) {
    const d = parse(driverExpenseSchema, body);
    return runIdempotent(this.db, actor, `DRIVER_EXPENSE:${actor.driverId}`, d.clientOperationId, { ...d }, claim => this.createDriverExpense(actor, d, claim));
  }

  private async createDriverExpense(actor: Actor & { driverId: string }, d: z.infer<typeof driverExpenseSchema>, claim?: IdempotentClaim) {
    const trip = await this.requireAssignedTrip(actor, d.tripId);

    const qtyM = d.quantity != null ? toMicros(d.quantity) : null;
    const unitM = d.unitPrice != null ? toMicros(d.unitPrice) : null;
    let totalM = d.totalAmount != null ? toMicros(d.totalAmount) : 0n;
    if (totalM === 0n && qtyM != null && unitM != null) {
      totalM = mulMicros(qtyM, unitM);
    }
    if (totalM <= 0n) throw new BadRequestException('Expense amount must be greater than zero');

    const isFuel = DRIVER_EXPENSE_FUEL_CATS.has(d.category);
    const status = d.isDraft ? 'DRAFT' : 'SUBMITTED';

    const row = await inTransaction(this.db, claim, async tx => {
      if (d.receiptRef) {
        await lockValue(tx, `expense-receipt:${actor.companyId}:${d.receiptRef}`);
        const dup = await tx.tripExpense.findFirst({
          where: { companyId: actor.companyId, receiptRef: d.receiptRef, status: { notIn: ['REJECTED', 'REVERSED'] } }
        });
        if (dup) throw new ConflictException(`Receipt reference ${d.receiptRef} has already been submitted`);
      }

      const seq = await nextDocumentNumber(tx, actor.companyId, 'EXPENSE', { branchId: trip.branchId, branchCode: trip.branch.code });
      const created = await tx.tripExpense.create({
        data: {
          companyId: actor.companyId,
          branchId: trip.branchId,
          expenseNumber: seq.number,
          tripId: trip.id,
          vehicleId: trip.vehicleId,
          driverId: actor.driverId,
          category: d.category,
          isFuel,
          isEstimate: false,
          expenseDate: d.expenseDate ? new Date(d.expenseDate) : new Date(),
          paidBy: d.paidBy,
          quantity: d.quantity != null ? String(d.quantity) : null,
          unitPrice: d.unitPrice != null ? String(d.unitPrice) : null,
          taxAmount: '0.00',
          totalAmount: formatMoney(totalM),
          supplierName: d.supplierName || null,
          fuelStation: d.fuelStation || null,
          odometerReading: d.odometerReading ?? null,
          receiptRef: d.receiptRef || null,
          notes: d.notes || null,
          status,
          createdById: actor.id
        }
      });
      await recordActivity(tx, actor, 'TRIP_EXPENSE', created.id, 'DRIVER_EXPENSE_SUBMITTED', { toStatus: status, note: `${d.category} INR ${created.totalAmount}` });
      return created;
    });
    return row;
  }

  // --- Module 33: Driver Advances & Financial Settlement History ---
  async getFinance(req: Request) {
    const actor = await this.requireDriverActor(req);
    const [advances, settlements, approvedDriverExpenses] = await Promise.all([
      this.db.driverAdvance.findMany({
        where: { companyId: actor.companyId, driverId: actor.driverId },
        include: { trip: { select: { id: true, tripNumber: true, originCity: true, destinationCity: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100
      }),
      this.db.driverSettlement.findMany({
        where: { companyId: actor.companyId, driverId: actor.driverId },
        include: {
          trip: { select: { id: true, tripNumber: true, originCity: true, destinationCity: true } },
          transactions: { orderBy: { createdAt: 'desc' } }
        },
        orderBy: { createdAt: 'desc' },
        take: 100
      }),
      this.db.tripExpense.findMany({
        where: { companyId: actor.companyId, driverId: actor.driverId, paidBy: 'DRIVER', status: 'APPROVED' },
        select: { id: true, totalAmount: true }
      })
    ]);

    const disbursedM = advances.filter(a => a.status === 'DISBURSED').reduce((s, a) => s + toMicros(a.disbursedAmount.toString()), 0n);
    const approvedExpM = approvedDriverExpenses.reduce((s, e) => s + toMicros(e.totalAmount.toString()), 0n);
    const openRecoverableM = settlements.filter(s => s.status !== 'SETTLED' && Number(s.netBalance) > 0).reduce((acc, s) => acc + toMicros(s.netBalance.toString()), 0n);
    const openReimbursableM = settlements.filter(s => s.status !== 'SETTLED' && Number(s.netBalance) < 0).reduce((acc, s) => acc + toMicros(Math.abs(Number(s.netBalance)).toFixed(2)), 0n);

    return {
      summary: {
        totalAdvancesDisbursed: formatMoney(disbursedM),
        totalApprovedDriverExpenses: formatMoney(approvedExpM),
        openRecoverableFromDriver: formatMoney(openRecoverableM),
        openReimbursableToDriver: formatMoney(openReimbursableM)
      },
      advances: advances.map(a => ({
        id: a.id,
        advanceNumber: a.advanceNumber,
        tripId: a.tripId,
        trip: a.trip,
        requestedAmount: a.requestedAmount,
        approvedAmount: a.approvedAmount,
        disbursedAmount: a.disbursedAmount,
        paymentMethod: a.paymentMethod,
        paymentReference: a.paymentRef,
        status: a.status,
        disbursedAt: a.disbursedAt,
        notes: a.notes,
        createdAt: a.createdAt
      })),
      settlements: settlements.map(s => ({
        id: s.id,
        settlementNumber: s.settlementNumber,
        tripId: s.tripId,
        trip: s.trip,
        totalAdvancesDisbursed: s.totalAdvancesDisbursed,
        totalApprovedExpenses: s.totalApprovedExpenses,
        netBalance: s.netBalance,
        settledAmount: s.settledAmount,
        status: s.status,
        notes: s.notes,
        transactions: s.transactions,
        createdAt: s.createdAt
      }))
    };
  }

  async requestAdvance(req: Request, body: unknown) {
    const actor = await this.requireDriverActor(req);
    return this.requestAdvanceInternal(actor, body);
  }

  private async requestAdvanceInternal(actor: Actor & { driverId: string }, body: unknown) {
    const d = parse(advanceRequestSchema, body);
    return runIdempotent(this.db, actor, `DRIVER_ADVANCE:${actor.driverId}`, d.clientOperationId, { ...d }, claim => this.createDriverAdvance(actor, d, claim));
  }

  private async createDriverAdvance(actor: Actor & { driverId: string }, d: z.infer<typeof advanceRequestSchema>, claim?: IdempotentClaim) {
    const trip = await this.requireAssignedTrip(actor, d.tripId);
    const amtM = toMicros(d.requestedAmount);
    if (amtM <= 0n) throw new BadRequestException('Requested advance amount must be greater than zero');

    const row = await inTransaction(this.db, claim, async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'ADVANCE', { branchId: trip.branchId, branchCode: trip.branch.code });
      const created = await tx.driverAdvance.create({
        data: {
          companyId: actor.companyId,
          branchId: trip.branchId,
          advanceNumber: seq.number,
          tripId: trip.id,
          driverId: actor.driverId,
          requestedAmount: formatMoney(amtM),
          approvedAmount: '0.00',
          disbursedAmount: '0.00',
          paymentMethod: d.paymentMethod,
          status: 'REQUESTED',
          notes: d.notes || null,
          createdById: actor.id
        }
      });
      await recordActivity(tx, actor, 'DRIVER_ADVANCE', created.id, 'DRIVER_ADVANCE_REQUESTED', { toStatus: 'REQUESTED', note: `Requested INR ${created.requestedAmount}` });
      return created;
    });
    return row;
  }

  async respondToSettlement(req: Request, settlementId: string, body: unknown) {
    const actor = await this.requireDriverActor(req);
    checkUuid(settlementId);
    const d = parse(settlementResponseSchema, body);
    const s = await this.db.driverSettlement.findFirst({ where: { id: settlementId, companyId: actor.companyId, driverId: actor.driverId } });
    if (!s) throw new NotFoundException('Driver settlement not found');
    await this.db.$transaction(async tx => {
      await recordActivity(tx, actor, 'DRIVER_SETTLEMENT', s.id, `DRIVER_${d.action}`, { note: d.notes || d.action });
    });
    return { ok: true, settlementId: s.id, action: d.action };
  }

  async settlementPdf(req: Request, settlementId: string, res: Response) {
    const actor = await this.requireDriverActor(req);
    checkUuid(settlementId);
    const s = await this.db.driverSettlement.findFirst({
      where: { id: settlementId, companyId: actor.companyId, driverId: actor.driverId },
      include: { company: true, driver: true, trip: true }
    });
    if (!s) throw new NotFoundException();
    const buf = generateVoucherPdf({
      company: s.company,
      title: 'DRIVER SETTLEMENT STATEMENT',
      voucherNumber: s.settlementNumber,
      date: s.createdAt,
      partyLabel: 'Driver',
      partyName: `${s.driver.name} (${s.driver.code})`,
      rows: [
        ['Trip Number', s.trip.tripNumber],
        ['Route', `${s.trip.originCity} -> ${s.trip.destinationCity}`],
        ['Total Advances Disbursed', `INR ${s.totalAdvancesDisbursed}`],
        ['Total Approved Driver Expenses', `INR ${s.totalApprovedExpenses}`],
        ['Net Balance', `INR ${s.netBalance}`],
        ['Settled Amount', `INR ${s.settledAmount}`],
        ['Status', s.status]
      ]
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${s.settlementNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }

  // --- Module 34: Breakdown & Incident Reporting ---
  async listIncidents(req: Request) {
    const actor = await this.requireDriverActor(req);
    const rows = await this.db.operationalIncident.findMany({
      where: { companyId: actor.companyId, OR: [{ driverId: actor.driverId }, { trip: { driverId: actor.driverId } }] },
      include: {
        trip: { select: { id: true, tripNumber: true, originCity: true, destinationCity: true } },
        documents: { select: { id: true, originalName: true, scanStatus: true, quarantined: true, uploadedAt: true } }
      },
      orderBy: { incidentAt: 'desc' },
      take: 100
    });
    return { items: rows, total: rows.length };
  }

  async reportIncident(req: Request, body: unknown) {
    const actor = await this.requireDriverActor(req);
    return this.reportIncidentInternal(actor, body);
  }

  private async reportIncidentInternal(actor: Actor & { driverId: string }, body: unknown) {
    const d = parse(driverIncidentSchema, body);
    return runIdempotent(this.db, actor, `DRIVER_INCIDENT:${actor.driverId}`, d.clientOperationId, { ...d }, claim => this.createDriverIncident(actor, d, claim));
  }

  private async createDriverIncident(actor: Actor & { driverId: string }, d: z.infer<typeof driverIncidentSchema>, claim?: IdempotentClaim) {
    const trip = await this.requireAssignedTrip(actor, d.tripId);

    const row = await inTransaction(this.db, claim, async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'INCIDENT', { branchId: trip.branchId, branchCode: trip.branch.code });
      const created = await tx.operationalIncident.create({
        data: {
          companyId: actor.companyId,
          branchId: trip.branchId,
          incidentNumber: seq.number,
          tripId: trip.id,
          vehicleId: trip.vehicleId,
          driverId: actor.driverId,
          consignmentId: d.consignmentId || null,
          tripStopId: d.tripStopId || null,
          category: d.category,
          severity: d.severity,
          incidentAt: d.incidentAt ? new Date(d.incidentAt) : new Date(),
          location: d.location,
          description: d.description,
          status: 'OPEN',
          createdById: actor.id
        }
      });
      await recordActivity(tx, actor, 'INCIDENT', created.id, 'DRIVER_INCIDENT_REPORTED', { toStatus: 'OPEN', note: `${d.category} (${d.severity}) at ${d.location}` });
      return created;
    });

    await this.notifyDispatchers(
      actor.companyId,
      trip.branchId,
      'TRIP_INCIDENT',
      `Driver reported ${d.category} on ${trip.tripNumber}`,
      `${actor.name} reported ${d.severity} ${d.category} at ${d.location}: ${d.description.slice(0, 200)}`,
      'INCIDENT',
      row.id,
      `DRV_INC:${row.id}`
    );
    return row;
  }

  async addIncidentFollowUp(req: Request, incidentId: string, body: unknown) {
    const actor = await this.requireDriverActor(req);
    checkUuid(incidentId);
    const d = parse(incidentFollowUpSchema, body);
    const inc = await this.db.operationalIncident.findFirst({
      where: { id: incidentId, companyId: actor.companyId, OR: [{ driverId: actor.driverId }, { trip: { driverId: actor.driverId } }] }
    });
    if (!inc) throw new NotFoundException('Incident not found');
    await this.db.$transaction(async tx => {
      await recordActivity(tx, actor, 'INCIDENT', inc.id, 'DRIVER_FOLLOW_UP', { note: d.note });
    });
    return { ok: true, incidentId: inc.id };
  }

  // --- Module 35: Driver Notifications & Durable Offline Batch Sync ---
  async listNotifications(req: Request) {
    const actor = await this.requireDriverActor(req);
    const items = await this.db.inAppNotification.findMany({
      where: { companyId: actor.companyId, userId: actor.id },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    const unreadCount = items.filter(i => !i.readAt).length;
    return { items: items.map(i => ({ ...i, isRead: Boolean(i.readAt) })), unreadCount };
  }

  async markNotificationRead(req: Request, id: string) {
    const actor = await this.requireDriverActor(req);
    checkUuid(id);
    await this.db.inAppNotification.updateMany({ where: { id, companyId: actor.companyId, userId: actor.id }, data: { readAt: new Date() } });
    return { ok: true };
  }

  async markAllNotificationsRead(req: Request) {
    const actor = await this.requireDriverActor(req);
    await this.db.inAppNotification.updateMany({ where: { companyId: actor.companyId, userId: actor.id, readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  }

  async syncBatch(req: Request, body: unknown) {
    const actor = await this.requireDriverActor(req);
    const d = parse(syncBatchSchema, body);
    const results: Array<{ clientOperationId: string; status: 'APPLIED' | 'DUPLICATE' | 'CONFLICT' | 'REJECTED'; entityId?: string; message?: string }> = [];

    for (const op of d.operations) {
      const prior = await this.db.mobileSyncReceipt.findUnique({
        where: { companyId_driverId_clientOperationId: { companyId: actor.companyId, driverId: actor.driverId, clientOperationId: op.clientOperationId } }
      });
      if (prior && prior.status !== 'APPLIED') {
        results.push({ clientOperationId: op.clientOperationId, status: prior.status === 'CONFLICT' ? 'CONFLICT' : 'REJECTED', message: prior.message || 'Operation was rejected previously' });
        continue;
      }
      if (prior) {
        results.push({ clientOperationId: op.clientOperationId, status: 'DUPLICATE', entityId: prior.entityId || undefined, message: 'Operation already applied previously' });
        continue;
      }

      try {
        let entityType = 'UNKNOWN';
        let entityId: string | undefined;
        let payloadOut: any = {};

        if (op.operationType === 'TRIP_ACKNOWLEDGE') {
          const r = await this.acknowledgeTripInternal(actor, op.tripId || String(op.payload.tripId || ''), { ...op.payload, clientOperationId: op.clientOperationId, deviceTimestamp: op.deviceTimestamp });
          entityType = 'TRIP_ACK'; entityId = r.id; payloadOut = { id: r.id, status: r.status };
        } else if (op.operationType === 'TRIP_EVENT') {
          const r = await this.submitTripEventInternal(actor, op.tripId || String(op.payload.tripId || ''), { ...op.payload, clientOperationId: op.clientOperationId, deviceTimestamp: op.deviceTimestamp });
          entityType = 'TRACKING_EVENT'; entityId = r.id; payloadOut = { id: r.id, status: r.status };
        } else if (op.operationType === 'LOCATION_BATCH') {
          const r = await this.ingestLocationBatchInternal(actor, op.tripId || String(op.payload.tripId || ''), op.payload);
          entityType = 'LOCATION_BATCH'; payloadOut = r;
        } else if (op.operationType === 'LOADING_ACK') {
          const r = await this.submitLoadingAckInternal(actor, op.tripId || String(op.payload.tripId || ''), { ...op.payload, clientOperationId: op.clientOperationId, deviceTimestamp: op.deviceTimestamp });
          entityType = 'LOADING_ACK'; entityId = r.tripId; payloadOut = r;
        } else if (op.operationType === 'DELIVERY_SUBMIT') {
          const r = await this.submitDeliveryInternal(actor, op.tripId || String(op.payload.tripId || ''), { ...op.payload, clientOperationId: op.clientOperationId });
          entityType = 'DELIVERY'; entityId = r.id; payloadOut = { id: r.id, deliveryNumber: r.deliveryNumber };
        } else if (op.operationType === 'EXPENSE_SUBMIT') {
          const r = await this.submitExpenseInternal(actor, { ...op.payload, clientOperationId: op.clientOperationId });
          entityType = 'EXPENSE'; entityId = r.id; payloadOut = { id: r.id, expenseNumber: r.expenseNumber };
        } else if (op.operationType === 'ADVANCE_REQUEST') {
          const r = await this.requestAdvanceInternal(actor, { ...op.payload, clientOperationId: op.clientOperationId });
          entityType = 'DRIVER_ADVANCE'; entityId = r.id; payloadOut = { id: r.id, advanceNumber: r.advanceNumber };
        } else if (op.operationType === 'INCIDENT_REPORT') {
          const r = await this.reportIncidentInternal(actor, { ...op.payload, clientOperationId: op.clientOperationId });
          entityType = 'INCIDENT'; entityId = r.id; payloadOut = { id: r.id, incidentNumber: r.incidentNumber };
        }

        await this.db.mobileSyncReceipt.createMany({
          data: [{
            companyId: actor.companyId,
            driverId: actor.driverId,
            clientOperationId: op.clientOperationId,
            operationType: op.operationType,
            entityType,
            entityId: entityId || null,
            status: 'APPLIED',
            httpStatus: 200,
            responsePayload: payloadOut as Prisma.InputJsonValue
          }],
          skipDuplicates: true
        });
        results.push({ clientOperationId: op.clientOperationId, status: 'APPLIED', entityId });
      } catch (err: any) {
        // A database outage says nothing about the operation, so the device must keep it and retry
        if (isTransientDatabaseError(err)) throw err;
        const httpStatus = err instanceof HttpException ? err.getStatus() : 400;
        const status: 'CONFLICT' | 'REJECTED' = (httpStatus === 409 || httpStatus === 404) ? 'CONFLICT' : 'REJECTED';
        const msg = err instanceof Error ? err.message : 'Operation failed validation';
        await this.db.mobileSyncReceipt.createMany({
          data: [{
            companyId: actor.companyId,
            driverId: actor.driverId,
            clientOperationId: op.clientOperationId,
            operationType: op.operationType,
            status,
            httpStatus,
            message: msg.slice(0, 500)
          }],
          skipDuplicates: true
        });
        results.push({ clientOperationId: op.clientOperationId, status, message: msg });
      }
    }

    if (actor.sessionId) {
      await this.db.mobileDeviceSession.updateMany({ where: { sessionId: actor.sessionId }, data: { lastSyncAt: new Date(), lastSeenAt: new Date() } }).catch(() => {});
    }
    return { syncedAt: new Date().toISOString(), results };
  }

  // --- Admin Dashboard: Driver Application Management ---
  async adminOverview(actor: Actor) {
    requirePermission(actor, 'driver_app.manage');
    const bFilter = branchWhere(actor);
    const [drivers, sessions, acknowledgements, correctionRequests] = await Promise.all([
      this.db.driver.findMany({
        where: { companyId: actor.companyId, ...bFilter },
        include: {
          branch: { select: { id: true, code: true, name: true } },
          vehicle: { select: { id: true, registrationNumber: true, vehicleType: true } },
          mobileUser: { select: { id: true, email: true, phone: true, active: true, preferredLanguage: true } },
          mobileDeviceSessions: { where: { revokedAt: null }, orderBy: { lastSeenAt: 'desc' }, take: 3 }
        },
        orderBy: { name: 'asc' },
        take: 200
      }),
      this.db.mobileDeviceSession.findMany({
        where: { companyId: actor.companyId, driver: bFilter },
        include: { driver: { select: { id: true, code: true, name: true, phone: true } } },
        orderBy: { lastSeenAt: 'desc' },
        take: 100
      }),
      this.db.tripAssignmentAcknowledgement.findMany({
        where: { companyId: actor.companyId, trip: bFilter },
        include: {
          trip: { select: { id: true, tripNumber: true, originCity: true, destinationCity: true, status: true } },
          driver: { select: { id: true, code: true, name: true } }
        },
        orderBy: { respondedAt: 'desc' },
        take: 50
      }),
      this.db.driverProfileCorrectionRequest.findMany({
        where: { companyId: actor.companyId, driver: bFilter },
        include: { driver: { select: { id: true, code: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50
      })
    ]);

    return {
      summary: {
        totalDrivers: drivers.length,
        mobileEnabledDrivers: drivers.filter(d => d.mobileUser?.active).length,
        activeDeviceSessions: sessions.filter(s => !s.revokedAt).length,
        pendingCorrectionRequests: correctionRequests.filter(c => c.status === 'PENDING').length,
        recentRejections: acknowledgements.filter(a => a.status === 'REJECTED').length
      },
      drivers: drivers.map(d => ({
        id: d.id,
        code: d.code,
        name: d.name,
        phone: d.phone,
        status: d.status,
        active: d.active,
        branch: d.branch,
        vehicle: d.vehicle,
        mobileUser: d.mobileUser,
        lastSyncAt: d.mobileDeviceSessions[0]?.lastSyncAt || null,
        lastSeenAt: d.mobileDeviceSessions[0]?.lastSeenAt || null,
        activeSessionsCount: d.mobileDeviceSessions.length
      })),
      sessions,
      acknowledgements,
      correctionRequests
    };
  }

  async adminActivateDriver(driverId: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'driver_app.manage');
    checkUuid(driverId);
    const d = parse(adminActivateDriverSchema, body || {});
    const driver = await this.db.driver.findFirst({ where: { id: driverId, companyId: actor.companyId }, include: { mobileUser: true } });
    if (!driver) throw new NotFoundException('Driver not found');
    if (driver.branchId) requireBranch(actor, driver.branchId);
    if (!driver.active) throw new BadRequestException('Cannot activate mobile app access for an inactive driver');

    const email = (d.email || driver.mobileUser?.email || `${driver.code.toLowerCase().replace(/[^a-z0-9]/g, '')}.${driver.id.slice(0, 6)}@driver.webd3.local`).trim().toLowerCase();
    const phone = (d.phone || driver.phone).replace(/[\s-]/g, '');

    // Ensure company has the system Driver role
    let driverRole = await this.db.role.findFirst({ where: { companyId: actor.companyId, name: 'Driver' } });
    if (!driverRole) {
      driverRole = await this.db.role.create({
        data: { companyId: actor.companyId, name: 'Driver', permissions: defaults.Driver, system: true }
      });
    }

    const activationToken = newToken();
    const passwordHash = await bcrypt.hash(d.initialPassword || newToken(), 12);

    const user = await this.db.$transaction(async tx => {
      let u = driver.mobileUser;
      if (u) {
        u = await tx.user.update({
          where: { id: u.id },
          data: {
            active: true,
            phone,
            preferredLanguage: d.preferredLanguage,
            roleId: driverRole!.id,
            ...(d.initialPassword ? { passwordHash } : {})
          }
        });
      } else {
        const collision = await tx.user.findUnique({ where: { email } });
        if (collision) throw new ConflictException('Email is already associated with another user');
        u = await tx.user.create({
          data: {
            companyId: actor.companyId,
            email,
            phone,
            name: driver.name,
            passwordHash,
            roleId: driverRole!.id,
            driverId: driver.id,
            preferredLanguage: d.preferredLanguage,
            active: true
          }
        });
      }
      await tx.passwordReset.create({
        data: {
          companyId: actor.companyId,
          userId: u.id,
          tokenHash: hashToken(activationToken),
          expiresAt: new Date(Date.now() + 72 * 3600000)
        }
      });
      await tx.auditEvent.create({
        data: { companyId: actor.companyId, actorId: actor.id, action: 'DRIVER_MOBILE_ACTIVATED', entity: 'driver', entityId: driver.id, detail: { userId: u.id } }
      });
      return u;
    });

    await this.mail.sendPasswordReset(user.email, activationToken).catch(() => {});

    return {
      userId: user.id,
      driverId: driver.id,
      email: user.email,
      phone: user.phone,
      active: user.active,
      ...(process.env.NODE_ENV !== 'production' ? { activationToken } : {})
    };
  }

  async adminDeactivateDriver(driverId: string, actor: Actor) {
    requirePermission(actor, 'driver_app.manage');
    checkUuid(driverId);
    const driver = await this.db.driver.findFirst({ where: { id: driverId, companyId: actor.companyId }, include: { mobileUser: true } });
    if (!driver) throw new NotFoundException('Driver not found');
    if (driver.branchId) requireBranch(actor, driver.branchId);
    if (!driver.mobileUser) return { ok: true, message: 'Driver has no mobile account' };

    await this.db.$transaction(async tx => {
      await tx.user.update({ where: { id: driver.mobileUser!.id }, data: { active: false } });
      await tx.session.updateMany({ where: { userId: driver.mobileUser!.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.mobileDeviceSession.updateMany({ where: { driverId: driver.id, revokedAt: null }, data: { revokedAt: new Date(), pushToken: null } });
      await tx.auditEvent.create({
        data: { companyId: actor.companyId, actorId: actor.id, action: 'DRIVER_MOBILE_DEACTIVATED', entity: 'driver', entityId: driver.id }
      });
    });
    return { ok: true, driverId: driver.id, revokedAllSessions: true };
  }

  async adminRevokeSession(mobileSessionId: string, actor: Actor) {
    requirePermission(actor, 'driver_app.manage');
    checkUuid(mobileSessionId);
    const ms = await this.db.mobileDeviceSession.findFirst({ where: { id: mobileSessionId, companyId: actor.companyId }, include: { driver: true } });
    if (!ms) throw new NotFoundException('Mobile session not found');
    if (ms.driver.branchId) requireBranch(actor, ms.driver.branchId);
    await this.db.$transaction(async tx => {
      await tx.mobileDeviceSession.update({ where: { id: ms.id }, data: { revokedAt: new Date(), pushToken: null } });
      await tx.session.update({ where: { id: ms.sessionId }, data: { revokedAt: new Date() } });
    });
    return { ok: true, revokedSessionId: ms.id };
  }

  async adminReviewCorrection(requestId: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'driver_app.manage');
    checkUuid(requestId);
    const d = parse(reviewCorrectionSchema, body);
    const reqRow = await this.db.driverProfileCorrectionRequest.findFirst({ where: { id: requestId, companyId: actor.companyId }, include: { driver: true } });
    if (!reqRow) throw new NotFoundException();
    if (reqRow.driver.branchId) requireBranch(actor, reqRow.driver.branchId);
    if (reqRow.status !== 'PENDING') throw new BadRequestException('Correction request already reviewed');

    return this.db.$transaction(async tx => {
      const updated = await tx.driverProfileCorrectionRequest.update({
        where: { id: requestId },
        data: { status: d.status, reviewedById: actor.id, reviewedAt: new Date(), reviewNotes: d.reviewNotes || null }
      });
      if (d.status === 'APPROVED') {
        const updateData: Record<string, any> = {};
        if (reqRow.fieldName === 'licenceExpiry') {
          const parsed = new Date(reqRow.requestedValue);
          if (!Number.isNaN(parsed.getTime())) updateData.licenceExpiry = parsed;
        } else if (['name', 'phone', 'address', 'emergencyContact', 'licenceNumber'].includes(reqRow.fieldName)) {
          updateData[reqRow.fieldName] = reqRow.requestedValue;
        }
        if (Object.keys(updateData).length > 0) {
          await tx.driver.update({ where: { id: reqRow.driverId }, data: updateData });
        }
      }
      return updated;
    });
  }
}

@Controller('api/driver')
export class DriverAppController {
  constructor(@Inject(DriverAppService) private service: DriverAppService) {}

  @Post('auth/login') @HttpCode(200)
  login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.service.login(body, req, res); }

  @Post('auth/activate') @HttpCode(200)
  activate(@Body() body: unknown) { return this.service.activateAccount(body); }

  @Post('auth/refresh') @HttpCode(200)
  refresh(@Req() req: Request) { return this.service.refreshToken(req); }

  @Post('auth/logout') @HttpCode(200)
  logout(@Req() req: Request) { return this.service.logout(req); }

  @Post('devices/register')
  registerDevice(@Req() req: Request, @Body() body: unknown) { return this.service.registerDevice(req, body); }

  @Get('profile')
  profile(@Req() req: Request) { return this.service.getProfile(req); }

  @Patch('profile/language')
  language(@Req() req: Request, @Body() body: { preferredLanguage?: string }) { return this.service.updateLanguage(req, body); }

  @Post('profile/correction-requests')
  correction(@Req() req: Request, @Body() body: unknown) { return this.service.submitCorrectionRequest(req, body); }

  @Get('dashboard')
  dashboard(@Req() req: Request) { return this.service.dashboard(req); }

  @Get('trips')
  trips(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listTrips(req, q); }

  @Get('trips/:id')
  tripDetail(@Req() req: Request, @Param('id') id: string) { return this.service.getTripDetail(req, id); }

  @Post('trips/:id/acknowledge')
  ackTrip(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.acknowledgeTrip(req, id, body); }

  @Post('trips/:id/events')
  tripEvent(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.submitTripEvent(req, id, body); }

  @Post('trips/:id/locations/batch')
  locationsBatch(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.ingestLocationBatch(req, id, body); }

  @Post('trips/:id/loading-ack')
  loadingAck(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.submitLoadingAck(req, id, body); }

  @Post('trips/:id/deliveries')
  submitDelivery(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.submitDelivery(req, id, body); }

  @Post('documents')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }))
  uploadDoc(@Req() req: Request, @UploadedFile() file?: Express.Multer.File) { return this.service.uploadDocument(req, file); }

  @Get('documents/:id')
  downloadDoc(@Req() req: Request, @Param('id') id: string, @Res() res: Response) { return this.service.downloadDocument(req, id, res); }

  @Get('expenses')
  expenses(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listExpenses(req, q); }

  @Post('expenses')
  submitExpense(@Req() req: Request, @Body() body: unknown) { return this.service.submitExpense(req, body); }

  @Get('finance')
  finance(@Req() req: Request) { return this.service.getFinance(req); }

  @Post('advances/request')
  requestAdvance(@Req() req: Request, @Body() body: unknown) { return this.service.requestAdvance(req, body); }

  @Post('settlements/:id/respond')
  respondSettlement(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.respondToSettlement(req, id, body); }

  @Get('settlements/:id/pdf')
  settlementPdf(@Req() req: Request, @Param('id') id: string, @Res() res: Response) { return this.service.settlementPdf(req, id, res); }

  @Get('incidents')
  incidents(@Req() req: Request) { return this.service.listIncidents(req); }

  @Post('incidents')
  reportIncident(@Req() req: Request, @Body() body: unknown) { return this.service.reportIncident(req, body); }

  @Post('incidents/:id/follow-up')
  incidentFollowUp(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.addIncidentFollowUp(req, id, body); }

  @Get('notifications')
  notifications(@Req() req: Request) { return this.service.listNotifications(req); }

  @Patch('notifications/:id/read')
  markRead(@Req() req: Request, @Param('id') id: string) { return this.service.markNotificationRead(req, id); }

  @Post('notifications/read-all')
  markAllRead(@Req() req: Request) { return this.service.markAllNotificationsRead(req); }

  @Post('sync/batch')
  syncBatch(@Req() req: Request, @Body() body: unknown) { return this.service.syncBatch(req, body); }
}

@Controller('api/admin/driver-app')
export class AdminDriverAppController {
  constructor(@Inject(DriverAppService) private service: DriverAppService, @Inject(Db) private db: Db) {}

  @Get('overview')
  async overview(@Req() req: Request) { return this.service.adminOverview(await actorFromRequest(this.db, req)); }

  @Post('drivers/:driverId/activate')
  async activate(@Req() req: Request, @Param('driverId') driverId: string, @Body() body: unknown) {
    return this.service.adminActivateDriver(driverId, body, await actorFromRequest(this.db, req));
  }

  @Patch('drivers/:driverId/deactivate')
  async deactivate(@Req() req: Request, @Param('driverId') driverId: string) {
    return this.service.adminDeactivateDriver(driverId, await actorFromRequest(this.db, req));
  }

  @Post('sessions/:sessionId/revoke')
  async revoke(@Req() req: Request, @Param('sessionId') sessionId: string) {
    return this.service.adminRevokeSession(sessionId, await actorFromRequest(this.db, req));
  }

  @Patch('correction-requests/:id')
  async reviewCorrection(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    return this.service.adminReviewCorrection(id, body, await actorFromRequest(this.db, req));
  }
}
