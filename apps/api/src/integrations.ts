import { BadRequestException, Body, ConflictException, Controller, Get, Headers, HttpException, HttpStatus, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import nodemailer from 'nodemailer';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { z } from 'zod';
import { Db } from './db';
import { decrypt, encrypt } from './crypto';
import { redactSensitive } from './logger';
import { Actor, actorFromRequest, checkUuid, hashToken, newToken, requireBranch, requirePermission } from './security';
import { buildCsv, parseCsv } from './spreadsheet';
import { assertMakerChecker, postJournal } from './ledger';
import { formatMoney, toMicros } from './pricing';
import { lockRows } from './idempotency';

export const INTEGRATION_CATEGORIES = [
  'GPS', 'MAPPING', 'EMAIL', 'SMS', 'WHATSAPP', 'ACCOUNTING',
  'OBJECT_STORAGE', 'BANK_PAYMENT', 'E_INVOICE', 'E_WAY_BILL', 'MALWARE_SCANNER'
] as const;

const integrationSchema = z.object({
  category: z.enum(INTEGRATION_CATEGORIES),
  provider: z.string().trim().regex(/^[a-z0-9_-]{2,50}$/i),
  displayName: z.string().trim().min(1).max(160),
  endpointUrl: z.string().url().nullish().or(z.literal('')),
  config: z.record(z.string(), z.unknown()).default({}),
  credentials: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().default(true),
  rateLimitPerMin: z.number().int().min(1).max(5000).default(60),
  generateWebhookSecret: z.boolean().optional()
});

const webhookPayloadSchema = z.object({
  externalEventId: z.string().trim().min(1).max(120),
  eventType: z.string().trim().min(1).max(80),
  payload: z.record(z.string(), z.unknown()).default({})
});

export const IMPORT_ENTITIES = ['CUSTOMERS', 'TRANSPORTERS', 'VEHICLES', 'DRIVERS', 'MASTERS', 'RATE_CARDS', 'OPENING_BALANCES'] as const;
type ImportEntity = typeof IMPORT_ENTITIES[number];

const IMPORT_TEMPLATES: Record<ImportEntity, { headers: string[]; sampleRow: string[] }> = {
  CUSTOMERS: {
    headers: ['code', 'legalName', 'displayName', 'category', 'gstin', 'phone', 'email', 'creditLimit', 'creditDays', 'paymentTerms'],
    sampleRow: ['CUST-101', 'Sample Industries Pvt Ltd', 'Sample Industries', 'Manufacturer', '27AABCS1234F1Z5', '9820000101', 'billing@sample.test', '500000', '30', 'Net 30 Days']
  },
  TRANSPORTERS: {
    headers: ['code', 'legalName', 'category', 'phone', 'email', 'gstin', 'pan', 'paymentTerms'],
    sampleRow: ['TR-101', 'Sample Fleet Carriers', 'Fleet operator', '9820000201', 'ops@fleet.test', '27AABCF1234G1Z2', 'AABCF1234G', 'Net 15 Days']
  },
  VEHICLES: {
    headers: ['registrationNumber', 'vehicleType', 'ownershipType', 'loadCapacity', 'fuelType', 'odometer', 'manufacturer', 'model'],
    sampleRow: ['MH12XY9901', '32FT MXL', 'OWNED', '15000', 'DIESEL', '45000', 'Tata', 'Prima']
  },
  DRIVERS: {
    headers: ['code', 'name', 'phone', 'employmentType', 'licenceNumber', 'licenceExpiry'],
    sampleRow: ['DRV-101', 'Ramesh Kumar', '9820000301', 'EMPLOYEE', 'MH122026000999', '2029-12-31']
  },
  MASTERS: {
    headers: ['type', 'code', 'name'],
    sampleRow: ['city', 'PUNE', 'Pune']
  },
  RATE_CARDS: {
    headers: ['code', 'name', 'side', 'rateScope', 'originCity', 'destinationCity', 'pricingMethod', 'baseRate', 'effectiveFrom'],
    sampleRow: ['RC-PNQ-MUM', 'Pune to Mumbai Standard', 'SELLING', 'STANDARD', 'Pune', 'Mumbai', 'FIXED_TRIP', '18500', '2026-04-01']
  },
  OPENING_BALANCES: {
    headers: ['accountCode', 'debit', 'credit', 'description'],
    sampleRow: ['1110', '250000.00', '0.00', 'Opening bank balance']
  }
};

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

function sanitizeIntegrationView(row: any) {
  const { encryptedCredentials, webhookSecretHash, ...safe } = row;
  return {
    ...safe,
    hasCredentials: Boolean(encryptedCredentials),
    hasWebhookSecret: Boolean(webhookSecretHash)
  };
}

// Per-provider sliding-window rate limiter (1 minute window)
const webhookRateHits = new Map<string, number[]>();

@Injectable()
export class IntegrationsService {
  constructor(@Inject(Db) private db: Db) {}

  async list(actor: Actor) {
    requirePermission(actor, 'integrations.read');
    const rows = await this.db.integrationConfig.findMany({ where: { companyId: actor.companyId }, orderBy: [{ category: 'asc' }, { provider: 'asc' }] });
    return rows.map(sanitizeIntegrationView);
  }

  async upsert(body: unknown, actor: Actor) {
    requirePermission(actor, 'integrations.manage');
    const d = parse(integrationSchema, body);
    const existing = await this.db.integrationConfig.findUnique({
      where: { companyId_category_provider: { companyId: actor.companyId, category: d.category, provider: d.provider } }
    });

    const encryptedCredentials = d.credentials && Object.keys(d.credentials).length > 0
      ? encrypt(JSON.stringify(d.credentials))
      : existing?.encryptedCredentials || null;

    let oneTimeWebhookSecret: string | undefined;
    let webhookSecretHash = existing?.webhookSecretHash || null;
    if (d.generateWebhookSecret || (!existing && ['GPS', 'BANK_PAYMENT', 'E_INVOICE', 'WHATSAPP'].includes(d.category))) {
      oneTimeWebhookSecret = newToken();
      webhookSecretHash = hashToken(oneTimeWebhookSecret);
    }

    const row = await this.db.integrationConfig.upsert({
      where: { companyId_category_provider: { companyId: actor.companyId, category: d.category, provider: d.provider } },
      create: {
        companyId: actor.companyId,
        category: d.category,
        provider: d.provider,
        displayName: d.displayName,
        endpointUrl: d.endpointUrl || null,
        config: redactSensitive(d.config) as Prisma.InputJsonValue,
        encryptedCredentials,
        webhookSecretHash,
        enabled: d.enabled,
        rateLimitPerMin: d.rateLimitPerMin,
        createdById: actor.id
      },
      update: {
        displayName: d.displayName,
        endpointUrl: d.endpointUrl || null,
        config: redactSensitive(d.config) as Prisma.InputJsonValue,
        encryptedCredentials,
        webhookSecretHash,
        enabled: d.enabled,
        rateLimitPerMin: d.rateLimitPerMin
      }
    });

    await this.db.auditEvent.create({
      data: { companyId: actor.companyId, actorId: actor.id, entity: 'integrations', entityId: row.id, action: existing ? 'UPDATE' : 'CREATE', detail: { category: d.category, provider: d.provider, enabled: d.enabled } }
    });

    return { ...sanitizeIntegrationView(row), ...(oneTimeWebhookSecret ? { oneTimeWebhookSecret } : {}) };
  }

  async testConnection(id: string, actor: Actor) {
    requirePermission(actor, 'integrations.manage');
    checkUuid(id);
    const row = await this.db.integrationConfig.findFirst({ where: { id, companyId: actor.companyId } });
    if (!row) throw new NotFoundException();

    const cfg = (row.config || {}) as Record<string, any>;
    const creds = row.encryptedCredentials ? JSON.parse(decrypt(row.encryptedCredentials)) as Record<string, string> : {};
    let healthStatus: 'UNCONFIGURED' | 'HEALTHY' | 'FAILED' = 'UNCONFIGURED';
    let message = 'Provider credentials or endpoint not configured';
    let httpStatus: number | null = null;

    try {
      if (row.category === 'EMAIL') {
        const host = cfg.host || process.env.SMTP_HOST;
        if (!host) {
          healthStatus = 'UNCONFIGURED';
          message = 'SMTP host is not configured';
        } else {
          const port = Number(cfg.port || process.env.SMTP_PORT || 587);
          const transport = nodemailer.createTransport({
            host,
            port,
            secure: port === 465,
            connectionTimeout: 4000,
            auth: creds.user ? { user: creds.user, pass: creds.pass || '' } : undefined
          });
          await transport.verify();
          healthStatus = 'HEALTHY';
          message = `SMTP server ${host}:${port} verified`;
        }
      } else if (row.category === 'OBJECT_STORAGE') {
        const bucket = cfg.bucket || process.env.S3_BUCKET;
        if (!bucket) {
          healthStatus = 'UNCONFIGURED';
          message = 'S3 bucket is not configured';
        } else {
          const client = new S3Client({
            region: cfg.region || process.env.S3_REGION || 'ap-south-1',
            endpoint: row.endpointUrl || undefined,
            credentials: creds.accessKeyId && creds.secretAccessKey ? { accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey } : undefined
          });
          await client.send(new HeadBucketCommand({ Bucket: bucket }));
          healthStatus = 'HEALTHY';
          message = `S3 bucket "${bucket}" reachable`;
        }
      } else if (row.endpointUrl) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const res = await fetch(row.endpointUrl, { method: 'HEAD', signal: controller.signal });
        clearTimeout(timer);
        httpStatus = res.status;
        if (res.ok || res.status === 405 || res.status === 401) {
          healthStatus = 'HEALTHY';
          message = `Endpoint reachable (HTTP ${res.status})`;
        } else {
          healthStatus = 'FAILED';
          message = `Endpoint returned HTTP ${res.status}`;
        }
      } else {
        healthStatus = 'UNCONFIGURED';
        message = 'No endpointUrl configured for connectivity test';
      }
    } catch (err) {
      healthStatus = 'FAILED';
      message = `Connection failed: ${(err as Error).message.slice(0, 240)}`;
    }

    const updated = await this.db.integrationConfig.update({
      where: { id: row.id },
      data: { healthStatus, lastTestedAt: new Date(), lastTestMessage: message }
    });
    await this.db.integrationEventLog.create({
      data: {
        companyId: actor.companyId,
        integrationId: row.id,
        category: row.category,
        provider: row.provider,
        direction: 'TEST',
        eventType: 'CONNECTION_TEST',
        status: healthStatus === 'HEALTHY' ? 'SUCCESS' : 'FAILED',
        httpStatus,
        payloadSummary: { endpointConfigured: Boolean(row.endpointUrl), healthStatus },
        errorMessage: healthStatus === 'HEALTHY' ? null : message
      }
    });
    return sanitizeIntegrationView(updated);
  }

  async listLogs(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'integrations.read');
    const where: Prisma.IntegrationEventLogWhereInput = { companyId: actor.companyId };
    if (query.provider) where.provider = query.provider;
    if (query.status) where.status = query.status;
    return this.db.integrationEventLog.findMany({ where, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  async retryLog(id: string, actor: Actor) {
    requirePermission(actor, 'integrations.manage');
    checkUuid(id);
    const log = await this.db.integrationEventLog.findFirst({ where: { id, companyId: actor.companyId } });
    if (!log) throw new NotFoundException();
    return this.db.integrationEventLog.update({ where: { id }, data: { attempts: { increment: 1 }, status: 'RETRY_QUEUED' } });
  }

  async receiveWebhook(provider: string, secret: string | undefined, timestampHeader: string | undefined, body: unknown) {
    if (!secret) throw new BadRequestException('Missing x-webhook-secret header');
    const secretHash = hashToken(secret);
    const cfg = await this.db.integrationConfig.findFirst({ where: { provider, webhookSecretHash: secretHash, enabled: true } });
    if (!cfg) throw new BadRequestException('Invalid webhook provider or secret');

    // Replay window check when x-webhook-timestamp header is provided (±5 minutes)
    if (timestampHeader) {
      const ts = Number(timestampHeader);
      const parsedMs = Number.isFinite(ts) ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(timestampHeader);
      if (Number.isNaN(parsedMs) || Math.abs(Date.now() - parsedMs) > 5 * 60 * 1000) {
        await this.db.integrationEventLog.create({
          data: { companyId: cfg.companyId, integrationId: cfg.id, category: cfg.category, provider, direction: 'INBOUND', eventType: 'REPLAY_TIMESTAMP', status: 'REPLAY_REJECTED', errorMessage: 'Webhook timestamp outside 5-minute replay window' }
        });
        throw new BadRequestException('Webhook timestamp expired or outside replay tolerance');
      }
    }

    // Per-provider rate limit check
    const rlKey = `${cfg.companyId}:${provider}`;
    const now = Date.now();
    const recent = (webhookRateHits.get(rlKey) || []).filter(t => now - t < 60000);
    if (recent.length >= cfg.rateLimitPerMin) {
      await this.db.integrationEventLog.create({
        data: { companyId: cfg.companyId, integrationId: cfg.id, category: cfg.category, provider, direction: 'INBOUND', eventType: 'RATE_LIMIT', status: 'RATE_LIMITED', errorMessage: `Exceeded ${cfg.rateLimitPerMin}/min` }
      });
      throw new HttpException('Integration webhook rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    webhookRateHits.set(rlKey, recent);

    const d = parse(webhookPayloadSchema, body);
    // Enforce duplicate / replay protection via unique (companyId, provider, externalEventId)
    const log = await this.db.integrationEventLog.create({
      data: {
        companyId: cfg.companyId,
        integrationId: cfg.id,
        category: cfg.category,
        provider,
        direction: 'INBOUND',
        eventType: d.eventType,
        externalEventId: d.externalEventId,
        status: 'SUCCESS',
        httpStatus: 200,
        payloadSummary: redactSensitive(d.payload) as Prisma.InputJsonValue
      }
    }).catch(e => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`Replay detected: externalEventId "${d.externalEventId}" already processed`);
      }
      throw e;
    });
    await this.db.integrationConfig.update({ where: { id: cfg.id }, data: { lastSyncAt: new Date(), healthStatus: 'HEALTHY' } });
    return { accepted: true, logId: log.id, externalEventId: d.externalEventId };
  }

  // --- CSV / Spreadsheet Imports ---
  downloadTemplate(entityType: string, res: Response) {
    if (!(IMPORT_ENTITIES as readonly string[]).includes(entityType)) throw new BadRequestException('Unsupported import entityType');
    const tpl = IMPORT_TEMPLATES[entityType as ImportEntity];
    const csv = buildCsv(tpl.headers, [tpl.sampleRow]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${entityType.toLowerCase()}_template.csv"`);
    res.send(csv);
  }

  async previewImport(body: { entityType: string; fileName?: string; branchId?: string | null; csvText: string }, actor: Actor) {
    requirePermission(actor, 'imports.write');
    if (!(IMPORT_ENTITIES as readonly string[]).includes(body.entityType)) throw new BadRequestException('Unsupported import entityType');
    if (!body.csvText?.trim()) throw new BadRequestException('CSV content is required');
    if (body.branchId) { checkUuid(body.branchId); requireBranch(actor, body.branchId); }

    const entityType = body.entityType as ImportEntity;
    const { rows } = parseCsv(body.csvText);
    if (rows.length === 0) throw new BadRequestException('CSV contains no data rows');
    if (rows.length > 500) throw new BadRequestException('Maximum 500 rows per import batch');

    const previewData: Array<{ rowNumber: number; status: 'VALID' | 'INVALID' | 'DUPLICATE'; data: Record<string, string>; errors: string[] }> = [];
    const seenKeys = new Set<string>();

    // Preload existing unique keys for duplicate detection
    let existingKeys = new Set<string>();
    if (entityType === 'CUSTOMERS') {
      existingKeys = new Set((await this.db.customer.findMany({ where: { companyId: actor.companyId }, select: { code: true } })).map(x => x.code.toLowerCase()));
    } else if (entityType === 'TRANSPORTERS') {
      existingKeys = new Set((await this.db.transporter.findMany({ where: { companyId: actor.companyId }, select: { code: true } })).map(x => x.code.toLowerCase()));
    } else if (entityType === 'VEHICLES') {
      existingKeys = new Set((await this.db.vehicle.findMany({ where: { companyId: actor.companyId }, select: { registrationNumber: true } })).map(x => x.registrationNumber.toLowerCase()));
    } else if (entityType === 'DRIVERS') {
      existingKeys = new Set((await this.db.driver.findMany({ where: { companyId: actor.companyId }, select: { code: true, licenceNumber: true } })).flatMap(x => [x.code.toLowerCase(), x.licenceNumber.toLowerCase()]));
    } else if (entityType === 'MASTERS') {
      existingKeys = new Set((await this.db.masterRecord.findMany({ where: { companyId: actor.companyId }, select: { type: true, code: true } })).map(x => `${x.type}:${x.code}`.toLowerCase()));
    } else if (entityType === 'RATE_CARDS') {
      existingKeys = new Set((await this.db.freightRateCard.findMany({ where: { companyId: actor.companyId }, select: { code: true } })).map(x => x.code.toLowerCase()));
    }

    let obDebitM = 0n;
    let obCreditM = 0n;

    rows.forEach((r, idx) => {
      const rowNumber = idx + 2;
      const errors: string[] = [];
      let uniqueKey = '';

      if (entityType === 'CUSTOMERS') {
        if (!r.code) errors.push('code is required');
        if (!r.legalName) errors.push('legalName is required');
        if (!r.displayName) errors.push('displayName is required');
        if (!r.category) errors.push('category is required');
        if (r.creditLimit && Number.isNaN(Number(r.creditLimit))) errors.push('creditLimit must be numeric');
        uniqueKey = (r.code || '').toLowerCase();
      } else if (entityType === 'TRANSPORTERS') {
        if (!r.code) errors.push('code is required');
        if (!r.legalName) errors.push('legalName is required');
        if (!r.category) errors.push('category is required');
        uniqueKey = (r.code || '').toLowerCase();
      } else if (entityType === 'VEHICLES') {
        if (!r.registrationNumber) errors.push('registrationNumber is required');
        if (!r.vehicleType) errors.push('vehicleType is required');
        if (!['OWNED', 'HIRED', 'LEASED'].includes((r.ownershipType || '').toUpperCase())) errors.push('ownershipType must be OWNED, HIRED, or LEASED');
        uniqueKey = (r.registrationNumber || '').toLowerCase();
      } else if (entityType === 'DRIVERS') {
        if (!r.code) errors.push('code is required');
        if (!r.name) errors.push('name is required');
        if (!r.phone) errors.push('phone is required');
        if (!r.licenceNumber) errors.push('licenceNumber is required');
        if (!['EMPLOYEE', 'CONTRACT', 'TRANSPORTER'].includes((r.employmentType || '').toUpperCase())) errors.push('employmentType must be EMPLOYEE, CONTRACT, or TRANSPORTER');
        uniqueKey = (r.code || '').toLowerCase();
        if (r.licenceNumber && existingKeys.has(r.licenceNumber.toLowerCase())) errors.push('Duplicate licenceNumber');
      } else if (entityType === 'MASTERS') {
        if (!r.type) errors.push('type is required');
        if (!r.code) errors.push('code is required');
        if (!r.name) errors.push('name is required');
        uniqueKey = `${r.type || ''}:${r.code || ''}`.toLowerCase();
      } else if (entityType === 'RATE_CARDS') {
        if (!r.code) errors.push('code is required');
        if (!r.name) errors.push('name is required');
        if (!['SELLING', 'PURCHASE'].includes((r.side || '').toUpperCase())) errors.push('side must be SELLING or PURCHASE');
        if (!r.originCity || !r.destinationCity) errors.push('originCity and destinationCity are required');
        if (!r.baseRate || Number.isNaN(Number(r.baseRate))) errors.push('Valid numeric baseRate is required');
        uniqueKey = (r.code || '').toLowerCase();
      } else if (entityType === 'OPENING_BALANCES') {
        if (!r.accountCode) errors.push('accountCode is required');
        const dr = Number(r.debit || 0);
        const cr = Number(r.credit || 0);
        if (Number.isNaN(dr) || Number.isNaN(cr) || dr < 0 || cr < 0) errors.push('debit and credit must be non-negative numbers');
        if (dr > 0 && cr > 0) errors.push('Row cannot have both debit and credit');
        if (dr === 0 && cr === 0) errors.push('Either debit or credit must be > 0');
        if (errors.length === 0) {
          obDebitM += toMicros(dr);
          obCreditM += toMicros(cr);
        }
      }

      if (errors.length > 0) {
        previewData.push({ rowNumber, status: 'INVALID', data: r, errors });
      } else if (uniqueKey && (existingKeys.has(uniqueKey) || seenKeys.has(uniqueKey))) {
        previewData.push({ rowNumber, status: 'DUPLICATE', data: r, errors: ['Duplicate record key already exists in database or file'] });
      } else {
        if (uniqueKey) seenKeys.add(uniqueKey);
        previewData.push({ rowNumber, status: 'VALID', data: r, errors: [] });
      }
    });

    const errorReport = previewData.filter(p => p.status !== 'VALID').map(p => ({ rowNumber: p.rowNumber, status: p.status, errors: p.errors }));
    if (entityType === 'OPENING_BALANCES' && obDebitM !== obCreditM) {
      errorReport.push({ rowNumber: 0, status: 'INVALID', errors: [`Opening balance journal is unbalanced: debit ${formatMoney(obDebitM)} != credit ${formatMoney(obCreditM)}`] });
    }

    const validRows = previewData.filter(p => p.status === 'VALID').length;
    const invalidRows = previewData.filter(p => p.status === 'INVALID').length + (entityType === 'OPENING_BALANCES' && obDebitM !== obCreditM ? 1 : 0);
    const duplicateRows = previewData.filter(p => p.status === 'DUPLICATE').length;

    return this.db.importJob.create({
      data: {
        companyId: actor.companyId,
        branchId: body.branchId || null,
        entityType,
        fileName: (body.fileName || `${entityType.toLowerCase()}.csv`).slice(0, 180),
        status: 'PREVIEWED',
        totalRows: rows.length,
        validRows,
        invalidRows,
        duplicateRows,
        previewData: previewData as unknown as Prisma.InputJsonValue,
        errorReport: errorReport as unknown as Prisma.InputJsonValue,
        requiresApproval: entityType === 'OPENING_BALANCES',
        createdById: actor.id
      }
    });
  }

  async approveImport(id: string, actor: Actor) {
    requirePermission(actor, 'imports.approve');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      const job = await tx.importJob.findFirst({ where: { id, companyId: actor.companyId } });
      if (!job) throw new NotFoundException();
      if (job.status !== 'PREVIEWED') throw new BadRequestException(`Import job is already ${job.status}`);
      if (job.invalidRows > 0 && job.entityType === 'OPENING_BALANCES') throw new BadRequestException('Cannot approve opening balance import with validation errors');
      await assertMakerChecker(tx, actor.companyId, actor, job.createdById);
      return tx.importJob.update({ where: { id }, data: { status: 'APPROVED', approvedById: actor.id, approvedAt: new Date() } });
    });
  }

  async applyImport(id: string, actor: Actor) {
    requirePermission(actor, 'imports.write');
    checkUuid(id);
    return this.db.$transaction(async tx => {
      await lockRows(tx, 'ImportJob', actor.companyId, [id]);
      const job = await tx.importJob.findFirst({ where: { id, companyId: actor.companyId } });
      if (!job) throw new NotFoundException();
      if (job.status === 'APPLIED') throw new ConflictException('Import job has already been applied');
      if (job.requiresApproval && job.status !== 'APPROVED') throw new BadRequestException('This import requires controlled approval before applying');

      const rows = (job.previewData as Array<{ status: string; data: Record<string, string> }>).filter(r => r.status === 'VALID');
      if (rows.length === 0) throw new BadRequestException('No valid rows to apply');

      let applied = 0;
      if (job.entityType === 'CUSTOMERS') {
        requirePermission(actor, 'customers.write');
        for (const { data: r } of rows) {
          await tx.customer.create({
            data: {
              companyId: actor.companyId,
              branchId: job.branchId || null,
              code: r.code,
              legalName: r.legalName,
              displayName: r.displayName,
              category: r.category,
              gstin: r.gstin || null,
              phone: r.phone || null,
              email: r.email || null,
              creditLimit: r.creditLimit ? r.creditLimit : null,
              creditDays: r.creditDays ? Number(r.creditDays) : null,
              paymentTerms: r.paymentTerms || null
            }
          });
          applied++;
        }
      } else if (job.entityType === 'TRANSPORTERS') {
        requirePermission(actor, 'transporters.write');
        for (const { data: r } of rows) {
          await tx.transporter.create({
            data: {
              companyId: actor.companyId,
              branchId: job.branchId || null,
              code: r.code,
              legalName: r.legalName,
              category: r.category,
              phone: r.phone || null,
              email: r.email || null,
              gstin: r.gstin || null,
              pan: r.pan || null,
              paymentTerms: r.paymentTerms || null
            }
          });
          applied++;
        }
      } else if (job.entityType === 'VEHICLES') {
        requirePermission(actor, 'vehicles.write');
        for (const { data: r } of rows) {
          await tx.vehicle.create({
            data: {
              companyId: actor.companyId,
              branchId: job.branchId || null,
              registrationNumber: r.registrationNumber.toUpperCase(),
              vehicleType: r.vehicleType,
              ownershipType: r.ownershipType.toUpperCase(),
              loadCapacity: r.loadCapacity ? r.loadCapacity : null,
              fuelType: r.fuelType || null,
              odometer: r.odometer ? Number(r.odometer) : null,
              manufacturer: r.manufacturer || null,
              model: r.model || null
            }
          });
          applied++;
        }
      } else if (job.entityType === 'DRIVERS') {
        requirePermission(actor, 'drivers.write');
        for (const { data: r } of rows) {
          await tx.driver.create({
            data: {
              companyId: actor.companyId,
              branchId: job.branchId || null,
              code: r.code,
              name: r.name,
              phone: r.phone,
              employmentType: r.employmentType.toUpperCase(),
              licenceNumber: r.licenceNumber,
              licenceExpiry: r.licenceExpiry ? new Date(`${r.licenceExpiry}T00:00:00.000Z`) : null
            }
          });
          applied++;
        }
      } else if (job.entityType === 'MASTERS') {
        requirePermission(actor, 'masters.write');
        for (const { data: r } of rows) {
          await tx.masterRecord.create({ data: { companyId: actor.companyId, type: r.type, code: r.code, name: r.name } });
          applied++;
        }
      } else if (job.entityType === 'RATE_CARDS') {
        requirePermission(actor, 'rates.write');
        for (const { data: r } of rows) {
          await tx.freightRateCard.create({
            data: {
              companyId: actor.companyId,
              branchId: job.branchId || null,
              code: r.code,
              name: r.name,
              side: r.side.toUpperCase(),
              rateScope: (r.rateScope || 'STANDARD').toUpperCase(),
              originCity: r.originCity,
              destinationCity: r.destinationCity,
              pricingMethod: (r.pricingMethod || 'FIXED_TRIP').toUpperCase(),
              baseRate: r.baseRate,
              effectiveFrom: r.effectiveFrom ? new Date(`${r.effectiveFrom}T00:00:00.000Z`) : new Date(),
              approvalStatus: 'APPROVED'
            }
          });
          applied++;
        }
      } else if (job.entityType === 'OPENING_BALANCES') {
        requirePermission(actor, 'ledger.post');
        if (job.invalidRows > 0) throw new BadRequestException('Opening balance import contains errors or is unbalanced');
        await postJournal(tx, actor, {
          entryDate: new Date(),
          sourceType: 'OPENING_BALANCE_IMPORT',
          sourceId: job.id,
          postingKey: 'OPENING_BAL',
          narration: `Approved opening balance import (${job.fileName})`,
          lines: rows.map(({ data: r }) => ({
            accountCode: r.accountCode,
            debit: r.debit || 0,
            credit: r.credit || 0,
            branchId: job.branchId,
            description: r.description || 'Opening balance'
          }))
        });
        applied = rows.length;
      }

      const updated = await tx.importJob.update({ where: { id: job.id }, data: { status: 'APPLIED', appliedRows: applied } });
      await tx.auditEvent.create({ data: { companyId: actor.companyId, actorId: actor.id, entity: 'imports', entityId: job.id, action: 'APPLY', detail: { entityType: job.entityType, appliedRows: applied } } });
      return updated;
    });
  }

  async listImports(actor: Actor) {
    requirePermission(actor, 'imports.read');
    return this.db.importJob.findMany({ where: { companyId: actor.companyId }, orderBy: { createdAt: 'desc' }, take: 50 });
  }
}

@Controller('api/integrations')
export class IntegrationsController {
  constructor(@Inject(Db) private db: Db, @Inject(IntegrationsService) private service: IntegrationsService) {}

  @Get()
  async list(@Req() req: Request) { return this.service.list(await actorFromRequest(this.db, req)); }

  @Post()
  async upsert(@Req() req: Request, @Body() body: unknown) { return this.service.upsert(body, await actorFromRequest(this.db, req)); }

  @Post(':id/test')
  async test(@Req() req: Request, @Param('id') id: string) { return this.service.testConnection(id, await actorFromRequest(this.db, req)); }

  @Get('logs')
  async logs(@Req() req: Request, @Query() query: Record<string, string>) { return this.service.listLogs(await actorFromRequest(this.db, req), query); }

  @Post('logs/:id/retry')
  async retry(@Req() req: Request, @Param('id') id: string) { return this.service.retryLog(id, await actorFromRequest(this.db, req)); }

  @Post('webhooks/:provider')
  async webhook(
    @Param('provider') provider: string,
    @Headers('x-webhook-secret') secret: string | undefined,
    @Headers('x-webhook-timestamp') timestamp: string | undefined,
    @Body() body: unknown
  ) {
    return this.service.receiveWebhook(provider, secret, timestamp, body);
  }
}

@Controller('api/imports')
export class ImportsController {
  constructor(@Inject(Db) private db: Db, @Inject(IntegrationsService) private service: IntegrationsService) {}

  @Get()
  async list(@Req() req: Request) { return this.service.listImports(await actorFromRequest(this.db, req)); }

  @Get('template/:entityType')
  async template(@Req() req: Request, @Param('entityType') entityType: string, @Res() res: Response) {
    const actor = await actorFromRequest(this.db, req);
    requirePermission(actor, 'imports.read');
    return this.service.downloadTemplate(entityType, res);
  }

  @Post('preview')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  async preview(@Req() req: Request, @UploadedFile() file?: Express.Multer.File) {
    const actor = await actorFromRequest(this.db, req);
    const body = req.body as Record<string, string>;
    const csvText = file ? file.buffer.toString('utf8') : (body.csvText || '');
    return this.service.previewImport({ entityType: body.entityType, fileName: file?.originalname || body.fileName, branchId: body.branchId || null, csvText }, actor);
  }

  @Patch(':id/approve')
  async approve(@Req() req: Request, @Param('id') id: string) { return this.service.approveImport(id, await actorFromRequest(this.db, req)); }

  @Post(':id/apply')
  async apply(@Req() req: Request, @Param('id') id: string) { return this.service.applyImport(id, await actorFromRequest(this.db, req)); }
}
