import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { actorFromRequest, checkUuid, requireBranch, requirePermission } from './security';
import { financialYearLabel } from './sequences';
import { createSignedDocumentToken, getStorageProvider, MalwareScanResult, sanitizeFilename, scanUploadedBuffer, sha256Hex, validateDocumentFile, verifySignedDocumentToken } from './storage';
import { recordQuarantinedUpload } from './logger';

export { MalwareScanResult, scanUploadedBuffer };

export function expiryCutoff(withinDays: number, now = new Date()) {
  return new Date(now.getTime() + withinDays * 86400000);
}

const VALID_KINDS = [
  'vehicle', 'driver', 'transporter', 'customer',
  'trip', 'booking', 'quotation', 'consignment', 'lorryReceipt',
  'delivery', 'incident', 'expense', 'vendorBill', 'invoice', 'maintenanceWorkOrder'
] as const;
type DocKind = typeof VALID_KINDS[number];

const verifySchema = z.object({
  verificationStatus: z.enum(['INTERNALLY_VERIFIED', 'EXTERNALLY_VERIFIED', 'REJECTED']),
  verificationSource: z.enum(['INTERNAL', 'EXTERNAL_MANUAL_REF']).default('INTERNAL'),
  verificationNotes: z.string().trim().max(1000).nullish()
});

const metadataSchema = z.object({
  referenceNumber: z.string().trim().max(120).nullish(),
  issuingAuthority: z.string().trim().max(160).nullish(),
  issueDate: z.string().datetime({ offset: true }).nullish(),
  expiryDate: z.string().datetime({ offset: true }).nullish(),
  retentionUntil: z.string().datetime({ offset: true }).nullish(),
  tags: z.array(z.string().trim().max(50)).max(20).optional()
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

@Injectable()
export class DocumentsService {
  constructor(@Inject(Db) private db: Db) {}

  async target(companyId: string, kind: string, id: string) {
    checkUuid(id);
    let row: any = null;
    switch (kind as DocKind) {
      case 'vehicle': row = await this.db.vehicle.findFirst({ where: { id, companyId } }); break;
      case 'driver': row = await this.db.driver.findFirst({ where: { id, companyId } }); break;
      case 'transporter': row = await this.db.transporter.findFirst({ where: { id, companyId } }); break;
      case 'customer': row = await this.db.customer.findFirst({ where: { id, companyId } }); break;
      case 'trip': row = await this.db.trip.findFirst({ where: { id, companyId } }); break;
      case 'booking': row = await this.db.booking.findFirst({ where: { id, companyId } }); break;
      case 'quotation': row = await this.db.quotation.findFirst({ where: { id, companyId } }); break;
      case 'consignment': row = await this.db.consignment.findFirst({ where: { id, companyId } }); break;
      case 'lorryReceipt': row = await this.db.lorryReceipt.findFirst({ where: { id, companyId } }); break;
      case 'delivery': row = await this.db.deliveryRecord.findFirst({ where: { id, companyId } }); break;
      case 'incident': row = await this.db.operationalIncident.findFirst({ where: { id, companyId } }); break;
      case 'expense': row = await this.db.tripExpense.findFirst({ where: { id, companyId } }); break;
      case 'vendorBill': row = await this.db.vendorBill.findFirst({ where: { id, companyId } }); break;
      case 'invoice': row = await this.db.freightInvoice.findFirst({ where: { id, companyId } }); break;
      case 'maintenanceWorkOrder': row = await this.db.maintenanceWorkOrder.findFirst({ where: { id, companyId } }); break;
      default: row = null;
    }
    if (!row) throw new NotFoundException();
    return row;
  }

  resolveBranchId(row: any): string | null {
    return row.branchId
      || row.vehicle?.branchId
      || row.driver?.branchId
      || row.transporter?.branchId
      || row.customer?.branchId
      || row.trip?.branchId
      || row.booking?.branchId
      || row.quotation?.branchId
      || row.consignment?.branchId
      || row.lorryReceipt?.branchId
      || row.delivery?.branchId
      || row.incident?.branchId
      || row.expense?.branchId
      || row.vendorBill?.branchId
      || row.invoice?.branchId
      || row.maintenanceWorkOrder?.branchId
      || null;
  }
}

@Controller('api/documents')
export class DocumentsController {
  constructor(@Inject(Db) private db: Db, @Inject(DocumentsService) private service: DocumentsService) {}

  @Get()
  async list(@Req() req: Request, @Query('kind') kind?: string, @Query('recordId') recordId?: string, @Query('includeHistory') includeHistory?: string) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.read');
    if (!kind || !recordId || !(VALID_KINDS as readonly string[]).includes(kind)) throw new BadRequestException('Valid kind and recordId are required');
    const target = await this.service.target(actor.companyId, kind, recordId);
    if (target.branchId) requireBranch(actor, target.branchId);
    const where: any = { companyId: actor.companyId, archivedAt: null };
    if (includeHistory !== 'true') where.isLatestVersion = true;
    where[`${kind}Id`] = recordId;
    const rows = await this.db.document.findMany({ where, orderBy: [{ uploadedAt: 'desc' }, { versionNumber: 'desc' }] });
    return rows.map(({ storagePath: _storagePath, ...row }) => row);
  }

  @Get('search')
  async search(@Req() req: Request, @Query() query: Record<string, string>) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 25));

    const where: Prisma.DocumentWhereInput = { companyId: actor.companyId };
    if (query.includeArchived !== 'true') where.archivedAt = null;
    if (query.latestOnly !== 'false') where.isLatestVersion = true;
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    else if (!actor.allBranches) where.OR = [{ branchId: null }, { branchId: { in: actor.branchIds } }];

    if (query.type) where.type = { contains: query.type.trim().slice(0, 80), mode: 'insensitive' };
    if (query.category) where.category = query.category;
    if (query.referenceNumber) where.referenceNumber = { contains: query.referenceNumber.trim().slice(0, 80), mode: 'insensitive' };
    if (query.financialYear) where.financialYear = query.financialYear;
    if (query.verificationStatus) where.verificationStatus = query.verificationStatus;
    if (query.scanStatus) where.scanStatus = query.scanStatus;
    if (query.quarantined === 'true' || query.quarantined === 'false') where.quarantined = query.quarantined === 'true';

    for (const fk of ['customerId', 'transporterId', 'vehicleId', 'driverId', 'bookingId', 'tripId', 'consignmentId', 'invoiceId', 'vendorBillId', 'maintenanceWorkOrderId'] as const) {
      if (query[fk]) { checkUuid(query[fk]); (where as any)[fk] = query[fk]; }
    }
    if (query.fromDate || query.toDate) {
      where.uploadedAt = { ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}), ...(query.toDate ? { lte: new Date(query.toDate) } : {}) };
    }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.AND = [{
        OR: [
          { originalName: { contains: q, mode: 'insensitive' } },
          { type: { contains: q, mode: 'insensitive' } },
          { referenceNumber: { contains: q, mode: 'insensitive' } },
          { issuingAuthority: { contains: q, mode: 'insensitive' } }
        ]
      }];
    }

    const [items, total] = await Promise.all([
      this.db.document.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          vehicle: { select: { id: true, registrationNumber: true } },
          driver: { select: { id: true, name: true } },
          customer: { select: { id: true, displayName: true } },
          transporter: { select: { id: true, legalName: true } },
          trip: { select: { id: true, tripNumber: true } },
          booking: { select: { id: true, bookingNumber: true } },
          invoice: { select: { id: true, invoiceNumber: true } },
          maintenanceWorkOrder: { select: { id: true, workOrderNumber: true } }
        },
        orderBy: { uploadedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.document.count({ where })
    ]);
    return { items: items.map(({ storagePath: _sp, ...rest }) => rest), total, page, limit };
  }

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async upload(@Req() req: Request, @UploadedFile() file: Express.Multer.File) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.write');
    const body = req.body as Record<string, string>;
    if (!file) throw new BadRequestException('PDF, PNG or JPEG file required (maximum 10 MB)');
    const check = validateDocumentFile(file.mimetype, file.buffer);
    if (!check.ok) throw new BadRequestException(check.error);
    if (!body.kind || !(VALID_KINDS as readonly string[]).includes(body.kind) || !body.recordId || !body.type?.trim()) {
      throw new BadRequestException('kind, recordId and type are required');
    }
    const target = await this.service.target(actor.companyId, body.kind, body.recordId);
    if (target.branchId) requireBranch(actor, target.branchId);
    const expiryDate = body.expiryDate ? new Date(body.expiryDate) : null;
    if (expiryDate && Number.isNaN(expiryDate.getTime())) throw new BadRequestException('Invalid expiry date');
    const issueDate = body.issueDate ? new Date(body.issueDate) : null;
    if (issueDate && Number.isNaN(issueDate.getTime())) throw new BadRequestException('Invalid issue date');
    const retentionUntil = body.retentionUntil ? new Date(body.retentionUntil) : null;
    if (retentionUntil && Number.isNaN(retentionUntil.getTime())) throw new BadRequestException('Invalid retentionUntil date');

    const safeName = sanitizeFilename(file.originalname);
    const scan = await scanUploadedBuffer(file.buffer, safeName);
    const company = await this.db.company.findUnique({ where: { id: actor.companyId }, select: { financialYearStart: true, preferences: true } });
    const prefs = (company?.preferences || {}) as Record<string, any>;

    // Quarantine infected files, failed scans when a scanner is configured, or unscanned files when mandatory scanning is enforced
    const scannerConfigured = Boolean(process.env.CLAMAV_HOST || process.env.MALWARE_SCANNER_URL);
    let quarantined = false;
    let quarantineReason: string | null = null;
    if (scan.status === 'INFECTED') {
      quarantined = true;
      quarantineReason = scan.detail || 'Flagged as unsafe by malware scanner';
      recordQuarantinedUpload();
      if (prefs.quarantineInfected !== true && !scannerConfigured) {
        throw new BadRequestException('File rejected by security scanner');
      }
    } else if (scan.status === 'SCAN_FAILED') {
      quarantined = true;
      quarantineReason = scan.detail || 'Malware scanner unavailable or scan failed; quarantined until rescanned';
      recordQuarantinedUpload();
    } else if ((prefs.requireMalwareScanForRelease === true || scannerConfigured) && scan.status !== 'CLEAN') {
      quarantined = true;
      quarantineReason = scan.detail || 'Pending mandatory malware scan verification';
      recordQuarantinedUpload();
    }

    const storage = getStorageProvider();
    const storagePath = await storage.put(actor.companyId, file.buffer, file.mimetype);
    const fy = body.financialYear?.trim() || financialYearLabel(new Date(), company?.financialYearStart || 4);

    try {
      const data: any = {
        companyId: actor.companyId,
        branchId: target.branchId || null,
        type: body.type.trim().slice(0, 80),
        category: body.category?.trim().slice(0, 60) || null,
        referenceNumber: body.referenceNumber?.trim().slice(0, 120) || null,
        issuingAuthority: body.issuingAuthority?.trim().slice(0, 160) || null,
        issueDate,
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
        expiryDate,
        retentionUntil,
        tags: body.tags ? body.tags.split(',').map(t => t.trim()).filter(Boolean).slice(0, 20) : [],
        uploadedById: actor.id
      };
      data[`${body.kind}Id`] = body.recordId;
      const row = await this.db.$transaction(async tx => {
        const created = await tx.document.create({ data });
        if (body.kind === 'delivery' && !quarantined) {
          const nextPod = target.podStatus === 'REJECTED' ? 'RESUBMITTED' : target.podStatus === 'PENDING_UPLOAD' ? 'SUBMITTED' : target.podStatus;
          if (nextPod !== target.podStatus) {
            await tx.deliveryRecord.update({ where: { id: body.recordId }, data: { podStatus: nextPod } });
          }
        }
        await tx.documentAccessLog.create({
          data: { companyId: actor.companyId, documentId: created.id, actorId: actor.id, actorName: actor.name, action: quarantined ? 'QUARANTINE' : 'UPLOAD', ip: req.ip || null, detail: { scanStatus: scan.status, kind: body.kind, recordId: body.recordId } }
        });
        await tx.auditEvent.create({ data: { companyId: actor.companyId, actorId: actor.id, entity: 'documents', entityId: created.id, action: 'CREATE', detail: { kind: body.kind, recordId: body.recordId, category: data.category, quarantined } } });
        return created;
      });
      return { id: row.id, type: row.type, category: row.category, scanStatus: row.scanStatus, quarantined: row.quarantined, quarantineReason: row.quarantineReason, versionNumber: row.versionNumber, verificationStatus: row.verificationStatus, originalName: row.originalName, expiryDate: row.expiryDate };
    } catch (e) {
      await storage.deleteSafe(storagePath);
      throw e;
    }
  }

  @Post(':id/versions')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async uploadNewVersion(@Req() req: Request, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.write');
    checkUuid(id);
    if (!file) throw new BadRequestException('PDF, PNG or JPEG file required');
    const check = validateDocumentFile(file.mimetype, file.buffer);
    if (!check.ok) throw new BadRequestException(check.error);

    const prev = await this.db.document.findFirst({ where: { id, companyId: actor.companyId } });
    if (!prev) throw new NotFoundException();
    if (prev.branchId) requireBranch(actor, prev.branchId);

    const body = req.body as Record<string, string>;
    const expiryDate = body.expiryDate ? new Date(body.expiryDate) : prev.expiryDate;
    const issueDate = body.issueDate ? new Date(body.issueDate) : (body.issueDate === '' ? null : prev.issueDate);
    const safeName = sanitizeFilename(file.originalname);
    const scan = await scanUploadedBuffer(file.buffer, safeName);
    if (scan.status === 'INFECTED') throw new BadRequestException('File rejected by security scanner');

    const storage = getStorageProvider();
    const storagePath = await storage.put(actor.companyId, file.buffer, file.mimetype);
    const rootId = prev.parentDocumentId || prev.id;

    try {
      const created = await this.db.$transaction(async tx => {
        await tx.document.updateMany({
          where: { companyId: actor.companyId, OR: [{ id: rootId }, { parentDocumentId: rootId }], isLatestVersion: true },
          data: { isLatestVersion: false }
        });
        const maxV = await tx.document.aggregate({
          where: { companyId: actor.companyId, OR: [{ id: rootId }, { parentDocumentId: rootId }] },
          _max: { versionNumber: true }
        });
        const nextVer = (maxV._max.versionNumber || prev.versionNumber) + 1;
        const doc = await tx.document.create({
          data: {
            companyId: actor.companyId,
            branchId: prev.branchId,
            customerId: prev.customerId,
            vehicleId: prev.vehicleId,
            driverId: prev.driverId,
            transporterId: prev.transporterId,
            tripId: prev.tripId,
            bookingId: prev.bookingId,
            quotationId: prev.quotationId,
            consignmentId: prev.consignmentId,
            lorryReceiptId: prev.lorryReceiptId,
            deliveryId: prev.deliveryId,
            incidentId: prev.incidentId,
            expenseId: prev.expenseId,
            vendorBillId: prev.vendorBillId,
            invoiceId: prev.invoiceId,
            maintenanceWorkOrderId: prev.maintenanceWorkOrderId,
            type: prev.type,
            category: prev.category,
            referenceNumber: body.referenceNumber?.trim() || prev.referenceNumber,
            issuingAuthority: body.issuingAuthority?.trim() || prev.issuingAuthority,
            issueDate,
            expiryDate,
            financialYear: prev.financialYear,
            versionNumber: nextVer,
            parentDocumentId: rootId,
            isLatestVersion: true,
            verificationStatus: 'UNVERIFIED',
            verificationSource: 'INTERNAL',
            scanStatus: scan.status,
            storageProvider: storage.providerName,
            fileSize: file.buffer.length,
            sha256: sha256Hex(file.buffer),
            originalName: safeName,
            mimeType: file.mimetype,
            storagePath,
            retentionUntil: prev.retentionUntil,
            tags: prev.tags,
            uploadedById: actor.id
          }
        });
        await tx.documentAccessLog.create({
          data: { companyId: actor.companyId, documentId: doc.id, actorId: actor.id, actorName: actor.name, action: 'NEW_VERSION', ip: req.ip || null, detail: { versionNumber: nextVer, parentDocumentId: rootId } }
        });
        await tx.auditEvent.create({ data: { companyId: actor.companyId, actorId: actor.id, entity: 'documents', entityId: doc.id, action: 'RENEW_VERSION', detail: { previousId: prev.id, versionNumber: nextVer } } });
        return doc;
      });
      const { storagePath: _sp, ...safe } = created;
      return safe;
    } catch (e) {
      await storage.deleteSafe(storagePath);
      throw e;
    }
  }

  @Get(':id/versions')
  async listVersions(@Req() req: Request, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.read');
    checkUuid(id);
    const doc = await this.db.document.findFirst({ where: { id, companyId: actor.companyId } });
    if (!doc) throw new NotFoundException();
    if (doc.branchId) requireBranch(actor, doc.branchId);
    const rootId = doc.parentDocumentId || doc.id;
    const rows = await this.db.document.findMany({
      where: { companyId: actor.companyId, OR: [{ id: rootId }, { parentDocumentId: rootId }] },
      orderBy: { versionNumber: 'desc' }
    });
    return rows.map(({ storagePath: _sp, ...r }) => r);
  }

  @Patch(':id/verify')
  async verify(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'compliance.verify');
    checkUuid(id);
    const d = parse(verifySchema, body);
    const doc = await this.db.document.findFirst({ where: { id, companyId: actor.companyId } });
    if (!doc) throw new NotFoundException();
    if (doc.branchId) requireBranch(actor, doc.branchId);
    if (doc.quarantined || doc.scanStatus === 'INFECTED') {
      throw new BadRequestException('Quarantined or unsafe files cannot be verified');
    }
    const updated = await this.db.$transaction(async tx => {
      const row = await tx.document.update({
        where: { id },
        data: {
          verificationStatus: d.verificationStatus,
          verificationSource: d.verificationSource,
          verificationNotes: d.verificationNotes || null,
          verifiedById: actor.id,
          verifiedAt: new Date()
        }
      });
      await tx.documentAccessLog.create({
        data: { companyId: actor.companyId, documentId: id, actorId: actor.id, actorName: actor.name, action: d.verificationStatus === 'REJECTED' ? 'REJECT' : 'VERIFY', detail: d }
      });
      return row;
    });
    const { storagePath: _sp, ...safe } = updated;
    return safe;
  }

  @Patch(':id/quarantine')
  async updateQuarantine(@Req() req: Request, @Param('id') id: string, @Body() body: { quarantined: boolean; reason?: string }) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.quarantine');
    checkUuid(id);
    const doc = await this.db.document.findFirst({ where: { id, companyId: actor.companyId } });
    if (!doc) throw new NotFoundException();
    if (doc.branchId) requireBranch(actor, doc.branchId);
    if (!body.quarantined && doc.scanStatus === 'INFECTED') {
      throw new BadRequestException('Infected files cannot be released from quarantine');
    }
    const updated = await this.db.$transaction(async tx => {
      const row = await tx.document.update({
        where: { id },
        data: { quarantined: Boolean(body.quarantined), quarantineReason: body.quarantined ? (body.reason || 'Quarantined by administrator') : null }
      });
      await tx.documentAccessLog.create({
        data: { companyId: actor.companyId, documentId: id, actorId: actor.id, actorName: actor.name, action: body.quarantined ? 'QUARANTINE' : 'RELEASE_QUARANTINE', detail: { reason: body.reason || null } }
      });
      return row;
    });
    const { storagePath: _sp, ...safe } = updated;
    return safe;
  }

  @Patch(':id/metadata')
  async updateMetadata(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.manage');
    checkUuid(id);
    const d = parse(metadataSchema, body);
    const doc = await this.db.document.findFirst({ where: { id, companyId: actor.companyId } });
    if (!doc) throw new NotFoundException();
    if (doc.branchId) requireBranch(actor, doc.branchId);
    const updated = await this.db.document.update({
      where: { id },
      data: {
        referenceNumber: d.referenceNumber !== undefined ? d.referenceNumber : doc.referenceNumber,
        issuingAuthority: d.issuingAuthority !== undefined ? d.issuingAuthority : doc.issuingAuthority,
        issueDate: d.issueDate !== undefined ? (d.issueDate ? new Date(d.issueDate) : null) : doc.issueDate,
        expiryDate: d.expiryDate !== undefined ? (d.expiryDate ? new Date(d.expiryDate) : null) : doc.expiryDate,
        retentionUntil: d.retentionUntil !== undefined ? (d.retentionUntil ? new Date(d.retentionUntil) : null) : doc.retentionUntil,
        tags: d.tags !== undefined ? d.tags : doc.tags
      }
    });
    const { storagePath: _sp, ...safe } = updated;
    return safe;
  }

  @Patch(':id/archive')
  async archive(@Req() req: Request, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.archive');
    checkUuid(id);
    const doc = await this.db.document.findFirst({
      where: { id, companyId: actor.companyId },
      include: { trip: true, invoice: true, vendorBill: true, incident: true, expense: true }
    });
    if (!doc) throw new NotFoundException();
    if (doc.branchId) requireBranch(actor, doc.branchId);

    const now = new Date();
    if (doc.retentionUntil && doc.retentionUntil > now) {
      throw new ConflictException(`Document is under active retention policy until ${doc.retentionUntil.toISOString().slice(0, 10)}`);
    }
    if (doc.trip && !['COMPLETED', 'CANCELLED'].includes(doc.trip.status)) {
      throw new ConflictException(`Cannot archive document attached to active trip ${doc.trip.tripNumber}`);
    }
    if (doc.incident && !['RESOLVED', 'CLOSED'].includes(doc.incident.status)) {
      throw new ConflictException(`Cannot archive document linked to unresolved incident ${doc.incident.incidentNumber}`);
    }
    if (doc.invoice && ['FINALIZED', 'PARTIALLY_PAID'].includes(doc.invoice.status)) {
      throw new ConflictException(`Cannot archive document linked to open freight invoice ${doc.invoice.invoiceNumber}`);
    }
    if (doc.vendorBill && ['APPROVED', 'DISPUTED', 'PARTIALLY_PAID'].includes(doc.vendorBill.status)) {
      throw new ConflictException(`Cannot archive document linked to active vendor bill ${doc.vendorBill.billNumber}`);
    }

    const updated = await this.db.$transaction(async tx => {
      const row = await tx.document.update({ where: { id }, data: { archivedAt: now, archivedById: actor.id } });
      await tx.documentAccessLog.create({
        data: { companyId: actor.companyId, documentId: id, actorId: actor.id, actorName: actor.name, action: 'ARCHIVE' }
      });
      return row;
    });
    const { storagePath: _sp, ...safe } = updated;
    return safe;
  }

  @Post(':id/rescan')
  async rescan(@Req() req: Request, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.quarantine');
    checkUuid(id);
    const doc = await this.db.document.findFirst({ where: { id, companyId: actor.companyId } });
    if (!doc) throw new NotFoundException();
    if (doc.branchId) requireBranch(actor, doc.branchId);
    const storage = getStorageProvider(doc.storageProvider === 'S3' ? 'S3' : 'LOCAL');
    const buf = await storage.getBuffer(doc.storagePath);
    const scan = await scanUploadedBuffer(buf, doc.originalName);
    const quarantined = scan.status !== 'CLEAN';
    const quarantineReason = scan.status === 'CLEAN' ? null : (scan.detail || `Scan status: ${scan.status}`);
    const updated = await this.db.$transaction(async tx => {
      const row = await tx.document.update({
        where: { id },
        data: { scanStatus: scan.status, quarantined, quarantineReason }
      });
      await tx.documentAccessLog.create({
        data: { companyId: actor.companyId, documentId: id, actorId: actor.id, actorName: actor.name, action: 'RESCAN', detail: { scanStatus: scan.status, quarantined } }
      });
      return row;
    });
    const { storagePath: _sp, ...safe } = updated;
    return safe;
  }

  @Post(':id/signed-url')
  async createSignedUrl(@Req() req: Request, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.read');
    checkUuid(id);
    const row = await this.db.document.findFirst({ where: { id, companyId: actor.companyId } });
    if (!row) throw new NotFoundException();
    if (row.branchId) requireBranch(actor, row.branchId);
    if (row.quarantined) {
      throw new ForbiddenException('Quarantined document cannot be shared via signed URL');
    }
    const expiresAtMs = Date.now() + 5 * 60 * 1000;
    const token = createSignedDocumentToken({ documentId: row.id, companyId: actor.companyId, actorId: actor.id, expiresAtMs });
    await this.db.documentAccessLog.create({
      data: { companyId: actor.companyId, documentId: row.id, actorId: actor.id, actorName: actor.name, action: 'SIGNED_URL', ip: req.ip || null }
    });
    return { url: `/api/documents/signed/${token}`, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  @Get('signed/:token')
  async downloadSigned(@Param('token') token: string, @Res() res: Response) {
    const payload = verifySignedDocumentToken(token);
    if (!payload) throw new ForbiddenException('Invalid or expired signed document link');
    // Re-validate actor authorization so deactivated users or revoked roles cannot use previously issued signed links
    const issuingUser = await this.db.user.findFirst({
      where: { id: payload.actorId, companyId: payload.companyId, active: true },
      include: { role: true, company: true }
    });
    if (!issuingUser || (issuingUser.company && !issuingUser.company.active) || !issuingUser.role?.permissions.includes('documents.read')) {
      throw new ForbiddenException('Document access authorization has been revoked');
    }
    const row = await this.db.document.findFirst({ where: { id: payload.documentId, companyId: payload.companyId } });
    if (!row || row.quarantined || row.archivedAt) throw new NotFoundException();
    const storage = getStorageProvider(row.storageProvider === 'S3' ? 'S3' : 'LOCAL');
    const stream = await storage.getStream(row.storagePath);
    res.setHeader('Content-Type', row.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(row.originalName)}"`);
    stream.pipe(res);
  }

  @Get(':id/access-logs')
  async accessLogs(@Req() req: Request, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.read');
    checkUuid(id);
    const row = await this.db.document.findFirst({ where: { id, companyId: actor.companyId } });
    if (!row) throw new NotFoundException();
    if (row.branchId) requireBranch(actor, row.branchId);
    return this.db.documentAccessLog.findMany({ where: { companyId: actor.companyId, documentId: id }, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  @Get('expiring')
  async expiring(@Req() req: Request, @Query('withinDays') input?: string) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.read');
    const days = input ? Number(input) : 30;
    if (!Number.isInteger(days) || days < 0 || days > 365) throw new BadRequestException('withinDays must be 0–365');
    const rows = await this.db.document.findMany({
      where: { companyId: actor.companyId, isLatestVersion: true, archivedAt: null, expiryDate: { lte: expiryCutoff(days) } },
      include: {
        vehicle: { select: { branchId: true, registrationNumber: true } },
        driver: { select: { branchId: true, name: true } },
        transporter: { select: { branchId: true, legalName: true } }
      },
      orderBy: { expiryDate: 'asc' },
      take: 200
    });
    return rows
      .filter(row => actor.allBranches || actor.branchIds.includes(row.branchId || row.vehicle?.branchId || row.driver?.branchId || row.transporter?.branchId || ''))
      .map(({ storagePath: _storagePath, ...row }) => row);
  }

  @Get(':id')
  async download(@Req() req: Request, @Res() res: Response, @Param('id') id: string) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'documents.read');
    checkUuid(id);
    const row = await this.db.document.findFirst({
      where: { id, companyId: actor.companyId },
      include: { vehicle: true, driver: true, transporter: true, customer: true, trip: true, booking: true, quotation: true, consignment: true, lorryReceipt: true, delivery: true, incident: true, expense: true, vendorBill: true, invoice: true, maintenanceWorkOrder: true }
    });
    if (!row) throw new NotFoundException();
    const branchId = this.service.resolveBranchId(row);
    if (branchId) requireBranch(actor, branchId);
    if (row.quarantined && !actor.permissions.includes('documents.quarantine')) {
      throw new ForbiddenException('Document is quarantined pending security review');
    }
    await this.db.documentAccessLog.create({
      data: { companyId: actor.companyId, documentId: row.id, actorId: actor.id, actorName: actor.name, action: 'DOWNLOAD', ip: req.ip || null }
    }).catch(() => {});
    const storage = getStorageProvider(row.storageProvider === 'S3' ? 'S3' : 'LOCAL');
    const stream = await storage.getStream(row.storagePath);
    res.setHeader('Content-Type', row.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${sanitizeFilename(row.originalName)}"`);
    stream.pipe(res);
  }
}
