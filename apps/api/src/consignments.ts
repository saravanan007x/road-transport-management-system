import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Db } from './db';
import { Actor, actorFromRequest, branchWhere, checkUuid, requireBranch, requirePermission } from './security';
import { nextDocumentNumber, recordActivity } from './sequences';
import { IdempotentClaim, inTransaction, runIdempotent } from './idempotency';
import { generateLorryReceiptPdf } from './pdf';

const text = (n = 200) => z.string().trim().min(1).max(n);
const opt = (n = 200) => z.string().trim().max(n).nullish();
const num = z.union([z.string().regex(/^\d{1,14}(\.\d{1,3})?$/), z.number().nonnegative()]);
const optDate = z.string().datetime({ offset: true }).nullish();

const consignmentItemSchema = z.object({
  description: text(300),
  goodsCategory: opt(100),
  packagingType: opt(100),
  packageCount: z.number().int().min(1).default(1),
  actualWeight: num,
  chargeableWeight: num,
  declaredValue: num.nullish(),
  invoiceNumber: opt(80),
  ewayBillNumber: opt(40)
});

const consignmentSchema = z.object({
  bookingId: z.string().uuid(),
  consignorName: text(160),
  consignorPhone: opt(30),
  consignorGstin: opt(20),
  consignorAddress: text(500),
  consigneeName: text(160),
  consigneePhone: opt(30),
  consigneeGstin: opt(20),
  consigneeAddress: text(500),
  originCity: text(100),
  originAddress: text(500),
  destinationCity: text(100),
  destinationAddress: text(500),
  goodsDescription: text(500),
  packagingType: opt(100),
  packageCount: z.number().int().min(1).optional(),
  actualWeight: num.optional(),
  chargeableWeight: num.optional(),
  declaredValue: num.nullish(),
  customerInvoiceNumber: opt(80),
  customerInvoiceDate: optDate,
  ewayBillNumber: opt(40),
  ewayBillExpiry: optDate,
  freightPaymentMode: z.enum(['PAID', 'TO_PAY', 'TO_BE_BILLED']),
  freightAmount: num.default(0),
  handlingInstructions: opt(1000),
  items: z.array(consignmentItemSchema).max(100).optional()
});

const lrCreateSchema = z.object({
  consignmentId: z.string().uuid(),
  terminology: z.enum(['LR', 'GR', 'BILTY']).optional(),
  lrDate: optDate,
  freightPaymentMode: z.enum(['PAID', 'TO_PAY', 'TO_BE_BILLED']).optional(),
  vehicleNumber: opt(20),
  driverName: opt(120),
  driverPhone: opt(30),
  copyTypes: z.array(z.enum(['CONSIGNOR', 'CONSIGNEE', 'TRANSPORTER', 'DRIVER'])).min(1).max(4).optional()
});

const lrIssueSchema = z.object({
  vehicleNumber: opt(20),
  driverName: opt(120),
  driverPhone: opt(30),
  finalize: z.boolean().default(true)
});

const lrAmendSchema = z.object({
  reason: text(500),
  freightPaymentMode: z.enum(['PAID', 'TO_PAY', 'TO_BE_BILLED']).optional(),
  vehicleNumber: opt(20),
  driverName: opt(120),
  driverPhone: opt(30),
  copyTypes: z.array(z.enum(['CONSIGNOR', 'CONSIGNEE', 'TRANSPORTER', 'DRIVER'])).min(1).max(4).optional()
});

const sequenceSchema = z.object({
  branchId: z.string().uuid().nullish(),
  docType: z.enum(['ENQUIRY', 'QUOTATION', 'BOOKING', 'CONSIGNMENT', 'LR', 'CONTRACT', 'RATE_CARD', 'TRIP', 'CHALLAN', 'TRIP_SHEET', 'LOADING_MANIFEST', 'DELIVERY_MANIFEST', 'DELIVERY', 'INCIDENT', 'RETURN']),
  financialYear: z.string().regex(/^\d{4}-\d{2}$/),
  prefix: text(20),
  suffix: opt(20),
  padding: z.number().int().min(2).max(8).default(4),
  nextNumber: z.number().int().min(1).optional(),
  terminology: z.enum(['LR', 'GR', 'BILTY']).nullish()
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown, partial = false): z.infer<T> {
  const res = (partial ? (schema as unknown as z.ZodObject<any>).partial() : schema).safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data as z.infer<T>;
}

@Injectable()
export class ConsignmentsService {
  constructor(@Inject(Db) private db: Db) {}

  // --- Consignments ---
  async listConsignments(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'consignments.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.ConsignmentWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.customerId) { checkUuid(query.customerId); where.customerId = query.customerId; }
    if (query.bookingId) { checkUuid(query.bookingId); where.bookingId = query.bookingId; }
    if (query.status) where.status = query.status;
    if (query.freightPaymentMode) where.freightPaymentMode = query.freightPaymentMode;
    if (query.originCity) where.originCity = { contains: query.originCity, mode: 'insensitive' };
    if (query.destinationCity) where.destinationCity = { contains: query.destinationCity, mode: 'insensitive' };
    if (query.fromDate || query.toDate) {
      where.createdAt = {
        ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}),
        ...(query.toDate ? { lte: new Date(query.toDate) } : {})
      };
    }
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { consignmentNumber: { contains: q, mode: 'insensitive' } },
        { consignorName: { contains: q, mode: 'insensitive' } },
        { consigneeName: { contains: q, mode: 'insensitive' } },
        { goodsDescription: { contains: q, mode: 'insensitive' } },
        { customerInvoiceNumber: { contains: q, mode: 'insensitive' } },
        { ewayBillNumber: { contains: q, mode: 'insensitive' } }
      ];
    }
    const [items, total] = await Promise.all([
      this.db.consignment.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          customer: { select: { id: true, code: true, displayName: true } },
          booking: { select: { id: true, bookingNumber: true, serviceCategory: true, status: true } },
          lorryReceipts: { select: { id: true, lrNumber: true, terminology: true, status: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.consignment.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async getConsignment(id: string, actor: Actor) {
    requirePermission(actor, 'consignments.read');
    checkUuid(id);
    const row = await this.db.consignment.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        items: true,
        branch: { select: { id: true, code: true, name: true } },
        customer: { select: { id: true, code: true, displayName: true } },
        booking: { select: { id: true, bookingNumber: true, serviceCategory: true, status: true } },
        lorryReceipts: { orderBy: { createdAt: 'desc' } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'CONSIGNMENT', entityId: id }, orderBy: { createdAt: 'desc' }, take: 40 });
    return { ...row, activities };
  }

  async createConsignment(body: unknown, actor: Actor) {
    requirePermission(actor, 'consignments.write');
    const d = parse(consignmentSchema, body);
    const booking = await this.db.booking.findFirst({ where: { id: d.bookingId, companyId: actor.companyId }, include: { branch: true } });
    if (!booking) throw new BadRequestException('Invalid booking');
    requireBranch(actor, booking.branchId);
    if (booking.status === 'CANCELLED') throw new BadRequestException('Cannot add consignment to a cancelled booking');

    const items = d.items?.length ? d.items : [];
    const packageCount = d.packageCount ?? (items.length ? items.reduce((s, it) => s + it.packageCount, 0) : 1);
    const actualWeight = d.actualWeight ?? (items.length ? items.reduce((s, it) => s + Number(it.actualWeight), 0) : Number(booking.actualWeight));
    const chargeableWeight = d.chargeableWeight ?? (items.length ? items.reduce((s, it) => s + Number(it.chargeableWeight), 0) : Number(booking.chargeableWeight));

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'CONSIGNMENT', { branchId: booking.branchId, branchCode: booking.branch.code });
      const row = await tx.consignment.create({
        data: {
          companyId: actor.companyId,
          branchId: booking.branchId,
          consignmentNumber: seq.number,
          bookingId: booking.id,
          customerId: booking.customerId,
          consignorName: d.consignorName,
          consignorPhone: d.consignorPhone || null,
          consignorGstin: d.consignorGstin || null,
          consignorAddress: d.consignorAddress,
          consigneeName: d.consigneeName,
          consigneePhone: d.consigneePhone || null,
          consigneeGstin: d.consigneeGstin || null,
          consigneeAddress: d.consigneeAddress,
          originCity: d.originCity,
          originAddress: d.originAddress,
          destinationCity: d.destinationCity,
          destinationAddress: d.destinationAddress,
          goodsDescription: d.goodsDescription,
          packagingType: d.packagingType || null,
          packageCount,
          actualWeight: String(actualWeight),
          chargeableWeight: String(chargeableWeight),
          declaredValue: d.declaredValue != null ? String(d.declaredValue) : null,
          customerInvoiceNumber: d.customerInvoiceNumber || null,
          customerInvoiceDate: d.customerInvoiceDate ? new Date(d.customerInvoiceDate) : null,
          ewayBillNumber: d.ewayBillNumber || null,
          ewayBillExpiry: d.ewayBillExpiry ? new Date(d.ewayBillExpiry) : null,
          freightPaymentMode: d.freightPaymentMode,
          freightAmount: String(d.freightAmount),
          handlingInstructions: d.handlingInstructions || null,
          status: 'AWAITING_VEHICLE_ALLOCATION',
          createdById: actor.id,
          items: items.length ? { create: items.map(it => ({ ...it, actualWeight: String(it.actualWeight), chargeableWeight: String(it.chargeableWeight), declaredValue: it.declaredValue != null ? String(it.declaredValue) : null })) } : undefined
        },
        include: { items: true }
      });
      await recordActivity(tx, actor, 'CONSIGNMENT', row.id, 'CREATE', { toStatus: row.status, note: `Created consignment ${row.consignmentNumber} for booking ${booking.bookingNumber}` });
      return row;
    });
  }

  async updateConsignment(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'consignments.write');
    const prior = await this.getConsignment(id, actor);
    if (prior.status === 'CANCELLED') throw new BadRequestException('Cancelled consignment cannot be edited');
    const d = parse(consignmentSchema, body, true);
    const { items, bookingId: _ignore, ...rest } = d;
    const data: Record<string, any> = { ...rest };
    if (data.actualWeight !== undefined) data.actualWeight = String(data.actualWeight);
    if (data.chargeableWeight !== undefined) data.chargeableWeight = String(data.chargeableWeight);
    if (data.declaredValue !== undefined) data.declaredValue = data.declaredValue != null ? String(data.declaredValue) : null;
    if (data.freightAmount !== undefined) data.freightAmount = String(data.freightAmount);
    if (data.customerInvoiceDate) data.customerInvoiceDate = new Date(data.customerInvoiceDate);
    if (data.ewayBillExpiry) data.ewayBillExpiry = new Date(data.ewayBillExpiry);
    if (items) data.items = { deleteMany: {}, create: items.map(it => ({ ...it, actualWeight: String(it.actualWeight), chargeableWeight: String(it.chargeableWeight), declaredValue: it.declaredValue != null ? String(it.declaredValue) : null })) };
    return this.db.$transaction(async tx => {
      const row = await tx.consignment.update({ where: { id }, data, include: { items: true } });
      await recordActivity(tx, actor, 'CONSIGNMENT', id, 'UPDATE', { note: 'Updated consignment details' });
      return row;
    });
  }

  // --- Lorry Receipts (LR / GR / Bilty) ---
  async listLorryReceipts(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'lorry_receipts.read');
    const page = Math.max(1, Math.min(100000, Number(query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const where: Prisma.LorryReceiptWhereInput = { companyId: actor.companyId, ...branchWhere(actor) };
    if (query.branchId) { checkUuid(query.branchId); requireBranch(actor, query.branchId); where.branchId = query.branchId; }
    if (query.status) where.status = query.status;
    if (query.bookingId) { checkUuid(query.bookingId); where.bookingId = query.bookingId; }
    if (query.consignmentId) { checkUuid(query.consignmentId); where.consignmentId = query.consignmentId; }
    if (query.freightPaymentMode) where.freightPaymentMode = query.freightPaymentMode;
    if (query.q) {
      const q = query.q.trim().slice(0, 100);
      where.OR = [
        { lrNumber: { contains: q, mode: 'insensitive' } },
        { vehicleNumber: { contains: q, mode: 'insensitive' } }
      ];
    }
    const [items, total] = await Promise.all([
      this.db.lorryReceipt.findMany({
        where,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          consignment: { select: { id: true, consignmentNumber: true, consignorName: true, consigneeName: true, originCity: true, destinationCity: true } },
          booking: { select: { id: true, bookingNumber: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit
      }),
      this.db.lorryReceipt.count({ where })
    ]);
    return { items, page, limit, total };
  }

  async getLorryReceipt(id: string, actor: Actor) {
    requirePermission(actor, 'lorry_receipts.read');
    checkUuid(id);
    const row = await this.db.lorryReceipt.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        versions: { orderBy: { versionNumber: 'desc' } },
        branch: { select: { id: true, code: true, name: true } },
        consignment: { include: { items: true } },
        booking: { select: { id: true, bookingNumber: true, status: true } }
      }
    });
    if (!row) throw new NotFoundException();
    requireBranch(actor, row.branchId);
    const activities = await this.db.recordActivity.findMany({ where: { companyId: actor.companyId, entityType: 'LORRY_RECEIPT', entityId: id }, orderBy: { createdAt: 'desc' }, take: 40 });
    return { ...row, activities };
  }

  async createLorryReceipt(body: unknown, actor: Actor) {
    requirePermission(actor, 'lorry_receipts.write');
    const d = parse(lrCreateSchema, body);
    const cn = await this.db.consignment.findFirst({
      where: { id: d.consignmentId, companyId: actor.companyId },
      include: { items: true, branch: true, booking: true }
    });
    if (!cn) throw new BadRequestException('Invalid consignment');
    requireBranch(actor, cn.branchId);
    if (cn.status === 'CANCELLED') throw new BadRequestException('Cannot create LR for a cancelled consignment');

    const snapshot = {
      branchName: cn.branch.name,
      branchCode: cn.branch.code,
      bookingNumber: cn.booking.bookingNumber,
      consignmentNumber: cn.consignmentNumber,
      consignorName: cn.consignorName,
      consignorPhone: cn.consignorPhone,
      consignorGstin: cn.consignorGstin,
      consignorAddress: cn.consignorAddress,
      consigneeName: cn.consigneeName,
      consigneePhone: cn.consigneePhone,
      consigneeGstin: cn.consigneeGstin,
      consigneeAddress: cn.consigneeAddress,
      originCity: cn.originCity,
      originAddress: cn.originAddress,
      destinationCity: cn.destinationCity,
      destinationAddress: cn.destinationAddress,
      goodsDescription: cn.goodsDescription,
      packagingType: cn.packagingType,
      packageCount: cn.packageCount,
      actualWeight: cn.actualWeight.toString(),
      chargeableWeight: cn.chargeableWeight.toString(),
      declaredValue: cn.declaredValue ? cn.declaredValue.toString() : null,
      customerInvoiceNumber: cn.customerInvoiceNumber,
      ewayBillNumber: cn.ewayBillNumber,
      freightAmount: cn.freightAmount.toString(),
      handlingInstructions: cn.handlingInstructions,
      items: cn.items.map(it => ({ description: it.description, packageCount: it.packageCount, actualWeight: it.actualWeight.toString(), chargeableWeight: it.chargeableWeight.toString(), invoiceNumber: it.invoiceNumber, ewayBillNumber: it.ewayBillNumber }))
    };

    return this.db.$transaction(async tx => {
      const seq = await nextDocumentNumber(tx, actor.companyId, 'LR', {
        branchId: cn.branchId,
        branchCode: cn.branch.code,
        date: d.lrDate ? new Date(d.lrDate) : new Date(),
        prefixOverride: d.terminology
      });
      const terminology = d.terminology || seq.terminology || 'LR';
      const initialStatus = d.vehicleNumber ? 'DRAFT' : 'AWAITING_VEHICLE_ALLOCATION';
      const lr = await tx.lorryReceipt.create({
        data: {
          companyId: actor.companyId,
          branchId: cn.branchId,
          lrNumber: seq.number,
          terminology,
          lrDate: d.lrDate ? new Date(d.lrDate) : new Date(),
          consignmentId: cn.id,
          bookingId: cn.bookingId,
          status: initialStatus,
          freightPaymentMode: d.freightPaymentMode || cn.freightPaymentMode,
          vehicleNumber: d.vehicleNumber || null,
          driverName: d.driverName || null,
          driverPhone: d.driverPhone || null,
          documentSnapshot: snapshot as Prisma.InputJsonValue,
          copyTypes: d.copyTypes || ['CONSIGNOR', 'CONSIGNEE', 'TRANSPORTER', 'DRIVER'],
          createdById: actor.id,
          versions: {
            create: {
              versionNumber: 1,
              status: initialStatus,
              snapshot: snapshot as Prisma.InputJsonValue,
              reason: 'Initial draft prepared',
              createdById: actor.id
            }
          }
        },
        include: { versions: true }
      });
      await recordActivity(tx, actor, 'LORRY_RECEIPT', lr.id, 'CREATE', { toStatus: initialStatus, note: `Prepared draft ${terminology} ${lr.lrNumber}` });
      return lr;
    });
  }

  async issueLorryReceipt(id: string, body: unknown, actor: Actor, claim?: IdempotentClaim) {
    requirePermission(actor, 'lorry_receipts.issue');
    const prior = await this.getLorryReceipt(id, actor);
    if (prior.status === 'CANCELLED') throw new BadRequestException('Cancelled LR cannot be issued');
    const d = parse(lrIssueSchema, body || {});
    const vehicleNumber = d.vehicleNumber ?? prior.vehicleNumber;
    const driverName = d.driverName ?? prior.driverName;
    const driverPhone = d.driverPhone ?? prior.driverPhone;

    // Validate required dispatch fields before issuing a final LR — never generate misleading finalized LRs without real dispatch info
    if (d.finalize && (!vehicleNumber || !driverName)) {
      throw new BadRequestException('Vehicle registration number and driver name are required before issuing a final Lorry Receipt. Keep the document as Draft / Awaiting Vehicle Allocation until Phase 3 dispatch.');
    }

    const nextStatus = d.finalize ? 'ISSUED' : 'AWAITING_VEHICLE_ALLOCATION';
    const nextVersion = prior.versionNumber + 1;
    const updatedSnap = { ...(prior.documentSnapshot as Record<string, any>), vehicleNumber, driverName, driverPhone };

    return inTransaction(this.db, claim, async tx => {
      const row = await tx.lorryReceipt.update({
        where: { id },
        data: {
          status: nextStatus,
          vehicleNumber: vehicleNumber || null,
          driverName: driverName || null,
          driverPhone: driverPhone || null,
          versionNumber: nextVersion,
          documentSnapshot: updatedSnap as Prisma.InputJsonValue,
          ...(d.finalize ? { issuedById: actor.id, issuedAt: new Date() } : {}),
          versions: {
            create: { versionNumber: nextVersion, status: nextStatus, snapshot: updatedSnap as Prisma.InputJsonValue, reason: d.finalize ? 'Issued final document' : 'Updated awaiting allocation', createdById: actor.id }
          }
        },
        include: { versions: { orderBy: { versionNumber: 'desc' } } }
      });
      await recordActivity(tx, actor, 'LORRY_RECEIPT', id, d.finalize ? 'ISSUE' : 'UPDATE', { fromStatus: prior.status, toStatus: nextStatus, note: d.finalize ? `Issued ${row.terminology} ${row.lrNumber}` : 'Marked awaiting vehicle allocation' });
      return row;
    });
  }

  async amendLorryReceipt(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'lorry_receipts.write');
    const prior = await this.getLorryReceipt(id, actor);
    if (prior.status === 'CANCELLED') throw new BadRequestException('Cancelled LR cannot be amended');
    const d = parse(lrAmendSchema, body);
    const nextVersion = prior.versionNumber + 1;
    const nextStatus = prior.status === 'ISSUED' || prior.status === 'AMENDED' ? 'AMENDED' : prior.status;
    const updatedSnap = {
      ...(prior.documentSnapshot as Record<string, any>),
      freightPaymentMode: d.freightPaymentMode || prior.freightPaymentMode,
      vehicleNumber: d.vehicleNumber !== undefined ? d.vehicleNumber : prior.vehicleNumber,
      driverName: d.driverName !== undefined ? d.driverName : prior.driverName,
      driverPhone: d.driverPhone !== undefined ? d.driverPhone : prior.driverPhone
    };

    return this.db.$transaction(async tx => {
      const row = await tx.lorryReceipt.update({
        where: { id },
        data: {
          versionNumber: nextVersion,
          status: nextStatus,
          freightPaymentMode: d.freightPaymentMode || prior.freightPaymentMode,
          vehicleNumber: d.vehicleNumber !== undefined ? d.vehicleNumber : prior.vehicleNumber,
          driverName: d.driverName !== undefined ? d.driverName : prior.driverName,
          driverPhone: d.driverPhone !== undefined ? d.driverPhone : prior.driverPhone,
          copyTypes: d.copyTypes || prior.copyTypes,
          amendmentReason: d.reason,
          documentSnapshot: updatedSnap as Prisma.InputJsonValue,
          versions: {
            create: { versionNumber: nextVersion, status: nextStatus, snapshot: updatedSnap as Prisma.InputJsonValue, reason: d.reason, createdById: actor.id }
          }
        },
        include: { versions: { orderBy: { versionNumber: 'desc' } } }
      });
      await recordActivity(tx, actor, 'LORRY_RECEIPT', id, 'AMEND', { fromStatus: prior.status, toStatus: nextStatus, note: d.reason });
      return row;
    });
  }

  async cancelLorryReceipt(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'lorry_receipts.cancel');
    const prior = await this.getLorryReceipt(id, actor);
    if (prior.status === 'CANCELLED') throw new BadRequestException('LR is already cancelled');
    const d = parse(z.object({ reason: text(500) }), body);
    const nextVersion = prior.versionNumber + 1;

    return this.db.$transaction(async tx => {
      const row = await tx.lorryReceipt.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          versionNumber: nextVersion,
          cancellationReason: d.reason,
          versions: {
            create: { versionNumber: nextVersion, status: 'CANCELLED', snapshot: prior.documentSnapshot as Prisma.InputJsonValue, reason: d.reason, createdById: actor.id }
          }
        }
      });
      // Sequence counter is NEVER decremented — cancelled document numbers are never reused
      await recordActivity(tx, actor, 'LORRY_RECEIPT', id, 'CANCEL', { fromStatus: prior.status, toStatus: 'CANCELLED', note: d.reason });
      return row;
    });
  }

  async pdfLorryReceipt(id: string, copiesQuery: string | undefined, actor: Actor, res: Response) {
    const lr = await this.getLorryReceipt(id, actor);
    const company = await this.db.company.findUniqueOrThrow({ where: { id: actor.companyId } });
    const copies = copiesQuery ? copiesQuery.split(',').map(x => x.trim().toUpperCase()).filter(x => ['CONSIGNOR', 'CONSIGNEE', 'TRANSPORTER', 'DRIVER'].includes(x)) : undefined;
    const buf = generateLorryReceiptPdf({ company, lr, copies });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${lr.lrNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
    res.send(buf);
  }

  // --- Document Sequences ---
  async listSequences(actor: Actor) {
    requirePermission(actor, 'sequences.read');
    return this.db.documentSequence.findMany({
      where: { companyId: actor.companyId, ...(actor.allBranches ? {} : { OR: [{ branchId: null }, { branchId: { in: actor.branchIds } }] }) },
      include: { branch: { select: { id: true, code: true, name: true } } },
      orderBy: [{ docType: 'asc' }, { financialYear: 'desc' }]
    });
  }

  async upsertSequence(body: unknown, actor: Actor) {
    requirePermission(actor, 'sequences.write');
    const d = parse(sequenceSchema, body);
    if (d.branchId) {
      const b = await this.db.branch.findFirst({ where: { id: d.branchId, companyId: actor.companyId } });
      if (!b) throw new BadRequestException('Invalid branch');
      requireBranch(actor, b.id);
    }
    const branchKey = d.branchId || 'COMPANY';
    try {
      const row = await this.db.documentSequence.upsert({
        where: { companyId_branchKey_docType_financialYear: { companyId: actor.companyId, branchKey, docType: d.docType, financialYear: d.financialYear } },
        create: {
          companyId: actor.companyId,
          branchId: d.branchId || null,
          branchKey,
          docType: d.docType,
          financialYear: d.financialYear,
          prefix: d.prefix,
          suffix: d.suffix || null,
          padding: d.padding,
          nextNumber: d.nextNumber || 1,
          terminology: d.terminology || null
        },
        update: {
          prefix: d.prefix,
          suffix: d.suffix || null,
          padding: d.padding,
          terminology: d.terminology || null,
          ...(d.nextNumber ? { nextNumber: d.nextNumber } : {})
        }
      });
      await this.db.auditEvent.create({ data: { companyId: actor.companyId, actorId: actor.id, entity: 'document_sequence', entityId: row.id, action: 'UPSERT' } });
      return row;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Document sequence already exists');
      throw e;
    }
  }
}

@Controller('api/consignments')
export class ConsignmentsController {
  constructor(@Inject(ConsignmentsService) private service: ConsignmentsService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listConsignments(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.createConsignment(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.getConsignment(id, await actorFromRequest(this.db, req)); }
  @Patch(':id') async update(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.updateConsignment(id, body, await actorFromRequest(this.db, req)); }
}

@Controller('api/lorry-receipts')
export class LorryReceiptsController {
  constructor(@Inject(ConsignmentsService) private service: ConsignmentsService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request, @Query() q: Record<string, string>) { return this.service.listLorryReceipts(await actorFromRequest(this.db, req), q); }
  @Post() async create(@Req() req: Request, @Body() body: unknown) { return this.service.createLorryReceipt(body, await actorFromRequest(this.db, req)); }
  @Get(':id') async get(@Req() req: Request, @Param('id') id: string) { return this.service.getLorryReceipt(id, await actorFromRequest(this.db, req)); }
  @Patch(':id/issue') async issue(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    const actor = await actorFromRequest(this.db, req);
    return runIdempotent(this.db, actor, `LR_ISSUE:${id}`, req.headers['idempotency-key'], body, claim => this.service.issueLorryReceipt(id, body, actor, claim));
  }
  @Patch(':id/amend') async amend(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.amendLorryReceipt(id, body, await actorFromRequest(this.db, req)); }
  @Patch(':id/cancel') async cancel(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.cancelLorryReceipt(id, body, await actorFromRequest(this.db, req)); }
  @Get(':id/pdf') async pdf(@Req() req: Request, @Param('id') id: string, @Query('copies') copies: string | undefined, @Res() res: Response) { return this.service.pdfLorryReceipt(id, copies, await actorFromRequest(this.db, req), res); }
}

@Controller('api/document-sequences')
export class DocumentSequencesController {
  constructor(@Inject(ConsignmentsService) private service: ConsignmentsService, @Inject(Db) private db: Db) {}
  @Get() async list(@Req() req: Request) { return this.service.listSequences(await actorFromRequest(this.db, req)); }
  @Post() async upsert(@Req() req: Request, @Body() body: unknown) { return this.service.upsertSequence(body, await actorFromRequest(this.db, req)); }
}
