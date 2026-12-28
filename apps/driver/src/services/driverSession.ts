import { clearSyncedAndCachedData, countUndeliveredItems, getAppState, setAppState, wipeAllOfflineDriverData } from '../offline/database';
import { stopAuthorizedTripTracking } from './locationService';

/** Unsent records of another driver that signing in as this driver would delete. */
export async function countOtherDriversUnsent(driverId: string): Promise<number> {
  const owner = await getAppState('owner_driver_id');
  return owner && owner !== driverId ? countUndeliveredItems() : 0;
}

/**
 * Must complete before a new driver's token is saved. Unsynced records are kept only when the same
 * driver returns; anything belonging to another (or an unknown) driver is wiped first.
 */
export async function prepareDeviceForDriver(driverId: string, resumedSession = false): Promise<void> {
  const owner = await getAppState('owner_driver_id');
  const sameDriver = owner === driverId || (!owner && resumedSession);
  if (!sameDriver) {
    await stopAuthorizedTripTracking('SESSION_ENDED');
    await wipeAllOfflineDriverData();
  }
  await setAppState('owner_driver_id', driverId);
}

/** Session expiry is not a sign-out: keep unsynced work so the same driver can upload it after signing in. */
export async function retainUnsyncedAfterExpiry(): Promise<void> {
  if (await getAppState('owner_driver_id')) await clearSyncedAndCachedData();
  else await wipeAllOfflineDriverData();
}
