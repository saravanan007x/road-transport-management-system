import { BadRequestException, Body, Controller, Get, Inject, Injectable, NotFoundException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { Db } from './db';
import { decrypt } from './crypto';
import { Actor, actorFromRequest, checkUuid, requireBranch, requirePermission } from './security';
import { evaluateScheduleStatus } from './maintenance';

export const NOTIFICATION_EVENTS = [
  'BOOKING_CREATED',
  'QUOTATION_APPROVAL_PENDING',
  'VEHICLE_ALLOCATED',
  'TRIP_DISPATCHED',
  'TRIP_DELAYED',
  'DELIVERY_ATTEMPTED',
  'DELIVERY_COMPLETED',
  'POD_PENDING_VERIFICATION',
  'TRIP_INCIDENT',
  'MAINTENANCE_DUE',
  'COMPLIANCE_EXPIRY',
  'EXPENSE_APPROVED',
  'DRIVER_ADVANCE_OUTSTANDING',
  'INVOICE_OVERDUE',
  'VENDOR_SETTLEMENT_PENDING',
  'PAYMENT_APPROVAL_PENDING',
  'RECONCILIATION_UNRESOLVED'
] as const;

export const EVENT_TARGET_SECTIONS: Record<string, string> = {
  BOOKING_CREATED: 'bookings',
  QUOTATION_APPROVAL_PENDING: 'quotations',
  VEHICLE_ALLOCATED: 'vehicle_allocation',
  TRIP_DISPATCHED: 'loading_dispatch',
  TRIP_DELAYED: 'shipment_tracking',
  DELIVERY_ATTEMPTED: 'delivery_management',
  DELIVERY_COMPLETED: 'delivery_management',
  POD_PENDING_VERIFICATION: 'proof_of_delivery',
  TRIP_INCIDENT: 'incidents_returns',
  MAINTENANCE_DUE: 'vehicle_maintenance',
  COMPLIANCE_EXPIRY: 'fleet_compliance',
  EXPENSE_APPROVED: 'trip_expenses',
  DRIVER_ADVANCE_OUTSTANDING: 'driver_advances',
  INVOICE_OVERDUE: 'freight_invoices',
  VENDOR_SETTLEMENT_PENDING: 'vendor_bills',
  PAYMENT_APPROVAL_PENDING: 'customer_receipts',
  RECONCILIATION_UNRESOLVED: 'trip_profitability'
};

const templateSchema = z.object({
  branchId: z.string().uuid().nullish(),
  eventType: z.enum(NOTIFICATION_EVENTS),
  channel: z.enum(['IN_APP', 'EMAIL', 'SMS', 'WHATSAPP']),
  name: z.string().trim().min(1).max(160),
  subjectTemplate: z.string().trim().min(1).max(240),
  bodyTemplate: z.string().trim().min(1).max(4000),
  enabled: z.boolean().default(true)
});

const ruleSchema = z.object({
  branchId: z.string().uuid().nullish(),
  eventType: z.enum(NOTIFICATION_EVENTS),
  channels: z.array(z.enum(['IN_APP', 'EMAIL', 'SMS', 'WHATSAPP'])).min(1),
  recipientRoles: z.array(z.string().trim().min(1).max(80)).default([]),
  recipientUserIds: z.array(z.string().uuid()).default([]),
  escalationAfterMinutes: z.number().int().min(5).max(10080).nullish(),
  escalationRoles: z.array(z.string().trim().min(1).max(80)).default([]),
  enabled: z.boolean().default(true)
});

const prefSchema = z.object({
  inAppEnabled: z.boolean().default(true),
  emailEnabled: z.boolean().default(false),
  smsEnabled: z.boolean().default(false),
  whatsappEnabled: z.boolean().default(false),
  consentEmail: z.boolean().default(false),
  consentSms: z.boolean().default(false),
  consentWhatsapp: z.boolean().default(false),
  mutedEvents: z.array(z.string().trim().max(80)).max(50).default([]),
  timezone: z.string().trim().min(2).max(80).default('Asia/Kolkata')
});

const dispatchSchema = z.object({
  eventType: z.enum(NOTIFICATION_EVENTS),
  branchId: z.string().uuid().nullish(),
  title: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(2000),
  entityType: z.string().trim().max(60).nullish(),
  entityId: z.string().trim().max(80).nullish(),
  severity: z.enum(['INFO', 'WARNING', 'CRITICAL']).default('INFO'),
  dedupKey: z.string().trim().min(1).max(160),
  channels: z.array(z.enum(['IN_APP', 'EMAIL', 'SMS', 'WHATSAPP'])).optional(),
  recipientUserIds: z.array(z.string().uuid()).optional(),
  externalAddress: z.string().trim().max(200).nullish()
});

const manualLogSchema = z.object({
  eventType: z.enum(NOTIFICATION_EVENTS),
  channel: z.enum(['EMAIL', 'SMS', 'WHATSAPP']),
  branchId: z.string().uuid().nullish(),
  recipientAddress: z.string().trim().min(1).max(200),
  subject: z.string().trim().min(1).max(240),
  body: z.string().trim().min(1).max(2000),
  entityType: z.string().trim().max(60).nullish(),
  entityId: z.string().trim().max(80).nullish(),
  providerName: z.string().trim().max(80).optional()
});

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value);
  if (!res.success) throw new BadRequestException(res.error.flatten());
  return res.data;
}

export function renderTemplate(tpl: string, vars: Record<string, string | number | null | undefined>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
}

export function computeNextRetry(attempts: number, now = new Date()): Date {
  // Exponential backoff: 1 min, 4 min, 16 min
  const delayMs = Math.pow(4, Math.max(0, attempts - 1)) * 60 * 1000;
  return new Date(now.getTime() + delayMs);
}

@Injectable()
export class NotificationsService {
  constructor(@Inject(Db) private db: Db) {}

  async getInbox(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'notifications.read');
    const unreadOnly = query.unreadOnly === 'true';
    const where: Prisma.InAppNotificationWhereInput = { companyId: actor.companyId, userId: actor.id, ...(unreadOnly ? { readAt: null } : {}) };
    const [items, unreadCount] = await Promise.all([
      this.db.inAppNotification.findMany({ where, orderBy: { createdAt: 'desc' }, take: 80 }),
      this.db.inAppNotification.count({ where: { companyId: actor.companyId, userId: actor.id, readAt: null } })
    ]);
    return { unreadCount, items };
  }

  async markRead(id: string, actor: Actor) {
    requirePermission(actor, 'notifications.read');
    checkUuid(id);
    const row = await this.db.inAppNotification.findFirst({ where: { id, companyId: actor.companyId, userId: actor.id } });
    if (!row) throw new NotFoundException();
    return this.db.inAppNotification.update({ where: { id }, data: { readAt: new Date() } });
  }

  async markAllRead(actor: Actor) {
    requirePermission(actor, 'notifications.read');
    const res = await this.db.inAppNotification.updateMany({ where: { companyId: actor.companyId, userId: actor.id, readAt: null }, data: { readAt: new Date() } });
    return { updatedCount: res.count };
  }

  async getPreferences(actor: Actor) {
    requirePermission(actor, 'notifications.read');
    const existing = await this.db.notificationPreference.findUnique({ where: { companyId_userId: { companyId: actor.companyId, userId: actor.id } } });
    if (existing) return existing;
    return {
      companyId: actor.companyId,
      userId: actor.id,
      inAppEnabled: true,
      emailEnabled: false,
      smsEnabled: false,
      whatsappEnabled: false,
      consentEmail: false,
      consentSms: false,
      consentWhatsapp: false,
      mutedEvents: [],
      timezone: 'Asia/Kolkata'
    };
  }

  async updatePreferences(body: unknown, actor: Actor) {
    requirePermission(actor, 'notifications.read');
    const d = parse(prefSchema, body);
    return this.db.notificationPreference.upsert({
      where: { companyId_userId: { companyId: actor.companyId, userId: actor.id } },
      create: { companyId: actor.companyId, userId: actor.id, ...d },
      update: d
    });
  }

  async listTemplates(actor: Actor) {
    requirePermission(actor, 'notifications.read');
    return this.db.notificationTemplate.findMany({ where: { companyId: actor.companyId }, orderBy: [{ eventType: 'asc' }, { channel: 'asc' }] });
  }

  async upsertTemplate(body: unknown, actor: Actor) {
    requirePermission(actor, 'notifications.manage');
    const d = parse(templateSchema, body);
    return this.db.notificationTemplate.upsert({
      where: { companyId_eventType_channel: { companyId: actor.companyId, eventType: d.eventType, channel: d.channel } },
      create: { companyId: actor.companyId, branchId: d.branchId || null, eventType: d.eventType, channel: d.channel, name: d.name, subjectTemplate: d.subjectTemplate, bodyTemplate: d.bodyTemplate, enabled: d.enabled },
      update: { branchId: d.branchId || null, name: d.name, subjectTemplate: d.subjectTemplate, bodyTemplate: d.bodyTemplate, enabled: d.enabled }
    });
  }

  async listRules(actor: Actor) {
    requirePermission(actor, 'notifications.read');
    return this.db.notificationRule.findMany({ where: { companyId: actor.companyId }, orderBy: { eventType: 'asc' } });
  }

  async createRule(body: unknown, actor: Actor) {
    requirePermission(actor, 'notifications.manage');
    const d = parse(ruleSchema, body);
    return this.db.notificationRule.create({
      data: {
        companyId: actor.companyId,
        branchId: d.branchId || null,
        eventType: d.eventType,
        channels: d.channels,
        recipientRoles: d.recipientRoles,
        recipientUserIds: d.recipientUserIds,
        escalationAfterMinutes: d.escalationAfterMinutes ?? null,
        escalationRoles: d.escalationRoles,
        enabled: d.enabled
      }
    });
  }

  async updateRule(id: string, body: unknown, actor: Actor) {
    requirePermission(actor, 'notifications.manage');
    checkUuid(id);
    const row = await this.db.notificationRule.findFirst({ where: { id, companyId: actor.companyId } });
    if (!row) throw new NotFoundException();
    const d = parse(ruleSchema.partial(), body);
    return this.db.notificationRule.update({ where: { id }, data: d });
  }

  async enqueueEvent(
    companyId: string,
    input: {
      eventType: string;
      branchId?: string | null;
      title: string;
      message: string;
      entityType?: string | null;
      entityId?: string | null;
      severity?: 'INFO' | 'WARNING' | 'CRITICAL';
      dedupKey: string;
      channels?: string[];
      recipientUserIds?: string[];
      externalAddress?: string | null;
    }
  ) {
    const [rules, templates, users] = await Promise.all([
      this.db.notificationRule.findMany({
        where: { companyId, eventType: input.eventType, enabled: true, ...(input.branchId ? { OR: [{ branchId: null }, { branchId: input.branchId }] } : {}) }
      }),
      this.db.notificationTemplate.findMany({ where: { companyId, eventType: input.eventType, enabled: true } }),
      this.db.user.findMany({
        where: { companyId, active: true },
        include: { role: true, branches: true, notificationPreferences: { where: { companyId } } }
      })
    ]);

    const channels = new Set<string>(input.channels && input.channels.length ? input.channels : ['IN_APP']);
    const roleSet = new Set<string>();
    const explicitUserIds = new Set<string>(input.recipientUserIds || []);
    for (const r of rules) {
      r.channels.forEach(c => channels.add(c));
      r.recipientRoles.forEach(rn => roleSet.add(rn));
      r.recipientUserIds.forEach(uid => explicitUserIds.add(uid));
    }

    // Determine authorized recipients respecting branch scope and role permissions
    const recipients = users.filter(u => {
      if (explicitUserIds.size > 0 && explicitUserIds.has(u.id)) return true;
      if (roleSet.size > 0 && u.role && roleSet.has(u.role.name)) {
        const allBranches = ['Owner', 'Administrator'].includes(u.role.name);
        if (!allBranches && input.branchId && !u.branches.some(b => b.branchId === input.branchId)) return false;
        return true;
      }
      // Default fallback when no explicit rules/recipients: Owner & Administrator
      if (explicitUserIds.size === 0 && roleSet.size === 0 && u.role && ['Owner', 'Administrator'].includes(u.role.name)) {
        return true;
      }
      return false;
    });

    const targetSection = EVENT_TARGET_SECTIONS[input.eventType] || 'dashboard';
    let inAppCreated = 0;
    let outboxQueued = 0;
    let duplicatesSkipped = 0;

    for (const u of recipients) {
      const pref = u.notificationPreferences[0];
      if (pref && pref.mutedEvents.includes(input.eventType)) continue;

      if (channels.has('IN_APP') && (!pref || pref.inAppEnabled)) {
        const tpl = templates.find(t => t.channel === 'IN_APP');
        const title = tpl ? renderTemplate(tpl.subjectTemplate, { title: input.title, message: input.message, recipient: u.name }) : input.title;
        const message = tpl ? renderTemplate(tpl.bodyTemplate, { title: input.title, message: input.message, recipient: u.name }) : input.message;
        try {
          await this.db.inAppNotification.create({
            data: {
              companyId,
              branchId: input.branchId || null,
              userId: u.id,
              eventType: input.eventType,
              title,
              message,
              entityType: input.entityType || null,
              entityId: input.entityId || null,
              targetSection,
              severity: input.severity || 'INFO',
              dedupKey: input.dedupKey
            }
          });
          inAppCreated++;
        } catch (e) {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') duplicatesSkipped++;
          else throw e;
        }
      }

      for (const ch of ['EMAIL', 'SMS', 'WHATSAPP'] as const) {
        if (!channels.has(ch)) continue;
        // Enforce opt-in preference & consent unless explicit externalAddress supplied
        const allowedByPref = ch === 'EMAIL'
          ? Boolean(pref?.emailEnabled && pref?.consentEmail)
          : ch === 'SMS'
            ? Boolean(pref?.smsEnabled && pref?.consentSms)
            : Boolean(pref?.whatsappEnabled && pref?.consentWhatsapp);
        if (!allowedByPref && !input.externalAddress) continue;
        const addr = input.externalAddress || u.email;
        const tpl = templates.find(t => t.channel === ch);
        const subject = tpl ? renderTemplate(tpl.subjectTemplate, { title: input.title, message: input.message, recipient: u.name }) : input.title;
        const body = tpl ? renderTemplate(tpl.bodyTemplate, { title: input.title, message: input.message, recipient: u.name }) : input.message;
        const chDedup = `${input.dedupKey}:${u.id}`;
        try {
          await this.db.notificationOutbox.create({
            data: {
              companyId,
              branchId: input.branchId || null,
              eventType: input.eventType,
              channel: ch,
              recipientUserId: u.id,
              recipientAddress: addr,
              subject,
              body,
              entityType: input.entityType || null,
              entityId: input.entityId || null,
              dedupKey: chDedup,
              status: 'QUEUED'
            }
          });
          outboxQueued++;
        } catch (e) {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') duplicatesSkipped++;
          else throw e;
        }
      }
    }

    return { inAppCreated, outboxQueued, duplicatesSkipped };
  }

  async dispatchManual(body: unknown, actor: Actor) {
    requirePermission(actor, 'notifications.manage');
    const d = parse(dispatchSchema, body);
    if (d.branchId) requireBranch(actor, d.branchId);
    return this.enqueueEvent(actor.companyId, d);
  }

  async recordManualCommunication(body: unknown, actor: Actor) {
    requirePermission(actor, 'notifications.read');
    const d = parse(manualLogSchema, body);
    if (d.branchId) requireBranch(actor, d.branchId);
    return this.db.notificationOutbox.create({
      data: {
        companyId: actor.companyId,
        branchId: d.branchId || null,
        eventType: d.eventType,
        channel: d.channel,
        recipientUserId: actor.id,
        recipientAddress: d.recipientAddress,
        subject: d.subject,
        body: d.body,
        entityType: d.entityType || null,
        entityId: d.entityId || null,
        dedupKey: `MANUAL:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        status: 'MANUALLY_RECORDED',
        attempts: 1,
        providerName: d.providerName || 'MANUAL_EXTERNAL',
        deliveredAt: new Date(),
        providerResponse: { note: 'Recorded manually by authorized operator; not sent via automated provider' }
      }
    });
  }

  async listOutbox(actor: Actor, query: Record<string, string>) {
    requirePermission(actor, 'notifications.read');
    const where: Prisma.NotificationOutboxWhereInput = { companyId: actor.companyId };
    if (query.status) where.status = query.status;
    if (query.channel) where.channel = query.channel;
    return this.db.notificationOutbox.findMany({ where, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  async retryOutboxItem(id: string, actor: Actor) {
    requirePermission(actor, 'notifications.manage');
    checkUuid(id);
    const row = await this.db.notificationOutbox.findFirst({ where: { id, companyId: actor.companyId } });
    if (!row) throw new NotFoundException();
    return this.db.notificationOutbox.update({
      where: { id },
      data: { status: 'QUEUED', attempts: 0, nextRetryAt: new Date(), lastError: null }
    });
  }

  async processOutbox(actor: Actor, forceImmediate = false) {
    requirePermission(actor, 'notifications.manage');
    const now = new Date();
    const pending = await this.db.notificationOutbox.findMany({
      where: {
        companyId: actor.companyId,
        status: { in: ['QUEUED', 'FAILED'] },
        ...(forceImmediate ? {} : { nextRetryAt: { lte: now } })
      },
      orderBy: { createdAt: 'asc' },
      take: 50
    });

    const integrations = await this.db.integrationConfig.findMany({
      where: { companyId: actor.companyId, enabled: true, category: { in: ['EMAIL', 'SMS', 'WHATSAPP'] } }
    });

    let delivered = 0;
    let failed = 0;
    let deadLettered = 0;

    for (const item of pending) {
      const nextAttempt = item.attempts + 1;
      try {
        if (item.channel === 'EMAIL') {
          const emailCfg = integrations.find(i => i.category === 'EMAIL');
          const pubCfg = (emailCfg?.config || {}) as Record<string, any>;
          const creds = emailCfg?.encryptedCredentials ? JSON.parse(decrypt(emailCfg.encryptedCredentials)) as Record<string, string> : {};
          const host = pubCfg.host || process.env.SMTP_HOST;
          const from = pubCfg.from || process.env.SMTP_FROM;
          if (!host || !from) {
            throw new Error('No EMAIL SMTP provider configured; delivery not claimed');
          }
          const port = Number(pubCfg.port || process.env.SMTP_PORT || 587);
          const transport = nodemailer.createTransport({
            host,
            port,
            secure: port === 465,
            auth: (creds.user || process.env.SMTP_USER) ? { user: creds.user || process.env.SMTP_USER || '', pass: creds.pass || process.env.SMTP_PASSWORD || '' } : undefined
          });
          const info = await transport.sendMail({ from, to: item.recipientAddress, subject: item.subject, text: item.body });
          await this.db.notificationOutbox.update({
            where: { id: item.id },
            data: { status: 'DELIVERED', attempts: nextAttempt, providerName: emailCfg?.provider || 'SMTP', providerMessageId: info.messageId || null, providerResponse: { accepted: info.accepted }, deliveredAt: new Date(), lastError: null }
          });
          delivered++;
          continue;
        }

        // SMS / WHATSAPP require an explicitly configured active provider integration with endpointUrl
        const prov = integrations.find(i => i.category === item.channel);
        if (!prov || !prov.endpointUrl) {
          throw new Error(`No ${item.channel} provider configured; cannot confirm external delivery`);
        }
        const creds = prov.encryptedCredentials ? JSON.parse(decrypt(prov.encryptedCredentials)) as Record<string, string> : {};
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(prov.endpointUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(creds.apiKey ? { authorization: `Bearer ${creds.apiKey}` } : {})
          },
          body: JSON.stringify({ to: item.recipientAddress, subject: item.subject, body: item.body, eventType: item.eventType }),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) throw new Error(`Provider ${prov.provider} returned HTTP ${res.status}`);
        const resBody = await res.json().catch(() => ({ ok: true }));
        await this.db.notificationOutbox.update({
          where: { id: item.id },
          data: { status: 'SUBMITTED', attempts: nextAttempt, providerName: prov.provider, providerMessageId: (resBody as any)?.id || null, providerResponse: resBody as Prisma.InputJsonValue, lastError: null }
        });
        delivered++;
      } catch (err) {
        const exhausted = nextAttempt >= item.maxAttempts;
        await this.db.notificationOutbox.update({
          where: { id: item.id },
          data: {
            status: exhausted ? 'DEAD_LETTER' : 'FAILED',
            attempts: nextAttempt,
            nextRetryAt: computeNextRetry(nextAttempt, now),
            lastError: (err as Error).message.slice(0, 500)
          }
        });
        if (exhausted) deadLettered++;
        else failed++;
      }
    }

    return { processed: pending.length, delivered, failed, deadLettered };
  }

  async runAutomatedReminders(actor: Actor) {
    requirePermission(actor, 'notifications.manage');
    const now = new Date();
    const dayTag = now.toISOString().slice(0, 10);
    const cutoff30 = new Date(now.getTime() + 30 * 86400000);

    const [expiringDocs, schedules, overdueInvoices, pendingPods, openAdvances] = await Promise.all([
      this.db.document.findMany({
        where: { companyId: actor.companyId, isLatestVersion: true, archivedAt: null, expiryDate: { lte: cutoff30 } },
        include: { vehicle: { select: { registrationNumber: true } }, driver: { select: { name: true } } },
        take: 100
      }),
      this.db.maintenanceSchedule.findMany({
        where: { companyId: actor.companyId, active: true },
        include: { vehicle: { select: { registrationNumber: true, odometer: true, operatingHours: true } } },
        take: 100
      }),
      this.db.freightInvoice.findMany({
        where: { companyId: actor.companyId, status: { in: ['FINALIZED', 'PARTIALLY_PAID'] }, dueDate: { lt: now } },
        include: { customer: { select: { displayName: true } } },
        take: 100
      }),
      this.db.deliveryRecord.findMany({
        where: { companyId: actor.companyId, podStatus: { in: ['PENDING_UPLOAD', 'SUBMITTED', 'RESUBMITTED'] } },
        take: 100
      }),
      this.db.driverAdvance.findMany({
        where: { companyId: actor.companyId, status: 'DISBURSED' },
        include: { driver: { select: { name: true } }, trip: { select: { tripNumber: true } } },
        take: 100
      })
    ]);

    let generated = 0;
    for (const d of expiringDocs) {
      const entityLabel = d.vehicle?.registrationNumber || d.driver?.name || d.originalName;
      const r = await this.enqueueEvent(actor.companyId, {
        eventType: 'COMPLIANCE_EXPIRY',
        branchId: d.branchId,
        title: `Compliance document expiring: ${d.type}`,
        message: `${d.type} for ${entityLabel} expires on ${d.expiryDate!.toISOString().slice(0, 10)}.`,
        entityType: 'DOCUMENT',
        entityId: d.id,
        severity: d.expiryDate! < now ? 'CRITICAL' : 'WARNING',
        dedupKey: `COMP_EXP:${d.id}:${dayTag}`
      });
      generated += r.inAppCreated;
    }

    for (const s of schedules) {
      const ev = evaluateScheduleStatus(s, s.vehicle, now);
      if (['OVERDUE', 'DUE', 'UPCOMING'].includes(ev.status)) {
        const r = await this.enqueueEvent(actor.companyId, {
          eventType: 'MAINTENANCE_DUE',
          branchId: s.branchId,
          title: `Maintenance ${ev.status}: ${s.vehicle.registrationNumber}`,
          message: `${s.title} (${ev.reasons.join('; ')}).`,
          entityType: 'MAINTENANCE_SCHEDULE',
          entityId: s.id,
          severity: ev.status === 'OVERDUE' ? 'CRITICAL' : 'WARNING',
          dedupKey: `MAINT_DUE:${s.id}:${dayTag}`
        });
        generated += r.inAppCreated;
      }
    }

    for (const inv of overdueInvoices) {
      const r = await this.enqueueEvent(actor.companyId, {
        eventType: 'INVOICE_OVERDUE',
        branchId: inv.branchId,
        title: `Overdue invoice ${inv.invoiceNumber}`,
        message: `${inv.customer.displayName} owes INR ${inv.balanceAmount} (due ${inv.dueDate.toISOString().slice(0, 10)}).`,
        entityType: 'INVOICE',
        entityId: inv.id,
        severity: 'WARNING',
        dedupKey: `INV_OVERDUE:${inv.id}:${dayTag}`
      });
      generated += r.inAppCreated;
    }

    for (const pod of pendingPods) {
      const r = await this.enqueueEvent(actor.companyId, {
        eventType: 'POD_PENDING_VERIFICATION',
        branchId: pod.branchId,
        title: `Pending POD: ${pod.deliveryNumber}`,
        message: `Delivery ${pod.deliveryNumber} POD status is ${pod.podStatus}.`,
        entityType: 'DELIVERY',
        entityId: pod.id,
        severity: 'INFO',
        dedupKey: `POD_PEND:${pod.id}:${dayTag}`
      });
      generated += r.inAppCreated;
    }

    for (const adv of openAdvances) {
      const r = await this.enqueueEvent(actor.companyId, {
        eventType: 'DRIVER_ADVANCE_OUTSTANDING',
        branchId: adv.branchId,
        title: `Disbursed advance ${adv.advanceNumber}`,
        message: `${adv.driver.name} has INR ${adv.disbursedAmount} disbursed on ${adv.trip.tripNumber}.`,
        entityType: 'DRIVER_ADVANCE',
        entityId: adv.id,
        severity: 'INFO',
        dedupKey: `ADV_OUT:${adv.id}:${dayTag}`
      });
      generated += r.inAppCreated;
    }

    return {
      scanned: {
        expiringDocs: expiringDocs.length,
        schedules: schedules.length,
        overdueInvoices: overdueInvoices.length,
        pendingPods: pendingPods.length,
        openAdvances: openAdvances.length
      },
      notificationsGenerated: generated
    };
  }
}

@Controller('api/notifications')
export class NotificationsController {
  constructor(@Inject(Db) private db: Db, @Inject(NotificationsService) private service: NotificationsService) {}

  @Get('inbox')
  async inbox(@Req() req: Request, @Query() query: Record<string, string>) { return this.service.getInbox(await actorFromRequest(this.db, req), query); }

  @Patch('inbox/:id/read')
  async read(@Req() req: Request, @Param('id') id: string) { return this.service.markRead(id, await actorFromRequest(this.db, req)); }

  @Post('inbox/read-all')
  async readAll(@Req() req: Request) { return this.service.markAllRead(await actorFromRequest(this.db, req)); }

  @Get('preferences')
  async prefs(@Req() req: Request) { return this.service.getPreferences(await actorFromRequest(this.db, req)); }

  @Post('preferences')
  async savePrefs(@Req() req: Request, @Body() body: unknown) { return this.service.updatePreferences(body, await actorFromRequest(this.db, req)); }

  @Get('templates')
  async templates(@Req() req: Request) { return this.service.listTemplates(await actorFromRequest(this.db, req)); }

  @Post('templates')
  async upsertTemplate(@Req() req: Request, @Body() body: unknown) { return this.service.upsertTemplate(body, await actorFromRequest(this.db, req)); }

  @Get('rules')
  async rules(@Req() req: Request) { return this.service.listRules(await actorFromRequest(this.db, req)); }

  @Post('rules')
  async createRule(@Req() req: Request, @Body() body: unknown) { return this.service.createRule(body, await actorFromRequest(this.db, req)); }

  @Patch('rules/:id')
  async updateRule(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) { return this.service.updateRule(id, body, await actorFromRequest(this.db, req)); }

  @Post('dispatch')
  async dispatch(@Req() req: Request, @Body() body: unknown) { return this.service.dispatchManual(body, await actorFromRequest(this.db, req)); }

  @Post('manual-log')
  async manualLog(@Req() req: Request, @Body() body: unknown) { return this.service.recordManualCommunication(body, await actorFromRequest(this.db, req)); }

  @Get('outbox')
  async outbox(@Req() req: Request, @Query() query: Record<string, string>) { return this.service.listOutbox(await actorFromRequest(this.db, req), query); }

  @Post('outbox/process')
  async processOutbox(@Req() req: Request, @Query('force') force?: string) { return this.service.processOutbox(await actorFromRequest(this.db, req), force === 'true'); }

  @Post('outbox/:id/retry')
  async retry(@Req() req: Request, @Param('id') id: string) { return this.service.retryOutboxItem(id, await actorFromRequest(this.db, req)); }

  @Post('run-reminders')
  async runReminders(@Req() req: Request) { return this.service.runAutomatedReminders(await actorFromRequest(this.db, req)); }
}
