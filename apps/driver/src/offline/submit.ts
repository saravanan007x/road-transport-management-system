import { ApiError, driverApi } from '../services/apiClient';
import { enqueueOfflineOperation, listUnsentOperations, removeQueueItem } from './database';
import { operationsInFlight, runOfflineSync } from './syncEngine';
import { createClientUuid, SyncOperationType } from './syncUtils';
import { linkUploads, PickedPhoto, queueUpload, removeUploadsOf, UploadKind } from './uploads';

export interface DriverSubmission {
  operationType: SyncOperationType;
  tripId: string;
  path: string;
  payload: Record<string, unknown>;
  photo?: { kind: UploadKind; documentType: string; file: PickedPhoto } | null;
}

export type SubmitResult = { sent: true; row: any } | { sent: false; operationId: string };

/**
 * Saves the record on the phone, then sends it. One id covers the first attempt and every retry, so a lost answer can
 * neither lose the record nor create it twice. Throws only when the server refuses it, and then nothing stays queued
 * because the driver is still on the form.
 */
export async function submitOperation(s: DriverSubmission): Promise<SubmitResult> {
  const id = createClientUuid();
  operationsInFlight.add(id);
  try {
    await enqueueOfflineOperation({ operationType: s.operationType, tripId: s.tripId, payload: s.payload, clientOperationId: id });
    if (s.photo) {
      try {
        await queueUpload({ kind: s.photo.kind, documentType: s.photo.documentType, photo: s.photo.file, parentOperationId: id });
      } catch (err) {
        await removeQueueItem(id);
        throw err;
      }
    }
    // Earlier records come first: the office must see the departure before the arrival
    if ((await listUnsentOperations()).length > 1) {
      await runOfflineSync(true).catch(() => {});
      if ((await listUnsentOperations()).length > 1) return { sent: false, operationId: id };
    }
    try {
      const row = await driverApi(s.path, { method: 'POST', body: JSON.stringify({ ...s.payload, clientOperationId: id }) });
      if (!row) return { sent: false, operationId: id };
      if (s.photo) await linkUploads(id, row.id);
      await removeQueueItem(id);
      return { sent: true, row };
    } catch (err) {
      if (err instanceof ApiError && !err.retryable) {
        await removeUploadsOf(id);
        await removeQueueItem(id);
        throw err;
      }
      return { sent: false, operationId: id };
    }
  } finally {
    operationsInFlight.delete(id);
    if (s.photo) void runOfflineSync(false).catch(() => {});
  }
}
