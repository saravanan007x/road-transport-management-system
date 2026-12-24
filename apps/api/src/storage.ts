import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import { join, resolve } from 'path';
import { Readable } from 'stream';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

export interface MalwareScanResult {
  status: 'CLEAN' | 'NOT_SCANNED' | 'INFECTED' | 'SCAN_FAILED';
  detail?: string;
}

export type MalwareScannerFn = (buffer: Buffer, filename: string) => Promise<MalwareScanResult>;

let customScannerHook: MalwareScannerFn | null = null;

export function registerMalwareScannerHook(fn: MalwareScannerFn | null) {
  customScannerHook = fn;
}

export async function scanUploadedBuffer(buffer: Buffer, filename = 'upload'): Promise<MalwareScanResult> {
  if (customScannerHook) {
    return customScannerHook(buffer, filename);
  }
  const scannerUrl = process.env.MALWARE_SCANNER_URL;
  if (scannerUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(scannerUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-filename': sanitizeFilename(filename) },
        body: new Uint8Array(buffer),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) return { status: 'SCAN_FAILED', detail: `Scanner returned HTTP ${res.status}` };
      const body = (await res.json()) as { status?: string; detail?: string };
      if (body.status === 'CLEAN' || body.status === 'INFECTED') {
        return { status: body.status, detail: body.detail };
      }
      return { status: 'SCAN_FAILED', detail: 'Unexpected scanner response format' };
    } catch (err) {
      return { status: 'SCAN_FAILED', detail: (err as Error).message };
    }
  }
  return { status: 'NOT_SCANNED', detail: 'Configure MALWARE_SCANNER_URL or external antivirus hook before production use' };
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

  async deleteSafe(storagePath: string): Promise<void> {
    await fs.unlink(storagePath).catch(() => {});
  }
}

class S3FileStorage implements FileStorageProvider {
  readonly providerName = 'S3' as const;
  private client: S3Client;
  private bucket: string;

  constructor() {
    this.bucket = process.env.S3_BUCKET || '';
    this.client = new S3Client({
      region: process.env.S3_REGION || 'ap-south-1',
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true'
    });
  }

  async put(companyId: string, buffer: Buffer, mimeType: string): Promise<string> {
    const key = `${companyId}/${randomUUID()}`;
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: buffer, ContentType: mimeType }));
    return key;
  }

  async getStream(storagePath: string): Promise<Readable> {
    const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: storagePath }));
    return out.Body as Readable;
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
    if (!parsed.documentId || !parsed.companyId || !parsed.expiresAtMs || parsed.expiresAtMs < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}
