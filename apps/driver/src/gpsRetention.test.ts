import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

// Device state that outlives the JS process: the SQLite file, the secure store and the OS location service.
const device = vi.hoisted(() => ({
  sqlite: null as any,
  secure: new Map<string, string>(),
  updatesRunning: false,
  foreground: 'granted',
  background: 'granted',
  accuracy: 'fine',
  servicesOn: true,
  startFails: false,
  task: null as null | ((arg: any) => Promise<void>)
}));

vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => ({
    execAsync: async (sql: string) => { device.sqlite.exec(sql); },
    runAsync: async (sql: string, args: any[] = []) => device.sqlite.prepare(sql).run(...args),
    getAllAsync: async (sql: string, args: any[] = []) => device.sqlite.prepare(sql).all(...args),
    getFirstAsync: async (sql: string, args: any[] = []) => device.sqlite.prepare(sql).get(...args) ?? null
  })
}));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  setItemAsync: async (k: string, v: string) => { device.secure.set(k, v); },
  getItemAsync: async (k: string) => device.secure.get(k) ?? null,
  deleteItemAsync: async (k: string) => { device.secure.delete(k); }
}));
vi.mock('expo-local-authentication', () => ({}));
vi.mock('expo-task-manager', () => ({ defineTask: (_name: string, fn: any) => { device.task = fn; } }));
vi.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: async () => ({ status: device.foreground }),
  requestBackgroundPermissionsAsync: async () => ({ status: device.background }),
  getForegroundPermissionsAsync: async () => ({ status: device.foreground, android: { accuracy: device.accuracy } }),
  getBackgroundPermissionsAsync: async () => ({ status: device.background }),
  hasServicesEnabledAsync: async () => device.servicesOn,
  getCurrentPositionAsync: async () => null,
  hasStartedLocationUpdatesAsync: async () => device.updatesRunning,
  startLocationUpdatesAsync: async () => {
    if (device.startFails) throw new Error('refused');
    device.updatesRunning = true;
  },
  stopLocationUpdatesAsync: async () => {
    if (!device.updatesRunning) throw new Error('not registered');
    device.updatesRunning = false;
  }
}));

const TRIP = 'trip-1';
const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const fix = (timestamp = Date.now(), accuracy = 10) => ({ coords: { latitude: 9.9, longitude: 78.1, accuracy, speed: 5, heading: 90 }, timestamp });
const deliver = (...locations: ReturnType<typeof fix>[]) => device.task!({ data: { locations } });

/** Loads the app modules as a fresh JS process would. */
async function launch() {
  vi.resetModules();
  const loc = await import('./services/locationService');
  return {
    loc,
    db: await import('./offline/database'),
    sync: await import('./offline/syncEngine'),
    session: await import('./services/driverSession'),
    store: (await import('./store/useDriverStore')).useDriverStore,
    api: await import('./services/apiClient'),
    resume: await import('./services/resumeDeviceWork')
  };
}
type App = Awaited<ReturnType<typeof launch>>;

const addPoints = async (app: App, count: number) => {
  for (let i = 0; i < count; i++) {
    await app.db.bufferGpsPoint({ tripId: TRIP, latitude: 9, longitude: 78, recordedAt: new Date(i * 1000).toISOString() });
  }
};
const signIn = () => device.secure.set('webd3_driver_access_token', 'token-1');
const server = (fn: (url: string, sentIds: string[]) => Response | Promise<Response>) => {
  const mock = vi.fn(async (url: string, init?: RequestInit) =>
    fn(url, (JSON.parse(String(init?.body || '{}')).points || []).map((p: any) => p.clientEventId)));
  vi.stubGlobal('fetch', mock);
  return mock;
};

/** Confirms every point, like the real endpoint. */
const accepts = (extra: object = { trackingAllowed: true }) => server((_url, ids) => reply(201, { insertedIds: ids, results: [], ...extra }));
const offline = () => server(() => { throw new TypeError('offline'); });

beforeEach(() => {
  Object.assign(device, { foreground: 'granted', background: 'granted', accuracy: 'fine', servicesOn: true, startFails: false });
  device.sqlite = new DatabaseSync(':memory:');
  device.secure.clear();
  device.updatesRunning = false;
  device.task = null;
  signIn();
});

describe('GPS points survive request failures', () => {
  it.each([400, 403, 404, 408, 429, 500])('keeps points when the server answers %i', async status => {
    const app = await launch();
    await addPoints(app, 2);
    server(() => reply(status));
    expect((await app.sync.runOfflineSync()).deferred).toBe(2);
    expect(await app.db.countPendingQueueItems()).toBe(2);
  });

  it('deletes only the points the server answered for, including rejected ones', async () => {
    const app = await launch();
    await addPoints(app, 4);
    server((_url, ids) => reply(201, { insertedIds: [ids[0]], duplicateIds: [ids[1]], rejected: [{ clientEventId: ids[2], reason: 'OUTSIDE_TRIP' }] }));
    const run = await app.sync.runOfflineSync();
    expect(run).toMatchObject({ gpsUploaded: 3, deferred: 1 });
    expect(await app.db.countUnsyncedGps(TRIP)).toBe(1);
  });

  it('keeps points when a proxy answers 200 without confirming them', async () => {
    const app = await launch();
    await addPoints(app, 2);
    server(() => reply(200));
    await app.sync.runOfflineSync();
    expect(await app.db.countUnsyncedGps(TRIP)).toBe(2);
  });

  it('uploads other trips when one trip keeps failing', async () => {
    const app = await launch();
    await addPoints(app, 120);
    await app.db.bufferGpsPoint({ tripId: 'trip-2', latitude: 9, longitude: 78, recordedAt: new Date().toISOString() });
    server((url, ids) => url.includes(TRIP) ? reply(500) : reply(201, { insertedIds: ids }));
    expect((await app.sync.runOfflineSync()).gpsUploaded).toBe(1);
    expect(await app.db.countUnsyncedGps(TRIP)).toBe(120);
  });

  it('sends the same ids again when the reply was lost, and marks late points as buffered', async () => {
    const app = await launch();
    await addPoints(app, 2);
    offline();
    await app.sync.runOfflineSync();
    const mock = accepts();
    const ids = (await app.db.getUnsyncedGps(TRIP)).map(p => p.clientEventId);
    await app.sync.runOfflineSync();
    const sent = JSON.parse(String(mock.mock.calls[0][1]!.body)).points;
    expect(sent.map((p: any) => p.clientEventId)).toEqual(ids);
    expect(sent.every((p: any) => p.isOfflineBuffered)).toBe(true);
  });

  it('still sends old operations when the history is long', async () => {
    const app = await launch();
    await app.db.enqueueOfflineOperation({ operationType: 'EXPENSE_SUBMIT', payload: {}, clientOperationId: 'oldest' });
    await new Promise(r => setTimeout(r, 2));
    for (let i = 0; i < 110; i++) {
      await app.db.updateQueueItemStatus(await app.db.enqueueOfflineOperation({ operationType: 'TRIP_EVENT', payload: {} }), 'APPLIED');
    }
    server(() => reply(200, { results: [{ clientOperationId: 'oldest', status: 'APPLIED' }] }));
    expect((await app.sync.runOfflineSync()).applied).toBe(1);
  });

  it('stays signed in and keeps points when the token refresh hits a network failure', async () => {
    const app = await launch();
    const expired = vi.fn();
    app.api.registerSessionExpiredHandler(expired);
    await addPoints(app, 2);
    server(url => {
      if (url.endsWith('/auth/refresh')) throw new TypeError('offline');
      return reply(401);
    });
    await app.sync.runOfflineSync();
    expect(expired).not.toHaveBeenCalled();
    expect(device.secure.has('webd3_driver_access_token')).toBe(true);
    expect(await app.db.countPendingQueueItems()).toBe(2);
  });

  it('drains a backlog larger than one batch in a single run', async () => {
    const app = await launch();
    await addPoints(app, 250);
    const mock = accepts();
    expect((await app.sync.runOfflineSync()).gpsUploaded).toBe(250);
    expect(mock).toHaveBeenCalledTimes(3);
  });
});

describe('session expiry', () => {
  async function expireWithUnsyncedWork() {
    const app = await launch();
    await app.session.prepareDeviceForDriver('driver-a');
    await addPoints(app, 2);
    await app.db.enqueueOfflineOperation({ operationType: 'EXPENSE_SUBMIT', payload: {} });
    let done: Promise<void> | undefined;
    app.api.registerSessionExpiredHandler(() => { done = app.store.getState().clearSession('expired', { keepUnsynced: true }); });
    server(() => reply(401));
    await app.sync.runOfflineSync();
    await done;
    expect(device.secure.has('webd3_driver_access_token')).toBe(false);
    expect(await app.db.countPendingQueueItems()).toBe(3);
    return app;
  }

  it('uploads the kept points once the same driver signs in again', async () => {
    const app = await expireWithUnsyncedWork();
    await app.session.prepareDeviceForDriver('driver-a');
    signIn();
    accepts();
    expect((await app.sync.runOfflineSync()).gpsUploaded).toBe(2);
  });

  it('wipes everything before a different driver signs in', async () => {
    const app = await expireWithUnsyncedWork();
    await app.session.prepareDeviceForDriver('driver-b');
    expect(await app.db.countPendingQueueItems()).toBe(0);
    expect(await app.db.getAppState('owner_driver_id')).toBe('driver-b');
  });

  it('still wipes everything on an explicit sign-out', async () => {
    const app = await launch();
    await app.session.prepareDeviceForDriver('driver-a');
    await addPoints(app, 2);
    await app.store.getState().clearSession(null);
    expect(await app.db.countPendingQueueItems()).toBe(0);
    expect(await app.db.getAppState('owner_driver_id')).toBeNull();
  });
});

describe('tracking across an app process restart', () => {
  it('keeps recording to the same trip and reports it to the UI', async () => {
    await (await launch()).loc.startAuthorizedTripTracking(TRIP);
    const app = await launch();
    offline();
    await deliver(fix());
    expect(await app.db.getUnsyncedGps(TRIP)).toHaveLength(1);
    expect((await app.loc.getTrackingStatus()).tripId).toBe(TRIP);
  });

  it('records nothing and unregisters the service after tracking was stopped', async () => {
    const first = await launch();
    await first.loc.startAuthorizedTripTracking(TRIP);
    await first.loc.stopAuthorizedTripTracking();
    device.updatesRunning = true; // the OS brings the service back although the driver stopped it
    const app = await launch();
    await deliver(fix());
    expect(await app.db.countPendingQueueItems()).toBe(0);
    expect(device.updatesRunning).toBe(false);
    expect(await app.loc.getTrackingStatus()).toMatchObject({ state: 'STOPPED', stopReason: 'DRIVER' });
  });

  it('stops tracking when the server ends the session while no UI is mounted', async () => {
    await (await launch()).loc.startAuthorizedTripTracking(TRIP);
    await launch();
    server(() => reply(401));
    await deliver(fix());
    await vi.waitFor(() => expect(device.updatesRunning).toBe(false));
  });
});

describe('tracking state reflects what the device can prove', () => {
  async function tracking() {
    const app = await launch();
    accepts();
    await app.loc.startAuthorizedTripTracking(TRIP);
    return { app, status: () => app.loc.getTrackingStatus() };
  }

  it('reports a missing permission and records nothing', async () => {
    device.foreground = 'denied';
    const app = await launch();
    expect(await app.loc.startAuthorizedTripTracking(TRIP)).toEqual({ started: false, error: 'PERMISSION' });
    expect(device.updatesRunning).toBe(false);
    expect((await app.loc.getTrackingStatus()).state).toBe('PERMISSION_REQUIRED');
  });

  it('waits for a first position before claiming to be active', async () => {
    const { status } = await tracking();
    expect(await status()).toMatchObject({ state: 'WAITING_FOR_LOCATION', issue: 'NO_FIX_YET', permission: 'BACKGROUND' });
    await deliver(fix());
    expect((await status()).state).toBe('ACTIVE_BACKGROUND');
  });

  it('runs the service without background permission but reports foreground only', async () => {
    device.background = 'denied';
    const { status } = await tracking();
    expect(device.updatesRunning).toBe(true);
    await deliver(fix());
    expect(await status()).toMatchObject({ state: 'ACTIVE_FOREGROUND', permission: 'FOREGROUND' });
  });

  it('is not active when the last position is old', async () => {
    const { app, status } = await tracking();
    await app.db.setAppState('tracking_last_fix_at', String(Date.now() - 20 * 60_000));
    expect(await status()).toMatchObject({ state: 'WAITING_FOR_LOCATION', issue: 'NO_RECENT_FIX' });
  });

  it('explains approximate-only permission', async () => {
    device.accuracy = 'coarse';
    const { app, status } = await tracking();
    await deliver(fix(Date.now(), 2000));
    expect(await app.db.countUnsyncedGps(TRIP)).toBe(0);
    expect(await status()).toMatchObject({ state: 'WAITING_FOR_LOCATION', issue: 'APPROXIMATE_ONLY' });
  });

  it('reports an interruption when location is off or the service is gone', async () => {
    const { status } = await tracking();
    await deliver(fix());
    device.servicesOn = false;
    expect(await status()).toMatchObject({ state: 'INTERRUPTED', issue: 'LOCATION_OFF' });
    device.servicesOn = true;
    device.updatesRunning = false;
    expect(await status()).toMatchObject({ state: 'INTERRUPTED', issue: 'SERVICE_STOPPED' });
  });

  it('reports offline recording until the points are uploaded', async () => {
    const { app, status } = await tracking();
    offline();
    await deliver(fix());
    expect(await status()).toMatchObject({ state: 'OFFLINE_BUFFERING', pendingPoints: 1 });
    accepts();
    await app.sync.runOfflineSync();
    expect(await status()).toMatchObject({ state: 'ACTIVE_BACKGROUND', pendingPoints: 0 });
  });

  it('does not claim to track when Android refuses the service', async () => {
    device.startFails = true;
    const app = await launch();
    expect(await app.loc.startAuthorizedTripTracking(TRIP)).toEqual({ started: false, error: 'SERVICE' });
    expect((await app.loc.getTrackingStatus()).state).toBe('STOPPED');
  });
});

describe('tracking ends with its authorization', () => {
  it('ignores a cached position from before the driver started sharing', async () => {
    const app = await launch();
    offline();
    await app.loc.startAuthorizedTripTracking(TRIP);
    await deliver(fix(Date.now() - 3_600_000));
    expect(await app.db.countUnsyncedGps(TRIP)).toBe(0);
  });

  it.each([['TRIP_NOT_ACTIVE', 'TRIP_ENDED'], ['NOT_ASSIGNED', 'ASSIGNMENT_ENDED']])('stops when the server answers %s', async (trackingEndedReason, stopReason) => {
    const app = await launch();
    await app.loc.startAuthorizedTripTracking(TRIP);
    server((_url, ids) => reply(201, { rejected: ids.map(clientEventId => ({ clientEventId, reason: 'OUTSIDE_TRIP' })), trackingAllowed: false, trackingEndedReason }));
    await deliver(fix());
    expect(device.updatesRunning).toBe(false);
    expect(await app.loc.getTrackingStatus()).toMatchObject({ state: 'STOPPED', stopReason });
    expect(await app.db.countUnsyncedGps(TRIP)).toBe(0);
  });

  it('keeps tracking the current trip when only an older trip has ended', async () => {
    const app = await launch();
    await app.loc.startAuthorizedTripTracking(TRIP);
    await app.db.bufferGpsPoint({ tripId: 'old-trip', latitude: 9, longitude: 78, recordedAt: new Date().toISOString() });
    server((url, ids) => reply(201, { insertedIds: ids, trackingAllowed: url.includes(TRIP) }));
    await deliver(fix());
    expect((await app.loc.getTrackingStatus()).tripId).toBe(TRIP);
  });

  it('notices that a parked trip was completed', async () => {
    const app = await launch();
    await app.loc.startAuthorizedTripTracking(TRIP);
    accepts({ trackingAllowed: false, trackingEndedReason: 'TRIP_NOT_ACTIVE' });
    await app.resume.refreshTracking();
    expect(app.store.getState().tracking).toMatchObject({ state: 'STOPPED', stopReason: 'TRIP_ENDED' });
    expect(device.updatesRunning).toBe(false);
  });

  it('stops when the permission is withdrawn, keeping recorded points', async () => {
    const app = await launch();
    await app.loc.startAuthorizedTripTracking(TRIP);
    offline();
    await deliver(fix());
    device.foreground = 'denied';
    const relaunched = await launch(); // Android ends the process when a permission is revoked
    expect(await relaunched.loc.getTrackingStatus()).toMatchObject({ state: 'PERMISSION_REQUIRED', stopReason: 'PERMISSION_WITHDRAWN', tripId: null });
    expect(device.updatesRunning).toBe(false);
    expect(await relaunched.db.countUnsyncedGps(TRIP)).toBe(1);
  });

  it('stops on sign-out', async () => {
    const app = await launch();
    await app.loc.startAuthorizedTripTracking(TRIP);
    await app.store.getState().clearSession(null);
    expect(device.updatesRunning).toBe(false);
    await deliver(fix());
    expect(await app.db.countPendingQueueItems()).toBe(0);
  });
});
