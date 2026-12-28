import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { ApiInstance, TEST_PASSWORD, TestTenant, call, createTenant, startApiInstance } from './testTenant';

const OTHER_PASSWORD = 'Another-Demo-Driver-2026!';
let a: ApiInstance;
let t: TestTenant;
let vehicleId = '';
const phone = `97${Math.floor(10000000 + Math.random() * 89999999)}`;
const drivers: Array<{ id: string; token: string }> = [];

const post = async (path: string, body: object, auth: object = { cookie: t.cookie }) => call(a.url, 'POST', path, { ...auth, body });
const must = async (path: string, body: object, auth?: object) => {
  const r = await post(path, body, auth);
  if (r.status >= 300) throw new Error(`${path} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const as = (n: number) => ({ bearer: drivers[n].token });

async function newTrip(status = 'IN_TRANSIT') {
  const departed = new Date(Date.now() - 3600_000);
  return a.db.trip.create({
    data: {
      companyId: t.companyId, branchId: t.branchId, tripNumber: `R-${randomUUID().slice(0, 8)}`, status, originCity: 'Madurai', originAddress: 'Demo yard',
      destinationCity: 'Chennai', destinationAddress: 'Demo hub', plannedDepartureAt: departed, plannedArrivalAt: new Date(Date.now() + 86400000), actualDepartureAt: departed, vehicleId, driverId: drivers[0].id
    }
  });
}

describe('Phase 9.3 driver field reliability', () => {
  beforeAll(async () => {
    a = await startApiInstance();
    t = await createTenant(a, 'p93drv');
    vehicleId = (await must('/api/vehicles', { branchId: t.branchId, registrationNumber: `TN59${t.suffix.slice(0, 6).toUpperCase()}`, vehicleType: '19FT', loadCapacity: '10000', ownershipType: 'OWNED' })).id;
    // Both drivers share one phone number
    for (const [n, password] of [TEST_PASSWORD, OTHER_PASSWORD].entries()) {
      const id = (await must('/api/drivers', { branchId: t.branchId, code: `R${n}`, name: `Demo Driver ${n}`, phone, employmentType: 'EMPLOYEE', licenceNumber: `R${n}-${t.suffix}`, licenceExpiry: '2029-12-31T00:00:00.000Z' })).id;
      const { activationToken } = await must(`/api/admin/driver-app/drivers/${id}/activate`, {});
      await must('/api/driver/auth/activate', { token: activationToken, password });
      drivers.push({ id, token: '' });
    }
  });
  afterAll(async () => { await a.app.close(); });

  it('signs in the right driver when two share a phone number, and refuses when it cannot tell them apart', async () => {
    for (const [n, password] of [TEST_PASSWORD, OTHER_PASSWORD].entries()) {
      const r = await must('/api/driver/auth/login', { identifier: phone, password, deviceId: `demo-${n}`, platform: 'android' }, {});
      expect(r.driver.id).toBe(drivers[n].id);
      drivers[n].token = r.accessToken;
    }
    const users = await a.db.user.findMany({ where: { driverId: { in: drivers.map(d => d.id) } } });
    const [first, second] = drivers.map(d => users.find(u => u.driverId === d.id)!);
    await a.db.user.update({ where: { id: second.id }, data: { passwordHash: first.passwordHash } });
    expect((await post('/api/driver/auth/login', { identifier: phone, password: TEST_PASSWORD }, {})).status).toBe(401);
    expect((await post('/api/driver/auth/login', { identifier: first.email, password: TEST_PASSWORD }, {})).status).toBe(200);
  });

  it('stores a photo once when the phone repeats the upload, and refuses another driver', async () => {
    const trip = await newTrip();
    const clientUploadId = randomUUID();
    const upload = async (n: number, id = clientUploadId) => {
      const fd = new FormData();
      fd.append('kind', 'trip');
      fd.append('recordId', trip.id);
      fd.append('type', 'LOADING_PHOTO');
      fd.append('clientUploadId', id);
      fd.append('file', new Blob([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')], { type: 'image/png' }), 'photo.png');
      const r = await fetch(`${a.url}/api/driver/documents`, { method: 'POST', headers: { Authorization: `Bearer ${drivers[n].token}` }, body: fd });
      return { status: r.status, body: await r.json() as any };
    };
    const [x, y] = await Promise.all([upload(0), upload(0)]);
    const z = await upload(0);
    expect([x.status, y.status, z.status]).toEqual([201, 201, 201]);
    expect(new Set([x.body.id, y.body.id, z.body.id]).size).toBe(1);
    expect(await a.db.document.count({ where: { tripId: trip.id } })).toBe(1);
    expect((await upload(1)).status).toBe(404);
    expect((await upload(1, randomUUID())).status).toBe(404);
  });

  it('applies an action once when it is repeated directly, at the same time and through offline sync', async () => {
    const trip = await newTrip();
    const event = { eventType: 'ARRIVED_AT_STOP', location: 'Trichy', clientOperationId: randomUUID() };
    const direct = await Promise.all([1, 2, 3].map(() => post(`/api/driver/trips/${trip.id}/events`, event, as(0))));
    expect(direct.map(r => r.status)).toEqual([201, 201, 201]);
    const sync = await must('/api/driver/sync/batch', { operations: [{ clientOperationId: event.clientOperationId, operationType: 'TRIP_EVENT', tripId: trip.id, payload: event }] }, as(0));
    expect(sync.results[0]).toMatchObject({ status: 'APPLIED', entityId: direct[0].body.id });
    expect(await a.db.trackingEvent.count({ where: { tripId: trip.id } })).toBe(1);

    const loading = await newTrip('LOADING');
    const bad = await post(`/api/driver/trips/${loading.id}/loading-ack`, { items: [], clientOperationId: randomUUID() }, as(0));
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('items');
  });

  it('does not move the live position back when an older offline event arrives late', async () => {
    const trip = await newTrip();
    const now = Date.now();
    await must(`/api/driver/trips/${trip.id}/locations/batch`, { points: [{ clientEventId: randomUUID(), latitude: 10.5, longitude: 78.7, accuracyMeters: 10, recordedAt: new Date(now - 60_000).toISOString() }] }, as(0));
    await must(`/api/driver/trips/${trip.id}/events`, { eventType: 'ARRIVED_AT_STOP', location: 'Old stop', latitude: 9.9, longitude: 78.1, deviceTimestamp: new Date(now - 1800_000).toISOString() }, as(0));
    const row = await a.db.trip.findUniqueOrThrow({ where: { id: trip.id } });
    expect(Number(row.lastLatitude)).toBe(10.5);
    expect(row.lastReportedAt!.getTime()).toBe(now - 60_000);
    expect(await a.db.trackingEvent.count({ where: { tripId: trip.id, location: 'Old stop' } })).toBe(1);
  });
});
