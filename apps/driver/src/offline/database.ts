import * as FileSystem from 'expo-file-system';
import * as SQLite from 'expo-sqlite';
import { QueuedOperation, SyncItemStatus, SyncOperationType, createClientUuid } from './syncUtils';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export const GPS_BATCH_LIMIT = 100;
export const UPLOAD_DIR = `${FileSystem.documentDirectory}uploads/`;

async function openOfflineDb(): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync('webd3_driver_offline.db');
  await db.execAsync(`
      PRAGMA journal_mode = WAL;
      DROP TABLE IF EXISTS cached_trips;
      CREATE TABLE IF NOT EXISTS cached_responses (
        path TEXT PRIMARY KEY NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS upload_queue (
        client_upload_id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL,
        record_id TEXT,
        parent_operation_id TEXT,
        document_type TEXT NOT NULL,
        file_uri TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        retry_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at INTEGER,
        last_error TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_queue (
        client_operation_id TEXT PRIMARY KEY NOT NULL,
        operation_type TEXT NOT NULL,
        trip_id TEXT,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        retry_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at INTEGER,
        last_error TEXT,
        device_timestamp TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gps_buffer (
        client_event_id TEXT PRIMARY KEY NOT NULL,
        trip_id TEXT NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        accuracy_meters REAL,
        speed_kmh REAL,
        heading_deg REAL,
        recorded_at TEXT NOT NULL,
        is_offline_buffered INTEGER NOT NULL DEFAULT 0,
        synced INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS app_state (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );
    `);
  // Added in Phase 9.3; fails harmlessly when the column already exists
  await db.execAsync(`ALTER TABLE sync_queue ADD COLUMN entity_id TEXT`).catch(() => {});
  return db;
}

// Share one promise so the background GPS task and the UI never see a half-initialised schema.
export function getOfflineDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = openOfflineDb().catch(err => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export type AppStateKey =
  | 'owner_driver_id'
  | 'tracking_trip_id'
  | 'tracking_started_at'
  | 'tracking_last_fix_at'
  | 'tracking_stop_reason'
  | 'gps_upload_failed';

export async function getAppState(key: AppStateKey): Promise<string | null> {
  const db = await getOfflineDb();
  const row = await db.getFirstAsync<{ value: string }>(`SELECT value FROM app_state WHERE key = ?`, [key]);
  return row?.value ?? null;
}

export async function setAppState(key: AppStateKey, value: string | null): Promise<void> {
  const db = await getOfflineDb();
  if (value === null) await db.runAsync(`DELETE FROM app_state WHERE key = ?`, [key]);
  else await db.runAsync(`INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)`, [key, value]);
}

export async function saveCachedResponse(path: string, payload: unknown): Promise<void> {
  const db = await getOfflineDb();
  await db.runAsync(`INSERT OR REPLACE INTO cached_responses (path, payload_json, updated_at) VALUES (?, ?, ?)`, [path, JSON.stringify(payload), Date.now()]);
}

export async function getCachedResponse<T = any>(path: string): Promise<{ data: T; savedAt: number } | null> {
  const db = await getOfflineDb();
  const row = await db.getFirstAsync<{ payload_json: string; updated_at: number }>(`SELECT payload_json, updated_at FROM cached_responses WHERE path = ?`, [path]);
  return row ? { data: JSON.parse(row.payload_json), savedAt: row.updated_at } : null;
}

export async function enqueueOfflineOperation(params: {
  operationType: SyncOperationType;
  tripId?: string | null;
  payload: Record<string, unknown>;
  clientOperationId?: string;
}): Promise<string> {
  const db = await getOfflineDb();
  const id = params.clientOperationId || createClientUuid();
  const now = Date.now();
  await db.runAsync(
    `INSERT OR IGNORE INTO sync_queue (client_operation_id, operation_type, trip_id, payload_json, status, retry_count, device_timestamp, created_at)
     VALUES (?, ?, ?, ?, 'PENDING', 0, ?, ?)`,
    [id, params.operationType, params.tripId || null, JSON.stringify(params.payload), new Date(now).toISOString(), now]
  );
  return id;
}

export async function listQueueOperations(): Promise<QueuedOperation[]> {
  const db = await getOfflineDb();
  return (await db.getAllAsync<any>(`SELECT * FROM sync_queue ORDER BY created_at DESC LIMIT 100`)).map(toOperation);
}

/** Everything still to send, oldest first, however many finished operations the history holds. */
export async function listUnsentOperations(): Promise<QueuedOperation[]> {
  const db = await getOfflineDb();
  return (await db.getAllAsync<any>(`SELECT * FROM sync_queue WHERE status IN ('PENDING','FAILED') ORDER BY created_at ASC`)).map(toOperation);
}

function toOperation(r: any): QueuedOperation {
  return {
    clientOperationId: r.client_operation_id,
    operationType: r.operation_type as SyncOperationType,
    tripId: r.trip_id,
    payloadJson: r.payload_json,
    status: r.status as SyncItemStatus,
    retryCount: r.retry_count,
    nextRetryAt: r.next_retry_at,
    lastError: r.last_error,
    deviceTimestamp: r.device_timestamp,
    createdAt: r.created_at
  };
}

export async function updateQueueItemStatus(clientOperationId: string, status: SyncItemStatus, extra?: { retryCount?: number; nextRetryAt?: number | null; lastError?: string | null; entityId?: string | null }): Promise<void> {
  const db = await getOfflineDb();
  await db.runAsync(
    `UPDATE sync_queue SET status = ?, retry_count = COALESCE(?, retry_count), next_retry_at = ?, last_error = ?, entity_id = COALESCE(?, entity_id) WHERE client_operation_id = ?`,
    [status, extra?.retryCount ?? null, extra?.nextRetryAt ?? null, extra?.lastError ?? null, extra?.entityId ?? null, clientOperationId]
  );
}

export async function countPendingQueueItems(): Promise<number> {
  const db = await getOfflineDb();
  const row = await db.getFirstAsync<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM sync_queue WHERE status IN ('PENDING','FAILED')`);
  const gps = await db.getFirstAsync<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM gps_buffer WHERE synced = 0`);
  const uploads = await db.getFirstAsync<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM upload_queue WHERE status IN ('PENDING','FAILED')`);
  return (row?.cnt ?? 0) + (gps?.cnt ?? 0) + (uploads?.cnt ?? 0);
}

/** Everything the office does not have, including records it refused. Never delete these without asking the driver. */
export async function countUndeliveredItems(): Promise<number> {
  const db = await getOfflineDb();
  const refused = await db.getFirstAsync<{ cnt: number }>(
    `SELECT (SELECT COUNT(*) FROM sync_queue WHERE status = 'CONFLICT') + (SELECT COUNT(*) FROM upload_queue WHERE status = 'CONFLICT') as cnt`);
  return await countPendingQueueItems() + (refused?.cnt ?? 0);
}

/** Removes an operation the server has answered finally, or that the driver chose to discard, with its photos. */
export async function removeQueueItem(clientOperationId: string): Promise<void> {
  const db = await getOfflineDb();
  await db.runAsync(`DELETE FROM sync_queue WHERE client_operation_id = ?`, [clientOperationId]);
}

/** Finished work is kept a week as history for the driver. */
export async function purgeOldHistory(now = Date.now()): Promise<void> {
  const db = await getOfflineDb();
  await db.runAsync(`DELETE FROM sync_queue WHERE status IN ('APPLIED','DUPLICATE') AND created_at < ?
    AND NOT EXISTS (SELECT 1 FROM upload_queue u WHERE u.parent_operation_id = sync_queue.client_operation_id)`, [now - 7 * 86400_000]);
}

/** The location service and a direct request can hand over the same reading at the same moment; it is stored once. */
export async function bufferGpsPoint(pt: {
  tripId: string;
  latitude: number;
  longitude: number;
  accuracyMeters?: number | null;
  speedKmh?: number | null;
  headingDeg?: number | null;
  recordedAt: string;
  isOfflineBuffered?: boolean;
}): Promise<string> {
  const db = await getOfflineDb();
  const id = createClientUuid();
  await db.runAsync(
    `INSERT OR IGNORE INTO gps_buffer (client_event_id, trip_id, latitude, longitude, accuracy_meters, speed_kmh, heading_deg, recorded_at, is_offline_buffered, synced)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 0 WHERE NOT EXISTS (SELECT 1 FROM gps_buffer WHERE trip_id = ? AND recorded_at = ?)`,
    [id, pt.tripId, pt.latitude, pt.longitude, pt.accuracyMeters ?? null, pt.speedKmh ?? null, pt.headingDeg ?? null, pt.recordedAt, pt.isOfflineBuffered ? 1 : 0, pt.tripId, pt.recordedAt]
  );
  return id;
}

export interface BufferedGpsPoint {
  clientEventId: string;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  speedKmh: number | null;
  headingDeg: number | null;
  recordedAt: string;
  isOfflineBuffered: boolean;
}

export async function listTripsWithUnsyncedGps(): Promise<string[]> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<{ trip_id: string }>(`SELECT trip_id FROM gps_buffer WHERE synced = 0 GROUP BY trip_id ORDER BY MIN(recorded_at) ASC`);
  return rows.map(r => r.trip_id);
}

/** Oldest unconfirmed points of one trip, so a trip the server cannot accept never blocks another. */
export async function getUnsyncedGps(tripId: string): Promise<BufferedGpsPoint[]> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<any>(`SELECT * FROM gps_buffer WHERE synced = 0 AND trip_id = ? ORDER BY recorded_at ASC LIMIT ${GPS_BATCH_LIMIT}`, [tripId]);
  return rows.map(r => ({
    clientEventId: r.client_event_id,
    latitude: r.latitude,
    longitude: r.longitude,
    accuracyMeters: r.accuracy_meters,
    speedKmh: r.speed_kmh,
    headingDeg: r.heading_deg,
    recordedAt: r.recorded_at,
    isOfflineBuffered: Boolean(r.is_offline_buffered)
  }));
}

export async function countUnsyncedGps(tripId: string): Promise<number> {
  const db = await getOfflineDb();
  return (await db.getFirstAsync<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM gps_buffer WHERE synced = 0 AND trip_id = ?`, [tripId]))?.cnt ?? 0;
}

/** Call only with points the server has answered for; the device then has no reason to keep them. */
export async function deleteAnsweredGps(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const db = await getOfflineDb();
  await db.runAsync(`DELETE FROM gps_buffer WHERE client_event_id IN (${ids.map(() => '?').join(',')})`, ids);
}

/**
 * Strictly wipes all local SQLite driver caches & queues on logout/account switch
 * so Driver A's operational records can never leak to Driver B on a shared device.
 */
export async function wipeAllOfflineDriverData(): Promise<void> {
  const db = await getOfflineDb();
  await db.execAsync(`
    DELETE FROM cached_responses;
    DELETE FROM sync_queue;
    DELETE FROM gps_buffer;
    DELETE FROM upload_queue;
    DELETE FROM app_state;
  `);
  await FileSystem.deleteAsync(UPLOAD_DIR, { idempotent: true }).catch(() => {});
}

/** Removes everything except work the server has not accepted yet, and its owner. */
export async function clearSyncedAndCachedData(): Promise<void> {
  const db = await getOfflineDb();
  await db.execAsync(`
    DELETE FROM cached_responses;
    DELETE FROM sync_queue WHERE status IN ('APPLIED', 'DUPLICATE');
    DELETE FROM gps_buffer WHERE synced = 1;
  `);
}
