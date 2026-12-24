import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './module';
import { Db } from './db';
import { NotificationsService } from './notifications';
import { validateEnvironment } from './config';
import { redactSensitive } from './logger';
import { Actor } from './security';

const POLL_MS = Math.max(5000, Number(process.env.WORKER_POLL_MS || 15000));
const REMINDER_INTERVAL_MS = Math.max(60000, Number(process.env.WORKER_REMINDER_INTERVAL_MS || 900000));
const RUN_ONCE = process.argv.includes('--once');

function logWorker(level: 'info' | 'warn' | 'error', event: string, extra: Record<string, unknown> = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, service: 'notification-worker', event, ...extra });
  (level === 'error' ? process.stderr : process.stdout).write(`${line}\n`);
}

function makeTenantWorkerActor(companyId: string): Actor {
  return {
    id: '00000000-0000-0000-0000-000000000000',
    companyId,
    name: 'System Notification Worker',
    email: 'worker@system.local',
    platformAdmin: false,
    allBranches: true,
    branchIds: [],
    permissions: ['notifications.manage', 'notifications.read']
  };
}

async function runTick(db: Db, notifications: NotificationsService, runReminders: boolean) {
  const companies = await db.company.findMany({ where: { active: true }, select: { id: true } });
  let totalProcessed = 0;
  let totalDelivered = 0;
  let totalFailed = 0;
  let totalDeadLetter = 0;
  let totalReminders = 0;

  for (const company of companies) {
    const actor = makeTenantWorkerActor(company.id);
    try {
      if (runReminders) {
        const rem = await notifications.runAutomatedReminders(actor);
        totalReminders += rem.notificationsGenerated || 0;
      }
      const res = await notifications.processOutbox(actor);
      totalProcessed += res.processed;
      totalDelivered += res.delivered;
      totalFailed += res.failed;
      totalDeadLetter += res.deadLettered;
    } catch (err) {
      logWorker('error', 'tenant_tick_failed', {
        companyId: company.id,
        error: redactSensitive(err instanceof Error ? err.message : String(err))
      });
    }
  }

  if (totalProcessed > 0 || totalReminders > 0 || RUN_ONCE) {
    logWorker('info', 'tick_complete', {
      tenants: companies.length,
      remindersGenerated: totalReminders,
      outboxProcessed: totalProcessed,
      delivered: totalDelivered,
      failed: totalFailed,
      deadLettered: totalDeadLetter
    });
  }
}

async function main() {
  validateEnvironment();
  const appCtx = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const db = appCtx.get(Db);
  const notifications = appCtx.get(NotificationsService);

  let stopping = false;
  let timer: NodeJS.Timeout | null = null;
  let lastReminderAt = 0;

  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    if (timer) clearTimeout(timer);
    logWorker('info', 'shutdown_initiated', { signal });
    try {
      await appCtx.close();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  logWorker('info', 'worker_started', { pollMs: POLL_MS, reminderIntervalMs: REMINDER_INTERVAL_MS, runOnce: RUN_ONCE });

  if (RUN_ONCE) {
    await runTick(db, notifications, true);
    await appCtx.close();
    return;
  }

  const loop = async () => {
    if (stopping) return;
    const now = Date.now();
    const shouldRemind = now - lastReminderAt >= REMINDER_INTERVAL_MS;
    if (shouldRemind) lastReminderAt = now;
    await runTick(db, notifications, shouldRemind);
    if (!stopping) {
      timer = setTimeout(() => void loop(), POLL_MS);
    }
  };

  await loop();
}

main().catch(err => {
  logWorker('error', 'worker_fatal', { error: redactSensitive(err instanceof Error ? err.message : String(err)) });
  process.exit(1);
});
