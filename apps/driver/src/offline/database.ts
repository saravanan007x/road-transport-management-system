import * as SQLite from 'expo-sqlite';
import { QueuedOperation, SyncItemStatus, SyncOperationType, createClientUuid } from './syncUtils';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export const GPS_BATCH_LIMIT = 100;

async function openOfflineDb(): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync('webd3_driver_offline.db');
  await db.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS cached_trips (
        trip_id TEXT PRIMARY KEY NOT NULL,
        driver_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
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

export type AppStateKey = 'owner_driver_id' | 'tracking_trip_id';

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

export async function cacheTripsForDriver(driverId: string, trips: Array<{ id: string } & Record<string, any>>): Promise<void> {
  const db = await getOfflineDb();
  const now = Date.now();
  await db.withTransactionAsync(async () => {
    for (const trip of trips) {
      await db.runAsync(
        `INSERT OR REPLACE INTO cached_trips (trip_id, driver_id, payload_json, updated_at) VALUES (?, ?, ?, ?)`,
        [trip.id, driverId, JSON.stringify(trip), now]
      );
    }
  });
}

export async function getCachedTripsForDriver(driverId: string): Promise<any[]> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<{ payload_json: string }>(
    `SELECT payload_json FROM cached_trips WHERE driver_id = ? ORDER BY updated_at DESC`,
    [driverId]
  );
  return rows.map(r => JSON.parse(r.payload_json));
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
  const rows = await db.getAllAsync<any>(`SELECT * FROM sync_queue ORDER BY created_at DESC LIMIT 100`);
  return rows.map(r => ({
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
  }));
}

export async function updateQueueItemStatus(clientOperationId: string, status: SyncItemStatus, extra?: { retryCount?: number; nextRetryAt?: number | null; lastError?: string | null }): Promise<void> {
  const db = await getOfflineDb();
  await db.runAsync(
    `UPDATE sync_queue SET status = ?, retry_count = COALESCE(?, retry_count), next_retry_at = ?, last_error = ? WHERE client_operation_id = ?`,
    [status, extra?.retryCount ?? null, extra?.nextRetryAt ?? null, extra?.lastError ?? null, clientOperationId]
  );
}

export async function countPendingQueueItems(): Promise<number> {
  const db = await getOfflineDb();
  const row = await db.getFirstAsync<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM sync_queue WHERE status IN ('PENDING','FAILED')`);
  const gps = await db.getFirstAsync<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM gps_buffer WHERE synced = 0`);
  return (row?.cnt ?? 0) + (gps?.cnt ?? 0);
}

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
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [id, pt.tripId, pt.latitude, pt.longitude, pt.accuracyMeters ?? null, pt.speedKmh ?? null, pt.headingDeg ?? null, pt.recordedAt, pt.isOfflineBuffered ? 1 : 0]
  );
  return id;
}

export async function getUnsyncedGpsByTrip(): Promise<Map<string, any[]>> {
  const db = await getOfflineDb();
  const rows = await db.getAllAsync<any>(`SELECT * FROM gps_buffer WHERE synced = 0 ORDER BY recorded_at ASC LIMIT ${GPS_BATCH_LIMIT}`);
  const grouped = new Map<string, any[]>();
  for (const r of rows) {
    const list = grouped.get(r.trip_id) || [];
    list.push({
      clientEventId: r.client_event_id,
      latitude: r.latitude,
      longitude: r.longitude,
      accuracyMeters: r.accuracy_meters,
      speedKmh: r.speed_kmh,
      headingDeg: r.heading_deg,
      recordedAt: r.recorded_at,
      isOfflineBuffered: Boolean(r.is_offline_buffered)
    });
    grouped.set(r.trip_id, list);
  }
  return grouped;
}

export async function markGpsSynced(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const db = await getOfflineDb();
  const placeholders = ids.map(() => '?').join(',');
  await db.runAsync(`UPDATE gps_buffer SET synced = 1 WHERE client_event_id IN (${placeholders})`, ids);
}

/**
 * Strictly wipes all local SQLite driver caches & queues on logout/account switch
 * so Driver A's operational records can never leak to Driver B on a shared device.
 */
export async function wipeAllOfflineDriverData(): Promise<void> {
  const db = await getOfflineDb();
  await db.execAsync(`
    DELETE FROM cached_trips;
    DELETE FROM sync_queue;
    DELETE FROM gps_buffer;
    DELETE FROM app_state;
  `);
}

/** Removes everything except work the server has not accepted yet, and its owner. */
export async function clearSyncedAndCachedData(): Promise<void> {
  const db = await getOfflineDb();
  await db.execAsync(`
    DELETE FROM cached_trips;
    DELETE FROM sync_queue WHERE status IN ('APPLIED', 'DUPLICATE');
    DELETE FROM gps_buffer WHERE synced = 1;
  `);
}
