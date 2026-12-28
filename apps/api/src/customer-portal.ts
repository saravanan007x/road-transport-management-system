import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, defaults, extractSessionToken, hashToken, newToken, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { calculateFreight, formatMoney, toMicros } from './pricing';
import { getStorageProvider, sanitizeFilename, scanUploadedBuffer, sha256Hex, validateDocumentFile } from './storage';
import { recordAuthFailure, recordAuthLockout, recordQuarantinedUpload } from './logger';
import { inTransaction, lockRows } from './idempotency';
import { MailService } from './mail';
import { PaymentsService } from './payments';
import { calculateOnTimeDelivery } from './analytics';
import { generateDeliveryAcknowledgementPdf, generateInvoicePdf, generateLorryReceiptPdf, generateQuotationPdf, generateReportPdf } from './pdf';

export const CUSTOMER_ROLE_NAMES = [
  'Customer Administrator',
  'Customer Booking Operator',
  'Customer Shipment Viewer',
  'Customer Finance User',
  'Customer Auditor'
] as const;

export const CUSTOMER_ALLOWED_DOC_TYPES = new Set([
  'QUOTATION',
  'BOOKING_CONFIRMATION',
  'LR',
  'POD',
  'DELIVERY_ACK',
  'INVOICE',
  'CREDIT_NOTE',
  'DEBIT_NOTE',
  'RECEIPT',
  'CUSTOMER_STATEMENT',
  'CUSTOMER_PO',
  'CUSTOMER_INVOICE',
  'PACKING_LIST',
  'EWAY_BILL',
  'CUSTOMER_SUPPORT',
  'PAYMENT_PROOF'
]);

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 1000) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,3})?$/), z.number().nonnegative()]);
const dt = z.string().datetime({ offset: true });

const DUMMY_HASH = bcrypt.hashSync('customer-portal-timing-equalize-2026!', 10);
const customerLockMap = new Map<string, number[]>();
const publicTrackRateMap = new Map<string, number[]>();
const LOCK_WINDOW_MS = 15 * 60 * 1000;
const PUBLIC_TRACK_WINDOW_MS = 60 * 1000;

export function clearCustomerPortalRateLimits() {
  customerLockMap.clear();
  publicTrackRateMap.clear();
}

export function sanitizeCsvCell(value: unknown): string {
  const raw = value == null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function isCustomerVisibleDocument(doc: {
  type: string;
  quarantined?: boolean;
  scanStatus?: string;
  archivedAt?: Date | null;
  customerId?: string | null;
  booking?: { customerId: string } | null;
  consignment?: { customerId: string } | null;
  quotation?: { customerId: string } | null;
  invoice?: { customerId: string } | null;
}, customerId: string): boolean {
  if (doc.quarantined || doc.archivedAt) return false;
  if (doc.scanStatus && ['INFECTED', 'SCAN_FAILED', 'PENDING_SCAN'].includes(doc.scanStatus)) return false;
  if (!CUSTOMER_ALLOWED_DOC_TYPES.has(doc.type)) return false;
  const ownerCustomerId = doc.customerId || doc.booking?.customerId || doc.consignment?.customerId || doc.quotation?.customerId || doc.invoice?.customerId;
  return ownerCustomerId === customerId;
}

export function validateQuotationAcceptance(q: {
  status: string;
  validUntil: Date;
  versionNumber: number;
  booking?: { id: string } | null;
}, expectedVersion?: number): void {
  if (q.booking) throw new ConflictException('Quotation has already been converted into a booking');
  if (!['APPROVED', 'SENT'].includes(q.status)) {
    throw new BadRequestException(`Quotation in status ${q.status} cannot be accepted`);
  }
  if (new Date(q.validUntil).getTime() < Date.now()) {
    throw new BadRequestException('Quotation has expired and requires transporter revision');
  }
  if (expectedVersion !== undefined && expectedVersion !== q.versionNumber) {
    throw new ConflictException(`Quotation version mismatch (current version is ${q.versionNumber}). Please review the latest version.`);
  }
}

export type CustomerVisibilityPolicy = {
  showDriverContact?: boolean;
  showExactGps?: boolean;
  allowPublicTrackingShare?: boolean;
};

export function parseVisibilityPolicy(raw: unknown): CustomerVisibilityPolicy {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    showDriverContact: obj.showDriverContact === true,
    showExactGps: obj.showExactGps !== false,
    allowPublicTrackingShare: obj.allowPublicTrackingShare !== false
  };
}

export function buildCustomerTrackingDto(params: {
  consignment: any;
  trip?: any | null;
  events: any[];
  deliveries: any[];
  policy: CustomerVisibilityPolicy;
}) {
  const { consignment, trip, events, deliveries, policy } = params;
  const latestEvent = events[0] || null;
  const latestGpsEvent = events.find(e => e.source === 'DRIVER_APP_GPS' || e.source === 'GPS_WEBHOOK') || null;
  const isGpsStale = latestGpsEvent ? Date.now() - new Date(latestGpsEvent.reportedAt || latestGpsEvent.recordedAt).getTime() > 30 * 60 * 1000 : false;
  // Strictly exclude other customers' PTL stops, consignments, internal costs, and driver personal data unless permitted
  const timeline = events
    .filter(e => !e.consignmentId || e.consignmentId === consignment.id)
    .map(e => ({
      id: e.id,
      status: e.status,
      location: e.location,
      source: e.source || 'MANUAL',
      latitude: policy.showExactGps && e.latitude != null ? Number(e.latitude) : null,
      longitude: policy.showExactGps && e.longitude != null ? Number(e.longitude) : null,
      remarks: e.remarks || null,
      eventTime: e.reportedAt || e.recordedAt,
      isLiveGps: e.source === 'DRIVER_APP_GPS' || e.source === 'GPS_WEBHOOK'
    }));

  return {
    consignmentId: consignment.id,
    consignmentNumber: consignment.consignmentNumber,
    bookingId: consignment.bookingId,
    bookingNumber: consignment.booking?.bookingNumber || null,
    status: consignment.status,
    originCity: consignment.originCity,
    originAddress: consignment.originAddress,
    destinationCity: consignment.destinationCity,
    destinationAddress: consignment.destinationAddress,
    goodsDescription: consignment.goodsDescription,
    packageCount: consignment.packageCount,
    actualWeight: Number(consignment.actualWeight),
    chargeableWeight: Number(consignment.chargeableWeight),
    customerInvoiceNumber: consignment.customerInvoiceNumber || null,
    ewayBillNumber: consignment.ewayBillNumber || null,
    scheduledPickupDate: consignment.booking?.scheduledPickupDate || null,
    expectedDeliveryDate: consignment.booking?.expectedDeliveryDate || null,
    lorryReceipts: (consignment.lorryReceipts || [])
      .filter((lr: any) => lr.status === 'ISSUED')
      .map((lr: any) => ({ id: lr.id, lrNumber: lr.lrNumber, terminology: lr.terminology, lrDate: lr.lrDate, status: lr.status })),
    tripSummary: trip ? {
      tripNumber: trip.tripNumber,
      status: trip.status,
      vehicleRegistration: trip.vehicle?.registrationNumber || null,
      vehicleType: trip.vehicle?.vehicleType || null,
      driverName: policy.showDriverContact ? (trip.driver?.name || null) : null,
      driverPhone: policy.showDriverContact ? (trip.driver?.phone || null) : null,
      plannedDeparture: trip.plannedDeparture || null,
      actualDeparture: trip.actualDeparture || null,
      plannedArrival: trip.plannedArrival || null
    } : null,
    currentLocation: latestEvent?.location || null,
    currentLocationSource: latestEvent?.source || null,
    lastUpdatedAt: latestEvent?.reportedAt || latestEvent?.recordedAt || consignment.updatedAt,
    isGpsStale,
    timeline,
    deliveries: deliveries.map(d => ({
      id: d.id,
      deliveryNumber: d.deliveryNumber,
      status: d.outcome,
      deliveredPackages: d.acceptedPackages,
      damagedPackages: d.damagedPackages,
      shortagePackages: d.shortagePackages,
      recipientName: d.recipientName,
      deliveredAt: d.deliveredAt || d.unloadingAt || d.arrivalAt || d.createdAt,
      podStatus: d.podStatus,
      podVerified: d.podStatus === 'VERIFIED'
    }))
  };
}

export function buildPublicTrackingDto(params: {
  companyName: string;
  consignment: any;
  events: any[];
  deliveries: any[];
}) {
  const { companyName, consignment, events, deliveries } = params;
  const filtered = events.filter(e => !e.consignmentId || e.consignmentId === consignment.id);
  const latest = filtered[0] || null;
  const delivered = deliveries.find(d => ['DELIVERED', 'PARTIALLY_DELIVERED'].includes(d.outcome));
  // Minimal non-sensitive tracking payload: NO financials, NO street addresses, NO contact phones, NO driver PII, NO POD signatures
  return {
    transporterName: companyName,
    consignmentNumber: consignment.consignmentNumber,
    originCity: consignment.originCity,
    destinationCity: consignment.destinationCity,
    status: consignment.status,
    packageCount: consignment.packageCount,
    expectedDeliveryDate: consignment.booking?.expectedDeliveryDate || null,
    deliveredAt: delivered?.deliveredAt || delivered?.unloadingAt || delivered?.arrivalAt || null,
    currentLocation: latest?.location || null,
    currentLocationSource: latest?.source || null,
    lastUpdatedAt: latest?.reportedAt || latest?.recordedAt || consignment.updatedAt,
    milestones: filtered.slice(0, 15).map(e => ({
      status: e.status,
      location: e.location,
      source: e.source || 'MANUAL',
      eventTime: e.reportedAt || e.recordedAt
    }))
  };
}

export function parseBulkBookingCsv(csvText: string): {
  rows: Array<{
    rowNumber: number;
    valid: boolean;
    errors: string[];
    data: {
      pickupCity: string;
      pickupAddress: string;
      deliveryCity: string;
      deliveryAddress: string;
      serviceCategory: string;
      loadType: string;
      goodsDescription: string;
      packageCount: number;
      actualWeight: number;
      customerPoNumber?: string;
    };
  }>;
  validCount: number;
  errorCount: number;
} {
  const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) {
    throw new BadRequestException('CSV must contain a header row and at least one shipment row');
  }
  const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, '').toLowerCase());
  const idx = (name: string) => headers.indexOf(name);
  const requiredHeaders = ['pickup_city', 'pickup_address', 'delivery_city', 'delivery_address', 'goods_description', 'package_count', 'actual_weight'];
  const missing = requiredHeaders.filter(h => idx(h) === -1);
  if (missing.length) throw new BadRequestException(`Missing required CSV columns: ${missing.join(', ')}`);

  const rows = lines.slice(1, 101).map((line, i) => {
    const cols = line.split(',').map(c => c.trim().replace(/^"|"$/g, ''));
    const get = (name: string) => {
      const p = idx(name);
      return p >= 0 ? (cols[p] || '').trim() : '';
    };
    const errors: string[] = [];
    const pickupCity = get('pickup_city');
    const pickupAddress = get('pickup_address');
    const deliveryCity = get('delivery_city');
    const deliveryAddress = get('delivery_address');
    const goodsDescription = get('goods_description');
    const packageCount = Number(get('package_count'));
    const actualWeight = Number(get('actual_weight'));
    const serviceCategory = (get('service_category') || 'FTL').toUpperCase();
    const loadType = (get('load_type') || (serviceCategory === 'PTL' ? 'PTL' : 'FTL')).toUpperCase();
    const customerPoNumber = get('customer_po') || undefined;

    if (!pickupCity) errors.push('pickup_city is required');
    if (!pickupAddress) errors.push('pickup_address is required');
    if (!deliveryCity) errors.push('delivery_city is required');
    if (!deliveryAddress) errors.push('delivery_address is required');
    if (!goodsDescription) errors.push('goods_description is required');
    if (!Number.isInteger(packageCount) || packageCount < 1) errors.push('package_count must be a positive integer');
    if (!Number.isFinite(actualWeight) || actualWeight <= 0) errors.push('actual_weight must be greater than 0');
    if (!['FTL', 'PTL', 'EXPRESS', 'PARCEL', 'CONTRACT'].includes(serviceCategory)) errors.push('Invalid service_category');
    if (!['FTL', 'PTL'].includes(loadType)) errors.push('load_type must be FTL or PTL');

    return {
      rowNumber: i + 2,
      valid: errors.length === 0,
      errors,
      data: {
        pickupCity,
        pickupAddress,
        deliveryCity,
        deliveryAddress,
        serviceCategory,
        loadType,
        goodsDescription,
        packageCount: Number.isFinite(packageCount) ? packageCount : 1,
        actualWeight: Number.isFinite(actualWeight) ? actualWeight : 0,
        customerPoNumber
      }
    };
  });

  const validCount = rows.filter(r => r.valid).length;
  return { rows, validCount, errorCount: rows.length - validCount };
}

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

const customerLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200)
});

const customerActivateSchema = z.object({
  token: text(128),
  password: z.string().min(12).max(200)
});

const forgotSchema = z.object({ email: z.string().email() });
const resetSchema = z.object({ token: text(128), password: z.string().min(12).max(200) });

const customerUserCreateSchema = z.object({
  name: text(120),
  email: z.string().email(),
  phone: opt(30),
  roleName: z.enum(CUSTOMER_ROLE_NAMES),
  initialPassword: z.string().min(12).max(200).optional(),
  customerLocationIds: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  preferredLanguage: z.enum(['en', 'ta']).default('en')
});

const customerUserPatchSchema = z.object({
  active: z.boolean().optional(),
  roleName: z.enum(CUSTOMER_ROLE_NAMES).optional(),
  customerLocationIds: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  preferredLanguage: z.enum(['en', 'ta']).optional()
});

const savedAddressSchema = z.object({
  label: text(120),
  addressType: z.enum(['PICKUP', 'DELIVERY', 'BOTH']).default('BOTH'),
  line1: text(300),
  line2: opt(200),
  city: text(100),
  state: text(100),
  pinCode: text(20),
  contactName: opt(120),
  contactPhone: opt(30),
  gstin: opt(20),
  isDefault: z.boolean().default(false)
});

const shipmentTemplateSchema = z.object({
  name: text(120),
  serviceType: z.enum(['FTL', 'PTL', 'EXPRESS', 'PARCEL', 'CONTRACT']).default('FTL'),
  loadType: z.enum(['FTL', 'PTL']).default('FTL'),
  pickupAddress: text(500),
  pickupCity: text(100),
  deliveryAddress: text(500),
  deliveryCity: text(100),
  requiredVehicleType: opt(100),
  goodsCategory: opt(100),
  cargoDescription: opt(500),
  defaultPackageCount: z.number().int().min(1).default(1),
  defaultWeight: num.nullish(),
  specialInstructions: opt(1000)
});

const enquiryItemSchema = z.object({
  description: text(300),
  goodsCategory: opt(100),
  packagingType: opt(100),
  packageCount: z.number().int().min(1).default(1),
  actualWeight: num,
  chargeableWeight: num.optional(),
  dimensions: opt(100),
  declaredValue: num.nullish()
});

const createEnquirySchema = z.object({
  pickupAddress: text(500),
  pickupCity: text(100),
  pickupState: opt(100),
  pickupPinCode: opt(20),
  deliveryAddress: text(500),
  deliveryCity: text(100),
  deliveryState: opt(100),
  deliveryPinCode: opt(20),
  expectedPickupDate: dt.nullish(),
  expectedDeliveryDate: dt.nullish(),
  serviceType: z.enum(['FTL', 'PTL', 'EXPRESS', 'PARCEL', 'CONTRACT']).default('FTL'),
  loadType: z.enum(['FTL', 'PTL']).default('FTL'),
  requiredVehicleType: opt(100),
  specialHandling: opt(500),
  customerNotes: opt(2000),
  items: z.array(enquiryItemSchema).min(1).max(50)
});

const estimateSchema = z.object({
  originCity: text(100),
  destinationCity: text(100),
  loadType: z.enum(['FTL', 'PTL']).default('FTL'),
  requiredVehicleType: opt(100),
  actualWeight: num,
  chargeableWeight: num.optional(),
  packageCount: z.number().int().min(1).default(1),
  distanceKm: num.nullish(),
  stopsCount: z.number().int().min(0).default(0)
});

const respondQuotationSchema = z.object({
  action: z.enum(['ACCEPT', 'REJECT', 'CLARIFICATION', 'REVISION_REQUEST']),
  versionNumber: z.number().int().min(1).optional(),
  note: opt(1000)
});

const createCustomerBookingSchema = z.object({
  quotationId: z.string().uuid().nullish(),
  contractId: z.string().uuid().nullish(),
  submitImmediately: z.boolean().default(true),
  customerPoNumber: opt(80),
  serviceCategory: z.enum(['FTL', 'PTL', 'EXPRESS', 'PARCEL', 'CONTRACT']).default('FTL'),
  loadType: z.enum(['FTL', 'PTL']).default('FTL'),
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
  specialInstructions: opt(2000),
  consignments: z.array(z.object({
    consignorName: text(160),
    consignorAddress: text(500),
    consigneeName: text(160),
    consigneeAddress: text(500),
    goodsDescription: text(300),
    packagingType: opt(100),
    packageCount: z.number().int().min(1).default(1),
    actualWeight: num,
    chargeableWeight: num.optional(),
    declaredValue: num.nullish(),
    customerInvoiceNumber: opt(80),
    ewayBillNumber: opt(60),
    freightPaymentMode: z.enum(['PAID', 'TO_PAY', 'TO_BE_BILLED']).default('TO_BE_BILLED')
  })).min(1).max(20)
});

const changeRequestSchema = z.object({
  requestType: z.enum(['AMENDMENT', 'CANCELLATION']),
  requestedChanges: z.record(z.string(), z.unknown()).default({}),
  reason: text(1000)
});

const shareLinkSchema = z.object({
  label: opt(120),
  expiresInHours: z.number().int().min(1).max(720).default(72)
});

const paymentReportSchema = z.object({
  invoiceId: z.string().uuid().nullish(),
  amount: z.union([z.string().regex(/^\d{1,14}(\.\d{1,2})?$/), z.number().positive()]),
  paymentDate: dt,
  paymentMethod: z.enum(['BANK_TRANSFER', 'NEFT_RTGS', 'UPI', 'CHEQUE', 'CASH']).default('BANK_TRANSFER'),
  paymentReference: text(100),
  bankOrUpiInfo: opt(200),
  notes: opt(1000),
  documentId: z.string().uuid().nullish()
});

const createTicketSchema = z.object({
  category: z.enum(['SHIPMENT_DELAY', 'DAMAGE_OR_SHORTAGE', 'POD_REQUEST', 'BILLING_DISPUTE', 'BOOKING_HELP', 'ACCOUNT_ACCESS', 'OTHER']),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
  subject: text(200),
  message: text(2000),
  bookingId: z.string().uuid().nullish(),
  consignmentId: z.string().uuid().nullish(),
  quotationId: z.string().uuid().nullish(),
  invoiceId: z.string().uuid().nullish(),
  deliveryId: z.string().uuid().nullish(),
  documentId: z.string().uuid().nullish()
});

const ticketMessageSchema = z.object({
  body: text(2000),
  documentId: z.string().uuid().nullish(),
  isInternalNote: z.boolean().optional()
});

const profileCorrectionSchema = z.object({
  fieldName: z.enum(['legalName', 'displayName', 'gstin', 'phone', 'email', 'paymentTerms', 'billingAddress']),
  requestedValue: text(400),
  reason: opt(500)
});

const adminEnablePortalSchema = z.object({
  portalEnabled: z.boolean(),
  portalVisibilityPolicy: z.object({
    showDriverContact: z.boolean().optional(),
    showExactGps: z.boolean().optional(),
    allowPublicTrackingShare: z.boolean().optional()
  }).optional()
});

const adminReviewBookingSchema = z.object({
  decision: z.enum(['CONFIRM', 'HOLD', 'REJECT']),
  reason: opt(500)
});

const adminReviewChangeSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  reviewNotes: opt(500)
});

const adminVerifyPaymentSchema = z.object({
  status: z.enum(['VERIFIED', 'REJECTED']),
  cashBankAccountId: z.string().uuid().optional(),
  verificationNotes: opt(500)
});

const adminTicketStatusSchema = z.object({
  status: z.enum(['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'RESOLVED', 'CLOSED']),
  assignedToUserId: z.string().uuid().nullish()
});

@Injectable()
export class CustomerPortalService {
  constructor(
    @Inject(Db) private db: Db,
    @Inject(MailService) private mail: MailService,
    @Inject(PaymentsService) private payments: PaymentsService
  ) {}

  private setCookie(res: Response, token: string) {
    res.cookie('sid', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/'
    });
  }

  requireCustomerActor(actor: Actor, permission?: string): Actor & { customerId: string } {
    if (!actor.companyId || !actor.customerId || !actor.permissions.includes('customer_portal.access')) {
      throw new ForbiddenException('Customer portal access required');
    }
    if (permission && !actor.permissions.includes(permission)) {
      throw new ForbiddenException('Permission denied');
    }
    return actor as Actor & { customerId: string };
  }

  private async ensureCustomerRole(companyId: string, roleName: (typeof CUSTOMER_ROLE_NAMES)[number]) {
    let role = await this.db.role.findFirst({ where: { companyId, name: roleName } });
    if (!role) {
      role = await this.db.role.create({
        data: { companyId, name: roleName, permissions: defaults[roleName] || ['customer_portal.access'], system: true }
      });
    }
    return role;
  }

  private async notifyTransporterOffice(companyId: string, branchId: string | null | undefined, title: string, body: string, entityType: string, entityId: string) {
    const admins = await this.db.user.findMany({
      where: {
        companyId,
        active: true,
        customerId: null,
        driverId: null,
        role: { name: { in: ['Owner', 'Administrator', 'Branch Manager', 'Booking Operator', 'Finance Manager', 'Transport Manager'] } }
      },
      select: { id: true },
      take: 10
    });
    if (!admins.length) return;
    await this.db.inAppNotification.createMany({
      data: admins.map(a => ({
        companyId,
        branchId: branchId || null,
        userId: a.id,
        eventType: 'CUSTOMER_PORTAL_ACTIVITY',
        title,
        message: body,
        severity: 'INFO',
        entityType,
        entityId
      }))
    });
  }

  private async notifyCustomerUsers(companyId: string, customerId: string, title: string, body: string, entityType: string, entityId: string) {
    const users = await this.db.user.findMany({
      where: { companyId, customerId, active: true },
      select: { id: true },
      take: 25
    });
    if (!users.length) return;
    await this.db.inAppNotification.createMany({
      data: users.map(u => ({
        companyId,
        userId: u.id,
        eventType: 'CUSTOMER_PORTAL_UPDATE',
        title,
        message: body,
        severity: 'INFO',
        entityType,
        entityId
      }))
    });
  }

  // ==================== MODULE 36: AUTH & ACCOUNT MANAGEMENT ====================

  async login(body: unknown, req: Request, res: Response) {
    const d = parse(customerLoginSchema, body);
    const key = d.email.toLowerCase();
    const now = Date.now();
    const attempts = (customerLockMap.get(key) || []).filter(t => now - t < LOCK_WINDOW_MS);
    if (attempts.length >= 5) {
      recordAuthLockout();
      throw new HttpException('Too many failed sign-in attempts. Please wait 15 minutes.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const user = await this.db.user.findUnique({
      where: { email: key },
      include: { role: true, company: true, customer: true }
    });
    const ok = await bcrypt.compare(d.password, user?.passwordHash || DUMMY_HASH);
    if (!user || !ok || !user.active || !user.customerId || !user.customer || !user.customer.active || !user.customer.portalEnabled || (user.company && !user.company.active)) {
      attempts.push(now);
      customerLockMap.set(key, attempts);
      recordAuthFailure();
      throw new UnauthorizedException('Invalid credentials or customer portal access is disabled');
    }
    customerLockMap.delete(key);

    const token = newToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await this.db.session.create({
      data: {
        companyId: user.companyId,
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt,
        ip: req.ip,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 200)
      }
    });
    this.setCookie(res, token);
    if (user.companyId) {
      await this.db.auditEvent.create({
        data: { companyId: user.companyId, actorId: user.id, action: 'customer_portal.login', entity: 'customer', entityId: user.customerId, detail: { email: user.email } }
      });
    }
    return {
      accessToken: token,
      expiresAt,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        roleName: user.role?.name,
        permissions: user.role?.permissions || [],
        preferredLanguage: user.preferredLanguage,
        customerId: user.customerId,
        customerName: user.customer.displayName,
        companyName: user.company?.name || ''
      }
    };
  }

  async activate(body: unknown) {
    const d = parse(customerActivateSchema, body);
    const reset = await this.db.passwordReset.findUnique({
      where: { tokenHash: hashToken(d.token) },
      include: { user: { include: { customer: true } } }
    });
    if (!reset || reset.usedAt || reset.expiresAt <= new Date() || !reset.user.customerId) {
      throw new BadRequestException('Invalid or expired activation token');
    }
    const passwordHash = await bcrypt.hash(d.password, 12);
    await this.db.$transaction([
      this.db.user.update({ where: { id: reset.userId }, data: { passwordHash, active: true } }),
      this.db.passwordReset.update({ where: { id: reset.id }, data: { usedAt: new Date() } }),
      this.db.session.updateMany({ where: { userId: reset.userId, revokedAt: null }, data: { revokedAt: new Date() } })
    ]);
    return { ok: true, message: 'Customer portal account activated. You may now sign in.' };
  }

  async forgotPassword(body: unknown) {
    const d = parse(forgotSchema, body);
    const user = await this.db.user.findUnique({ where: { email: d.email.toLowerCase() } });
    let developmentResetToken: string | undefined;
    if (user && user.active && user.customerId) {
      const token = newToken();
      await this.db.passwordReset.create({
        data: { companyId: user.companyId, userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 60 * 60 * 1000) }
      });
      await this.mail.sendPasswordReset(user.email, token).catch(() => undefined);
      if (process.env.NODE_ENV !== 'production') developmentResetToken = token;
    }
    return {
      ok: true,
      message: 'If an active customer portal account exists for this email, password reset instructions have been issued.',
      ...(developmentResetToken ? { developmentResetToken } : {})
    };
  }

  async resetPassword(body: unknown) {
    const d = parse(resetSchema, body);
    const reset = await this.db.passwordReset.findUnique({
      where: { tokenHash: hashToken(d.token) },
      include: { user: true }
    });
    if (!reset || reset.usedAt || reset.expiresAt <= new Date() || !reset.user.customerId) {
      throw new BadRequestException('Invalid or expired reset token');
    }
    const passwordHash = await bcrypt.hash(d.password, 12);
    await this.db.$transaction([
      this.db.user.update({ where: { id: reset.userId }, data: { passwordHash } }),
      this.db.passwordReset.update({ where: { id: reset.id }, data: { usedAt: new Date() } }),
      this.db.session.updateMany({ where: { userId: reset.userId, revokedAt: null }, data: { revokedAt: new Date() } })
    ]);
    return { ok: true };
  }

  async logout(req: Request, res: Response) {
    const token = extractSessionToken(req);
    if (token) {
      await this.db.session.updateMany({ where: { tokenHash: hashToken(token), revokedAt: null }, data: { revokedAt: new Date() } });
    }
    res.clearCookie('sid', { path: '/' });
    return { ok: true };
  }

  async me(actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    const user = await this.db.user.findUnique({
      where: { id: ca.id },
      include: { customer: true, company: { select: { id: true, name: true, phone: true, email: true, currency: true, timezone: true } } }
    });
    if (!user || !user.customer) throw new UnauthorizedException();
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      roleName: ca.roleName,
      permissions: ca.permissions,
      preferredLanguage: user.preferredLanguage,
      customerLocationIds: user.customerLocationIds,
      customer: {
        id: user.customer.id,
        code: user.customer.code,
        legalName: user.customer.legalName,
        displayName: user.customer.displayName,
        category: user.customer.category,
        gstin: user.customer.gstin,
        portalVisibilityPolicy: parseVisibilityPolicy(user.customer.portalVisibilityPolicy)
      },
      company: user.company
    };
  }

  async getProfile(actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    const [customer, savedAddresses, contracts, corrections] = await Promise.all([
      this.db.customer.findFirst({
        where: { id: ca.customerId, companyId: ca.companyId },
        include: { contacts: true, addresses: true }
      }),
      this.db.customerSavedAddress.findMany({ where: { companyId: ca.companyId, customerId: ca.customerId, active: true }, orderBy: { createdAt: 'desc' } }),
      this.db.freightContract.findMany({
        where: { companyId: ca.companyId, customerId: ca.customerId, side: 'SELLING', active: true, approvalStatus: 'APPROVED' },
        select: { id: true, contractNumber: true, title: true, effectiveFrom: true, effectiveTo: true, paymentTerms: true, billingConditions: true }
      }),
      this.db.customerProfileCorrectionRequest.findMany({
        where: { companyId: ca.companyId, customerId: ca.customerId },
        orderBy: { createdAt: 'desc' },
        take: 20
      })
    ]);
    if (!customer) throw new NotFoundException();
    return {
      organization: {
        id: customer.id,
        code: customer.code,
        legalName: customer.legalName,
        displayName: customer.displayName,
        category: customer.category,
        gstin: customer.gstin,
        phone: customer.phone,
        email: customer.email,
        paymentTerms: customer.paymentTerms,
        creditDays: customer.creditDays,
        contacts: customer.contacts,
        addresses: customer.addresses,
        portalVisibilityPolicy: parseVisibilityPolicy(customer.portalVisibilityPolicy)
      },
      savedAddresses,
      activeContracts: contracts,
      correctionRequests: corrections
    };
  }

  async requestProfileCorrection(body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    const d = parse(profileCorrectionSchema, body);
    const customer = await this.db.customer.findFirst({ where: { id: ca.customerId, companyId: ca.companyId } });
    if (!customer) throw new NotFoundException();
    const currentMap: Record<string, string | null | undefined> = {
      legalName: customer.legalName,
      displayName: customer.displayName,
      gstin: customer.gstin,
      phone: customer.phone,
      email: customer.email,
      paymentTerms: customer.paymentTerms,
      billingAddress: null
    };
    const reqRow = await this.db.customerProfileCorrectionRequest.create({
      data: {
        companyId: ca.companyId,
        customerId: ca.customerId,
        requestedByUserId: ca.id,
        fieldName: d.fieldName,
        currentValue: currentMap[d.fieldName] || null,
        requestedValue: d.requestedValue,
        reason: d.reason || null
      }
    });
    await this.notifyTransporterOffice(ca.companyId, customer.branchId, `Profile correction requested: ${customer.displayName}`, `Field ${d.fieldName} requested update to ${d.requestedValue}`, 'customer_profile_correction', reqRow.id);
    return reqRow;
  }

  async listCustomerUsers(actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.users');
    const items = await this.db.user.findMany({
      where: { companyId: ca.companyId, customerId: ca.customerId },
      select: { id: true, name: true, email: true, phone: true, active: true, preferredLanguage: true, customerLocationIds: true, createdAt: true, role: { select: { name: true } } },
      orderBy: { createdAt: 'desc' }
    });
    return { items };
  }

  async createCustomerUser(body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.users');
    const d = parse(customerUserCreateSchema, body);
    return this.inviteCustomerUserInternal(ca.companyId, ca.customerId, d, ca.id);
  }

  async patchCustomerUser(userId: string, body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.users');
    checkUuid(userId);
    const d = parse(customerUserPatchSchema, body);
    const target = await this.db.user.findFirst({ where: { id: userId, companyId: ca.companyId, customerId: ca.customerId } });
    if (!target) throw new NotFoundException();
    if (target.id === ca.id && d.active === false) throw new BadRequestException('You cannot deactivate your own account');
    const data: Prisma.UserUpdateInput = {};
    if (d.active !== undefined) data.active = d.active;
    if (d.customerLocationIds !== undefined) data.customerLocationIds = d.customerLocationIds;
    if (d.preferredLanguage !== undefined) data.preferredLanguage = d.preferredLanguage;
    if (d.roleName) {
      const role = await this.ensureCustomerRole(ca.companyId, d.roleName);
      data.role = { connect: { id: role.id } };
    }
    const updated = await this.db.user.update({ where: { id: target.id }, data, select: { id: true, name: true, email: true, active: true, preferredLanguage: true, customerLocationIds: true, role: { select: { name: true } } } });
    if (d.active === false) {
      await this.db.session.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    return updated;
  }

  async updateLanguage(language: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    if (!['en', 'ta'].includes(language)) throw new BadRequestException('Unsupported language');
    await this.db.user.update({ where: { id: ca.id }, data: { preferredLanguage: language } });
    return { preferredLanguage: language };
  }

  // Saved addresses & templates
  async listSavedAddresses(actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    const items = await this.db.customerSavedAddress.findMany({ where: { companyId: ca.companyId, customerId: ca.customerId, active: true }, orderBy: { createdAt: 'desc' } });
    return { items };
  }

  async createSavedAddress(body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    const d = parse(savedAddressSchema, body);
    return this.db.customerSavedAddress.create({ data: { ...d, companyId: ca.companyId, customerId: ca.customerId } });
  }

  async deleteSavedAddress(id: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    checkUuid(id);
    const existing = await this.db.customerSavedAddress.findFirst({ where: { id, companyId: ca.companyId, customerId: ca.customerId } });
    if (!existing) throw new NotFoundException();
    await this.db.customerSavedAddress.update({ where: { id }, data: { active: false } });
    return { ok: true };
  }

  async listTemplates(actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    const items = await this.db.customerShipmentTemplate.findMany({ where: { companyId: ca.companyId, customerId: ca.customerId, active: true }, orderBy: { createdAt: 'desc' } });
    return { items };
  }

  async createTemplate(body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    const d = parse(shipmentTemplateSchema, body);
    return this.db.customerShipmentTemplate.create({
      data: {
        ...d,
        defaultWeight: d.defaultWeight != null ? String(d.defaultWeight) : null,
        companyId: ca.companyId,
        customerId: ca.customerId,
        createdById: ca.id
      }
    });
  }

  async deleteTemplate(id: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    checkUuid(id);
    const existing = await this.db.customerShipmentTemplate.findFirst({ where: { id, companyId: ca.companyId, customerId: ca.customerId } });
    if (!existing) throw new NotFoundException();
    await this.db.customerShipmentTemplate.update({ where: { id }, data: { active: false } });
    return { ok: true };
  }

  // ==================== MODULE 37: CUSTOMER DASHBOARD ====================

  async dashboard(actor: Actor, query: Record<string, string>) {
    const ca = this.requireCustomerActor(actor);
    const dateFilter: Prisma.DateTimeFilter = {};
    if (query.from) dateFilter.gte = new Date(query.from);
    if (query.to) dateFilter.lte = new Date(query.to);
    const hasDate = Boolean(query.from || query.to);
    const baseWhere = { companyId: ca.companyId, customerId: ca.customerId };

    const [
      enquiries,
      quotations,
      bookings,
      consignments,
      tickets,
      unreadNotifications,
      invoices
    ] = await Promise.all([
      this.db.enquiry.findMany({ where: { ...baseWhere, ...(hasDate ? { createdAt: dateFilter } : {}) }, select: { id: true, status: true } }),
      this.db.quotation.findMany({
        where: { ...baseWhere, status: { in: ['APPROVED', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED'] }, ...(hasDate ? { createdAt: dateFilter } : {}) },
        select: { id: true, quotationNumber: true, status: true, validUntil: true, totalAmount: true, originCity: true, destinationCity: true },
        orderBy: { createdAt: 'desc' }
      }),
      this.db.booking.findMany({
        where: { ...baseWhere, ...(hasDate ? { bookingDate: dateFilter } : {}) },
        select: { id: true, bookingNumber: true, status: true, customerRequestStatus: true, pickupCity: true, deliveryCity: true, scheduledPickupDate: true, expectedDeliveryDate: true, createdAt: true },
        orderBy: { createdAt: 'desc' }
      }),
      this.db.consignment.findMany({
        where: { ...baseWhere, ...(hasDate ? { createdAt: dateFilter } : {}) },
        include: {
          booking: { select: { bookingNumber: true, expectedDeliveryDate: true } },
          deliveries: { select: { outcome: true, podStatus: true, deliveredAt: true } }
        },
        orderBy: { updatedAt: 'desc' }
      }),
      this.db.customerSupportTicket.findMany({
        where: baseWhere,
        select: { id: true, ticketNumber: true, subject: true, status: true, priority: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 10
      }),
      this.db.inAppNotification.count({ where: { companyId: ca.companyId, userId: ca.id, readAt: null } }),
      ca.permissions.includes('customer_portal.finance')
        ? this.db.freightInvoice.findMany({
            where: { ...baseWhere, status: { in: ['FINALIZED', 'PARTIALLY_PAID', 'PAID'] } },
            select: { id: true, invoiceNumber: true, dueDate: true, totalAmount: true, paidAmount: true, balanceAmount: true, status: true }
          })
        : Promise.resolve(null)
    ]);

    const now = Date.now();
    const statusDistribution: Record<string, number> = {};
    let activeShipments = 0;
    let inTransit = 0;
    let delayedShipments = 0;
    let deliveredShipments = 0;
    let verifiedPods = 0;

    for (const c of consignments) {
      statusDistribution[c.status] = (statusDistribution[c.status] || 0) + 1;
      if (['DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'ALLOCATED', 'LOADING'].includes(c.status)) activeShipments++;
      if (['DISPATCHED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'].includes(c.status)) inTransit++;
      if (c.status === 'DELIVERED') deliveredShipments++;
      if (c.booking?.expectedDeliveryDate && c.status !== 'DELIVERED' && c.status !== 'CANCELLED' && new Date(c.booking.expectedDeliveryDate).getTime() < now) {
        delayedShipments++;
      }
      if (c.deliveries.some(d => d.podStatus === 'VERIFIED')) verifiedPods++;
    }

    let financial: null | {
      outstandingInvoiceCount: number;
      overdueInvoiceCount: number;
      totalOutstandingAmount: string;
      overdueAmount: string;
      pendingPaymentReports: number;
    } = null;

    if (invoices) {
      let outM = 0n;
      let overM = 0n;
      let outCount = 0;
      let overCount = 0;
      for (const inv of invoices) {
        const bal = toMicros(inv.balanceAmount.toString());
        if (bal > 0n) {
          outM += bal;
          outCount++;
          if (new Date(inv.dueDate).getTime() < now) {
            overM += bal;
            overCount++;
          }
        }
      }
      const pendingPaymentReports = await this.db.customerPaymentReport.count({
        where: { companyId: ca.companyId, customerId: ca.customerId, status: 'PENDING_VERIFICATION' }
      });
      financial = {
        outstandingInvoiceCount: outCount,
        overdueInvoiceCount: overCount,
        totalOutstandingAmount: formatMoney(outM),
        overdueAmount: formatMoney(overM),
        pendingPaymentReports
      };
    }

    return {
      kpis: {
        totalEnquiries: enquiries.length,
        availableQuotations: quotations.filter(q => ['APPROVED', 'SENT'].includes(q.status)).length,
        submittedBookingRequests: bookings.filter(b => b.customerRequestStatus === 'CUSTOMER_SUBMITTED' || b.status === 'PENDING_CONFIRMATION').length,
        confirmedBookings: bookings.filter(b => ['CONFIRMED', 'AWAITING_VEHICLE_ALLOCATION'].includes(b.status)).length,
        activeShipments,
        inTransitShipments: inTransit,
        delayedShipments,
        deliveredShipments,
        verifiedPods,
        openSupportTickets: tickets.filter(t => !['RESOLVED', 'CLOSED'].includes(t.status)).length,
        unreadNotifications
      },
      statusDistribution,
      recentShipments: consignments.slice(0, 8).map(c => ({
        id: c.id,
        consignmentNumber: c.consignmentNumber,
        bookingNumber: c.booking?.bookingNumber || null,
        originCity: c.originCity,
        destinationCity: c.destinationCity,
        status: c.status,
        packageCount: c.packageCount,
        expectedDeliveryDate: c.booking?.expectedDeliveryDate || null,
        podVerified: c.deliveries.some(d => d.podStatus === 'VERIFIED')
      })),
      upcomingPickups: bookings
        .filter(b => b.scheduledPickupDate && new Date(b.scheduledPickupDate).getTime() >= now - 24 * 60 * 60 * 1000 && b.status !== 'CANCELLED')
        .slice(0, 5),
      pendingQuotations: quotations.filter(q => ['APPROVED', 'SENT'].includes(q.status)).slice(0, 5),
      recentTickets: tickets.slice(0, 5),
      financial
    };
  }

  // ==================== MODULE 38: ENQUIRIES & QUOTATIONS ====================

  async listEnquiries(actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.enquiries');
    const items = await this.db.enquiry.findMany({
      where: { companyId: ca.companyId, customerId: ca.customerId },
      include: { items: true, quotations: { where: { status: { in: ['APPROVED', 'SENT', 'ACCEPTED', 'CONVERTED'] } }, select: { id: true, quotationNumber: true, status: true, totalAmount: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    return { items };
  }

  async createEnquiry(body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.enquiries');
    const d = parse(createEnquirySchema, body);
    const customer = await this.db.customer.findFirst({ where: { id: ca.customerId, companyId: ca.companyId } });
    if (!customer) throw new NotFoundException();
    let branchId = customer.branchId;
    if (!branchId) {
      const b = await this.db.branch.findFirst({ where: { companyId: ca.companyId, active: true }, orderBy: { createdAt: 'asc' } });
      if (!b) throw new BadRequestException('No active branch configured for transporter');
      branchId = b.id;
    }

    const totalPackages = d.items.reduce((s, i) => s + i.packageCount, 0);
    const actualWeight = d.items.reduce((s, i) => s + Number(i.actualWeight), 0);
    const chargeableWeight = d.items.reduce((s, i) => s + Number(i.chargeableWeight ?? i.actualWeight), 0);

    const created = await this.db.$transaction(async tx => {
      const { number: enquiryNumber } = await nextDocumentNumber(tx, ca.companyId, 'ENQUIRY', { branchId: branchId! });
      const enq = await tx.enquiry.create({
        data: {
          companyId: ca.companyId,
          branchId: branchId!,
          enquiryNumber,
          customerId: ca.customerId,
          customerName: customer.displayName,
          contactPerson: ca.name,
          contactPhone: customer.phone,
          contactEmail: ca.email,
          source: 'CUSTOMER_PORTAL',
          pickupAddress: d.pickupAddress,
          pickupCity: d.pickupCity,
          pickupState: d.pickupState || null,
          pickupPinCode: d.pickupPinCode || null,
          deliveryAddress: d.deliveryAddress,
          deliveryCity: d.deliveryCity,
          deliveryState: d.deliveryState || null,
          deliveryPinCode: d.deliveryPinCode || null,
          expectedPickupDate: d.expectedPickupDate ? new Date(d.expectedPickupDate) : null,
          expectedDeliveryDate: d.expectedDeliveryDate ? new Date(d.expectedDeliveryDate) : null,
          serviceType: d.serviceType,
          loadType: d.loadType,
          cargoDescription: d.items.map(i => i.description).join('; ').slice(0, 500),
          totalPackages,
          actualWeight: actualWeight.toFixed(3),
          chargeableWeight: chargeableWeight.toFixed(3),
          requiredVehicleType: d.requiredVehicleType || null,
          specialHandling: d.specialHandling || null,
          customerNotes: d.customerNotes || null,
          status: 'NEW',
          createdById: ca.id,
          items: {
            create: d.items.map(i => ({
              description: i.description,
              goodsCategory: i.goodsCategory || null,
              packagingType: i.packagingType || null,
              packageCount: i.packageCount,
              actualWeight: String(i.actualWeight),
              chargeableWeight: String(i.chargeableWeight ?? i.actualWeight),
              dimensions: i.dimensions || null,
              declaredValue: i.declaredValue != null ? String(i.declaredValue) : null
            }))
          }
        },
        include: { items: true }
      });
      await recordActivity(tx, ca, 'ENQUIRY', enq.id, 'CUSTOMER_SUBMITTED', { toStatus: 'NEW', note: `Submitted via Customer Portal by ${ca.name}` });
      return enq;
    });

    await this.notifyTransporterOffice(ca.companyId, branchId, `New portal enquiry ${created.enquiryNumber}`, `${customer.displayName}: ${d.pickupCity} -> ${d.deliveryCity}`, 'enquiry', created.id);
    return created;
  }

  async estimateFreight(body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.enquiries');
    const d = parse(estimateSchema, body);
    const now = new Date();
    // Strictly look up ONLY active approved SELLING rate cards (customer-specific first, then standard company rate card)
    const cards = await this.db.freightRateCard.findMany({
      where: {
        companyId: ca.companyId,
        side: 'SELLING',
        active: true,
        approvalStatus: 'APPROVED',
        effectiveFrom: { lte: now },
        effectiveTo: { gte: now },
        originCity: { equals: d.originCity, mode: 'insensitive' },
        destinationCity: { equals: d.destinationCity, mode: 'insensitive' },
        OR: [{ customerId: ca.customerId }, { customerId: null }]
      },
      include: { rules: { orderBy: { sortOrder: 'asc' } } },
      orderBy: [{ customerId: 'asc' }, { updatedAt: 'desc' }]
    });
    const card = cards.find(c => c.customerId === ca.customerId) || cards[0];
    if (!card) {
      return {
        available: false,
        indicativeOnly: true,
        reason: 'No active published selling rate card matches this route. Submit an enquiry for a formal quotation from the transport office.'
      };
    }
    const calc = calculateFreight(
      {
        pricingMethod: card.pricingMethod,
        baseRate: card.baseRate.toString(),
        minimumFreight: card.minimumFreight?.toString() || '0',
        minimumChargeableWeight: card.minimumChargeableWeight?.toString() || '0',
        fuelSurchargePct: card.fuelSurchargePct.toString(),
        loadingCharge: card.loadingCharge.toString(),
        unloadingCharge: card.unloadingCharge.toString(),
        additionalStopCharge: card.additionalStopCharge.toString(),
        detentionChargePerDay: card.detentionChargePerDay.toString(),
        tollCharge: card.tollCharge.toString(),
        handlingCharge: card.handlingCharge.toString(),
        discountPct: card.discountPct.toString(),
        rules: card.rules.map(r => ({
          ruleType: r.ruleType,
          minValue: r.minValue.toString(),
          maxValue: r.maxValue?.toString() || null,
          rate: r.rate.toString(),
          isFlat: r.isFlat,
          chargeName: r.chargeName
        }))
      },
      {
        actualWeightKg: d.actualWeight,
        chargeableWeightKg: d.chargeableWeight ?? d.actualWeight,
        packageCount: d.packageCount,
        distanceKm: d.distanceKm ?? undefined,
        stopsCount: d.stopsCount
      }
    );
    return {
      available: true,
      indicativeOnly: true,
      disclaimer: 'Indicative freight estimate based on active selling tariff. Final commercial terms require an approved quotation.',
      rateCardCode: card.code,
      pricingMethod: card.pricingMethod,
      baseFreight: calc.baseFreight,
      additionalChargesTotal: calc.additionalChargesTotal,
      discountAmount: calc.discountAmount,
      estimatedTaxableAmount: calc.taxableAmount,
      chargeBreakdown: calc.charges
    };
  }

  private sanitizeQuotationForCustomer(q: any) {
    return {
      id: q.id,
      quotationNumber: q.quotationNumber,
      enquiryId: q.enquiryId,
      versionNumber: q.versionNumber,
      issueDate: q.issueDate,
      validUntil: q.validUntil,
      originAddress: q.originAddress,
      originCity: q.originCity,
      destinationAddress: q.destinationAddress,
      destinationCity: q.destinationCity,
      serviceType: q.serviceType,
      loadType: q.loadType,
      requiredVehicleType: q.requiredVehicleType,
      distanceKm: q.distanceKm ? Number(q.distanceKm) : null,
      stopsCount: q.stopsCount,
      currency: q.currency,
      baseFreight: q.baseFreight.toString(),
      additionalChargesTotal: q.additionalChargesTotal.toString(),
      discountAmount: q.discountAmount.toString(),
      taxableAmount: q.taxableAmount.toString(),
      taxProfileCode: q.taxProfileCode,
      taxRatePct: q.taxRatePct.toString(),
      taxAmount: q.taxAmount.toString(),
      totalAmount: q.totalAmount.toString(),
      chargeBreakdown: q.chargeBreakdown,
      paymentTerms: q.paymentTerms,
      operationalConditions: q.operationalConditions,
      signatoryName: q.signatoryName,
      signatoryDesignation: q.signatoryDesignation,
      status: q.status,
      customerAcceptedAt: q.customerAcceptedAt,
      customerAcceptedVersion: q.customerAcceptedVersion,
      customerAcceptanceNote: q.customerAcceptanceNote,
      customerClarificationNotes: q.customerClarificationNotes,
      bookingId: q.booking?.id || null,
      bookingNumber: q.booking?.bookingNumber || null,
      items: q.items || [],
      createdAt: q.createdAt
    };
  }

  async listQuotations(actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.enquiries');
    const items = await this.db.quotation.findMany({
      where: {
        companyId: ca.companyId,
        customerId: ca.customerId,
        status: { in: ['APPROVED', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED'] }
      },
      include: { items: true, booking: { select: { id: true, bookingNumber: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    return { items: items.map(q => this.sanitizeQuotationForCustomer(q)) };
  }

  async getQuotation(id: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.enquiries');
    checkUuid(id);
    const q = await this.db.quotation.findFirst({
      where: {
        id,
        companyId: ca.companyId,
        customerId: ca.customerId,
        status: { in: ['APPROVED', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED'] }
      },
      include: { items: true, booking: { select: { id: true, bookingNumber: true } } }
    });
    if (!q) throw new NotFoundException();
    return this.sanitizeQuotationForCustomer(q);
  }

  async getQuotationPdf(id: string, actor: Actor, res: Response) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.enquiries');
    checkUuid(id);
    const q = await this.db.quotation.findFirst({
      where: { id, companyId: ca.companyId, customerId: ca.customerId, status: { in: ['APPROVED', 'SENT', 'ACCEPTED', 'CONVERTED'] } },
      include: { items: true, customer: true, company: true }
    });
    if (!q) throw new NotFoundException();
    const pdf = generateQuotationPdf({
      company: q.company,
      quotation: {
        ...q,
        customerSnapshot: q.customerSnapshot && Object.keys(q.customerSnapshot as object).length ? q.customerSnapshot : { displayName: q.customer.displayName, legalName: q.customer.legalName, code: q.customer.code, gstin: q.customer.gstin }
      }
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(q.quotationNumber)}.pdf"`);
    res.send(pdf);
  }

  async respondToQuotation(id: string, body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.enquiries');
    checkUuid(id);
    const d = parse(respondQuotationSchema, body);
    const q = await this.db.quotation.findFirst({
      where: { id, companyId: ca.companyId, customerId: ca.customerId },
      include: { booking: { select: { id: true } } }
    });
    if (!q) throw new NotFoundException();

    if (d.action === 'ACCEPT') {
      validateQuotationAcceptance(q, d.versionNumber);
      const updated = await this.db.$transaction(async tx => {
        const res = await tx.quotation.update({
          where: { id: q.id },
          data: {
            status: 'ACCEPTED',
            customerAcceptedById: ca.id,
            customerAcceptedAt: new Date(),
            customerAcceptedVersion: q.versionNumber,
            customerAcceptanceNote: d.note || 'Accepted via Customer Portal'
          },
          include: { items: true, booking: { select: { id: true, bookingNumber: true } } }
        });
        await recordActivity(tx, ca, 'QUOTATION', q.id, 'CUSTOMER_ACCEPTED', { fromStatus: q.status, toStatus: 'ACCEPTED', note: `Accepted version ${q.versionNumber} via Customer Portal` });
        return res;
      });
      await this.notifyTransporterOffice(ca.companyId, q.branchId, `Quotation ${q.quotationNumber} accepted`, `Customer accepted version ${q.versionNumber}.`, 'quotation', q.id);
      return this.sanitizeQuotationForCustomer(updated);
    }

    if (d.action === 'REJECT') {
      if (!['APPROVED', 'SENT'].includes(q.status)) throw new BadRequestException('Only sent/approved quotations can be rejected');
      const updated = await this.db.$transaction(async tx => {
        const res = await tx.quotation.update({
          where: { id: q.id },
          data: { status: 'REJECTED', rejectionReason: d.note || 'Rejected by customer via portal' },
          include: { items: true, booking: { select: { id: true, bookingNumber: true } } }
        });
        await recordActivity(tx, ca, 'QUOTATION', q.id, 'CUSTOMER_REJECTED', { fromStatus: q.status, toStatus: 'REJECTED', note: d.note || 'Rejected via Customer Portal' });
        return res;
      });
      await this.notifyTransporterOffice(ca.companyId, q.branchId, `Quotation ${q.quotationNumber} rejected`, d.note || 'Customer rejected quotation.', 'quotation', q.id);
      return this.sanitizeQuotationForCustomer(updated);
    }

    // CLARIFICATION or REVISION_REQUEST — preserve status, record note, notify transporter
    const noteLine = `[${new Date().toISOString()}] ${d.action}: ${d.note || 'Requested via Customer Portal'}`;
    const updated = await this.db.$transaction(async tx => {
      const res = await tx.quotation.update({
        where: { id: q.id },
        data: { customerClarificationNotes: q.customerClarificationNotes ? `${q.customerClarificationNotes}\n${noteLine}` : noteLine },
        include: { items: true, booking: { select: { id: true, bookingNumber: true } } }
      });
      await recordActivity(tx, ca, 'QUOTATION', q.id, `CUSTOMER_${d.action}`, { fromStatus: q.status, toStatus: q.status, note: d.note || d.action });
      return res;
    });
    await this.notifyTransporterOffice(ca.companyId, q.branchId, `Quotation ${q.quotationNumber}: ${d.action}`, d.note || 'Customer requested clarification/revision.', 'quotation', q.id);
    return this.sanitizeQuotationForCustomer(updated);
  }

  // ==================== MODULE 39: ONLINE BOOKINGS & BULK IMPORT ====================

  async listBookings(actor: Actor, query: Record<string, string>) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.bookings');
    const where: Prisma.BookingWhereInput = { companyId: ca.companyId, customerId: ca.customerId };
    if (query.status) where.status = query.status;
    if (query.q) {
      const q = query.q.trim().slice(0, 80);
      where.OR = [
        { bookingNumber: { contains: q, mode: 'insensitive' } },
        { customerPoNumber: { contains: q, mode: 'insensitive' } },
        { pickupCity: { contains: q, mode: 'insensitive' } },
        { deliveryCity: { contains: q, mode: 'insensitive' } }
      ];
    }
    const items = await this.db.booking.findMany({
      where,
      include: {
        consignments: { select: { id: true, consignmentNumber: true, status: true, packageCount: true, actualWeight: true } },
        changeRequests: { orderBy: { createdAt: 'desc' }, take: 5 }
      },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    return { items };
  }

  async getBooking(id: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.bookings');
    checkUuid(id);
    const b = await this.db.booking.findFirst({
      where: { id, companyId: ca.companyId, customerId: ca.customerId },
      include: {
        consignments: { include: { lorryReceipts: { where: { status: 'ISSUED' }, select: { id: true, lrNumber: true, terminology: true, lrDate: true } } } },
        changeRequests: { orderBy: { createdAt: 'desc' } }
      }
    });
    if (!b) throw new NotFoundException();
    return b;
  }

  async createBooking(body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.bookings');
    const d = parse(createCustomerBookingSchema, body);
    const customer = await this.db.customer.findFirst({ where: { id: ca.customerId, companyId: ca.companyId } });
    if (!customer) throw new NotFoundException();

    let quotation: any = null;
    let contract: any = null;
    if (d.quotationId) {
      quotation = await this.db.quotation.findFirst({
        where: { id: d.quotationId, companyId: ca.companyId, customerId: ca.customerId },
        include: { booking: { select: { id: true } } }
      });
      if (!quotation) throw new NotFoundException('Quotation not found');
      if (quotation.booking) throw new ConflictException('Quotation has already been converted into a booking');
      if (quotation.status !== 'ACCEPTED') throw new BadRequestException('Quotation must be explicitly accepted before booking conversion');
    } else if (d.contractId) {
      contract = await this.db.freightContract.findFirst({
        where: { id: d.contractId, companyId: ca.companyId, customerId: ca.customerId, side: 'SELLING', active: true, approvalStatus: 'APPROVED' }
      });
      if (!contract) throw new BadRequestException('Valid approved customer contract not found');
    }

    let branchId = quotation?.branchId || contract?.branchId || customer.branchId;
    if (!branchId) {
      const b = await this.db.branch.findFirst({ where: { companyId: ca.companyId, active: true }, orderBy: { createdAt: 'asc' } });
      if (!b) throw new BadRequestException('No active branch configured');
      branchId = b.id;
    }

    const totalPackages = d.consignments.reduce((s, c) => s + c.packageCount, 0);
    const actualWeight = d.consignments.reduce((s, c) => s + Number(c.actualWeight), 0);
    const chargeableWeight = d.consignments.reduce((s, c) => s + Number(c.chargeableWeight ?? c.actualWeight), 0);

    const created = await this.db.$transaction(async tx => {
      const { number: bookingNumber } = await nextDocumentNumber(tx, ca.companyId, 'BOOKING', { branchId: branchId! });
      const booking = await tx.booking.create({
        data: {
          companyId: ca.companyId,
          branchId: branchId!,
          bookingNumber,
          customerId: ca.customerId,
          quotationId: quotation?.id || null,
          contractId: contract?.id || null,
          customerPoNumber: d.customerPoNumber || null,
          serviceCategory: quotation?.serviceType || d.serviceCategory,
          loadType: quotation?.loadType || d.loadType,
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
          requestedVehicleType: d.requestedVehicleType || quotation?.requiredVehicleType || null,
          scheduledPickupDate: d.scheduledPickupDate ? new Date(d.scheduledPickupDate) : null,
          expectedDeliveryDate: d.expectedDeliveryDate ? new Date(d.expectedDeliveryDate) : null,
          totalPackages,
          actualWeight: actualWeight.toFixed(3),
          chargeableWeight: chargeableWeight.toFixed(3),
          baseFreight: quotation ? quotation.baseFreight : '0.00',
          additionalChargesTotal: quotation ? quotation.additionalChargesTotal : '0.00',
          discountAmount: quotation ? quotation.discountAmount : '0.00',
          taxAmount: quotation ? quotation.taxAmount : '0.00',
          totalFreight: quotation ? quotation.totalAmount : '0.00',
          paymentTerms: quotation?.paymentTerms || contract?.paymentTerms || customer.paymentTerms || null,
          specialInstructions: d.specialInstructions || null,
          // Never bypass transporter confirmation or credit checks!
          status: d.submitImmediately ? 'PENDING_CONFIRMATION' : 'DRAFT',
          customerRequestStatus: d.submitImmediately ? 'CUSTOMER_SUBMITTED' : 'CUSTOMER_DRAFT',
          submittedByCustomerUserId: ca.id,
          readyForDispatch: false,
          customerSnapshot: { code: customer.code, displayName: customer.displayName, gstin: customer.gstin },
          createdById: ca.id
        }
      });

      const createdConsignments = [];
      for (const c of d.consignments) {
        const { number: cnNumber } = await nextDocumentNumber(tx, ca.companyId, 'CONSIGNMENT', { branchId: branchId! });
        const cn = await tx.consignment.create({
          data: {
            companyId: ca.companyId,
            branchId: branchId!,
            consignmentNumber: cnNumber,
            bookingId: booking.id,
            customerId: ca.customerId,
            consignorName: c.consignorName,
            consignorAddress: c.consignorAddress,
            consigneeName: c.consigneeName,
            consigneeAddress: c.consigneeAddress,
            originCity: d.pickupCity,
            originAddress: d.pickupAddress,
            destinationCity: d.deliveryCity,
            destinationAddress: d.deliveryAddress,
            goodsDescription: c.goodsDescription,
            packagingType: c.packagingType || null,
            packageCount: c.packageCount,
            actualWeight: String(c.actualWeight),
            chargeableWeight: String(c.chargeableWeight ?? c.actualWeight),
            declaredValue: c.declaredValue != null ? String(c.declaredValue) : null,
            customerInvoiceNumber: c.customerInvoiceNumber || null,
            ewayBillNumber: c.ewayBillNumber || null,
            freightPaymentMode: c.freightPaymentMode,
            status: 'DRAFT',
            createdById: ca.id
          }
        });
        createdConsignments.push(cn);
      }

      if (quotation) {
        await tx.quotation.update({ where: { id: quotation.id }, data: { status: 'CONVERTED' } });
      }
      await recordActivity(tx, ca, 'BOOKING', booking.id, 'CUSTOMER_BOOKING_REQUEST', { toStatus: booking.status, note: `Submitted via Customer Portal (${booking.customerRequestStatus})` });
      return { ...booking, consignments: createdConsignments };
    });

    await this.notifyTransporterOffice(ca.companyId, branchId, `Customer booking request ${created.bookingNumber}`, `${customer.displayName} submitted a booking request (${d.pickupCity} -> ${d.deliveryCity}) awaiting office confirmation.`, 'booking', created.id);
    return created;
  }

  async previewBulkBookingCsv(body: { csvText?: string }, actor: Actor) {
    this.requireCustomerActor(actor, 'customer_portal.bookings');
    if (!body?.csvText || typeof body.csvText !== 'string') throw new BadRequestException('csvText is required');
    return parseBulkBookingCsv(body.csvText);
  }

  async applyBulkBookingCsv(body: { csvText?: string }, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.bookings');
    if (!body?.csvText || typeof body.csvText !== 'string') throw new BadRequestException('csvText is required');
    const preview = parseBulkBookingCsv(body.csvText);
    if (preview.errorCount > 0) throw new BadRequestException({ message: 'CSV contains validation errors', errors: preview.rows.filter(r => !r.valid) });
    const customer = await this.db.customer.findFirst({ where: { id: ca.customerId, companyId: ca.companyId } });
    if (!customer) throw new NotFoundException();
    const created = [];
    for (const r of preview.rows) {
      const b = await this.createBooking({
        submitImmediately: true,
        customerPoNumber: r.data.customerPoNumber,
        serviceCategory: r.data.serviceCategory,
        loadType: r.data.loadType,
        pickupAddress: r.data.pickupAddress,
        pickupCity: r.data.pickupCity,
        deliveryAddress: r.data.deliveryAddress,
        deliveryCity: r.data.deliveryCity,
        consignments: [{
          consignorName: customer.displayName,
          consignorAddress: r.data.pickupAddress,
          consigneeName: `Consignee (${r.data.deliveryCity})`,
          consigneeAddress: r.data.deliveryAddress,
          goodsDescription: r.data.goodsDescription,
          packageCount: r.data.packageCount,
          actualWeight: r.data.actualWeight,
          freightPaymentMode: 'TO_BE_BILLED'
        }]
      }, actor);
      created.push({ id: b.id, bookingNumber: b.bookingNumber });
    }
    return { createdCount: created.length, bookings: created };
  }

  async createBookingChangeRequest(bookingId: string, body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.bookings');
    checkUuid(bookingId);
    const d = parse(changeRequestSchema, body);
    const booking = await this.db.booking.findFirst({
      where: { id: bookingId, companyId: ca.companyId, customerId: ca.customerId },
      include: { consignments: { select: { status: true } } }
    });
    if (!booking) throw new NotFoundException();
    if (d.requestType === 'CANCELLATION' && booking.consignments.some(c => c.status === 'DELIVERED')) {
      throw new BadRequestException('Cannot request cancellation for a booking that already has delivered consignments');
    }
    const reqRow = await this.db.customerBookingChangeRequest.create({
      data: {
        companyId: ca.companyId,
        customerId: ca.customerId,
        bookingId: booking.id,
        requestType: d.requestType,
        requestedChanges: d.requestedChanges as Prisma.InputJsonValue,
        reason: d.reason,
        requestedByUserId: ca.id
      }
    });
    await this.notifyTransporterOffice(ca.companyId, booking.branchId, `Booking ${d.requestType.toLowerCase()} request: ${booking.bookingNumber}`, d.reason, 'booking_change_request', reqRow.id);
    return reqRow;
  }

  // ==================== MODULE 40: SHIPMENT TRACKING & PUBLIC LINKS ====================

  async listShipments(actor: Actor, query: Record<string, string>) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.tracking');
    const where: Prisma.ConsignmentWhereInput = { companyId: ca.companyId, customerId: ca.customerId };
    if (query.status) where.status = query.status;
    if (query.q) {
      const q = query.q.trim().slice(0, 80);
      where.OR = [
        { consignmentNumber: { contains: q, mode: 'insensitive' } },
        { customerInvoiceNumber: { contains: q, mode: 'insensitive' } },
        { booking: { bookingNumber: { contains: q, mode: 'insensitive' } } },
        { lorryReceipts: { some: { lrNumber: { contains: q, mode: 'insensitive' } } } }
      ];
    }
    const consignments = await this.db.consignment.findMany({
      where,
      include: {
        booking: { select: { bookingNumber: true, scheduledPickupDate: true, expectedDeliveryDate: true } },
        lorryReceipts: { where: { status: 'ISSUED' }, select: { id: true, lrNumber: true, terminology: true, lrDate: true } },
        deliveries: { select: { id: true, outcome: true, podStatus: true, deliveredAt: true } }
      },
      orderBy: { updatedAt: 'desc' },
      take: 100
    });
    return { items: consignments };
  }

  async getShipmentTracking(consignmentId: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.tracking');
    checkUuid(consignmentId);
    const [customer, consignment] = await Promise.all([
      this.db.customer.findFirst({ where: { id: ca.customerId, companyId: ca.companyId }, select: { portalVisibilityPolicy: true } }),
      this.db.consignment.findFirst({
        where: { id: consignmentId, companyId: ca.companyId, customerId: ca.customerId },
        include: {
          booking: { select: { bookingNumber: true, scheduledPickupDate: true, expectedDeliveryDate: true } },
          lorryReceipts: { where: { status: 'ISSUED' } },
          tripLegs: { orderBy: { createdAt: 'desc' }, take: 1, include: { trip: { include: { vehicle: { select: { registrationNumber: true, vehicleType: true } }, driver: { select: { name: true, phone: true } } } } } },
          deliveries: { orderBy: { createdAt: 'desc' } },
          publicTrackingLinks: { where: { revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true, label: true, expiresAt: true, viewCount: true, createdAt: true } }
        }
      })
    ]);
    if (!consignment) throw new NotFoundException();
    const trip = consignment.tripLegs[0]?.trip || null;
    const events = trip
      ? await this.db.trackingEvent.findMany({
          where: { companyId: ca.companyId, tripId: trip.id },
          orderBy: { reportedAt: 'desc' },
          take: 60
        })
      : [];
    const dto = buildCustomerTrackingDto({
      consignment,
      trip,
      events,
      deliveries: consignment.deliveries,
      policy: parseVisibilityPolicy(customer?.portalVisibilityPolicy)
    });
    return { ...dto, activeShareLinks: consignment.publicTrackingLinks };
  }

  async createPublicShareLink(consignmentId: string, body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.tracking');
    checkUuid(consignmentId);
    const d = parse(shareLinkSchema, body);
    const [customer, consignment] = await Promise.all([
      this.db.customer.findFirst({ where: { id: ca.customerId, companyId: ca.companyId } }),
      this.db.consignment.findFirst({ where: { id: consignmentId, companyId: ca.companyId, customerId: ca.customerId } })
    ]);
    if (!customer || !consignment) throw new NotFoundException();
    const policy = parseVisibilityPolicy(customer.portalVisibilityPolicy);
    if (!policy.allowPublicTrackingShare) {
      throw new ForbiddenException('Public tracking links are disabled by your transport provider policy');
    }
    const rawToken = newToken();
    const expiresAt = new Date(Date.now() + d.expiresInHours * 60 * 60 * 1000);
    const link = await this.db.publicTrackingLink.create({
      data: {
        companyId: ca.companyId,
        customerId: ca.customerId,
        consignmentId: consignment.id,
        tokenHash: hashToken(rawToken),
        label: d.label || `${consignment.consignmentNumber} share`,
        expiresAt,
        createdById: ca.id
      }
    });
    return { id: link.id, token: rawToken, expiresAt: link.expiresAt, label: link.label };
  }

  async revokePublicShareLink(linkId: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.tracking');
    checkUuid(linkId);
    const link = await this.db.publicTrackingLink.findFirst({ where: { id: linkId, companyId: ca.companyId, customerId: ca.customerId } });
    if (!link) throw new NotFoundException();
    await this.db.publicTrackingLink.update({ where: { id: link.id }, data: { revokedAt: new Date() } });
    return { ok: true };
  }

  async getPublicTrackingByToken(rawToken: string, ip: string) {
    const now = Date.now();
    const hits = (publicTrackRateMap.get(ip) || []).filter(t => now - t < PUBLIC_TRACK_WINDOW_MS);
    if (hits.length >= 30) throw new HttpException('Rate limit exceeded for public tracking', HttpStatus.TOO_MANY_REQUESTS);
    hits.push(now);
    publicTrackRateMap.set(ip, hits);

    if (!rawToken || rawToken.length < 32) throw new NotFoundException('Tracking link not found or expired');
    const link = await this.db.publicTrackingLink.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      include: {
        company: { select: { name: true, active: true } },
        customer: { select: { active: true, portalEnabled: true, portalVisibilityPolicy: true } },
        consignment: {
          include: {
            booking: { select: { expectedDeliveryDate: true } },
            tripLegs: { orderBy: { createdAt: 'desc' }, take: 1, select: { tripId: true } },
            deliveries: { select: { outcome: true, arrivalAt: true, unloadingAt: true, deliveredAt: true } }
          }
        }
      }
    });
    if (!link || link.revokedAt || link.expiresAt <= new Date() || !link.company.active || !link.customer.active || !link.customer.portalEnabled) {
      throw new NotFoundException('Tracking link not found or expired');
    }
    const policy = parseVisibilityPolicy(link.customer.portalVisibilityPolicy);
    if (!policy.allowPublicTrackingShare) throw new NotFoundException('Public tracking sharing has been disabled');

    await this.db.publicTrackingLink.update({ where: { id: link.id }, data: { viewCount: { increment: 1 }, lastAccessedAt: new Date() } });
    const tripId = link.consignment.tripLegs[0]?.tripId;
    const events = tripId
      ? await this.db.trackingEvent.findMany({ where: { companyId: link.companyId, tripId }, orderBy: { reportedAt: 'desc' }, take: 20 })
      : [];
    return buildPublicTrackingDto({ companyName: link.company.name, consignment: link.consignment, events, deliveries: link.consignment.deliveries });
  }

  // ==================== MODULE 41: DOCUMENT CENTRE & POD ====================

  async listDocuments(actor: Actor, query: Record<string, string>) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.documents');
    const docs = await this.db.document.findMany({
      where: {
        companyId: ca.companyId,
        isLatestVersion: true,
        archivedAt: null,
        quarantined: false,
        OR: [
          { customerId: ca.customerId },
          { booking: { customerId: ca.customerId } },
          { consignment: { customerId: ca.customerId } },
          { quotation: { customerId: ca.customerId } },
          { invoice: { customerId: ca.customerId } }
        ]
      },
      include: {
        booking: { select: { id: true, bookingNumber: true, customerId: true } },
        consignment: { select: { id: true, consignmentNumber: true, customerId: true } },
        quotation: { select: { id: true, quotationNumber: true, customerId: true } },
        invoice: { select: { id: true, invoiceNumber: true, customerId: true } }
      },
      orderBy: { uploadedAt: 'desc' },
      take: 150
    });
    const visible = docs.filter(d => isCustomerVisibleDocument(d, ca.customerId) && (!query.type || d.type === query.type));
    const [issuedLrs, deliveries] = await Promise.all([
      this.db.lorryReceipt.findMany({
        where: { companyId: ca.companyId, consignment: { customerId: ca.customerId }, status: 'ISSUED' },
        select: { id: true, lrNumber: true, terminology: true, lrDate: true, consignment: { select: { consignmentNumber: true } } },
        orderBy: { lrDate: 'desc' },
        take: 50
      }),
      this.db.deliveryRecord.findMany({
        where: { companyId: ca.companyId, consignment: { customerId: ca.customerId }, outcome: { in: ['DELIVERED', 'PARTIALLY_DELIVERED'] } },
        select: { id: true, deliveryNumber: true, outcome: true, podStatus: true, deliveredAt: true, consignment: { select: { consignmentNumber: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50
      })
    ]);
    return {
      uploadedDocuments: visible.map(d => ({
        id: d.id,
        type: d.type,
        originalName: d.originalName,
        referenceNumber: d.referenceNumber,
        mimeType: d.mimeType,
        fileSize: d.fileSize,
        scanStatus: d.scanStatus,
        verificationStatus: d.verificationStatus,
        bookingNumber: d.booking?.bookingNumber || null,
        consignmentNumber: d.consignment?.consignmentNumber || null,
        invoiceNumber: d.invoice?.invoiceNumber || null,
        uploadedAt: d.uploadedAt
      })),
      issuedLorryReceipts: issuedLrs,
      deliveryAcknowledgements: deliveries
    };
  }

  async uploadDocument(file: Express.Multer.File, body: Record<string, string>, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.documents');
    const docType = (body.type || 'CUSTOMER_PO').toUpperCase();
    if (!['CUSTOMER_PO', 'CUSTOMER_INVOICE', 'PACKING_LIST', 'EWAY_BILL', 'CUSTOMER_SUPPORT', 'PAYMENT_PROOF'].includes(docType)) {
      throw new BadRequestException('Unsupported customer document type');
    }
    if (!file) throw new BadRequestException('File is required');
    const check = validateDocumentFile(file.mimetype, file.buffer);
    if (!check.ok) throw new BadRequestException(check.error || 'Invalid file');
    const safeName = sanitizeFilename(file.originalname || 'document');
    const scan = await scanUploadedBuffer(file.buffer, safeName);
    const quarantined = scan.status === 'INFECTED' || scan.status === 'SCAN_FAILED';
    if (quarantined) {
      recordQuarantinedUpload();
    }
    const storage = getStorageProvider();
    const storagePath = await storage.put(ca.companyId, file.buffer, file.mimetype);

    if (body.bookingId) {
      checkUuid(body.bookingId);
      const b = await this.db.booking.findFirst({ where: { id: body.bookingId, companyId: ca.companyId, customerId: ca.customerId } });
      if (!b) throw new NotFoundException('Booking not found');
    }
    if (body.consignmentId) {
      checkUuid(body.consignmentId);
      const c = await this.db.consignment.findFirst({ where: { id: body.consignmentId, companyId: ca.companyId, customerId: ca.customerId } });
      if (!c) throw new NotFoundException('Consignment not found');
    }

    const doc = await this.db.document.create({
      data: {
        companyId: ca.companyId,
        customerId: ca.customerId,
        bookingId: body.bookingId || null,
        consignmentId: body.consignmentId || null,
        type: docType,
        category: 'CUSTOMER_UPLOAD',
        referenceNumber: body.referenceNumber || null,
        originalName: safeName,
        mimeType: file.mimetype,
        storagePath,
        storageProvider: storage.providerName,
        fileSize: file.buffer.length,
        sha256: sha256Hex(file.buffer),
        scanStatus: scan.status,
        quarantined,
        quarantineReason: quarantined ? (scan.detail || scan.status) : null,
        verificationStatus: 'UNVERIFIED',
        uploadedById: ca.id
      }
    });
    if (quarantined) {
      throw new BadRequestException(`Uploaded file was quarantined by security scanner (${scan.status})`);
    }
    return doc;
  }

  async downloadDocument(id: string, actor: Actor, req: Request, res: Response) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.documents');
    checkUuid(id);
    const doc = await this.db.document.findFirst({
      where: { id, companyId: ca.companyId },
      include: {
        booking: { select: { customerId: true } },
        consignment: { select: { customerId: true } },
        quotation: { select: { customerId: true } },
        invoice: { select: { customerId: true } }
      }
    });
    if (!doc || !isCustomerVisibleDocument(doc, ca.customerId)) throw new NotFoundException();
    const buf = await getStorageProvider().getBuffer(doc.storagePath);
    await this.db.documentAccessLog.create({
      data: { companyId: ca.companyId, documentId: doc.id, actorId: ca.id, actorName: ca.name, action: 'CUSTOMER_DOWNLOAD', ip: req.ip }
    });
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(doc.originalName)}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  }

  async downloadLrPdf(id: string, actor: Actor, res: Response) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.documents');
    checkUuid(id);
    const lr = await this.db.lorryReceipt.findFirst({
      where: { id, companyId: ca.companyId, status: 'ISSUED', consignment: { customerId: ca.customerId } },
      include: { company: true, consignment: { include: { items: true } }, booking: { select: { bookingNumber: true } } }
    });
    if (!lr) throw new NotFoundException();
    const pdf = generateLorryReceiptPdf({
      company: lr.company,
      lr,
      copies: ['CONSIGNOR', 'CONSIGNEE']
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(lr.lrNumber)}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf);
  }

  async downloadDeliveryAckPdf(id: string, actor: Actor, res: Response) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.documents');
    checkUuid(id);
    const d = await this.db.deliveryRecord.findFirst({
      where: { id, companyId: ca.companyId, consignment: { customerId: ca.customerId } },
      include: { company: true, consignment: true, trip: { select: { tripNumber: true } } }
    });
    if (!d) throw new NotFoundException();
    const pdf = generateDeliveryAcknowledgementPdf({
      company: d.company,
      delivery: d
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(d.deliveryNumber)}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf);
  }

  // ==================== MODULE 42: INVOICES & PAYMENT REPORTING ====================

  async listInvoices(actor: Actor, query: Record<string, string>) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.finance');
    const where: Prisma.FreightInvoiceWhereInput = {
      companyId: ca.companyId,
      customerId: ca.customerId,
      status: { in: ['FINALIZED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED'] }
    };
    if (query.status) where.status = query.status;
    if (query.q) where.invoiceNumber = { contains: query.q.trim().slice(0, 80), mode: 'insensitive' };
    const items = await this.db.freightInvoice.findMany({
      where,
      include: { lines: true, paymentReports: { orderBy: { createdAt: 'desc' } } },
      orderBy: { invoiceDate: 'desc' },
      take: 100
    });
    return { items };
  }

  async downloadInvoicePdf(id: string, actor: Actor, res: Response) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.finance');
    checkUuid(id);
    const inv = await this.db.freightInvoice.findFirst({
      where: { id, companyId: ca.companyId, customerId: ca.customerId, status: { in: ['FINALIZED', 'PARTIALLY_PAID', 'PAID'] } },
      include: { company: true, customer: true, lines: true }
    });
    if (!inv) throw new NotFoundException();
    const pdf = generateInvoicePdf({
      company: inv.company,
      invoice: inv
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(inv.invoiceNumber)}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf);
  }

  async getAccountStatement(actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.finance');
    const [invoices, receipts, reports] = await Promise.all([
      this.db.freightInvoice.findMany({
        where: { companyId: ca.companyId, customerId: ca.customerId, status: { in: ['FINALIZED', 'PARTIALLY_PAID', 'PAID'] } },
        orderBy: { invoiceDate: 'asc' }
      }),
      this.db.paymentTransaction.findMany({
        where: { companyId: ca.companyId, customerId: ca.customerId, direction: 'RECEIPT' },
        orderBy: { paymentDate: 'asc' }
      }),
      this.db.customerPaymentReport.findMany({
        where: { companyId: ca.companyId, customerId: ca.customerId },
        orderBy: { createdAt: 'desc' }
      })
    ]);

    let invoicedM = 0n;
    let paidM = 0n;
    let outstandingM = 0n;
    const aging = { current: 0n, d1_30: 0n, d31_60: 0n, d61_90: 0n, d90_plus: 0n };
    const now = Date.now();

    for (const inv of invoices) {
      const tot = toMicros(inv.totalAmount.toString());
      const bal = toMicros(inv.balanceAmount.toString());
      if (inv.invoiceType === 'CREDIT_NOTE') {
        invoicedM -= tot;
      } else {
        invoicedM += tot;
        outstandingM += bal;
        if (bal > 0n) {
          const overdueDays = Math.floor((now - new Date(inv.dueDate).getTime()) / (24 * 60 * 60 * 1000));
          if (overdueDays <= 0) aging.current += bal;
          else if (overdueDays <= 30) aging.d1_30 += bal;
          else if (overdueDays <= 60) aging.d31_60 += bal;
          else if (overdueDays <= 90) aging.d61_90 += bal;
          else aging.d90_plus += bal;
        }
      }
    }
    for (const r of receipts) paidM += toMicros(r.amount.toString());

    return {
      summary: {
        totalInvoiced: formatMoney(invoicedM),
        totalVerifiedReceipts: formatMoney(paidM),
        totalOutstanding: formatMoney(outstandingM)
      },
      aging: {
        current: formatMoney(aging.current),
        days1To30: formatMoney(aging.d1_30),
        days31To60: formatMoney(aging.d31_60),
        days61To90: formatMoney(aging.d61_90),
        days90Plus: formatMoney(aging.d90_plus)
      },
      receipts: receipts.map(r => ({
        id: r.id,
        voucherNumber: r.voucherNumber,
        paymentDate: r.paymentDate,
        paymentMethod: r.paymentMethod,
        referenceNumber: r.referenceNumber,
        amount: r.amount.toString(),
        clearanceStatus: r.clearanceStatus
      })),
      paymentReports: reports
    };
  }

  async submitPaymentReport(body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.finance');
    const d = parse(paymentReportSchema, body);
    if (d.invoiceId) {
      const inv = await this.db.freightInvoice.findFirst({ where: { id: d.invoiceId, companyId: ca.companyId, customerId: ca.customerId } });
      if (!inv) throw new NotFoundException('Invoice not found');
    }
    const existing = await this.db.customerPaymentReport.findUnique({
      where: { companyId_customerId_paymentReference: { companyId: ca.companyId, customerId: ca.customerId, paymentReference: d.paymentReference } }
    });
    if (existing) throw new ConflictException('A payment report with this reference number has already been submitted');

    // Always PENDING_VERIFICATION — never auto-mark invoice paid!
    const report = await this.db.customerPaymentReport.create({
      data: {
        companyId: ca.companyId,
        customerId: ca.customerId,
        invoiceId: d.invoiceId || null,
        amount: String(d.amount),
        paymentDate: new Date(d.paymentDate),
        paymentMethod: d.paymentMethod,
        paymentReference: d.paymentReference,
        bankOrUpiInfo: d.bankOrUpiInfo || null,
        notes: d.notes || null,
        documentId: d.documentId || null,
        status: 'PENDING_VERIFICATION',
        submittedByUserId: ca.id
      }
    }).catch(e => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('A payment report with this reference number has already been submitted');
      }
      throw e;
    });
    await this.notifyTransporterOffice(ca.companyId, null, `Customer payment reported (${d.paymentReference})`, `Amount INR ${d.amount} pending finance verification.`, 'customer_payment_report', report.id);
    return report;
  }

  async disputeInvoice(invoiceId: string, body: { subject?: string; message?: string }, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.finance');
    checkUuid(invoiceId);
    const inv = await this.db.freightInvoice.findFirst({ where: { id: invoiceId, companyId: ca.companyId, customerId: ca.customerId } });
    if (!inv) throw new NotFoundException();
    return this.createSupportTicket({
      category: 'BILLING_DISPUTE',
      priority: 'HIGH',
      subject: body.subject || `Billing clarification for ${inv.invoiceNumber}`,
      message: body.message || `Customer requested billing clarification on invoice ${inv.invoiceNumber}.`,
      invoiceId: inv.id
    }, actor);
  }

  // ==================== MODULE 43: SUPPORT & DISPUTES ====================

  async listSupportTickets(actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.support');
    const items = await this.db.customerSupportTicket.findMany({
      where: { companyId: ca.companyId, customerId: ca.customerId },
      include: { _count: { select: { messages: { where: { isInternalNote: false } } } } },
      orderBy: { updatedAt: 'desc' },
      take: 100
    });
    return { items };
  }

  async getSupportTicket(id: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.support');
    checkUuid(id);
    const ticket = await this.db.customerSupportTicket.findFirst({
      where: { id, companyId: ca.companyId, customerId: ca.customerId },
      include: {
        // Strictly strip confidential internal transporter notes!
        messages: { where: { isInternalNote: false }, orderBy: { createdAt: 'asc' } }
      }
    });
    if (!ticket) throw new NotFoundException();
    return ticket;
  }

  async createSupportTicket(body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.support');
    const d = parse(createTicketSchema, body);
    const customer = await this.db.customer.findFirst({ where: { id: ca.customerId, companyId: ca.companyId } });
    if (!customer) throw new NotFoundException();

    const ticket = await this.db.$transaction(async tx => {
      const { number: ticketNumber } = await nextDocumentNumber(tx, ca.companyId, 'SUPPORT_TICKET', { branchId: customer.branchId || null });
      return tx.customerSupportTicket.create({
        data: {
          companyId: ca.companyId,
          branchId: customer.branchId || null,
          customerId: ca.customerId,
          ticketNumber,
          category: d.category,
          priority: d.priority,
          subject: d.subject,
          bookingId: d.bookingId || null,
          consignmentId: d.consignmentId || null,
          quotationId: d.quotationId || null,
          invoiceId: d.invoiceId || null,
          deliveryId: d.deliveryId || null,
          createdByUserId: ca.id,
          messages: {
            create: {
              senderUserId: ca.id,
              senderType: 'CUSTOMER',
              isInternalNote: false,
              body: d.message,
              documentId: d.documentId || null
            }
          }
        },
        include: { messages: true }
      });
    });
    await this.notifyTransporterOffice(ca.companyId, customer.branchId, `Support ticket ${ticket.ticketNumber}: ${ticket.subject}`, `${customer.displayName} (${ticket.category})`, 'support_ticket', ticket.id);
    return ticket;
  }

  async addCustomerTicketMessage(id: string, body: unknown, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.support');
    checkUuid(id);
    const d = parse(ticketMessageSchema, body);
    const ticket = await this.db.customerSupportTicket.findFirst({ where: { id, companyId: ca.companyId, customerId: ca.customerId } });
    if (!ticket) throw new NotFoundException();
    if (ticket.status === 'CLOSED') throw new BadRequestException('Closed tickets must be reopened before replying');
    const msg = await this.db.customerSupportMessage.create({
      data: { ticketId: ticket.id, senderUserId: ca.id, senderType: 'CUSTOMER', isInternalNote: false, body: d.body, documentId: d.documentId || null }
    });
    await this.db.customerSupportTicket.update({ where: { id: ticket.id }, data: { status: ticket.status === 'WAITING_FOR_CUSTOMER' ? 'IN_PROGRESS' : ticket.status } });
    await this.notifyTransporterOffice(ca.companyId, ticket.branchId, `Customer reply on ${ticket.ticketNumber}`, d.body.slice(0, 120), 'support_ticket', ticket.id);
    return msg;
  }

  async reopenSupportTicket(id: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.support');
    checkUuid(id);
    const ticket = await this.db.customerSupportTicket.findFirst({ where: { id, companyId: ca.companyId, customerId: ca.customerId } });
    if (!ticket) throw new NotFoundException();
    return this.db.customerSupportTicket.update({ where: { id: ticket.id }, data: { status: 'OPEN', closedAt: null, resolvedAt: null } });
  }

  // ==================== MODULE 44: CUSTOMER NOTIFICATIONS ====================

  async listNotifications(actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    const items = await this.db.inAppNotification.findMany({
      where: { companyId: ca.companyId, userId: ca.id },
      orderBy: { createdAt: 'desc' },
      take: 60
    });
    const unreadCount = items.filter(i => !i.readAt).length;
    return { items, unreadCount };
  }

  async markNotificationRead(id: string, actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    checkUuid(id);
    await this.db.inAppNotification.updateMany({ where: { id, companyId: ca.companyId, userId: ca.id }, data: { readAt: new Date() } });
    return { ok: true };
  }

  async markAllNotificationsRead(actor: Actor) {
    const ca = this.requireCustomerActor(actor);
    await this.db.inAppNotification.updateMany({ where: { companyId: ca.companyId, userId: ca.id, readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  }

  // ==================== MODULE 45: CUSTOMER REPORTS & ANALYTICS ====================

  async getReportsOverview(actor: Actor, query: Record<string, string>) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.reports');
    const dateFilter: Prisma.DateTimeFilter = {};
    if (query.from) dateFilter.gte = new Date(query.from);
    if (query.to) dateFilter.lte = new Date(query.to);
    const hasDate = Boolean(query.from || query.to);

    const [consignments, invoices] = await Promise.all([
      this.db.consignment.findMany({
        where: { companyId: ca.companyId, customerId: ca.customerId, ...(hasDate ? { createdAt: dateFilter } : {}) },
        include: {
          booking: { select: { bookingNumber: true, expectedDeliveryDate: true } },
          deliveries: { select: { outcome: true, deliveredAt: true, unloadingAt: true, arrivalAt: true, podStatus: true } }
        },
        orderBy: { createdAt: 'desc' }
      }),
      ca.permissions.includes('customer_portal.finance')
        ? this.db.freightInvoice.findMany({
            where: { companyId: ca.companyId, customerId: ca.customerId, status: { in: ['FINALIZED', 'PARTIALLY_PAID', 'PAID'] }, ...(hasDate ? { invoiceDate: dateFilter } : {}) },
            orderBy: { invoiceDate: 'desc' }
          })
        : Promise.resolve(null)
    ]);

    const monthlyMap = new Map<string, { month: string; shipments: number; packages: number; weightKg: number }>();
    const routeMap = new Map<string, { route: string; shipments: number; delivered: number }>();
    const otdInputs: Array<{ plannedDeliveryAt: Date | null; actualDeliveredAt: Date | null }> = [];

    for (const c of consignments) {
      const m = c.createdAt.toISOString().slice(0, 7);
      const curM = monthlyMap.get(m) || { month: m, shipments: 0, packages: 0, weightKg: 0 };
      curM.shipments += 1;
      curM.packages += c.packageCount;
      curM.weightKg += Number(c.actualWeight);
      monthlyMap.set(m, curM);

      const route = `${c.originCity} -> ${c.destinationCity}`;
      const curR = routeMap.get(route) || { route, shipments: 0, delivered: 0 };
      curR.shipments += 1;
      if (c.status === 'DELIVERED') curR.delivered += 1;
      routeMap.set(route, curR);

      const del = c.deliveries.find(d => d.outcome === 'DELIVERED');
      if (del) {
        otdInputs.push({
          plannedDeliveryAt: c.booking?.expectedDeliveryDate || null,
          actualDeliveredAt: del.deliveredAt || del.unloadingAt || del.arrivalAt || null
        });
      }
    }

    const otd = calculateOnTimeDelivery(otdInputs);
    let expenditure: null | { totalInvoiced: string; totalPaid: string; totalOutstanding: string; invoiceCount: number } = null;
    if (invoices) {
      let invM = 0n;
      let paidM = 0n;
      let outM = 0n;
      for (const inv of invoices) {
        invM += toMicros(inv.totalAmount.toString());
        paidM += toMicros(inv.paidAmount.toString());
        outM += toMicros(inv.balanceAmount.toString());
      }
      expenditure = {
        totalInvoiced: formatMoney(invM),
        totalPaid: formatMoney(paidM),
        totalOutstanding: formatMoney(outM),
        invoiceCount: invoices.length
      };
    }

    return {
      totalShipments: consignments.length,
      monthlyVolumes: [...monthlyMap.values()].sort((a, b) => a.month.localeCompare(b.month)),
      routeVolumes: [...routeMap.values()].sort((a, b) => b.shipments - a.shipments).slice(0, 15),
      onTimeDelivery: otd,
      expenditure
    };
  }

  async exportReport(reportKey: string, format: string, actor: Actor, res: Response) {
    const ca = this.requireCustomerActor(actor, 'customer_portal.reports');
    if (['freight_expenditure', 'outstanding_invoices'].includes(reportKey) && !ca.permissions.includes('customer_portal.finance')) {
      throw new ForbiddenException('Customer finance permission required for financial reports');
    }
    const company = await this.db.company.findUnique({ where: { id: ca.companyId }, select: { name: true, address: true, phone: true, gstin: true } });
    const customer = await this.db.customer.findUnique({ where: { id: ca.customerId }, select: { displayName: true } });

    let headers: string[] = [];
    let rows: string[][] = [];
    let title = 'Customer Report';

    if (reportKey === 'shipments') {
      title = 'Customer Shipment Register';
      headers = ['Consignment No', 'Booking No', 'Origin', 'Destination', 'Status', 'Packages', 'Weight (kg)', 'Created'];
      const items = await this.db.consignment.findMany({
        where: { companyId: ca.companyId, customerId: ca.customerId },
        include: { booking: { select: { bookingNumber: true } } },
        orderBy: { createdAt: 'desc' }
      });
      rows = items.map(c => [
        c.consignmentNumber,
        c.booking?.bookingNumber || '',
        c.originCity,
        c.destinationCity,
        c.status,
        String(c.packageCount),
        c.actualWeight.toString(),
        c.createdAt.toISOString().slice(0, 10)
      ]);
    } else if (reportKey === 'outstanding_invoices' || reportKey === 'freight_expenditure') {
      title = reportKey === 'outstanding_invoices' ? 'Customer Outstanding Invoices' : 'Customer Freight Expenditure';
      headers = ['Invoice No', 'Date', 'Due Date', 'Status', 'Total', 'Paid', 'Balance'];
      const items = await this.db.freightInvoice.findMany({
        where: {
          companyId: ca.companyId,
          customerId: ca.customerId,
          status: reportKey === 'outstanding_invoices' ? { in: ['FINALIZED', 'PARTIALLY_PAID'] } : { in: ['FINALIZED', 'PARTIALLY_PAID', 'PAID'] }
        },
        orderBy: { invoiceDate: 'desc' }
      });
      rows = items.map(i => [
        i.invoiceNumber,
        i.invoiceDate.toISOString().slice(0, 10),
        i.dueDate.toISOString().slice(0, 10),
        i.status,
        i.totalAmount.toString(),
        i.paidAmount.toString(),
        i.balanceAmount.toString()
      ]);
    } else {
      throw new BadRequestException('Unsupported reportKey (supported: shipments, freight_expenditure, outstanding_invoices)');
    }

    if (format === 'pdf') {
      const pdf = generateReportPdf({
        company: {
          name: company?.name || 'Web D3 Transport',
          address: company?.address || '',
          phone: company?.phone || '',
          gstin: company?.gstin || null
        },
        title,
        subtitle: `Customer: ${customer?.displayName || ''} | Generated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
        summaryPairs: [['Rows', String(rows.length)]],
        headers,
        rows
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${reportKey}.pdf"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdf);
      return;
    }

    const csv = [headers.map(sanitizeCsvCell).join(','), ...rows.map(r => r.map(sanitizeCsvCell).join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${reportKey}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv);
  }

  // ==================== TRANSPORTER ADMIN PORTAL MANAGEMENT ====================

  private async inviteCustomerUserInternal(companyId: string, customerId: string, d: z.infer<typeof customerUserCreateSchema>, actorId: string) {
    const email = d.email.toLowerCase();
    const existing = await this.db.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException('A user with this email already exists');
    const role = await this.ensureCustomerRole(companyId, d.roleName);
    const passwordHash = await bcrypt.hash(d.initialPassword || newToken(), 12);
    const user = await this.db.user.create({
      data: {
        companyId,
        customerId,
        email,
        phone: d.phone || null,
        name: d.name,
        passwordHash,
        roleId: role.id,
        active: Boolean(d.initialPassword),
        customerLocationIds: d.customerLocationIds || [],
        preferredLanguage: d.preferredLanguage
      },
      select: { id: true, name: true, email: true, phone: true, active: true, preferredLanguage: true, customerLocationIds: true, role: { select: { name: true } } }
    });
    const activationToken = newToken();
    await this.db.passwordReset.create({
      data: { companyId, userId: user.id, tokenHash: hashToken(activationToken), expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000) }
    });
    await this.db.auditEvent.create({
      data: { companyId, actorId, action: 'customer_portal.user_invited', entity: 'customer', entityId: customerId, detail: { userId: user.id, roleName: d.roleName } }
    });
    return {
      user,
      ...(process.env.NODE_ENV !== 'production' ? { developmentActivationToken: activationToken } : {})
    };
  }

  async adminOverview(actor: Actor) {
    requirePermission(actor, 'customer_portal.manage');
    const [customers, portalUsers, pendingBookings, pendingChanges, pendingPayments, tickets, corrections] = await Promise.all([
      this.db.customer.findMany({
        where: { companyId: actor.companyId, ...branchWhere(actor), active: true },
        select: { id: true, code: true, displayName: true, email: true, phone: true, portalEnabled: true, portalVisibilityPolicy: true, _count: { select: { portalUsers: true } } },
        orderBy: { displayName: 'asc' },
        take: 100
      }),
      this.db.user.findMany({
        where: { companyId: actor.companyId, customerId: { not: null } },
        select: { id: true, name: true, email: true, active: true, customerId: true, customer: { select: { displayName: true } }, role: { select: { name: true } }, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 100
      }),
      this.db.booking.findMany({
        where: { companyId: actor.companyId, ...branchWhere(actor), customerRequestStatus: { in: ['CUSTOMER_SUBMITTED', 'UNDER_REVIEW'] } },
        include: { customer: { select: { displayName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50
      }),
      this.db.customerBookingChangeRequest.findMany({
        where: { companyId: actor.companyId, status: 'PENDING' },
        include: { customer: { select: { displayName: true } }, booking: { select: { bookingNumber: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50
      }),
      this.db.customerPaymentReport.findMany({
        where: { companyId: actor.companyId, status: 'PENDING_VERIFICATION' },
        include: { customer: { select: { displayName: true } }, invoice: { select: { invoiceNumber: true, balanceAmount: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50
      }),
      this.db.customerSupportTicket.findMany({
        where: { companyId: actor.companyId },
        include: { customer: { select: { displayName: true } }, _count: { select: { messages: true } } },
        orderBy: { updatedAt: 'desc' },
        take: 50
      }),
      this.db.customerProfileCorrectionRequest.findMany({
        where: { companyId: actor.companyId, status: 'PENDING' },
        include: { customer: { select: { displayName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 50
      })
    ]);
    return { customers, portalUsers, pendingBookings, pendingChanges, pendingPayments, tickets, corrections };
  }

  async adminEnableCustomerPortal(customerId: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'customer_portal.manage');
    checkUuid(customerId);
    const d = parse(adminEnablePortalSchema, body);
    const customer = await this.db.customer.findFirst({ where: { id: customerId, companyId: actor.companyId } });
    if (!customer) throw new NotFoundException();
    if (customer.branchId) requireBranch(actor, customer.branchId);
    const updated = await this.db.customer.update({
      where: { id: customer.id },
      data: {
        portalEnabled: d.portalEnabled,
        ...(d.portalVisibilityPolicy ? { portalVisibilityPolicy: { ...parseVisibilityPolicy(customer.portalVisibilityPolicy), ...d.portalVisibilityPolicy } } : {})
      }
    });
    if (!d.portalEnabled) {
      const userIds = (await this.db.user.findMany({ where: { companyId: actor.companyId, customerId: customer.id }, select: { id: true } })).map(u => u.id);
      if (userIds.length) {
        await this.db.session.updateMany({ where: { userId: { in: userIds }, revokedAt: null }, data: { revokedAt: new Date() } });
      }
    }
    return updated;
  }

  async adminInviteCustomerUser(customerId: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'customer_portal.manage');
    checkUuid(customerId);
    const d = parse(customerUserCreateSchema, body);
    const customer = await this.db.customer.findFirst({ where: { id: customerId, companyId: actor.companyId, active: true } });
    if (!customer) throw new NotFoundException();
    if (customer.branchId) requireBranch(actor, customer.branchId);
    if (!customer.portalEnabled) {
      await this.db.customer.update({ where: { id: customer.id }, data: { portalEnabled: true } });
    }
    return this.inviteCustomerUserInternal(actor.companyId, customer.id, d, actor.id);
  }

  async adminPatchCustomerUser(userId: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'customer_portal.manage');
    checkUuid(userId);
    const d = parse(customerUserPatchSchema, body);
    const target = await this.db.user.findFirst({ where: { id: userId, companyId: actor.companyId, customerId: { not: null } } });
    if (!target) throw new NotFoundException();
    const data: Prisma.UserUpdateInput = {};
    if (d.active !== undefined) data.active = d.active;
    if (d.roleName) {
      const role = await this.ensureCustomerRole(actor.companyId, d.roleName);
      data.role = { connect: { id: role.id } };
    }
    const updated = await this.db.user.update({ where: { id: target.id }, data, select: { id: true, name: true, email: true, active: true, role: { select: { name: true } } } });
    if (d.active === false) {
      await this.db.session.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    return updated;
  }

  async adminReviewBookingRequest(bookingId: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'bookings.confirm');
    checkUuid(bookingId);
    const d = parse(adminReviewBookingSchema, body);
    const booking = await this.db.booking.findFirst({ where: { id: bookingId, companyId: actor.companyId } });
    if (!booking) throw new NotFoundException();
    requireBranch(actor, booking.branchId);

    const updateData: Prisma.BookingUpdateInput = d.decision === 'CONFIRM'
      ? { status: 'CONFIRMED', customerRequestStatus: 'CONFIRMED', readyForDispatch: true, confirmedById: actor.id, confirmedAt: new Date() }
      : d.decision === 'HOLD'
        ? { status: 'ON_HOLD', customerRequestStatus: 'ON_HOLD', holdReason: d.reason || 'Placed on hold by transport office' }
        : { status: 'CANCELLED', customerRequestStatus: 'REJECTED', customerRejectionReason: d.reason || 'Rejected by transport office', cancellationReason: d.reason || 'Rejected' };

    const updated = await this.db.$transaction(async tx => {
      const res = await tx.booking.update({ where: { id: booking.id }, data: updateData });
      await recordActivity(tx, actor, 'BOOKING', booking.id, `OFFICE_${d.decision}`, { fromStatus: booking.status, toStatus: res.status, note: d.reason || `Office ${d.decision}` });
      return res;
    });
    await this.notifyCustomerUsers(actor.companyId, booking.customerId, `Booking ${booking.bookingNumber} ${d.decision.toLowerCase()}`, d.reason || `Status updated to ${updated.status}.`, 'booking', booking.id);
    return updated;
  }

  async adminReviewChangeRequest(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'customer_portal.manage');
    checkUuid(id);
    const d = parse(adminReviewChangeSchema, body);
    const reqRow = await this.db.customerBookingChangeRequest.findFirst({ where: { id, companyId: actor.companyId }, include: { booking: true } });
    if (!reqRow) throw new NotFoundException();
    const updated = await this.db.$transaction(async tx => {
      const r = await tx.customerBookingChangeRequest.update({
        where: { id: reqRow.id },
        data: { status: d.status, reviewedById: actor.id, reviewedAt: new Date(), reviewNotes: d.reviewNotes || null }
      });
      if (d.status === 'APPROVED' && reqRow.requestType === 'CANCELLATION') {
        await tx.booking.update({
          where: { id: reqRow.bookingId },
          data: { status: 'CANCELLED', readyForDispatch: false, cancellationReason: `Customer cancellation approved: ${reqRow.reason}` }
        });
      }
      return r;
    });
    await this.notifyCustomerUsers(actor.companyId, reqRow.customerId, `Booking ${reqRow.requestType.toLowerCase()} ${d.status.toLowerCase()}`, d.reviewNotes || `Request for ${reqRow.booking.bookingNumber} was ${d.status}.`, 'booking', reqRow.bookingId);
    return updated;
  }

  async adminVerifyPaymentReport(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'payments.write');
    checkUuid(id);
    const d = parse(adminVerifyPaymentSchema, body);

    // The report is locked before its status is read, and the receipt is posted in the same transaction,
    // so concurrent approvals cannot post twice and a failure cannot leave a receipt without a verified report.
    const { report, payment } = await inTransaction(this.db, undefined, async tx => {
      await lockRows(tx, 'CustomerPaymentReport', actor.companyId, [id]);
      const pending = await tx.customerPaymentReport.findFirst({ where: { id, companyId: actor.companyId }, include: { customer: true, invoice: true } });
      if (!pending) throw new NotFoundException();
      if (pending.status !== 'PENDING_VERIFICATION') throw new ConflictException('Payment report has already been processed');

      if (d.status === 'REJECTED') {
        const rejected = await tx.customerPaymentReport.update({
          where: { id },
          data: { status: 'REJECTED', verifiedById: actor.id, verifiedAt: new Date(), verificationNotes: d.verificationNotes || 'Rejected by finance' }
        });
        return { report: rejected, payment: null };
      }

      if (!d.cashBankAccountId) throw new BadRequestException('cashBankAccountId is required to verify and post a customer payment');
      const branchId = pending.invoice?.branchId || pending.customer.branchId || (await tx.branch.findFirst({ where: { companyId: actor.companyId, active: true } }))?.id;
      if (!branchId) throw new BadRequestException('No active branch available for payment posting');

      // Reuse existing Phase 4 PaymentsService to post genuine PaymentTransaction + invoice allocation + balanced ledger journal!
      const posted = await this.payments.createInTransaction(tx, {
        branchId,
        direction: 'RECEIPT',
        partyType: 'CUSTOMER',
        customerId: pending.customerId,
        cashBankAccountId: d.cashBankAccountId,
        paymentMethod: pending.paymentMethod,
        paymentDate: pending.paymentDate.toISOString(),
        referenceNumber: pending.paymentReference,
        amount: pending.amount.toString(),
        externalExecutionStatus: 'VERIFIED_EXTERNALLY',
        notes: `Verified customer portal payment report (${pending.paymentReference}). ${d.verificationNotes || ''}`.trim(),
        allocations: pending.invoiceId ? [{ invoiceId: pending.invoiceId, amount: pending.amount.toString() }] : []
      }, actor);
      const verified = await tx.customerPaymentReport.update({
        where: { id },
        data: {
          status: 'VERIFIED',
          verifiedById: actor.id,
          verifiedAt: new Date(),
          verificationNotes: d.verificationNotes || 'Verified and reconciled against bank/cash account',
          paymentTransactionId: posted.id
        }
      });
      return { report: verified, payment: posted };
    });

    if (!payment) {
      await this.notifyCustomerUsers(actor.companyId, report.customerId, `Payment report ${report.paymentReference} rejected`, d.verificationNotes || 'Could not verify bank reference.', 'payment_report', report.id);
      return report;
    }
    await this.notifyCustomerUsers(actor.companyId, report.customerId, `Payment ${report.paymentReference} verified`, `Receipt ${payment.voucherNumber} posted for INR ${report.amount}.`, 'payment_report', report.id);
    return { report, payment };
  }

  async adminGetTicket(id: string, actor: Actor) {
    requirePermission(actor, 'customer_portal.manage');
    checkUuid(id);
    const ticket = await this.db.customerSupportTicket.findFirst({
      where: { id, companyId: actor.companyId },
      include: { customer: { select: { displayName: true, code: true } }, messages: { orderBy: { createdAt: 'asc' } } }
    });
    if (!ticket) throw new NotFoundException();
    return ticket;
  }

  async adminReplyTicket(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'customer_portal.manage');
    checkUuid(id);
    const d = parse(ticketMessageSchema, body);
    const ticket = await this.db.customerSupportTicket.findFirst({ where: { id, companyId: actor.companyId } });
    if (!ticket) throw new NotFoundException();
    const msg = await this.db.customerSupportMessage.create({
      data: {
        ticketId: ticket.id,
        senderUserId: actor.id,
        senderType: 'TRANSPORTER',
        isInternalNote: Boolean(d.isInternalNote),
        body: d.body,
        documentId: d.documentId || null
      }
    });
    if (!d.isInternalNote) {
      await this.notifyCustomerUsers(actor.companyId, ticket.customerId, `Support update on ${ticket.ticketNumber}`, d.body.slice(0, 120), 'support_ticket', ticket.id);
    }
    return msg;
  }

  async adminUpdateTicketStatus(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'customer_portal.manage');
    checkUuid(id);
    const d = parse(adminTicketStatusSchema, body);
    const ticket = await this.db.customerSupportTicket.findFirst({ where: { id, companyId: actor.companyId } });
    if (!ticket) throw new NotFoundException();
    const updated = await this.db.customerSupportTicket.update({
      where: { id: ticket.id },
      data: {
        status: d.status,
        assignedToUserId: d.assignedToUserId !== undefined ? d.assignedToUserId : ticket.assignedToUserId,
        resolvedAt: d.status === 'RESOLVED' ? new Date() : ticket.resolvedAt,
        closedAt: d.status === 'CLOSED' ? new Date() : ticket.closedAt
      }
    });
    await this.notifyCustomerUsers(actor.companyId, ticket.customerId, `Ticket ${ticket.ticketNumber} status: ${d.status}`, `Your support request is now ${d.status}.`, 'support_ticket', ticket.id);
    return updated;
  }

  async adminReviewProfileCorrection(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'customers.write');
    checkUuid(id);
    const d = parse(adminReviewChangeSchema, body);
    const reqRow = await this.db.customerProfileCorrectionRequest.findFirst({ where: { id, companyId: actor.companyId } });
    if (!reqRow) throw new NotFoundException();
    const updated = await this.db.$transaction(async tx => {
      const r = await tx.customerProfileCorrectionRequest.update({
        where: { id: reqRow.id },
        data: { status: d.status, reviewedById: actor.id, reviewedAt: new Date(), reviewNotes: d.reviewNotes || null }
      });
      if (d.status === 'APPROVED' && ['legalName', 'displayName', 'gstin', 'phone', 'email', 'paymentTerms'].includes(reqRow.fieldName)) {
        await tx.customer.update({ where: { id: reqRow.customerId }, data: { [reqRow.fieldName]: reqRow.requestedValue } });
      }
      return r;
    });
    await this.notifyCustomerUsers(actor.companyId, reqRow.customerId, `Profile correction ${d.status.toLowerCase()}`, `Field ${reqRow.fieldName} update was ${d.status}.`, 'customer_profile', reqRow.customerId);
    return updated;
  }
}

@Controller('api/customer-portal')
export class CustomerPortalController {
  constructor(@Inject(CustomerPortalService) private svc: CustomerPortalService, @Inject(Db) private db: Db) {}

  @Post('auth/login') @HttpCode(200)
  login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.svc.login(body, req, res);
  }

  @Post('auth/activate') @HttpCode(200)
  activate(@Body() body: unknown) { return this.svc.activate(body); }

  @Post('auth/forgot-password') @HttpCode(200)
  forgot(@Body() body: unknown) { return this.svc.forgotPassword(body); }

  @Post('auth/reset-password') @HttpCode(200)
  reset(@Body() body: unknown) { return this.svc.resetPassword(body); }

  @Post('auth/logout') @HttpCode(200)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.svc.logout(req, res); }

  @Get('auth/me')
  async me(@Req() req: Request) { return this.svc.me(await actorFromRequest(this.db, req)); }

  @Get('profile')
  async profile(@Req() req: Request) { return this.svc.getProfile(await actorFromRequest(this.db, req)); }

  @Post('profile/correction-requests')
  async requestCorrection(@Body() body: unknown, @Req() req: Request) { return this.svc.requestProfileCorrection(body, await actorFromRequest(this.db, req)); }

  @Patch('profile/language')
  async setLanguage(@Body() body: { preferredLanguage?: string }, @Req() req: Request) {
    return this.svc.updateLanguage(body?.preferredLanguage || 'en', await actorFromRequest(this.db, req));
  }

  @Get('users')
  async users(@Req() req: Request) { return this.svc.listCustomerUsers(await actorFromRequest(this.db, req)); }

  @Post('users')
  async createUser(@Body() body: unknown, @Req() req: Request) { return this.svc.createCustomerUser(body, await actorFromRequest(this.db, req)); }

  @Patch('users/:id')
  async patchUser(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) { return this.svc.patchCustomerUser(id, body, await actorFromRequest(this.db, req)); }

  @Get('addresses')
  async addresses(@Req() req: Request) { return this.svc.listSavedAddresses(await actorFromRequest(this.db, req)); }

  @Post('addresses')
  async createAddress(@Body() body: unknown, @Req() req: Request) { return this.svc.createSavedAddress(body, await actorFromRequest(this.db, req)); }

  @Delete('addresses/:id')
  async deleteAddress(@Param('id') id: string, @Req() req: Request) { return this.svc.deleteSavedAddress(id, await actorFromRequest(this.db, req)); }

  @Get('templates')
  async templates(@Req() req: Request) { return this.svc.listTemplates(await actorFromRequest(this.db, req)); }

  @Post('templates')
  async createTemplate(@Body() body: unknown, @Req() req: Request) { return this.svc.createTemplate(body, await actorFromRequest(this.db, req)); }

  @Delete('templates/:id')
  async deleteTemplate(@Param('id') id: string, @Req() req: Request) { return this.svc.deleteTemplate(id, await actorFromRequest(this.db, req)); }

  @Get('dashboard')
  async dashboard(@Query() q: Record<string, string>, @Req() req: Request) { return this.svc.dashboard(await actorFromRequest(this.db, req), q); }

  @Get('enquiries')
  async enquiries(@Req() req: Request) { return this.svc.listEnquiries(await actorFromRequest(this.db, req)); }

  @Post('enquiries')
  async createEnquiry(@Body() body: unknown, @Req() req: Request) { return this.svc.createEnquiry(body, await actorFromRequest(this.db, req)); }

  @Post('enquiries/estimate') @HttpCode(200)
  async estimate(@Body() body: unknown, @Req() req: Request) { return this.svc.estimateFreight(body, await actorFromRequest(this.db, req)); }

  @Get('quotations')
  async quotations(@Req() req: Request) { return this.svc.listQuotations(await actorFromRequest(this.db, req)); }

  @Get('quotations/:id')
  async quotation(@Param('id') id: string, @Req() req: Request) { return this.svc.getQuotation(id, await actorFromRequest(this.db, req)); }

  @Get('quotations/:id/pdf')
  async quotationPdf(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.svc.getQuotationPdf(id, await actorFromRequest(this.db, req), res);
  }

  @Post('quotations/:id/respond') @HttpCode(200)
  async respondQuotation(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.respondToQuotation(id, body, await actorFromRequest(this.db, req));
  }

  @Get('bookings')
  async bookings(@Query() q: Record<string, string>, @Req() req: Request) { return this.svc.listBookings(await actorFromRequest(this.db, req), q); }

  @Get('bookings/:id')
  async booking(@Param('id') id: string, @Req() req: Request) { return this.svc.getBooking(id, await actorFromRequest(this.db, req)); }

  @Post('bookings')
  async createBooking(@Body() body: unknown, @Req() req: Request) { return this.svc.createBooking(body, await actorFromRequest(this.db, req)); }

  @Post('bookings/import-preview') @HttpCode(200)
  async importPreview(@Body() body: { csvText?: string }, @Req() req: Request) { return this.svc.previewBulkBookingCsv(body, await actorFromRequest(this.db, req)); }

  @Post('bookings/import-apply')
  async importApply(@Body() body: { csvText?: string }, @Req() req: Request) { return this.svc.applyBulkBookingCsv(body, await actorFromRequest(this.db, req)); }

  @Post('bookings/:id/change-requests')
  async changeRequest(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.createBookingChangeRequest(id, body, await actorFromRequest(this.db, req));
  }

  @Get('shipments')
  async shipments(@Query() q: Record<string, string>, @Req() req: Request) { return this.svc.listShipments(await actorFromRequest(this.db, req), q); }

  @Get('shipments/:id')
  async shipment(@Param('id') id: string, @Req() req: Request) { return this.svc.getShipmentTracking(id, await actorFromRequest(this.db, req)); }

  @Post('shipments/:id/share-link')
  async shareLink(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.createPublicShareLink(id, body, await actorFromRequest(this.db, req));
  }

  @Delete('share-links/:id')
  async revokeShare(@Param('id') id: string, @Req() req: Request) { return this.svc.revokePublicShareLink(id, await actorFromRequest(this.db, req)); }

  @Get('documents')
  async documents(@Query() q: Record<string, string>, @Req() req: Request) { return this.svc.listDocuments(await actorFromRequest(this.db, req), q); }

  @Post('documents')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }))
  async uploadDoc(@UploadedFile() file: Express.Multer.File, @Body() body: Record<string, string>, @Req() req: Request) {
    return this.svc.uploadDocument(file, body, await actorFromRequest(this.db, req));
  }

  @Get('documents/:id/download')
  async downloadDoc(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.svc.downloadDocument(id, await actorFromRequest(this.db, req), req, res);
  }

  @Get('lorry-receipts/:id/pdf')
  async lrPdf(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.svc.downloadLrPdf(id, await actorFromRequest(this.db, req), res);
  }

  @Get('deliveries/:id/ack-pdf')
  async delAckPdf(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.svc.downloadDeliveryAckPdf(id, await actorFromRequest(this.db, req), res);
  }

  @Get('finance/invoices')
  async invoices(@Query() q: Record<string, string>, @Req() req: Request) { return this.svc.listInvoices(await actorFromRequest(this.db, req), q); }

  @Get('finance/invoices/:id/pdf')
  async invoicePdf(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    return this.svc.downloadInvoicePdf(id, await actorFromRequest(this.db, req), res);
  }

  @Get('finance/statement')
  async statement(@Req() req: Request) { return this.svc.getAccountStatement(await actorFromRequest(this.db, req)); }

  @Post('finance/payment-reports')
  async submitPayment(@Body() body: unknown, @Req() req: Request) { return this.svc.submitPaymentReport(body, await actorFromRequest(this.db, req)); }

  @Post('finance/invoices/:id/dispute')
  async disputeInvoice(@Param('id') id: string, @Body() body: { subject?: string; message?: string }, @Req() req: Request) {
    return this.svc.disputeInvoice(id, body, await actorFromRequest(this.db, req));
  }

  @Get('support/tickets')
  async tickets(@Req() req: Request) { return this.svc.listSupportTickets(await actorFromRequest(this.db, req)); }

  @Get('support/tickets/:id')
  async ticket(@Param('id') id: string, @Req() req: Request) { return this.svc.getSupportTicket(id, await actorFromRequest(this.db, req)); }

  @Post('support/tickets')
  async createTicket(@Body() body: unknown, @Req() req: Request) { return this.svc.createSupportTicket(body, await actorFromRequest(this.db, req)); }

  @Post('support/tickets/:id/messages')
  async addMessage(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.addCustomerTicketMessage(id, body, await actorFromRequest(this.db, req));
  }

  @Patch('support/tickets/:id/reopen')
  async reopenTicket(@Param('id') id: string, @Req() req: Request) { return this.svc.reopenSupportTicket(id, await actorFromRequest(this.db, req)); }

  @Get('notifications')
  async notifications(@Req() req: Request) { return this.svc.listNotifications(await actorFromRequest(this.db, req)); }

  @Patch('notifications/:id/read')
  async readNotification(@Param('id') id: string, @Req() req: Request) { return this.svc.markNotificationRead(id, await actorFromRequest(this.db, req)); }

  @Post('notifications/read-all') @HttpCode(200)
  async readAllNotifications(@Req() req: Request) { return this.svc.markAllNotificationsRead(await actorFromRequest(this.db, req)); }

  @Get('reports/overview')
  async reportsOverview(@Query() q: Record<string, string>, @Req() req: Request) { return this.svc.getReportsOverview(await actorFromRequest(this.db, req), q); }

  @Get('reports/:reportKey/export')
  async exportReport(@Param('reportKey') key: string, @Query('format') format: string, @Req() req: Request, @Res() res: Response) {
    return this.svc.exportReport(key, format || 'csv', await actorFromRequest(this.db, req), res);
  }
}

@Controller('api/public')
export class PublicTrackingController {
  constructor(@Inject(CustomerPortalService) private svc: CustomerPortalService) {}

  @Get('track/:token')
  track(@Param('token') token: string, @Req() req: Request) {
    return this.svc.getPublicTrackingByToken(token, req.ip || 'unknown');
  }
}

@Controller('api/admin/customer-portal')
export class AdminCustomerPortalController {
  constructor(@Inject(CustomerPortalService) private svc: CustomerPortalService, @Inject(Db) private db: Db) {}

  @Get('overview')
  async overview(@Req() req: Request) { return this.svc.adminOverview(await actorFromRequest(this.db, req)); }

  @Post('customers/:customerId/enable') @HttpCode(200)
  async enable(@Param('customerId') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.adminEnableCustomerPortal(id, body, await actorFromRequest(this.db, req));
  }

  @Post('customers/:customerId/invite-user')
  async invite(@Param('customerId') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.adminInviteCustomerUser(id, body, await actorFromRequest(this.db, req));
  }

  @Patch('users/:userId/status')
  async patchUser(@Param('userId') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.adminPatchCustomerUser(id, body, await actorFromRequest(this.db, req));
  }

  @Patch('bookings/:bookingId/review')
  async reviewBooking(@Param('bookingId') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.adminReviewBookingRequest(id, body, await actorFromRequest(this.db, req));
  }

  @Patch('change-requests/:id/review')
  async reviewChange(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.adminReviewChangeRequest(id, body, await actorFromRequest(this.db, req));
  }

  @Patch('payment-reports/:id/verify')
  async verifyPayment(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.adminVerifyPaymentReport(id, body, await actorFromRequest(this.db, req));
  }

  @Get('tickets/:id')
  async ticket(@Param('id') id: string, @Req() req: Request) { return this.svc.adminGetTicket(id, await actorFromRequest(this.db, req)); }

  @Post('tickets/:id/messages')
  async replyTicket(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.adminReplyTicket(id, body, await actorFromRequest(this.db, req));
  }

  @Patch('tickets/:id/status')
  async ticketStatus(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.adminUpdateTicketStatus(id, body, await actorFromRequest(this.db, req));
  }

  @Patch('correction-requests/:id/review')
  async reviewCorrection(@Param('id') id: string, @Body() body: unknown, @Req() req: Request) {
    return this.svc.adminReviewProfileCorrection(id, body, await actorFromRequest(this.db, req));
  }
}
