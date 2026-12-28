import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

// Device state that outlives the JS process: the SQLite file, the secure store and the OS location service.
const device = vi.hoisted(() => ({
  sqlite: null as any,
  secure: new Map<string, string>(),
  updatesRunning: false,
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
  requestForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  requestBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
  getCurrentPositionAsync: async () => null,
  hasStartedLocationUpdatesAsync: async () => device.updatesRunning,
  startLocationUpdatesAsync: async () => { device.updatesRunning = true; },
  stopLocationUpdatesAsync: async () => { device.updatesRunning = false; }
}));

const TRIP = 'trip-1';
const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const location = { coords: { latitude: 9.9, longitude: 78.1, accuracy: 10, speed: 5, heading: 90 }, timestamp: Date.now() };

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
    api: await import('./services/apiClient')
  };
}
type App = Awaited<ReturnType<typeof launch>>;

const addPoints = async (app: App, count: number) => {
  for (let i = 0; i < count; i++) {
    await app.db.bufferGpsPoint({ tripId: TRIP, latitude: 9, longitude: 78, recordedAt: new Date(i * 1000).toISOString() });
  }
};
const signIn = () => device.secure.set('webd3_driver_access_token', 'token-1');
const server = (fn: (url: string) => Response | Promise<Response>) => {
  const mock = vi.fn(async (url: string) => fn(url));
  vi.stubGlobal('fetch', mock);
  return mock;
};

beforeEach(() => {
  device.sqlite = new DatabaseSync(':memory:');
  device.secure.clear();
  device.updatesRunning = false;
  device.task = null;
  signIn();
});

describe('GPS points survive request failures', () => {
  it.each([403, 408, 429, 500])('keeps points when the server answers %i', async status => {
    const app = await launch();
    await addPoints(app, 2);
    server(() => reply(status));
    expect((await app.sync.runOfflineSync()).deferred).toBe(2);
    expect(await app.db.countPendingQueueItems()).toBe(2);
  });

  it.each([400, 404])('retires points when the trip no longer accepts them (%i)', async status => {
    const app = await launch();
    await addPoints(app, 2);
    server(() => reply(status));
    await app.sync.runOfflineSync();
    expect(await app.db.countPendingQueueItems()).toBe(0);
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
    const mock = server(() => reply(200));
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
    server(() => reply(200, { results: [] }));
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
    server(() => { throw new TypeError('offline'); });
    await device.task!({ data: { locations: [location] } });
    expect((await app.db.getUnsyncedGpsByTrip()).get(TRIP)).toHaveLength(1);
    expect(await app.loc.getRunningTrackingTripId()).toBe(TRIP);
  });

  it('records nothing after tracking was stopped', async () => {
    const first = await launch();
    await first.loc.startAuthorizedTripTracking(TRIP);
    await first.loc.stopAuthorizedTripTracking();
    const app = await launch();
    await device.task!({ data: { locations: [location] } });
    expect(await app.db.countPendingQueueItems()).toBe(0);
    expect(await app.loc.getRunningTrackingTripId()).toBeNull();
  });

  it('stops tracking when the server ends the session while no UI is mounted', async () => {
    await (await launch()).loc.startAuthorizedTripTracking(TRIP);
    await launch();
    server(() => reply(401));
    await device.task!({ data: { locations: [location] } });
    await vi.waitFor(() => expect(device.updatesRunning).toBe(false));
  });
});
