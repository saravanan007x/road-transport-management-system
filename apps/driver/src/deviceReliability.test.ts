import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

// Device state that outlives the JS process: the SQLite file, the secure store and the OS location service.
const device = vi.hoisted(() => ({
  sqlite: null as any,
  secure: new Map<string, string>(),
  files: new Map<string, number>(),
  notices: new Map<string, string>(),
  updatesRunning: false,
  foreground: 'granted',
  background: 'granted',
  accuracy: 'fine',
  servicesOn: true,
  startFails: false,
  starts: 0,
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
vi.mock('expo-file-system', () => ({
  documentDirectory: 'file:///app/',
  getInfoAsync: async (uri: string) => ({ exists: device.files.has(uri), size: device.files.get(uri) }),
  makeDirectoryAsync: async () => {},
  copyAsync: async ({ from, to }: { from: string; to: string }) => { device.files.set(to, device.files.get(from)!); },
  deleteAsync: async (uri: string) => { for (const f of [...device.files.keys()]) if (f.startsWith(uri)) device.files.delete(f); }
}));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { LOW: 2 },
  requestPermissionsAsync: async () => ({ granted: true }),
  getPermissionsAsync: async () => ({ granted: true }),
  setNotificationChannelAsync: async () => {},
  getPresentedNotificationsAsync: async () => [...device.notices.values()].map(title => ({ request: { content: { title } } })),
  scheduleNotificationAsync: async (n: any) => { device.notices.set(n.identifier, n.content.title); },
  dismissNotificationAsync: async (id: string) => { device.notices.delete(id); }
}));
vi.mock('expo-local-authentication', () => ({}));
vi.mock('expo-task-manager', () => ({ defineTask: (_name: string, fn: any) => { device.task = fn; } }));
vi.mock('expo-location', () => ({
  Accuracy: { Balanced: 3, High: 4 },
  requestForegroundPermissionsAsync: async () => ({ status: device.foreground }),
  requestBackgroundPermissionsAsync: async () => ({ status: device.background }),
  getForegroundPermissionsAsync: async () => ({ status: device.foreground, android: { accuracy: device.accuracy } }),
  getBackgroundPermissionsAsync: async () => ({ status: device.background }),
  hasServicesEnabledAsync: async () => device.servicesOn,
  getCurrentPositionAsync: async () => null,
  hasStartedLocationUpdatesAsync: async () => device.updatesRunning,
  startLocationUpdatesAsync: async (_name: string, options: any) => {
    if (device.startFails) throw new Error('refused');
    device.starts++;
    device.notices.set('service', options.foregroundService.notificationTitle);
    device.updatesRunning = true;
  },
  stopLocationUpdatesAsync: async () => {
    if (!device.updatesRunning) throw new Error('not registered');
    device.updatesRunning = false;
    device.notices.delete('service');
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
    resume: await import('./services/resumeDeviceWork'),
    submit: (await import('./offline/submit')).submitOperation,
    uploads: await import('./offline/uploads'),
    query: await import('./services/useDriverQuery')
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
  device.files.clear();
  device.notices.clear();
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
    device.startFails = true;
    expect(await status()).toMatchObject({ state: 'INTERRUPTED', issue: 'SERVICE_STOPPED' });
    device.startFails = false;
    await status();
    expect(device.updatesRunning).toBe(true);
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

describe('Phase 9.3: records survive the road', () => {
  const expense = (extra: object = {}) => ({ operationType: 'EXPENSE_SUBMIT' as const, tripId: TRIP, path: '/driver/expenses', payload: { tripId: TRIP, totalAmount: '100.00' }, ...extra });
  const photo = { uri: 'file:///cache/p.jpg', fileName: 'p.jpg', mimeType: 'image/jpeg' };
  /** Behaves like the API: work is done once per operation id, whichever route it arrives by. */
  function office() {
    const applied = new Map<string, string>();
    const photos = new Map<string, string>();
    const state = { mode: 'ok' as 'ok' | 'offline' | 'lose-answers', refuse: 0, calls: [] as string[], applied, photos };
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (state.mode === 'offline') throw new TypeError('offline');
      const path = url.split('/api')[1];
      state.calls.push(path);
      const apply = (id: string) => { if (!applied.has(id)) applied.set(id, `row-${applied.size + 1}`); return applied.get(id)!; };
      let answer: Response;
      if (init.body instanceof FormData) {
        const fd = init.body;
        photos.set(String(fd.get('clientUploadId')), String(fd.get('recordId')));
        answer = reply(201, { id: 'doc', scanStatus: 'CLEAN', quarantined: false });
      } else {
        const body = JSON.parse(String(init.body || '{}'));
        if (state.refuse) answer = reply(state.refuse, { message: 'No' });
        else if (path === '/driver/sync/batch') answer = reply(201, { results: body.operations.map((o: any) => ({ clientOperationId: o.clientOperationId, status: applied.has(o.clientOperationId) ? 'DUPLICATE' : 'APPLIED', entityId: apply(o.clientOperationId) })) });
        else if (body.clientOperationId) answer = reply(201, { id: apply(body.clientOperationId) });
        else answer = reply(200, {});
      }
      if (state.mode === 'lose-answers') throw new TypeError('connection reset');
      return answer;
    });
    return state;
  }

  it('creates one record when the answer to the first attempt is lost', async () => {
    const app = await launch();
    const o = office();
    o.mode = 'lose-answers';
    expect(await app.submit(expense())).toMatchObject({ sent: false });
    expect(await app.db.countPendingQueueItems()).toBe(1);
    o.mode = 'ok';
    expect(await app.sync.runOfflineSync(true)).toMatchObject({ duplicates: 1, deferred: 0 });
    expect(o.applied.size).toBe(1);
    expect(await app.db.countPendingQueueItems()).toBe(0);
  });

  it.each([401, 408, 429, 500, 503])('keeps a record when the server answers %i', async status => {
    const app = await launch();
    const o = office();
    o.refuse = status;
    expect(await app.submit(expense())).toMatchObject({ sent: false });
    expect(await app.db.countPendingQueueItems()).toBe(1);
  });

  it('shows a refusal on the form and leaves nothing queued', async () => {
    const app = await launch();
    device.files.set(photo.uri, 5);
    office().refuse = 400;
    await expect(app.submit(expense({ photo: { kind: 'expense', documentType: 'EXPENSE_RECEIPT', file: photo } }))).rejects.toThrow('No');
    expect(await app.db.countUndeliveredItems()).toBe(0);
  });

  it('sends earlier offline records before a new one', async () => {
    const app = await launch();
    const o = office();
    o.mode = 'offline';
    await app.submit({ operationType: 'TRIP_EVENT', tripId: TRIP, path: '/driver/trips/trip-1/events', payload: { eventType: 'JOURNEY_STARTED' } });
    o.mode = 'ok';
    expect(await app.submit({ operationType: 'TRIP_EVENT', tripId: TRIP, path: '/driver/trips/trip-1/events', payload: { eventType: 'ARRIVED_AT_DELIVERY' } })).toMatchObject({ sent: true });
    expect(o.calls).toEqual(['/driver/sync/batch', '/driver/trips/trip-1/events']);
  });

  it('uploads a POD taken offline to the delivery that was also recorded offline, after a restart', async () => {
    let app = await launch();
    const o = office();
    o.mode = 'offline';
    device.files.set(photo.uri, 5);
    const r = await app.submit({ operationType: 'DELIVERY_SUBMIT', tripId: TRIP, path: '/driver/trips/trip-1/deliveries', payload: { recipientName: 'Demo' } });
    if (r.sent) throw new Error('should be queued');
    await app.uploads.queueUpload({ kind: 'delivery', documentType: 'SIGNED_LR_POD', photo, parentOperationId: r.operationId });
    device.files.delete(photo.uri); // Android clears the camera cache
    app = await launch();
    expect(await app.db.countPendingQueueItems()).toBe(2);
    o.mode = 'ok';
    expect(await app.sync.runOfflineSync(true)).toMatchObject({ applied: 1, photosUploaded: 1, deferred: 0 });
    expect([...o.photos.values()]).toEqual(['row-1']);
    expect(device.files.size).toBe(0);
  });

  it('repeats an interrupted photo upload with the same id', async () => {
    const app = await launch();
    const o = office();
    device.files.set(photo.uri, 5);
    await app.uploads.queueUpload({ kind: 'delivery', documentType: 'SIGNED_LR_POD', photo, recordId: 'd1' });
    o.mode = 'lose-answers';
    expect((await app.uploads.flushUploads(true)).deferred).toBe(1);
    o.mode = 'ok';
    expect((await app.uploads.flushUploads(true)).uploaded).toBe(1);
    expect(o.photos.size).toBe(1);
  });

  it('refuses a photo above 10 MB without losing the form', async () => {
    const app = await launch();
    office();
    device.files.set(photo.uri, 11 * 1024 * 1024);
    await expect(app.submit(expense({ photo: { kind: 'expense', documentType: 'EXPENSE_RECEIPT', file: photo } }))).rejects.toThrow('10 MB');
    expect(await app.db.countUndeliveredItems()).toBe(0);
  });

  it('counts refused records as undelivered, and reports them before another driver signs in', async () => {
    const app = await launch();
    await app.session.prepareDeviceForDriver('driver-a');
    const id = await app.db.enqueueOfflineOperation({ operationType: 'EXPENSE_SUBMIT', payload: {} });
    await app.db.updateQueueItemStatus(id, 'CONFLICT', { lastError: 'Trip closed' });
    expect(await app.db.countPendingQueueItems()).toBe(0);
    expect(await app.session.countOtherDriversUnsent('driver-a')).toBe(0);
    expect(await app.session.countOtherDriversUnsent('driver-b')).toBe(1);
  });

  it('shows the saved copy without a connection, but not when the server refuses', async () => {
    const app = await launch();
    server(() => reply(200, { name: 'trip' }));
    expect(await app.query.loadWithSavedCopy('/x')).toEqual({ data: { name: 'trip' }, savedAt: null });
    offline();
    expect(await app.query.loadWithSavedCopy('/x')).toMatchObject({ data: { name: 'trip' }, savedAt: expect.any(Number) });
    server(() => reply(404, { message: 'Gone' }));
    await expect(app.query.loadWithSavedCopy('/x')).rejects.toThrow('Gone');
    await app.session.prepareDeviceForDriver('someone-else');
    offline();
    await expect(app.query.loadWithSavedCopy('/x')).rejects.toThrow();
  });

  it('starts the location service again after an app update, and does not call itself active when Android refuses', async () => {
    let app = await launch();
    accepts();
    await app.loc.startAuthorizedTripTracking(TRIP);
    await deliver(fix(Date.now() + 1000));
    app = await launch(); // new process: updates are still registered, but the visible service is gone
    device.startFails = true;
    expect(await app.loc.getTrackingStatus()).toMatchObject({ state: 'INTERRUPTED', issue: 'SERVICE_STOPPED' });
    device.startFails = false;
    expect(await app.loc.getTrackingStatus()).toMatchObject({ state: 'ACTIVE_BACKGROUND' });
  });

  it('always shows that location is shared, also after the driver swiped the notification away', async () => {
    const app = await launch();
    accepts();
    await app.loc.startAuthorizedTripTracking(TRIP);
    expect([...device.notices.keys()]).toEqual(['service']);
    device.notices.clear();
    await deliver(fix(Date.now() + 1000));
    expect([...device.notices.keys()]).toEqual(['trip-tracking']);
    await app.loc.stopAuthorizedTripTracking();
    expect(device.notices.size).toBe(0);
    await app.loc.startAuthorizedTripTracking(TRIP);
    device.notices.clear();
    await app.loc.getTrackingStatus();
    expect([...device.notices.keys()]).toEqual(['service']);
  });

  it('does not claim a completed sync while records wait, and retries soon after reconnecting', async () => {
    const app = await launch();
    const o = office();
    o.mode = 'offline';
    await app.submit(expense());
    for (let i = 0; i < 6; i++) await app.sync.runOfflineSync(true); // retry delay is now 8 minutes
    expect((await app.sync.runOfflineSync(false)).syncedAt).toBeNull();
    o.mode = 'ok';
    await app.resume.refreshTracking();
    expect(o.applied.size).toBe(1);
    expect(app.store.getState()).toMatchObject({ pendingSyncCount: 0, lastSyncAt: expect.any(String) });
  });

  it('restarts the service when the driver allows precise location during a trip', async () => {
    const app = await launch();
    accepts();
    device.accuracy = 'coarse';
    await app.loc.startAuthorizedTripTracking(TRIP);
    const before = device.starts;
    await app.loc.getTrackingStatus();
    expect(device.starts).toBe(before);
    device.accuracy = 'fine';
    await app.loc.getTrackingStatus();
    await app.loc.getTrackingStatus();
    expect(device.starts).toBe(before + 1);
  });

  it('stores a reading once when the service and the first request deliver the same one', async () => {
    const app = await launch();
    offline();
    await app.loc.startAuthorizedTripTracking(TRIP);
    const first = fix(Date.now() + 1000);
    await Promise.all([deliver(first), deliver(first)]);
    await deliver(first, fix(Date.now() + 2000));
    expect(await app.db.countUnsyncedGps(TRIP)).toBe(2);
  });

  it('gives up on a server that accepts the connection but never answers', async () => {
    const app = await launch();
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', (_url: string, init: RequestInit) => new Promise((_ok, fail) => init.signal!.addEventListener('abort', () => fail(new Error('aborted')))));
      const call = expect(app.api.driverApi('/x')).rejects.toMatchObject({ isNetworkError: true });
      await vi.advanceTimersByTimeAsync(31_000);
      await call;
    } finally { vi.useRealTimers(); }
  });

  it('renews a session only when it is about to expire', async () => {
    const app = await launch();
    const calls = server(() => reply(200, { accessToken: 'token-2', expiresAt: new Date(Date.now() + 14 * 86400_000).toISOString() }));
    device.secure.set('webd3_driver_token_expires', new Date(Date.now() + 86400_000).toISOString());
    await app.api.renewSessionIfExpiring();
    await app.api.renewSessionIfExpiring();
    expect(calls).toHaveBeenCalledTimes(1);
    expect(device.secure.get('webd3_driver_access_token')).toBe('token-2');
  });
});
