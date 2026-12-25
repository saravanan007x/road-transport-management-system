import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import { createConnection } from 'net';
import { join, resolve } from 'path';
import { Readable } from 'stream';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface MalwareScanResult {
  status: 'CLEAN' | 'NOT_SCANNED' | 'INFECTED' | 'SCAN_FAILED';
  detail?: string;
  scanner?: string;
}

export type MalwareScannerFn = (buffer: Buffer, filename: string) => Promise<MalwareScanResult>;

let customScannerHook: MalwareScannerFn | null = null;

export function registerMalwareScannerHook(fn: MalwareScannerFn | null) {
  customScannerHook = fn;
}

/**
 * Streams a buffer to a ClamAV daemon (`clamd`) over TCP using the standard `zINSTREAM\0` protocol.
 * Never treats an unreachable, timed-out, or erroring scanner as CLEAN.
 */
export function scanWithClamdTcp(
  buffer: Buffer,
  opts: { host: string; port: number; timeoutMs?: number }
): Promise<MalwareScanResult> {
  const timeoutMs = opts.timeoutMs ?? Number(process.env.CLAMAV_TIMEOUT_MS || 8000);
  return new Promise(resolveResult => {
    let settled = false;
    const finish = (res: MalwareScanResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveResult(res);
    };

    const socket = createConnection({ host: opts.host, port: opts.port });
    const chunks: Buffer[] = [];
    socket.setTimeout(timeoutMs);

    socket.on('timeout', () => finish({ status: 'SCAN_FAILED', scanner: 'CLAMAV_TCP', detail: `ClamAV scan timed out after ${timeoutMs}ms` }));
    socket.on('error', err => finish({ status: 'SCAN_FAILED', scanner: 'CLAMAV_TCP', detail: `ClamAV connection error: ${err.message}` }));
    socket.on('data', chunk => chunks.push(chunk));

    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      const chunkSize = 64 * 1024;
      for (let offset = 0; offset < buffer.length; offset += chunkSize) {
        const slice = buffer.subarray(offset, Math.min(offset + chunkSize, buffer.length));
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32BE(slice.length, 0);
        socket.write(lenBuf);
        socket.write(slice);
      }
      const zero = Buffer.alloc(4);
      zero.writeUInt32BE(0, 0);
      socket.write(zero);
    });

    socket.on('end', () => {
      const reply = Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim();
      if (/^stream:\s*OK$/i.test(reply)) {
        return finish({ status: 'CLEAN', scanner: 'CLAMAV_TCP', detail: reply });
      }
      if (/FOUND$/i.test(reply)) {
        return finish({ status: 'INFECTED', scanner: 'CLAMAV_TCP', detail: reply });
      }
      return finish({ status: 'SCAN_FAILED', scanner: 'CLAMAV_TCP', detail: reply || 'Empty response from ClamAV' });
    });
  });
}

export async function scanUploadedBuffer(buffer: Buffer, filename = 'upload'): Promise<MalwareScanResult> {
  if (customScannerHook) {
    return customScannerHook(buffer, filename);
  }
  const clamHost = process.env.CLAMAV_HOST;
  if (clamHost) {
    const clamPort = Number(process.env.CLAMAV_PORT || 3310);
    return scanWithClamdTcp(buffer, { host: clamHost, port: clamPort });
  }
  const scannerUrl = process.env.MALWARE_SCANNER_URL;
  if (scannerUrl) {
    try {
      const controller = new AbortController();
      const timeoutMs = Number(process.env.MALWARE_SCANNER_TIMEOUT_MS || 5000);
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(scannerUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-filename': sanitizeFilename(filename) },
        body: new Uint8Array(buffer),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) return { status: 'SCAN_FAILED', scanner: 'HTTP_GATEWAY', detail: `Scanner returned HTTP ${res.status}` };
      const body = (await res.json()) as { status?: string; detail?: string };
      if (body.status === 'CLEAN' || body.status === 'INFECTED') {
        return { status: body.status, scanner: 'HTTP_GATEWAY', detail: body.detail };
      }
      return { status: 'SCAN_FAILED', scanner: 'HTTP_GATEWAY', detail: 'Unexpected scanner response format' };
    } catch (err) {
      return { status: 'SCAN_FAILED', scanner: 'HTTP_GATEWAY', detail: (err as Error).message };
    }
  }
  return { status: 'NOT_SCANNED', scanner: 'NONE', detail: 'Configure CLAMAV_HOST or MALWARE_SCANNER_URL before production use' };
}

const MAGIC_CHECKS: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': b => b.length >= 5 && b.subarray(0, 5).toString() === '%PDF-',
  'image/png': b => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/jpeg': b => b.length >= 3 && b.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
};

export function validateDocumentFile(mimeType: string, buffer: Buffer, maxBytes = 10 * 1024 * 1024): { ok: boolean; error?: string } {
  if (!buffer || buffer.length === 0) return { ok: false, error: 'Uploaded file is empty' };
  if (buffer.length > maxBytes) return { ok: false, error: `File exceeds maximum size of ${Math.round(maxBytes / (1024 * 1024))} MB` };
  const checker = MAGIC_CHECKS[mimeType];
  if (!checker) return { ok: false, error: 'Unsupported content type; PDF, PNG, or JPEG required' };
  if (!checker(buffer)) return { ok: false, error: 'File signature does not match declared content type' };
  return { ok: true };
}

export function sanitizeFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() || 'document';
  const cleaned = [...base]
    .map(ch => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127 || '"<>|:*?'.includes(ch) ? '_' : ch;
    })
    .join('')
    .replace(/\.{2,}/g, '.')
    .trim();
  return (cleaned || 'document').slice(0, 180);
}

export function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export interface FileStorageProvider {
  readonly providerName: 'LOCAL' | 'S3';
  put(companyId: string, buffer: Buffer, mimeType: string): Promise<string>;
  getStream(storagePath: string): Promise<Readable>;
  getBuffer(storagePath: string): Promise<Buffer>;
  deleteSafe(storagePath: string): Promise<void>;
}

class LocalFileStorage implements FileStorageProvider {
  readonly providerName = 'LOCAL' as const;

  async put(companyId: string, buffer: Buffer): Promise<string> {
    const root = resolve(process.env.UPLOAD_DIR || './uploads');
    const dir = join(root, companyId);
    await fs.mkdir(dir, { recursive: true });
    const storagePath = join(dir, randomUUID());
    await fs.writeFile(storagePath, buffer, { flag: 'wx' });
    return storagePath;
  }

  async getStream(storagePath: string): Promise<Readable> {
    return createReadStream(storagePath);
  }

  async getBuffer(storagePath: string): Promise<Buffer> {
    return fs.readFile(storagePath);
  }

  async deleteSafe(storagePath: string): Promise<void> {
    await fs.unlink(storagePath).catch(() => {});
  }
}

export function buildS3PutParams(companyId: string, buffer: Buffer, mimeType: string, env: NodeJS.ProcessEnv = process.env) {
  const sse = env.S3_SERVER_SIDE_ENCRYPTION || 'AES256';
  return {
    Bucket: env.S3_BUCKET || '',
    Key: `${companyId}/${randomUUID()}`,
    Body: buffer,
    ContentType: mimeType,
    ServerSideEncryption: sse as 'AES256' | 'aws:kms',
    ...(sse === 'aws:kms' && env.S3_KMS_KEY_ID ? { SSEKMSKeyId: env.S3_KMS_KEY_ID } : {}),
    Metadata: { tenant: companyId }
  };
}

class S3FileStorage implements FileStorageProvider {
  readonly providerName = 'S3' as const;
  private client: S3Client;
  private bucket: string;

  constructor() {
    this.bucket = process.env.S3_BUCKET || '';
    const accessKeyId = process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID;
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY;
    this.client = new S3Client({
      region: process.env.S3_REGION || 'ap-south-1',
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
      ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {})
    });
  }

  async put(companyId: string, buffer: Buffer, mimeType: string): Promise<string> {
    const params = buildS3PutParams(companyId, buffer, mimeType);
    await this.client.send(new PutObjectCommand(params));
    return params.Key;
  }

  async getStream(storagePath: string): Promise<Readable> {
    const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: storagePath }));
    return out.Body as Readable;
  }

  async getBuffer(storagePath: string): Promise<Buffer> {
    const stream = await this.getStream(storagePath);
    const parts: Buffer[] = [];
    for await (const chunk of stream) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return Buffer.concat(parts);
  }

  async deleteSafe(): Promise<void> {
    // Object lifecycle policies handle cleanup in S3
  }
}

export function getStorageProvider(override?: 'LOCAL' | 'S3'): FileStorageProvider {
  const mode = override || (process.env.STORAGE_PROVIDER === 'S3' && process.env.S3_BUCKET ? 'S3' : 'LOCAL');
  return mode === 'S3' ? new S3FileStorage() : new LocalFileStorage();
}

function signingSecret(): Buffer {
  const raw = process.env.DATA_ENCRYPTION_KEY || '0'.repeat(64);
  return createHash('sha256').update(`signed-doc-url:${raw}`).digest();
}

export function createSignedDocumentToken(payload: { documentId: string; companyId: string; actorId: string; expiresAtMs: number }): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', signingSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySignedDocumentToken(token: string): { documentId: string; companyId: string; actorId: string; expiresAtMs: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = createHmac('sha256', signingSecret()).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { documentId: string; companyId: string; actorId: string; expiresAtMs: number };
    if (!parsed.documentId || !parsed.companyId || !parsed.actorId || !parsed.expiresAtMs || parsed.expiresAtMs < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}
