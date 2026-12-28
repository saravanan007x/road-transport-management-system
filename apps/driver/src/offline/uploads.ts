import * as FileSystem from 'expo-file-system';
import { ApiError, uploadDriverDocument } from '../services/apiClient';
import { getOfflineDb, UPLOAD_DIR } from './database';
import { computeBackoffMs, createClientUuid } from './syncUtils';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export interface PickedPhoto { uri: string; fileName: string; mimeType: string }
export type UploadKind = 'delivery' | 'expense' | 'incident';
export interface QueuedUpload { id: string; kind: UploadKind; documentType: string; status: 'PENDING' | 'FAILED' | 'CONFLICT'; retryCount: number; lastError: string | null; createdAt: number }

/**
 * Copies the photo into the app's own storage first: the camera and gallery only lend a temporary file, which Android
 * may delete before there is a connection. The record is a server id, or an operation that is still waiting on the phone.
 */
export async function queueUpload(p: { kind: UploadKind; documentType: string; photo: PickedPhoto; recordId?: string; parentOperationId?: string }): Promise<string> {
  const info = await FileSystem.getInfoAsync(p.photo.uri);
  if (!info.exists) throw new Error('The photo is no longer available. Take it again.');
  if (info.size > MAX_UPLOAD_BYTES) throw new Error('The photo is larger than 10 MB. Take it again with a lower camera resolution.');
  const id = createClientUuid();
  const uri = `${UPLOAD_DIR}${id}`;
  await FileSystem.makeDirectoryAsync(UPLOAD_DIR, { intermediates: true });
  await FileSystem.copyAsync({ from: p.photo.uri, to: uri });
  const db = await getOfflineDb();
  await db.runAsync(
    `INSERT INTO upload_queue (client_upload_id, kind, record_id, parent_operation_id, document_type, file_uri, file_name, mime_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, p.kind, p.recordId ?? null, p.parentOperationId ?? null, p.documentType, uri, p.photo.fileName, p.photo.mimeType, Date.now()]
  );
  return id;
}

export async function listUploads(): Promise<QueuedUpload[]> {
  const db = await getOfflineDb();
  return (await db.getAllAsync<any>(`SELECT * FROM upload_queue ORDER BY created_at DESC`)).map(r => ({
    id: r.client_upload_id, kind: r.kind, documentType: r.document_type, status: r.status, retryCount: r.retry_count, lastError: r.last_error, createdAt: r.created_at
  }));
}

/** Links photos to the record the server created for their operation. */
export async function linkUploads(operationId: string, recordId: string): Promise<void> {
  const db = await getOfflineDb();
  await db.runAsync(`UPDATE upload_queue SET record_id = ? WHERE parent_operation_id = ?`, [recordId, operationId]);
}

export async function removeUpload(id: string): Promise<void> {
  const db = await getOfflineDb();
  const row = await db.getFirstAsync<{ file_uri: string }>(`SELECT file_uri FROM upload_queue WHERE client_upload_id = ?`, [id]);
  await db.runAsync(`DELETE FROM upload_queue WHERE client_upload_id = ?`, [id]);
  if (row) await FileSystem.deleteAsync(row.file_uri, { idempotent: true }).catch(() => {});
}

export async function removeUploadsOf(operationId: string): Promise<void> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<{ client_upload_id: string }>(`SELECT client_upload_id FROM upload_queue WHERE parent_operation_id = ?`, [operationId]);
  for (const r of rows) await removeUpload(r.client_upload_id);
}

/** A photo leaves the phone only after the server has stored it. */
export async function flushUploads(forceRetry: boolean): Promise<{ uploaded: number; refused: number; deferred: number }> {
  const db = await getOfflineDb();
  await db.runAsync(`UPDATE upload_queue SET record_id = (SELECT entity_id FROM sync_queue WHERE client_operation_id = parent_operation_id) WHERE record_id IS NULL`);
  await db.runAsync(`UPDATE upload_queue SET status = 'CONFLICT', last_error = 'The office refused the record this photo belongs to.'
    WHERE record_id IS NULL AND status != 'CONFLICT' AND parent_operation_id IN (SELECT client_operation_id FROM sync_queue WHERE status = 'CONFLICT')`);
  const rows = await db.getAllAsync<any>(
    `SELECT * FROM upload_queue WHERE status IN ('PENDING','FAILED') AND record_id IS NOT NULL AND (? = 1 OR next_retry_at IS NULL OR next_retry_at <= ?) ORDER BY created_at ASC LIMIT 20`,
    [forceRetry ? 1 : 0, Date.now()]
  );
  const result = { uploaded: 0, refused: 0, deferred: 0 };
  const refuse = async (id: string, reason: string) => {
    await db.runAsync(`UPDATE upload_queue SET status = 'CONFLICT', last_error = ? WHERE client_upload_id = ?`, [reason, id]);
    result.refused++;
  };
  for (const r of rows) {
    try {
      const doc = await uploadDriverDocument({ kind: r.kind, recordId: r.record_id, type: r.document_type, uri: r.file_uri, fileName: r.file_name, mimeType: r.mime_type, clientUploadId: r.client_upload_id });
      if (doc?.quarantined) await refuse(r.client_upload_id, `Held back by the virus scan (${doc.quarantineReason || doc.scanStatus}). Contact the transport office.`);
      else if (doc?.id) { await removeUpload(r.client_upload_id); result.uploaded++; }
      else throw new ApiError(0, 'The server did not confirm the photo.', true);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Upload failed';
      if (err instanceof ApiError && !err.retryable) { await refuse(r.client_upload_id, message); continue; }
      const retries = r.retry_count + 1;
      await db.runAsync(`UPDATE upload_queue SET status = 'FAILED', retry_count = ?, next_retry_at = ?, last_error = ? WHERE client_upload_id = ?`,
        [retries, Date.now() + computeBackoffMs(retries), message, r.client_upload_id]);
      result.deferred++;
      // Without a connection the other photos would fail too, each after a long wait
      if (err instanceof ApiError) break;
    }
  }
  return result;
}
