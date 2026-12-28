import { ArgumentsHost, Catch, Controller, ExceptionFilter, ForbiddenException, Get, HttpException, HttpStatus, Inject, Req } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { Db } from './db';
import { actorFromRequest } from './security';

const REDACT_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'resettoken',
  'secret',
  'webhooksecret',
  'webhooksecrethash',
  'encryptedcredentials',
  'credentials',
  'paymentinfo',
  'authorization',
  'cookie',
  'x-webhook-secret',
  'data_encryption_key',
  'apikey',
  'api_key',
  'accesstoken',
  'gstin',
  'pan',
  'accountnumber'
]);

export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 50).map(v => redactSensitive(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (REDACT_KEYS.has(lower) || lower.includes('secret') || lower.includes('password') || lower.includes('token')) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitive(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

// Lightweight in-process operational metrics (per-instance counters, reset on restart)
const opsMetrics = {
  totalRequests: 0,
  serverErrors5xx: 0,
  clientErrors4xx: 0,
  authFailures: 0,
  authLockouts: 0,
  quarantinedUploads: 0,
  startedAt: new Date().toISOString()
};

export function recordAuthFailure() { opsMetrics.authFailures++; }
export function recordAuthLockout() { opsMetrics.authLockouts++; }
/** Callers must pass only hashed or internal identifiers, never email addresses, phone numbers or IP addresses. */
export function logSecurityEvent(event: string, detail: Record<string, unknown>) {
  if (process.env.NODE_ENV === 'test') return;
  console.warn(JSON.stringify({ timestamp: new Date().toISOString(), level: 'warn', event, ...detail }));
}
export function recordQuarantinedUpload() { opsMetrics.quarantinedUploads++; }

export function structuredLogMiddleware(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  const incomingId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) : '';
  const correlationId = incomingId || randomUUID();
  (req as any).correlationId = correlationId;
  res.setHeader('X-Request-Id', correlationId);

  res.on('finish', () => {
    opsMetrics.totalRequests++;
    if (res.statusCode >= 500) opsMetrics.serverErrors5xx++;
    else if (res.statusCode >= 400) opsMetrics.clientErrors4xx++;

    if (process.env.NODE_ENV === 'test' && process.env.ENABLE_TEST_LOGS !== 'true') return;
    const entry = {
      ts: new Date().toISOString(),
      correlationId,
      level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Date.now() - start,
      query: redactSensitive(req.query)
    };
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  });
  next();
}

@Catch()
export class SafeExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const correlationId = (req as any)?.correlationId || randomUUID();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'object' && body !== null) {
        return res.status(status).json({ ...(body as Record<string, unknown>), correlationId });
      }
      return res.status(status).json({ statusCode: status, message: String(body), correlationId });
    }

    // Never leak internal stack traces, Prisma SQL fragments, or infrastructure details to clients
    const errMsg = exception instanceof Error ? exception.message : 'Unknown error';
    if (process.env.NODE_ENV !== 'test' || process.env.ENABLE_TEST_LOGS === 'true') {
      process.stderr.write(`${JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        correlationId,
        method: req?.method,
        path: req?.path,
        error: redactSensitive(errMsg)
      })}\n`);
    }
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'An unexpected internal error occurred. Reference the correlationId when contacting support.',
      correlationId
    });
  }
}

// Public health & readiness probes — intentionally minimal, exposing zero secrets or internal config
@Controller('api/health')
export class HealthController {
  constructor(@Inject(Db) private db: Db) {}

  @Get()
  async liveness() {
    let dbOk = true;
    try {
      await this.db.$queryRaw`SELECT 1`;
    } catch {
      dbOk = false;
    }
    return {
      status: dbOk ? 'ok' : 'degraded',
      db: dbOk ? 'ok' : 'error',
      timestamp: new Date().toISOString()
    };
  }

  @Get('ready')
  async readiness() {
    await this.db.$queryRaw`SELECT 1`;
    return { ready: true, timestamp: new Date().toISOString() };
  }
}

// Authenticated operational diagnostics — strictly admin/auditor scoped, zero credentials exposed
@Controller('api/ops')
export class OpsDiagnosticsController {
  constructor(@Inject(Db) private db: Db) {}

  @Get('diagnostics')
  async diagnostics(@Req() req: Request) {
    const actor = await actorFromRequest(this.db, req);
    if (!actor.platformAdmin && !actor.permissions.includes('audit.read')) {
      throw new ForbiddenException('Operational diagnostics require audit.read or platformAdmin access');
    }
    const whereCompany = actor.platformAdmin ? {} : { companyId: actor.companyId };
    const [queuedOutbox, failedOutbox, deadLetterOutbox, quarantinedDocs] = await Promise.all([
      this.db.notificationOutbox.count({ where: { ...whereCompany, status: 'QUEUED' } }),
      this.db.notificationOutbox.count({ where: { ...whereCompany, status: 'FAILED' } }),
      this.db.notificationOutbox.count({ where: { ...whereCompany, status: 'DEAD_LETTER' } }),
      this.db.document.count({ where: { ...whereCompany, quarantined: true } })
    ]);
    const pingStart = Date.now();
    await this.db.$queryRaw`SELECT 1`;
    const dbPingMs = Date.now() - pingStart;
    const mem = process.memoryUsage();
    const errorRate5xxPct = opsMetrics.totalRequests > 0 ? Number(((opsMetrics.serverErrors5xx / opsMetrics.totalRequests) * 100).toFixed(2)) : 0;
    const activeAlerts: string[] = [];
    if (deadLetterOutbox > 5) activeAlerts.push(`Dead-letter notification outbox count (${deadLetterOutbox}) exceeds threshold (5)`);
    if (errorRate5xxPct > 1.0 && opsMetrics.totalRequests >= 20) activeAlerts.push(`5xx error rate (${errorRate5xxPct}%) exceeds 1.0% threshold`);
    if (opsMetrics.authLockouts > 10) activeAlerts.push(`Auth lockouts (${opsMetrics.authLockouts}) exceed threshold (10)`);
    return {
      status: activeAlerts.length ? 'warning' : 'ok',
      metrics: { ...opsMetrics, errorRate5xxPct, uptimeSeconds: Math.round(process.uptime()) },
      runtime: {
        memoryRssMb: Number((mem.rss / 1048576).toFixed(1)),
        heapUsedMb: Number((mem.heapUsed / 1048576).toFixed(1)),
        dbPingMs
      },
      queues: { queuedOutbox, failedOutbox, deadLetterOutbox },
      security: {
        quarantinedDocuments: quarantinedDocs,
        storageProvider: (process.env.STORAGE_PROVIDER || 'LOCAL').toUpperCase(),
        malwareScannerConfigured: Boolean(process.env.CLAMAV_HOST || process.env.MALWARE_SCANNER_URL)
      },
      activeAlerts,
      alertThresholds: {
        maxDeadLetterOutbox: 5,
        max5xxErrorRatePct: 1.0,
        maxAuthLockoutsPerHour: 10
      },
      timestamp: new Date().toISOString()
    };
  }
}
