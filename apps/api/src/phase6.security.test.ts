import { createServer, Server } from 'net';
import { afterAll, describe, expect, it } from 'vitest';
import { validateEnvironment } from './config';
import { buildS3PutParams, scanWithClamdTcp } from './storage';
import { redactSensitive } from './logger';

describe('Phase 6 Environment Config, ClamAV INSTREAM, S3 Encryption & Log Redaction Unit Tests', () => {
  let mockClamServer: Server | null = null;

  afterAll(async () => {
    if (mockClamServer) await new Promise<void>(r => mockClamServer!.close(() => r()));
  });

  it('enforces strict production environment validation and rejects insecure configurations', () => {
    const goodKey = 'f1e2d3c4b5a69788796a5b4c3d2e1f0a1b2c3d4e5f60718293a4b5c6d7e8f901';
    const validProd = validateEnvironment({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://app_prod:StrongRandomPass99@pg.internal:5432/erp',
      DATA_ENCRYPTION_KEY: goodKey,
      APP_ORIGIN: 'https://erp.example.in',
      SMTP_HOST: 'smtp.example.in',
      SMTP_FROM: 'no-reply@example.in',
      STORAGE_PROVIDER: 'S3',
      S3_BUCKET: 'prod-private-docs',
      S3_REGION: 'ap-south-1',
      CLAMAV_HOST: 'clamav.internal'
    });
    expect(validProd.isProduction).toBe(true);
    expect(validProd.cookieSecure).toBe(true);
    expect(validProd.storageProvider).toBe('S3');

    // Reject weak repeated encryption key, ALLOW_DEMO_SEED=true, http/wildcard origin, missing S3/AV
    expect(() => validateEnvironment({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://webd3:change-me@localhost:5432/db',
      DATA_ENCRYPTION_KEY: 'a'.repeat(64),
      ALLOW_DEMO_SEED: 'true',
      APP_ORIGIN: '*',
      STORAGE_PROVIDER: 'LOCAL'
    })).toThrow(/ALLOW_DEMO_SEED|weak placeholder|wildcard|default or placeholder|STORAGE_PROVIDER=S3|CLAMAV_HOST/);
  });

  it('executes real ClamAV TCP zINSTREAM protocol for CLEAN, INFECTED, timeout, and unreachable scanner', async () => {
    mockClamServer = createServer(socket => {
      const chunks: Buffer[] = [];
      let receivedHeader = false;
      socket.on('data', data => {
        chunks.push(data);
        const full = Buffer.concat(chunks);
        if (!receivedHeader && full.length >= 10) receivedHeader = true;
        // Look for 4-byte 0 terminator at the end after zINSTREAM\0
        if (full.length >= 14 && full.subarray(full.length - 4).readUInt32BE(0) === 0) {
          const text = full.toString('utf8');
          if (text.includes('SIMULATE-TIMEOUT')) {
            // Deliberately hang to verify timeout handling
            return;
          }
          if (text.includes('SYNTHETIC-TEST-SIGNATURE')) {
            socket.end('stream: Synthetic.Test.Signature FOUND\0');
          } else {
            socket.end('stream: OK\0');
          }
        }
      });
    });

    await new Promise<void>(r => mockClamServer!.listen(0, '127.0.0.1', r));
    const port = (mockClamServer.address() as { port: number }).port;

    const clean = await scanWithClamdTcp(Buffer.from('%PDF-1.4\nSafe invoice content\n%%EOF'), { host: '127.0.0.1', port, timeoutMs: 2000 });
    expect(clean.status).toBe('CLEAN');

    const infected = await scanWithClamdTcp(Buffer.from('%PDF-1.4\nSYNTHETIC-TEST-SIGNATURE\n%%EOF'), { host: '127.0.0.1', port, timeoutMs: 2000 });
    expect(infected.status).toBe('INFECTED');
    expect(infected.detail).toContain('FOUND');

    const timedOut = await scanWithClamdTcp(Buffer.from('%PDF-1.4\nSIMULATE-TIMEOUT\n%%EOF'), { host: '127.0.0.1', port, timeoutMs: 250 });
    expect(timedOut.status).toBe('SCAN_FAILED');
    expect(timedOut.detail).toContain('timed out');

    // Unreachable port MUST return SCAN_FAILED, NEVER CLEAN
    const unreachable = await scanWithClamdTcp(Buffer.from('%PDF-1.4\n%%EOF'), { host: '127.0.0.1', port: 1, timeoutMs: 1000 });
    expect(unreachable.status).toBe('SCAN_FAILED');
  });

  it('builds private encrypted S3 PutObject parameters with no public ACL and redacts PII/secrets from logs', () => {
    const aesParams = buildS3PutParams('tenant-123', Buffer.from('%PDF-1.4'), 'application/pdf', {
      S3_BUCKET: 'private-erp-bucket',
      S3_SERVER_SIDE_ENCRYPTION: 'AES256'
    });
    expect(aesParams.Bucket).toBe('private-erp-bucket');
    expect(aesParams.ServerSideEncryption).toBe('AES256');
    expect(aesParams.Key.startsWith('tenant-123/')).toBe(true);
    expect((aesParams as any).ACL).toBeUndefined();

    const kmsParams = buildS3PutParams('tenant-123', Buffer.from('%PDF-1.4'), 'application/pdf', {
      S3_BUCKET: 'private-erp-bucket',
      S3_SERVER_SIDE_ENCRYPTION: 'aws:kms',
      S3_KMS_KEY_ID: 'arn:aws:kms:ap-south-1:111122223333:key/abc'
    });
    expect(kmsParams.ServerSideEncryption).toBe('aws:kms');
    expect(kmsParams.SSEKMSKeyId).toBe('arn:aws:kms:ap-south-1:111122223333:key/abc');

    const safe = redactSensitive({ password: 'p', gstin: '27AAA', pan: 'ABCDE1234F', accountNumber: '123456', safeField: 'ok' }) as Record<string, unknown>;
    expect(safe.password).toBe('[REDACTED]');
    expect(safe.gstin).toBe('[REDACTED]');
    expect(safe.pan).toBe('[REDACTED]');
    expect(safe.accountNumber).toBe('[REDACTED]');
    expect(safe.safeField).toBe('ok');
  });
});
