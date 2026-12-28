import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { registerSessionExpiredHandler } from './apiClient';
import { resolveMobileConfig } from './config';
import { bufferGpsPoint, countUnsyncedGps, getAppState, setAppState } from '../offline/database';
import { isAcceptableGpsAccuracy } from '../offline/syncUtils';
import { registerTrackingRefusedHandler, runOfflineSync } from '../offline/syncEngine';
import { isTrackingNoticeVisible, removeTrackingNotice, restoreTrackingNotice, TRACKING_NOTICE } from './trackingNotice';
import { deriveTrackingStatus, LocationPermission, StopReason, TrackingStatus } from './trackingState';

export const DRIVER_GPS_TASK_NAME = 'WEBD3_DRIVER_ACTIVE_TRIP_GPS';

// Fallback while the app runs headlessly; the root layout replaces it once the UI mounts.
registerSessionExpiredHandler(() => void stopAuthorizedTripTracking('SESSION_ENDED'));
// The office ended the trip or gave it to another driver
registerTrackingRefusedHandler(async (tripId, reason) => {
  if (tripId === await getAppState('tracking_trip_id')) await stopAuthorizedTripTracking(reason);
});

/**
 * Saves readings for the tracked trip. All state is read from storage because Android can recreate the process
 * while location updates keep running.
 */
async function recordLocations(locations: Location.LocationObject[], maxAccuracy?: number): Promise<void> {
  const tripId = await getAppState('tracking_trip_id');
  if (!tripId) {
    await stopLocationUpdates();
    return;
  }
  const startedAt = Number(await getAppState('tracking_started_at')) || 0;
  let lastFixAt = Number(await getAppState('tracking_last_fix_at')) || 0;
  for (const loc of locations) {
    // Android may first hand over a cached position from before the driver started sharing
    // and the first position arrives both from the service and from the direct request below
    if (loc.timestamp < startedAt || loc.timestamp === lastFixAt || !isAcceptableGpsAccuracy(loc.coords.accuracy, maxAccuracy)) continue;
    await bufferGpsPoint({
      tripId,
      latitude: loc.coords.latitude,
      longitude: loc.coords.longitude,
      accuracyMeters: loc.coords.accuracy ?? null,
      speedKmh: loc.coords.speed != null && loc.coords.speed >= 0 ? Number((loc.coords.speed * 3.6).toFixed(1)) : null,
      headingDeg: loc.coords.heading != null && loc.coords.heading >= 0 ? loc.coords.heading : null,
      recordedAt: new Date(loc.timestamp).toISOString(),
      isOfflineBuffered: false
    });
    lastFixAt = Math.max(lastFixAt, loc.timestamp);
    await setAppState('tracking_last_fix_at', String(lastFixAt));
  }
  await restoreTrackingNotice().catch(() => {});
  await runOfflineSync(false).catch(() => {});
}

TaskManager.defineTask(DRIVER_GPS_TASK_NAME, async ({ data, error }) => {
  if (error) return;
  await recordLocations((data as { locations?: Location.LocationObject[] })?.locations || []).catch(() => {});
});

async function stopLocationUpdates(): Promise<void> {
  serviceStarted = false;
  // Rejects when nothing is registered, which is the wanted outcome
  await Location.stopLocationUpdatesAsync(DRIVER_GPS_TASK_NAME).catch(() => {});
  await removeTrackingNotice();
}

// True once Android has accepted the visible location service in this process. After an app update, crash or restart the
// phone reports the updates as registered although that service is gone, and they would end when the app is closed.
let serviceStarted = false;
// Android keeps giving a running service approximate positions after the driver allows precise ones
let startedPrecise = true;
let noticeCheckedAt = 0;
const NOTICE_CHECK_MS = 60_000;

/** Android allows this only while the app is on screen, and rejects otherwise. */
async function startLocationService(): Promise<void> {
  const cfg = resolveMobileConfig();
  await Location.startLocationUpdatesAsync(DRIVER_GPS_TASK_NAME, {
    // Balanced uses Wi-Fi and cell towers, measured at 100 m on a real phone: too coarse to follow a truck
    accuracy: Location.Accuracy.High,
    timeInterval: cfg.gpsIntervalMs,
    distanceInterval: cfg.gpsDistanceMeters,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: TRACKING_NOTICE.title,
      notificationBody: TRACKING_NOTICE.body,
      notificationColor: '#0B1F3A'
    }
  });
  serviceStarted = true;
  startedPrecise = (await currentPermission()).precise;
  await removeTrackingNotice();
}

export async function startAuthorizedTripTracking(tripId: string): Promise<{ started: boolean; error?: 'PERMISSION' | 'LOCATION_OFF' | 'SERVICE' }> {
  if ((await Location.requestForegroundPermissionsAsync()).status !== 'granted') return { started: false, error: 'PERMISSION' };
  if (!(await Location.hasServicesEnabledAsync())) return { started: false, error: 'LOCATION_OFF' };
  // Optional: without it Android still allows a visible foreground service started here, reported as foreground only
  await Location.requestBackgroundPermissionsAsync().catch(() => null);
  // Android 13 hides the "tracking active" notification without this; tracking itself does not depend on it
  await Notifications.requestPermissionsAsync().catch(() => null);

  await setAppState('tracking_started_at', String(Date.now()));
  await setAppState('tracking_last_fix_at', null);
  await setAppState('tracking_stop_reason', null);
  await setAppState('tracking_trip_id', tripId);
  try {
    await startLocationService();
  } catch {
    await setAppState('tracking_trip_id', null);
    return { started: false, error: 'SERVICE' };
  }

  const current = await positionWithin(SINGLE_POINT_WAIT_MS);
  if (current) await recordLocations([current], 200).catch(() => {});
  return { started: true };
}

/** Points already recorded stay on the device until the server has answered for them. */
export async function stopAuthorizedTripTracking(reason: StopReason = 'DRIVER'): Promise<void> {
  // The trip is cleared first so a reading that arrives meanwhile is not recorded
  await setAppState('tracking_trip_id', null).catch(() => {});
  await setAppState('tracking_stop_reason', reason).catch(() => {});
  await stopLocationUpdates();
}

async function currentPermission(): Promise<{ permission: LocationPermission; precise: boolean }> {
  const fg = await Location.getForegroundPermissionsAsync();
  if (fg.status !== 'granted') return { permission: 'NONE', precise: false };
  const bg = await Location.getBackgroundPermissionsAsync().catch(() => null);
  return { permission: bg?.status === 'granted' ? 'BACKGROUND' : 'FOREGROUND', precise: fg.android?.accuracy !== 'coarse' };
}

/** What the device can prove right now. Ends tracking when the permission was withdrawn, and restores a lost service. Call it only from the visible app. */
export async function getTrackingStatus(): Promise<TrackingStatus> {
  const { permission, precise } = await currentPermission();
  if (permission === 'NONE' && await getAppState('tracking_trip_id')) await stopAuthorizedTripTracking('PERMISSION_WITHDRAWN');
  const tripId = await getAppState('tracking_trip_id');
  const servicesEnabled = await Location.hasServicesEnabledAsync().catch(() => false);
  // A service started while location was off never receives anything, so start it again once location is back
  if (!servicesEnabled) serviceStarted = false;
  const running = async () => serviceStarted && await Location.hasStartedLocationUpdatesAsync(DRIVER_GPS_TASK_NAME).catch(() => false);
  let restart = !(await running()) || precise !== startedPrecise;
  if (!restart && tripId && Date.now() - noticeCheckedAt >= NOTICE_CHECK_MS) {
    noticeCheckedAt = Date.now();
    restart = !(await isTrackingNoticeVisible().catch(() => true)); // starting it again shows its notification again
  }
  if (tripId && servicesEnabled && restart) await startLocationService().catch(() => { serviceStarted = false; });
  return deriveTrackingStatus({
    tripId,
    permission,
    preciseLocation: precise,
    servicesEnabled,
    taskRunning: await running(),
    lastFixAt: Number(await getAppState('tracking_last_fix_at')) || null,
    pendingPoints: tripId ? await countUnsyncedGps(tripId) : 0,
    uploadFailed: await getAppState('gps_upload_failed') === '1',
    stopReason: await getAppState('tracking_stop_reason') as StopReason | null
  }, Date.now(), resolveMobileConfig().gpsIntervalMs);
}

const SINGLE_POINT_WAIT_MS = 8_000;

async function positionWithin(waitMs: number): Promise<Location.LocationObject | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const position = await Promise.race([
    Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).catch(() => null),
    new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), waitMs); })
  ]);
  clearTimeout(timer);
  return position;
}

/** Best effort: indoors a position may never come, and a missing one must not hold up what the driver is reporting. */
export async function getSinglePointIfPermitted(): Promise<{ latitude: number; longitude: number; accuracyMeters: number | null } | null> {
  const perm = await Location.getForegroundPermissionsAsync();
  if (perm.status !== 'granted') return null;
  const pos = await positionWithin(SINGLE_POINT_WAIT_MS);
  if (!pos) return null;
  return { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracyMeters: pos.coords.accuracy ?? null };
}
