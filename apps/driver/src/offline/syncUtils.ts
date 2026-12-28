export type SyncOperationType =
  | 'TRIP_ACKNOWLEDGE'
  | 'LOADING_ACK'
  | 'TRIP_EVENT'
  | 'LOCATION_BATCH'
  | 'DELIVERY_SUBMIT'
  | 'EXPENSE_SUBMIT'
  | 'ADVANCE_REQUEST'
  | 'INCIDENT_REPORT';

export type SyncItemStatus = 'PENDING' | 'SYNCING' | 'APPLIED' | 'DUPLICATE' | 'CONFLICT' | 'FAILED';

export interface QueuedOperation {
  clientOperationId: string;
  operationType: SyncOperationType;
  tripId: string | null;
  payloadJson: string;
  status: SyncItemStatus;
  retryCount: number;
  nextRetryAt: number | null;
  lastError: string | null;
  deviceTimestamp: string;
  createdAt: number;
}

const OP_PRIORITY: Record<SyncOperationType, number> = {
  TRIP_ACKNOWLEDGE: 1,
  LOADING_ACK: 2,
  TRIP_EVENT: 3,
  LOCATION_BATCH: 4,
  DELIVERY_SUBMIT: 5,
  EXPENSE_SUBMIT: 6,
  ADVANCE_REQUEST: 7,
  INCIDENT_REPORT: 8
};

export function createClientUuid(): string {
  const hex = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${((8 + Math.floor(Math.random() * 4)).toString(16))}${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

/**
 * Only responses that say the trip itself will never accept these points may retire them.
 * Auth (401/403), throttling and timeouts are about the request, so the points must be kept.
 */
export function isPermanentGpsRejection(httpStatus: number): boolean {
  return [400, 404, 409, 410, 422].includes(httpStatus);
}

export function computeBackoffMs(retryCount: number): number {
  const clamped = Math.max(1, Math.min(retryCount, 6));
  // 15s, 30s, 60s, 120s, 240s, 480s
  return 15_000 * Math.pow(2, clamped - 1);
}

export function orderSyncOperations<T extends { operationType: SyncOperationType; createdAt: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const p = (OP_PRIORITY[a.operationType] ?? 99) - (OP_PRIORITY[b.operationType] ?? 99);
    if (p !== 0) return p;
    return a.createdAt - b.createdAt;
  });
}

export function isAcceptableGpsAccuracy(accuracyMeters?: number | null, maxMeters = 100): boolean {
  if (accuracyMeters == null) return true;
  return accuracyMeters >= 0 && accuracyMeters <= maxMeters;
}

export function isLocationStale(recordedAtIso: string, nowMs = Date.now(), thresholdMs = 15 * 60 * 1000): boolean {
  const ts = Date.parse(recordedAtIso);
  if (Number.isNaN(ts)) return true;
  return nowMs - ts > thresholdMs;
}
