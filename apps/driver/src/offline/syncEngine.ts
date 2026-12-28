import { ApiError, driverApi } from '../services/apiClient';
import { BufferedGpsPoint, countPendingQueueItems, deleteAnsweredGps, getUnsyncedGps, listTripsWithUnsyncedGps, listUnsentOperations, purgeOldHistory, setAppState, updateQueueItemStatus } from './database';
import { computeBackoffMs, orderSyncOperations } from './syncUtils';
import { flushUploads } from './uploads';

export interface SyncRunSummary {
  gpsUploaded: number;
  applied: number;
  duplicates: number;
  conflicts: number;
  deferred: number;
  photosUploaded: number;
  /** Set only when nothing is left to send; a run that skipped waiting records is not a completed sync. */
  syncedAt: string | null;
}

const MAX_GPS_BATCHES_PER_TRIP = 20;
const OFFLINE_AFTER_MS = 2 * 60 * 1000;

interface LocationBatchReply {
  insertedIds?: string[];
  duplicateIds?: string[];
  rejected?: Array<{ clientEventId: string | null; reason: string }>;
  trackingAllowed?: boolean;
  trackingEndedReason?: string | null;
}

type TrackingRefusedListener = (tripId: string, reason: 'TRIP_ENDED' | 'ASSIGNMENT_ENDED') => Promise<void>;
let onTrackingRefused: TrackingRefusedListener | null = null;

export function registerTrackingRefusedHandler(fn: TrackingRefusedListener) {
  onTrackingRefused = fn;
}

/** Sends points, or none to ask only whether tracking is still authorized. Returns the points the server answered for. */
export async function uploadGps(tripId: string, points: BufferedGpsPoint[]): Promise<number> {
  const res = await driverApi<LocationBatchReply | null>(`/driver/trips/${tripId}/locations/batch`, {
    method: 'POST',
    body: JSON.stringify({
      points: points.map(p => ({ ...p, isOfflineBuffered: p.isOfflineBuffered || Date.now() - Date.parse(p.recordedAt) > OFFLINE_AFTER_MS }))
    })
  });
  const answered = new Set([...(res?.insertedIds || []), ...(res?.duplicateIds || []), ...(res?.rejected || []).map(r => r.clientEventId)]);
  const done = points.map(p => p.clientEventId).filter(id => answered.has(id));
  await deleteAnsweredGps(done);
  if (res?.trackingAllowed === false) {
    await onTrackingRefused?.(tripId, res.trackingEndedReason === 'NOT_ASSIGNED' ? 'ASSIGNMENT_ENDED' : 'TRIP_ENDED');
  }
  return done.length;
}

/** Operations a screen is sending itself right now. */
export const operationsInFlight = new Set<string>();
let running: Promise<SyncRunSummary> | null = null;

/** One run at a time: the location task, the timer and the driver can all ask at the same moment. */
export async function runOfflineSync(forceRetry = false): Promise<SyncRunSummary> {
  if (running && !forceRetry) return running;
  while (running) await running.catch(() => {});
  running = syncOnce(forceRetry).finally(() => { running = null; });
  return running;
}

async function syncOnce(forceRetry: boolean): Promise<SyncRunSummary> {
  let gpsUploaded = 0;
  let applied = 0;
  let duplicates = 0;
  let conflicts = 0;
  let deferred = 0;

  // 1. Flush buffered GPS observations first, trip by trip. A point leaves the device only when the server answers for it.
  const trips = await listTripsWithUnsyncedGps();
  for (const tripId of trips) {
    for (let batch = 0; batch < MAX_GPS_BATCHES_PER_TRIP; batch++) {
      const points = await getUnsyncedGps(tripId);
      if (!points.length) break;
      try {
        const done = await uploadGps(tripId, points);
        gpsUploaded += done;
        if (done < points.length) {
          deferred += points.length - done;
          break;
        }
      } catch (err) {
        deferred += points.length;
        if (err instanceof ApiError && err.status === 401) {
          // Signed out: nothing else can upload, so leave the queue untouched for the next sign-in
          return { gpsUploaded, applied, duplicates, conflicts, deferred, photosUploaded: 0, syncedAt: null };
        }
        break;
      }
    }
  }
  if (trips.length) await setAppState('gps_upload_failed', deferred > 0 ? '1' : null);

  // 2. Flush structured operational queue in safe parent-before-child dependency order
  const now = Date.now();
  const allOps = (await listUnsentOperations()).filter(op => !operationsInFlight.has(op.clientOperationId));
  const eligible = orderSyncOperations(
    allOps.filter(op =>
      forceRetry || !op.nextRetryAt || op.nextRetryAt <= now
    )
  ).slice(0, 50);

  if (eligible.length > 0) {
    try {
      const res = await driverApi<{ syncedAt: string; results: Array<{ clientOperationId: string; status: string; entityId?: string; message?: string }> }>(
        '/driver/sync/batch',
        {
          method: 'POST',
          body: JSON.stringify({
            operations: eligible.map(op => ({
              clientOperationId: op.clientOperationId,
              operationType: op.operationType,
              tripId: op.tripId || undefined,
              deviceTimestamp: op.deviceTimestamp,
              payload: JSON.parse(op.payloadJson)
            }))
          })
        }
      );

      for (const r of res.results || []) {
        if (r.status === 'APPLIED') {
          await updateQueueItemStatus(r.clientOperationId, 'APPLIED', { nextRetryAt: null, lastError: null, entityId: r.entityId });
          applied++;
        } else if (r.status === 'DUPLICATE') {
          await updateQueueItemStatus(r.clientOperationId, 'DUPLICATE', { nextRetryAt: null, lastError: r.message || null, entityId: r.entityId });
          duplicates++;
        } else {
          // Permanent validation failure or server conflict — preserve visibly in Sync Center
          await updateQueueItemStatus(r.clientOperationId, 'CONFLICT', { nextRetryAt: null, lastError: r.message || 'Server rejected operation' });
          conflicts++;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      for (const op of eligible) {
        const nextRetryCount = op.retryCount + 1;
        const backoff = computeBackoffMs(nextRetryCount);
        await updateQueueItemStatus(op.clientOperationId, 'FAILED', {
          retryCount: nextRetryCount,
          nextRetryAt: Date.now() + backoff,
          lastError: msg
        });
        deferred++;
      }
    }
  }

  // 3. Photos last: they need the server id of the record they belong to
  const photos = await flushUploads(forceRetry);
  await purgeOldHistory();
  return { gpsUploaded, applied, duplicates, conflicts: conflicts + photos.refused, deferred: deferred + photos.deferred, photosUploaded: photos.uploaded, syncedAt: await countPendingQueueItems() === 0 ? new Date().toISOString() : null };
}
