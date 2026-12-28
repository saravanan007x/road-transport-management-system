import { countPendingQueueItems } from '../offline/database';
import { runOfflineSync } from '../offline/syncEngine';
import { useDriverStore } from '../store/useDriverStore';
import { getRunningTrackingTripId } from './locationService';

/** After sign-in or relaunch: show tracking that is still running and upload anything left on the device. */
export async function resumeDeviceWork(): Promise<void> {
  const { setTrackingTripId, setSyncStatus } = useDriverStore.getState();
  setTrackingTripId(await getRunningTrackingTripId().catch(() => null));
  setSyncStatus(await countPendingQueueItems().catch(() => 0));
  const result = await runOfflineSync(false).catch(() => null);
  setSyncStatus(await countPendingQueueItems().catch(() => 0), result?.syncedAt);
}
