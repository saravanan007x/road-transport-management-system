import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from './module';
import { Db } from './db';
import { clearDriverLoginLockouts } from './driver-app';
import { SafeExceptionFilter } from './logger';

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const describeDb = hasTestDb ? describe : describe.skip;

describeDb('Phase 7 Driver Mobile Application (Modules 26-35) PostgreSQL Integration', () => {
  let app: INestApplication;
  let db: Db;
  let ownerA: ReturnType<typeof request.agent>;
  let ownerB: ReturnType<typeof request.agent>;

  const suffix = `p7drv_${Date.now().toString(36)}`;
  const adminPwd = 'AdminPassword#2026!';
  const driverPwd = 'DriverSecure#2026!';

  let branchA = '';
  let branchB = '';
  let customerA = '';
  let vehicleA1 = '';
  let vehicleA2 = '';
  let driverA1Id = '';
  let driverA2Id = '';
  let bookingA1 = '';
  let cnA1 = '';
  let tripA1Id = '';
  let tripA2Id = '';
  let tripA1LegId = '';
  let driverA1Phone = '';
  let driverA1Email = '';
  let driverA1Token = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || 'b1c2d3e4f5a69788796a5b4c3d2e1f0a1b2c3d4e5f60718293a4b5c6d7e8f902';
    process.env.NODE_ENV = 'test';
    clearDriverLoginLockouts();

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new SafeExceptionFilter());
    await app.init();
    db = app.get(Db);

    ownerA = request.agent(app.getHttpServer());
    ownerB = request.agent(app.getHttpServer());

    await ownerA.post('/api/auth/onboard').send({
      companyName: `P7 Fleet Co A ${suffix}`, address: 'Chakan, Pune', phone: '9876507701',
      companyEmail: `p7a-${suffix}@example.test`, ownerName: 'Owner A', ownerEmail: `p7a-${suffix}@example.test`, password: adminPwd
    }).expect(201);
    await ownerA.post('/api/auth/login').send({ email: `p7a-${suffix}@example.test`, password: adminPwd }).expect(200);

    await ownerB.post('/api/auth/onboard').send({
      companyName: `P7 Fleet Co B ${suffix}`, address: 'Delhi', phone: '9876507702',
      companyEmail: `p7b-${suffix}@example.test`, ownerName: 'Owner B', ownerEmail: `p7b-${suffix}@example.test`, password: adminPwd
    }).expect(201);
    await ownerB.post('/api/auth/login').send({ email: `p7b-${suffix}@example.test`, password: adminPwd }).expect(200);

    branchA = (await ownerA.post('/api/branches').send({ code: 'PNQ', name: 'Pune HQ', address: 'Chakan', city: 'Pune', state: 'MH', pinCode: '411001' }).expect(201)).body.id;
    branchB = (await ownerB.post('/api/branches').send({ code: 'DEL', name: 'Delhi HQ', address: 'Okhla', city: 'Delhi', state: 'DL', pinCode: '110020' }).expect(201)).body.id;

    customerA = (await ownerA.post('/api/customers').send({ branchId: branchA, code: 'P7C1', legalName: 'Kalyani Auto Ltd', displayName: 'Kalyani Auto', category: 'Manufacturer' }).expect(201)).body.id;
    vehicleA1 = (await ownerA.post('/api/vehicles').send({ branchId: branchA, registrationNumber: `MH12D7${suffix.slice(-3).toUpperCase()}1`, vehicleType: '32FT', ownershipType: 'OWNED', loadCapacity: '15000', odometer: 32000 }).expect(201)).body.id;
    vehicleA2 = (await ownerA.post('/api/vehicles').send({ branchId: branchA, registrationNumber: `MH12D7${suffix.slice(-3).toUpperCase()}2`, vehicleType: '19FT', ownershipType: 'OWNED', loadCapacity: '9000', odometer: 18000 }).expect(201)).body.id;

    driverA1Phone = `9822${Math.floor(100000 + Math.random() * 899999)}`;
    driverA1Id = (await ownerA.post('/api/drivers').send({ branchId: branchA, vehicleId: vehicleA1, code: 'D7-01', name: 'Murugan S', phone: driverA1Phone, employmentType: 'EMPLOYEE', licenceNumber: `TN01P7${suffix.slice(-4)}1`, licenceExpiry: '2029-12-31T00:00:00.000Z' }).expect(201)).body.id;
    driverA2Id = (await ownerA.post('/api/drivers').send({ branchId: branchA, vehicleId: vehicleA2, code: 'D7-02', name: 'Karthik R', phone: '9822998877', employmentType: 'EMPLOYEE', licenceNumber: `TN01P7${suffix.slice(-4)}2`, licenceExpiry: '2029-12-31T00:00:00.000Z' }).expect(201)).body.id;

    bookingA1 = (await ownerA.post('/api/bookings').send({ branchId: branchA, customerId: customerA, serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Chakan Plant', pickupCity: 'Pune', deliveryAddress: 'Sriperumbudur', deliveryCity: 'Chennai', totalPackages: 10, actualWeight: '5000', chargeableWeight: '5000', baseFreight: '48000' }).expect(201)).body.id;
    await ownerA.patch(`/api/bookings/${bookingA1}/status`).send({ status: 'CONFIRMED' }).expect(200);
    cnA1 = (await ownerA.post('/api/consignments').send({ bookingId: bookingA1, consignorName: 'Kalyani Auto', consignorAddress: 'Chakan', consigneeName: 'Chennai Plant', consigneeAddress: 'Sriperumbudur', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Chennai', destinationAddress: 'Sriperumbudur', goodsDescription: 'Forgings', packageCount: 10, actualWeight: '5000', chargeableWeight: '5000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '48000' }).expect(201)).body.id;

    const b2 = (await ownerA.post('/api/bookings').send({ branchId: branchA, customerId: customerA, serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Bhiwandi', deliveryCity: 'Mumbai', totalPackages: 5, actualWeight: '2000', chargeableWeight: '2000', baseFreight: '15000' }).expect(201)).body.id;
    await ownerA.patch(`/api/bookings/${b2}/status`).send({ status: 'CONFIRMED' }).expect(200);
    const cnA2 = (await ownerA.post('/api/consignments').send({ bookingId: b2, consignorName: 'Kalyani Auto', consignorAddress: 'Chakan', consigneeName: 'Mumbai Hub', consigneeAddress: 'Bhiwandi', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi', goodsDescription: 'Spares', packageCount: 5, actualWeight: '2000', chargeableWeight: '2000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '15000' }).expect(201)).body.id;

    const dep = new Date(Date.now() + 3600000).toISOString();
    const arr = new Date(Date.now() + 36 * 3600000).toISOString();
    tripA1Id = (await ownerA.post('/api/trips').send({ branchId: branchA, tripType: 'FTL', serviceMode: 'OWNED', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Chennai', destinationAddress: 'Sriperumbudur', plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: vehicleA1, driverId: driverA1Id, consignments: [{ consignmentId: cnA1 }] }).expect(201)).body.id;
    tripA2Id = (await ownerA.post('/api/trips').send({ branchId: branchA, tripType: 'FTL', serviceMode: 'OWNED', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi', plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: vehicleA2, driverId: driverA2Id, consignments: [{ consignmentId: cnA2 }] }).expect(201)).body.id;

    const td = (await ownerA.get(`/api/trips/${tripA1Id}`).expect(200)).body;
    tripA1LegId = td.consignments[0].id;
  }, 30000);

  afterAll(async () => {
    await app?.close();
  });

  it('Module 26 & Security: admin activates driver, driver activates & logs in by mobile number, rotates token, requests profile correction, and is blocked from admin & other-driver APIs', async () => {
    // 1. Admin activates Driver A1 mobile account
    const act = (await ownerA.post(`/api/admin/driver-app/drivers/${driverA1Id}/activate`).send({ preferredLanguage: 'ta' }).expect(201)).body;
    expect(act.activationToken).toBeTruthy();
    driverA1Email = act.email;

    // Cross-tenant admin cannot activate Driver A1
    await ownerB.post(`/api/admin/driver-app/drivers/${driverA1Id}/activate`).send({}).expect(404);

    // 2. Driver completes self-activation with 12+ char password
    await request(app.getHttpServer()).post('/api/driver/auth/activate').send({ token: act.activationToken, password: driverPwd }).expect(200);

    // 3. Driver logs in via mobile number
    const login = (await request(app.getHttpServer()).post('/api/driver/auth/login').send({
      identifier: driverA1Phone, password: driverPwd, deviceId: 'pixel-driver-01', deviceName: 'Redmi Note 13', platform: 'android', appVersion: '1.0.0'
    }).expect(200)).body;
    expect(login.accessToken).toBeTruthy();
    expect(login.driver.id).toBe(driverA1Id);
    const oldToken = login.accessToken as string;

    // 4. Token rotation invalidates prior bearer token
    const refreshed = (await request(app.getHttpServer()).post('/api/driver/auth/refresh').set('Authorization', `Bearer ${oldToken}`).expect(200)).body;
    driverA1Token = refreshed.accessToken;
    await request(app.getHttpServer()).get('/api/driver/profile').set('Authorization', `Bearer ${oldToken}`).expect(401);

    // 5. Register push token & update language
    await request(app.getHttpServer()).post('/api/driver/devices/register').set('Authorization', `Bearer ${driverA1Token}`).send({
      deviceId: 'pixel-driver-01', deviceName: 'Redmi Note 13', platform: 'android', appVersion: '1.0.0', pushToken: 'ExponentPushToken[test123]', pushProvider: 'EXPO'
    }).expect(201);
    await request(app.getHttpServer()).patch('/api/driver/profile/language').set('Authorization', `Bearer ${driverA1Token}`).send({ preferredLanguage: 'ta' }).expect(200);

    // 6. Profile correction request does NOT overwrite master Driver record until office approves
    const corr = (await request(app.getHttpServer()).post('/api/driver/profile/correction-requests').set('Authorization', `Bearer ${driverA1Token}`).send({
      fieldName: 'emergencyContact', requestedValue: '9840011223', reason: 'Updated family number'
    }).expect(201)).body;
    const beforeDriver = await db.driver.findUnique({ where: { id: driverA1Id } });
    expect(beforeDriver?.emergencyContact).not.toBe('9840011223');
    await ownerA.patch(`/api/admin/driver-app/correction-requests/${corr.id}`).send({ status: 'APPROVED', reviewNotes: 'Verified with driver' }).expect(200);
    const afterDriver = await db.driver.findUnique({ where: { id: driverA1Id } });
    expect(afterDriver?.emergencyContact).toBe('9840011223');

    // 7. Strict least-privilege: Driver CANNOT access ANY admin, finance, rate, or other-driver endpoints
    for (const forbiddenPath of ['/api/customers', '/api/rate-cards', '/api/invoices', '/api/ledger/trial-balance', '/api/vendor-bills', '/api/analytics/dashboard', '/api/admin/driver-app/overview']) {
      await request(app.getHttpServer()).get(forbiddenPath).set('Authorization', `Bearer ${driverA1Token}`).expect(403);
    }
    // Driver A1 CANNOT view Driver A2's trip
    await request(app.getHttpServer()).get(`/api/driver/trips/${tripA2Id}`).set('Authorization', `Bearer ${driverA1Token}`).expect(404);
  });

  it('Modules 27–35: full trip ack, dispatch guard, GPS batch & Control Tower stale/source indicators, partial/complete delivery, POD upload, fuel expense, advance request, incident, offline sync batch, and remote revocation', async () => {
    // 1. Dashboard & Trip detail never expose confidential freight pricing
    const dash = (await request(app.getHttpServer()).get('/api/driver/dashboard').set('Authorization', `Bearer ${driverA1Token}`).expect(200)).body;
    expect(dash.hasAssignedTrips).toBe(true);
    const detail = (await request(app.getHttpServer()).get(`/api/driver/trips/${tripA1Id}`).set('Authorization', `Bearer ${driverA1Token}`).expect(200)).body;
    expect(detail.tripNumber).toBeTruthy();
    expect(JSON.stringify(detail)).not.toContain('48000');

    // 2. Assignment acknowledgement & rejection reason validation
    await request(app.getHttpServer()).post(`/api/driver/trips/${tripA1Id}/acknowledge`).set('Authorization', `Bearer ${driverA1Token}`).send({ status: 'REJECTED' }).expect(400);
    await request(app.getHttpServer()).post(`/api/driver/trips/${tripA1Id}/acknowledge`).set('Authorization', `Bearer ${driverA1Token}`).send({ status: 'ACCEPTED', clientOperationId: `ack-${suffix}` }).expect(201);

    // 3. Driver cannot bypass office dispatch approval
    await request(app.getHttpServer()).post(`/api/driver/trips/${tripA1Id}/events`).set('Authorization', `Bearer ${driverA1Token}`).send({ eventType: 'JOURNEY_STARTED', location: 'Chakan Gate' }).expect(400);

    // Driver submits loading acknowledgement (does not bypass office dispatch)
    await request(app.getHttpServer()).post(`/api/driver/trips/${tripA1Id}/loading-ack`).set('Authorization', `Bearer ${driverA1Token}`).send({
      sealNumber: 'SEAL-778', items: [{ tripConsignmentId: tripA1LegId, observedPackages: 10 }]
    }).expect(201);

    // Office completes loading, checklist, and dispatches trip
    await ownerA.post(`/api/trips/${tripA1Id}/loading`).send({ loadingSupervisor: 'Office Sup', vehicleInspectionPassed: true, items: [{ tripConsignmentId: tripA1LegId, loadedPackages: 10, loadedWeightKg: '5000' }] }).expect(201);
    await ownerA.post(`/api/trips/${tripA1Id}/checklist`).send({ items: [{ code: 'DOC', label: 'Docs verified', mandatory: true, checked: true }] }).expect(201);
    await ownerA.post(`/api/trips/${tripA1Id}/dispatch`).send({ dispatchOdometer: 32050 }).expect(201);

    // 4. Driver starts journey & sends GPS batch (including offline buffered & duplicate eventId)
    await request(app.getHttpServer()).post(`/api/driver/trips/${tripA1Id}/events`).set('Authorization', `Bearer ${driverA1Token}`).send({
      eventType: 'JOURNEY_STARTED', location: 'NH48 Pune Bypass', latitude: 18.5204, longitude: 73.8567, accuracyMeters: 12.5
    }).expect(201);

    const oldTime = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    const freshTime = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const gpsRes = (await request(app.getHttpServer()).post(`/api/driver/trips/${tripA1Id}/locations/batch`).set('Authorization', `Bearer ${driverA1Token}`).send({
      points: [
        { clientEventId: `gps-1-${suffix}`, latitude: 17.6805, longitude: 74.0183, accuracyMeters: 18, speedKmh: 58, recordedAt: oldTime, isOfflineBuffered: true },
        { clientEventId: `gps-2-${suffix}`, latitude: 16.7050, longitude: 74.2433, accuracyMeters: 9.5, speedKmh: 62, recordedAt: freshTime, isOfflineBuffered: false }
      ]
    }).expect(201)).body;
    expect(gpsRes.accepted).toBe(2);
    // Duplicate replay deduplicated cleanly
    const gpsDup = (await request(app.getHttpServer()).post(`/api/driver/trips/${tripA1Id}/locations/batch`).set('Authorization', `Bearer ${driverA1Token}`).send({
      points: [{ clientEventId: `gps-2-${suffix}`, latitude: 16.7050, longitude: 74.2433, accuracyMeters: 9.5, recordedAt: freshTime, isOfflineBuffered: false }]
    }).expect(201)).body;
    expect(gpsDup.duplicates).toBe(1);

    // Verify Admin Control Tower exposes DRIVER_APP_GPS location with accuracy and stale indicator
    const ct = (await ownerA.get('/api/tracking/control-tower').expect(200)).body;
    const ctTrip = ct.activeTrips.find((t: any) => t.id === tripA1Id);
    expect(ctTrip.driverAppLocation.source).toBe('DRIVER_APP_GPS');
    expect(ctTrip.driverAppLocation.accuracyMeters).toBe(9.5);
    expect(ctTrip.driverAppLocation.isStale).toBe(false);

    // 5. Partial + Complete Delivery with backend quantity over-delivery protection + POD Upload (NEVER auto-VERIFIED)
    await request(app.getHttpServer()).post(`/api/driver/trips/${tripA1Id}/deliveries`).set('Authorization', `Bearer ${driverA1Token}`).send({
      tripConsignmentId: tripA1LegId, outcome: 'COMPLETE', attemptedPackages: 15, acceptedPackages: 15, deliveredWeightKg: '7500', recipientName: 'Too Many'
    }).expect(400);

    const del1 = (await request(app.getHttpServer()).post(`/api/driver/trips/${tripA1Id}/deliveries`).set('Authorization', `Bearer ${driverA1Token}`).send({
      tripConsignmentId: tripA1LegId, outcome: 'PARTIAL', attemptedPackages: 6, acceptedPackages: 6, deliveredWeightKg: '3000', recipientName: 'Ramesh Dock A', signatureData: 'svg-stroke-demo'
    }).expect(201)).body;
    expect(del1.podStatus).toBe('PENDING_UPLOAD');

    const podUp = (await request(app.getHttpServer())
      .post('/api/driver/documents')
      .set('Authorization', `Bearer ${driverA1Token}`)
      .field('kind', 'delivery')
      .field('recordId', del1.id)
      .field('type', 'SIGNED_LR_POD')
      .attach('file', Buffer.from('%PDF-1.4\n%Signed POD\n%%EOF'), { filename: 'signed-pod.pdf', contentType: 'application/pdf' })
      .expect(201)).body;
    expect(podUp.verificationStatus).toBe('PENDING_VERIFICATION');

    const delCheck = await db.deliveryRecord.findUnique({ where: { id: del1.id } });
    expect(delCheck?.podStatus).toBe('SUBMITTED'); // Must NOT auto-approve to VERIFIED!

    // 6. Durable Offline Sync Batch: Expense + Advance Request + Incident + Duplicate replay check
    const batch1 = (await request(app.getHttpServer()).post('/api/driver/sync/batch').set('Authorization', `Bearer ${driverA1Token}`).send({
      operations: [
        { clientOperationId: `sync-exp-${suffix}`, operationType: 'EXPENSE_SUBMIT', payload: { tripId: tripA1Id, category: 'DIESEL', paidBy: 'DRIVER', quantity: '50', unitPrice: '94', odometerReading: 32500, fuelStation: 'IOCL Kolhapur', receiptRef: `IOCL-${suffix}` } },
        { clientOperationId: `sync-adv-${suffix}`, operationType: 'ADVANCE_REQUEST', payload: { tripId: tripA1Id, requestedAmount: '4000', paymentMethod: 'UPI', notes: 'Highway diesel & toll' } },
        { clientOperationId: `sync-inc-${suffix}`, operationType: 'INCIDENT_REPORT', payload: { tripId: tripA1Id, category: 'DELAY', severity: 'MEDIUM', location: 'Belgaum Toll', description: 'Heavy monsoon traffic congestion' } }
      ]
    }).expect(201)).body;
    expect(batch1.results.every((r: any) => r.status === 'APPLIED')).toBe(true);

    // Replaying exact same offline batch MUST return DUPLICATE without creating duplicate rows
    const batch2 = (await request(app.getHttpServer()).post('/api/driver/sync/batch').set('Authorization', `Bearer ${driverA1Token}`).send({
      operations: [
        { clientOperationId: `sync-exp-${suffix}`, operationType: 'EXPENSE_SUBMIT', payload: { tripId: tripA1Id, category: 'DIESEL', paidBy: 'DRIVER', quantity: '50', unitPrice: '94', receiptRef: `IOCL-${suffix}` } }
      ]
    }).expect(201)).body;
    expect(batch2.results[0].status).toBe('DUPLICATE');

    // Verify submitted expense is SUBMITTED (not APPROVED) and advance is REQUESTED (not DISBURSED)
    const expList = (await request(app.getHttpServer()).get('/api/driver/expenses').set('Authorization', `Bearer ${driverA1Token}`).expect(200)).body;
    expect(expList.items[0].status).toBe('SUBMITTED');
    const fin = (await request(app.getHttpServer()).get('/api/driver/finance').set('Authorization', `Bearer ${driverA1Token}`).expect(200)).body;
    expect(fin.advances[0].status).toBe('REQUESTED');

    // 7. Admin Driver Overview shows lastSyncAt & active session, and remote deactivation immediately revokes bearer token
    const overview = (await ownerA.get('/api/admin/driver-app/overview').expect(200)).body;
    expect(overview.summary.mobileEnabledDrivers).toBeGreaterThanOrEqual(1);
    expect(overview.drivers.find((d: any) => d.id === driverA1Id)?.lastSyncAt).toBeTruthy();

    await ownerA.patch(`/api/admin/driver-app/drivers/${driverA1Id}/deactivate`).expect(200);
    await request(app.getHttpServer()).get('/api/driver/dashboard').set('Authorization', `Bearer ${driverA1Token}`).expect(401);
  });
});
