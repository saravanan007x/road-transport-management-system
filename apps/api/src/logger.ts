import { Controller, Get, Inject } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { Db } from './db';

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
  'accesstoken'
]);

export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 50).map(v => redactSensitive(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACT_KEYS.has(k.toLowerCase()) || k.toLowerCase().includes('secret') || k.toLowerCase().includes('password') || k.toLowerCase().includes('token')) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitive(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function structuredLogMiddleware(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  res.on('finish', () => {
    if (process.env.NODE_ENV === 'test' && process.env.ENABLE_TEST_LOGS !== 'true') return;
    const entry = {
      ts: new Date().toISOString(),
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

@Controller('api/health')
export class HealthController {
  constructor(@Inject(Db) private db: Db) {}

  @Get()
  async check() {
    let dbStatus = 'ok';
    try {
      await this.db.$queryRaw`SELECT 1`;
    } catch {
      dbStatus = 'error';
    }
    return {
      status: dbStatus === 'ok' ? 'ok' : 'degraded',
      db: dbStatus,
      storageProvider: process.env.STORAGE_PROVIDER || 'LOCAL',
      malwareScannerConfigured: Boolean(process.env.MALWARE_SCANNER_URL),
      smtpConfigured: Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM),
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    };
  }
}
