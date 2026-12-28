import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { ApiInstance, TEST_PASSWORD, TestTenant, call, createTenant, startApiInstance } from './testTenant';

const MIN = 60_000;
let a: ApiInstance;
let b: ApiInstance;
let t: TestTenant;
let vehicleId = '';
const drivers: Array<{ id: string; token: string }> = [];

const point = (at: number, extra: object = {}) => ({ clientEventId: randomUUID(), latitude: 9.92, longitude: 78.11, accuracyMeters: 10, recordedAt: new Date(at).toISOString(), ...extra });
const send = async (tripId: string, points: object[], driver = 0, api = a) => {
  const r = await call(api.url, 'POST', `/api/driver/trips/${tripId}/locations/batch`, { bearer: drivers[driver].token, body: { points } });
  if (r.status !== 201) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const reasons = (body: any) => body.rejected.map((r: any) => r.reason);

async function newTrip(minutesAgo: number, extra: object = {}) {
  const departed = new Date(Date.now() - minutesAgo * MIN);
  const trip = await a.db.trip.create({
    data: {
      companyId: t.companyId, branchId: t.branchId, tripNumber: `G-${randomUUID().slice(0, 8)}`, status: 'IN_TRANSIT', originCity: 'Madurai', originAddress: 'Demo yard',
      destinationCity: 'Chennai', destinationAddress: 'Demo hub', plannedDepartureAt: departed, plannedArrivalAt: new Date(Date.now() + 86400000), actualDepartureAt: departed, vehicleId, driverId: drivers[0].id, ...extra
    }
  });
  await a.db.tripDriverAssignment.create({ data: { companyId: t.companyId, tripId: trip.id, driverId: drivers[0].id, assignedAt: departed } });
  return trip;
}
const complete = async (tripId: string, at: number) => {
  await a.db.trip.update({ where: { id: tripId }, data: { status: 'COMPLETED', completedAt: new Date(at) } });
  await a.db.tripDriverAssignment.updateMany({ where: { tripId, isActive: true }, data: { isActive: false, endedAt: new Date(at) } });
};

describe('Phase 9.2 driver GPS ingestion', () => {
  beforeAll(async () => {
    [a, b] = [await startApiInstance(), await startApiInstance()];
    t = await createTenant(a, 'p92gps');
    const post = async (path: string, body: object, cookie: string | undefined = t.cookie) => {
      const r = await call(a.url, 'POST', path, { cookie, body });
      if (r.status >= 300) throw new Error(`${path} ${r.status} ${JSON.stringify(r.body)}`);
      return r.body;
    };
    vehicleId = (await post('/api/vehicles', { branchId: t.branchId, registrationNumber: `TN58${t.suffix.slice(0, 6).toUpperCase()}`, vehicleType: '19FT', loadCapacity: '10000', ownershipType: 'OWNED' })).id;
    for (const n of [1, 2]) {
      const phone = `98${Math.floor(10000000 + Math.random() * 89999999)}`;
      const id = (await post('/api/drivers', { branchId: t.branchId, code: `G${n}`, name: `Demo Driver ${n}`, phone, employmentType: 'EMPLOYEE', licenceNumber: `G${n}-${t.suffix}`, licenceExpiry: '2029-12-31T00:00:00.000Z' })).id;
      const { activationToken } = await post(`/api/admin/driver-app/drivers/${id}/activate`, {});
      await post('/api/driver/auth/activate', { token: activationToken, password: TEST_PASSWORD });
      const login = await post('/api/driver/auth/login', { identifier: phone, password: TEST_PASSWORD, deviceId: `demo-${n}`, platform: 'android' });
      drivers.push({ id, token: login.accessToken });
    }
  });
  afterAll(async () => { await Promise.all([a.app.close(), b.app.close()]); });

  it('answers for every point, so one bad reading does not cost the batch', async () => {
    const trip = await newTrip(60);
    const good = point(Date.now() - MIN);
    const r = await send(trip.id, [good, point(Date.now(), { latitude: 400 }), point(Date.now() + 60 * MIN)]);
    expect(r).toMatchObject({ insertedIds: [good.clientEventId], trackingAllowed: true });
    expect(reasons(r)).toEqual(['INVALID', 'FUTURE_TIMESTAMP']);
  });

  it('stores a batch once when it is sent twice at the same time, and never moves the live position backwards', async () => {
    const trip = await newTrip(60);
    const points = [point(Date.now() - MIN, { latitude: 10.5 }), point(Date.now() - 30 * MIN, { latitude: 9.5 })];
    const replies = await Promise.all([send(trip.id, points), send(trip.id, points, 0, b)]);
    for (const r of replies) expect(r.insertedIds.length + r.duplicateIds.length).toBe(2);
    expect(await a.db.driverLocationObservation.count({ where: { tripId: trip.id } })).toBe(2);
    await send(trip.id, [point(Date.now() - 20 * MIN, { latitude: 9.7 })]);
    expect(Number((await a.db.trip.findUniqueOrThrow({ where: { id: trip.id } })).lastLatitude)).toBe(10.5);
  });

  it('accepts points recorded before completion that arrive late, and refuses later movement', async () => {
    const trip = await newTrip(180);
    await complete(trip.id, Date.now() - 60 * MIN);
    const during = point(Date.now() - 90 * MIN);
    const r = await send(trip.id, [during, point(Date.now() - 30 * MIN)]);
    expect(r).toMatchObject({ insertedIds: [during.clientEventId], trackingAllowed: false, trackingEndedReason: 'TRIP_NOT_ACTIVE' });
    expect(reasons(r)).toEqual(['OUTSIDE_TRIP']);
    expect((await a.db.trip.findUniqueOrThrow({ where: { id: trip.id } })).lastLatitude).toBeNull();
  });

  it('keeps each driver to their own part of a reassigned trip', async () => {
    const trip = await newTrip(180);
    const handover = new Date(Date.now() - 60 * MIN);
    await a.db.tripDriverAssignment.updateMany({ where: { tripId: trip.id }, data: { isActive: false, endedAt: handover } });
    await a.db.tripDriverAssignment.create({ data: { companyId: t.companyId, tripId: trip.id, driverId: drivers[1].id, assignedAt: handover } });
    await a.db.trip.update({ where: { id: trip.id }, data: { driverId: drivers[1].id } });

    const before = point(Date.now() - 90 * MIN);
    const first = await send(trip.id, [before, point(Date.now() - 10 * MIN)]);
    expect(first).toMatchObject({ insertedIds: [before.clientEventId], trackingAllowed: false, trackingEndedReason: 'NOT_ASSIGNED' });
    expect(reasons(first)).toEqual(['OUTSIDE_TRIP']);
    expect(await send(trip.id, [point(Date.now() - MIN)], 1)).toMatchObject({ accepted: 1, trackingAllowed: true });
  });

  it('gives the same answer for a trip of another driver and one that does not exist', async () => {
    const trip = await newTrip(60);
    for (const id of [trip.id, randomUUID()]) {
      const r = await send(id, [point(Date.now())], 1);
      expect(r).toMatchObject({ accepted: 0, trackingAllowed: false, trackingEndedReason: 'NOT_ASSIGNED' });
      expect(reasons(r)).toEqual(['NOT_ASSIGNED']);
    }
    expect(await a.db.driverLocationObservation.count({ where: { tripId: trip.id } })).toBe(0);
  });

  it('accepts nothing before dispatch, and answers an empty authorization check', async () => {
    const planned = await newTrip(60, { status: 'PLANNED', actualDepartureAt: null });
    expect(reasons(await send(planned.id, [point(Date.now())]))).toEqual(['OUTSIDE_TRIP']);
    expect(await send(planned.id, [])).toMatchObject({ trackingAllowed: false });
    expect(await send((await newTrip(5)).id, [])).toMatchObject({ accepted: 0, trackingAllowed: true });
  });

  it('applies an offline expense and advance once when the same sync batch arrives twice at once', async () => {
    const trip = await newTrip(60);
    const op = (operationType: string, payload: object) => ({ clientOperationId: randomUUID(), operationType, tripId: trip.id, deviceTimestamp: new Date().toISOString(), payload });
    const operations = [
      op('EXPENSE_SUBMIT', { tripId: trip.id, category: 'TOLL', totalAmount: '250', expenseDate: new Date().toISOString() }),
      op('ADVANCE_REQUEST', { tripId: trip.id, requestedAmount: '1500', purpose: 'Demo advance' })
    ];
    const sync = (api: ApiInstance) => call(api.url, 'POST', '/api/driver/sync/batch', { bearer: drivers[0].token, body: { operations } });
    const replies = [...await Promise.all([sync(a), sync(b), sync(a)]), await sync(b)];
    expect(replies.filter(r => r.status >= 500)).toEqual([]);
    expect(replies[3].body.results.map((r: any) => r.status)).toEqual(['DUPLICATE', 'DUPLICATE']);
    expect(await a.db.tripExpense.count({ where: { tripId: trip.id } })).toBe(1);
    expect(await a.db.driverAdvance.count({ where: { tripId: trip.id } })).toBe(1);
  });
});
