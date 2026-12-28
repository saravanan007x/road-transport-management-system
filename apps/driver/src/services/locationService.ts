import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { registerSessionExpiredHandler } from './apiClient';
import { resolveMobileConfig } from './config';
import { bufferGpsPoint, getAppState, setAppState } from '../offline/database';
import { isAcceptableGpsAccuracy } from '../offline/syncUtils';
import { runOfflineSync } from '../offline/syncEngine';

export const DRIVER_GPS_TASK_NAME = 'WEBD3_DRIVER_ACTIVE_TRIP_GPS';

// Fallback while the app runs headlessly; the root layout replaces it once the UI mounts.
registerSessionExpiredHandler(() => void stopAuthorizedTripTracking());

// Cache of the persisted value: Android can recreate the process while location updates keep running.
let activeTrackingTripId: string | null = null;

async function resolveTrackingTripId(): Promise<string | null> {
  activeTrackingTripId ??= await getAppState('tracking_trip_id').catch(() => null);
  return activeTrackingTripId;
}

TaskManager.defineTask(DRIVER_GPS_TASK_NAME, async ({ data, error }) => {
  if (error) return;
  const tripId = await resolveTrackingTripId();
  if (!tripId) return;
  const locations = (data as { locations?: Location.LocationObject[] })?.locations || [];
  for (const loc of locations) {
    if (!isAcceptableGpsAccuracy(loc.coords.accuracy)) continue;
    await bufferGpsPoint({
      tripId,
      latitude: loc.coords.latitude,
      longitude: loc.coords.longitude,
      accuracyMeters: loc.coords.accuracy ?? null,
      speedKmh: loc.coords.speed != null && loc.coords.speed >= 0 ? Number((loc.coords.speed * 3.6).toFixed(1)) : null,
      headingDeg: loc.coords.heading != null && loc.coords.heading >= 0 ? loc.coords.heading : null,
      recordedAt: new Date(loc.timestamp).toISOString(),
      isOfflineBuffered: false
    }).catch(() => {});
  }
  await runOfflineSync(false).catch(() => {});
});

export async function startAuthorizedTripTracking(tripId: string): Promise<{ started: boolean; reason?: string }> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') {
    return { started: false, reason: 'Foreground location permission was denied.' };
  }
  const bg = await Location.requestBackgroundPermissionsAsync();
  const cfg = resolveMobileConfig();
  await setAppState('tracking_trip_id', tripId);
  activeTrackingTripId = tripId;

  // Capture an immediate verified point first
  const current = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => null);
  if (current && isAcceptableGpsAccuracy(current.coords.accuracy, 200)) {
    await bufferGpsPoint({
      tripId,
      latitude: current.coords.latitude,
      longitude: current.coords.longitude,
      accuracyMeters: current.coords.accuracy ?? null,
      speedKmh: current.coords.speed != null && current.coords.speed >= 0 ? Number((current.coords.speed * 3.6).toFixed(1)) : null,
      headingDeg: current.coords.heading != null && current.coords.heading >= 0 ? current.coords.heading : null,
      recordedAt: new Date(current.timestamp).toISOString(),
      isOfflineBuffered: false
    });
    await runOfflineSync(false).catch(() => {});
  }

  if (bg.status === 'granted') {
    const running = await Location.hasStartedLocationUpdatesAsync(DRIVER_GPS_TASK_NAME).catch(() => false);
    if (!running) {
      await Location.startLocationUpdatesAsync(DRIVER_GPS_TASK_NAME, {
        accuracy: Location.Accuracy.Balanced,
        timeInterval: cfg.gpsIntervalMs,
        distanceInterval: cfg.gpsDistanceMeters,
        showsBackgroundLocationIndicator: true,
        foregroundService: {
          notificationTitle: 'Web D3 Trip Tracking Active',
          notificationBody: 'Sharing location for your assigned active trip. Tap to open Web D3 Driver.',
          notificationColor: '#0B1F3A'
        }
      });
    }
    return { started: true };
  }

  return { started: true, reason: 'Foreground tracking active (background location permission not granted).' };
}

export async function stopAuthorizedTripTracking(): Promise<void> {
  activeTrackingTripId = null;
  await setAppState('tracking_trip_id', null).catch(() => {});
  const running = await Location.hasStartedLocationUpdatesAsync(DRIVER_GPS_TASK_NAME).catch(() => false);
  if (running) {
    await Location.stopLocationUpdatesAsync(DRIVER_GPS_TASK_NAME).catch(() => {});
  }
}

/** Trip still being tracked by the OS service, e.g. after the app process was recreated. */
export async function getRunningTrackingTripId(): Promise<string | null> {
  const running = await Location.hasStartedLocationUpdatesAsync(DRIVER_GPS_TASK_NAME).catch(() => false);
  return running ? resolveTrackingTripId() : null;
}

export async function getSinglePointIfPermitted(): Promise<{ latitude: number; longitude: number; accuracyMeters: number | null } | null> {
  const perm = await Location.getForegroundPermissionsAsync();
  if (perm.status !== 'granted') return null;
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => null);
  if (!pos) return null;
  return { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracyMeters: pos.coords.accuracy ?? null };
}
