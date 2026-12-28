import { countPendingQueueItems, getAppState } from '../offline/database';
import { runOfflineSync, uploadGps } from '../offline/syncEngine';
import { useDriverStore } from '../store/useDriverStore';
import { getTrackingStatus } from './locationService';

const AUTHORIZATION_CHECK_MS = 60_000;
let lastAuthorizationCheck = 0;

/** After sign-in or relaunch: show tracking that is still running and upload anything left on the device. */
export async function resumeDeviceWork(): Promise<void> {
  const { setSyncStatus } = useDriverStore.getState();
  await refreshTracking();
  const result = await runOfflineSync(false).catch(() => null);
  setSyncStatus(await countPendingQueueItems().catch(() => 0), result?.syncedAt);
  await refreshTracking();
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
  setSyncStatus(await countPendingQueueItems().catch(() => 0));
}
