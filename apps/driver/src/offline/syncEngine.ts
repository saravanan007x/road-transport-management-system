import { ApiError, driverApi } from '../services/apiClient';
import { GPS_BATCH_LIMIT, getUnsyncedGpsByTrip, listQueueOperations, markGpsSynced, updateQueueItemStatus } from './database';
import { computeBackoffMs, isPermanentGpsRejection, orderSyncOperations } from './syncUtils';

export interface SyncRunSummary {
  gpsUploaded: number;
  applied: number;
  duplicates: number;
  conflicts: number;
  deferred: number;
  syncedAt: string;
}

const MAX_GPS_BATCHES_PER_RUN = 20;

export async function runOfflineSync(forceRetry = false): Promise<SyncRunSummary> {
  let gpsUploaded = 0;
  let applied = 0;
  let duplicates = 0;
  let conflicts = 0;
  let deferred = 0;

  // 1. Flush buffered GPS observations first per trip
  // Keep going while full batches succeed, so a long offline backlog drains in one run.
  for (let batch = 0; batch < MAX_GPS_BATCHES_PER_RUN; batch++) {
    const gpsMap = await getUnsyncedGpsByTrip();
    let batchSize = 0;
    for (const [tripId, points] of gpsMap.entries()) {
      batchSize += points.length;
      try {
        await driverApi(`/driver/trips/${tripId}/locations/batch`, {
          method: 'POST',
          body: JSON.stringify({ points })
        });
        await markGpsSynced(points.map(p => p.clientEventId));
        gpsUploaded += points.length;
      } catch (err) {
        if (err instanceof ApiError && isPermanentGpsRejection(err.status)) {
          // Trip ended or assignment revoked — stop retrying stale GPS buffer for this trip
          await markGpsSynced(points.map(p => p.clientEventId));
        } else {
          deferred += points.length;
          if (err instanceof ApiError && err.status === 401) {
            // Signed out: nothing else can upload, so leave the queue untouched for the next sign-in
            return { gpsUploaded, applied, duplicates, conflicts, deferred, syncedAt: new Date().toISOString() };
          }
        }
      }
    }
    if (deferred > 0 || batchSize < GPS_BATCH_LIMIT) break;
  }

  // 2. Flush structured operational queue in safe parent-before-child dependency order
  const now = Date.now();
  const allOps = await listQueueOperations();
  const eligible = orderSyncOperations(
    allOps.filter(op =>
      (op.status === 'PENDING' || op.status === 'FAILED') &&
      (forceRetry || !op.nextRetryAt || op.nextRetryAt <= now)
    )
  ).slice(0, 50);

  if (eligible.length > 0) {
    try {
      const res = await driverApi<{ syncedAt: string; results: Array<{ clientOperationId: string; status: string; message?: string }> }>(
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
          await updateQueueItemStatus(r.clientOperationId, 'APPLIED', { nextRetryAt: null, lastError: null });
          applied++;
        } else if (r.status === 'DUPLICATE') {
          await updateQueueItemStatus(r.clientOperationId, 'DUPLICATE', { nextRetryAt: null, lastError: r.message || null });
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

  return { gpsUploaded, applied, duplicates, conflicts, deferred, syncedAt: new Date().toISOString() };
}
