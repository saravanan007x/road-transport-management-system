import { countPendingQueueItems, getAppState } from '../offline/database';
import { runOfflineSync, uploadGps } from '../offline/syncEngine';
import { ApiError, driverApi, renewSessionIfExpiring } from './apiClient';
import { saveCachedResponse } from '../offline/database';
import { useDriverStore } from '../store/useDriverStore';
import { queryClient } from './queryClient';
import { getTrackingStatus } from './locationService';

const AUTHORIZATION_CHECK_MS = 60_000;
let lastAuthorizationCheck = 0;
// Retry delays grow to 8 minutes while offline; with the app open the driver should not wait that long after reconnecting
const RETRY_WHILE_OPEN_MS = 60_000;
let lastFullRetry = 0;

/** After sign-in or relaunch: show tracking that is still running and upload anything left on the device. */
export async function resumeDeviceWork(): Promise<void> {
  const { setSyncStatus } = useDriverStore.getState();
  await renewSessionIfExpiring();
  await refreshTracking();
  const result = await runOfflineSync(false).catch(() => null);
  setSyncStatus(await countPendingQueueItems().catch(() => 0), result?.syncedAt ?? undefined);
  await refreshTracking();
  await saveForOffline().catch(() => {});
}

/** Saves what a driver needs on the road, so a trip that was never opened still works without a connection. */
async function saveForOffline(): Promise<void> {
  const get = async (path: string) => {
    const data = await driverApi(path);
    await saveCachedResponse(path, data);
    return data;
  };
  await get('/driver/profile');
  await get('/driver/dashboard');
  const { items } = await get('/driver/trips?bucket=all');
  const open = items.filter((trip: { status: string }) => !['COMPLETED', 'CANCELLED'].includes(trip.status)).slice(0, 5);
  for (const trip of open) await get(`/driver/trips/${trip.id}`).catch(err => { if (err instanceof ApiError && err.isNetworkError) throw err; });
}

/**
 * Re-reads the real tracking state. A parked vehicle sends no points, so while the app is open this also asks the
 * server whether the trip is still authorized; otherwise a completed trip would look tracked until the next movement.
 */
export async function refreshTracking(): Promise<void> {
  const { setTracking, setSyncStatus } = useDriverStore.getState();
  const tripId = await getAppState('tracking_trip_id').catch(() => null);
  if (tripId && Date.now() - lastAuthorizationCheck >= AUTHORIZATION_CHECK_MS) {
    lastAuthorizationCheck = Date.now();
    await uploadGps(tripId, []).catch(() => {});
  }
  setTracking(await getTrackingStatus().catch(() => null));
  // Sends waiting records soon after the connection is back
  const pending = await countPendingQueueItems().catch(() => 0);
  const retryAll = pending > 0 && Date.now() - lastFullRetry >= RETRY_WHILE_OPEN_MS;
  if (retryAll) lastFullRetry = Date.now();
  const result = pending > 0 ? await runOfflineSync(retryAll).catch(() => null) : null;
  if (result && result.applied + result.duplicates + result.photosUploaded > 0) void queryClient.invalidateQueries({ queryKey: ['driver'] });
  if (result) setSyncStatus(await countPendingQueueItems().catch(() => 0), result.syncedAt ?? undefined);
  else setSyncStatus(pending);
}
