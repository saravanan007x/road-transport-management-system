import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { AppModule } from './module';

const testUrl = process.env.TEST_DATABASE_URL || '';
const suffix = randomUUID().slice(0, 8);
const password = 'Test-only-password-123!';

let app: INestApplication;
let db: PrismaClient;
let ownerA: ReturnType<typeof request.agent>;
let ownerB: ReturnType<typeof request.agent>;
let loaderA: ReturnType<typeof request.agent>;
let trackerA: ReturnType<typeof request.agent>;

let companyA = '';
let companyB = '';
let branchA = '';
let customerA = '';
let transporterA = '';
let ownedVeh1 = '';
let ownedVeh2 = '';
let hiredVeh = '';
let expiredDocVeh = '';
let driver1 = '';
let driver2 = '';
let expiredDriver = '';
let booking1 = '';
let booking2 = '';
let cn1 = '';
let cn2 = '';
let cn3 = '';
let lr1 = '';

async function cleanupCompany(companyId: string) {
  if (!companyId) return;
  const customers = await db.customer.findMany({ where: { companyId }, select: { id: true } });
  const users = await db.user.findMany({ where: { companyId }, select: { id: true } });
  await db.idempotencyKey.deleteMany({ where: { companyId } });
  await db.document.deleteMany({ where: { companyId } });
  await db.returnMovement.deleteMany({ where: { companyId } });
  await db.operationalIncident.deleteMany({ where: { companyId } });
  await db.deliveryRecord.deleteMany({ where: { companyId } });
  await db.trackingEvent.deleteMany({ where: { companyId } });
  await db.trackingIntegration.deleteMany({ where: { companyId } });
  await db.tripChallan.deleteMany({ where: { companyId } });
  await db.tripConsignment.deleteMany({ where: { companyId } });
  await db.tripVehicleAssignment.deleteMany({ where: { companyId } });
  await db.tripDriverAssignment.deleteMany({ where: { companyId } });
  await db.trip.deleteMany({ where: { companyId } });
  await db.recordActivity.deleteMany({ where: { companyId } });
  await db.lorryReceipt.deleteMany({ where: { companyId } });
  await db.consignment.deleteMany({ where: { companyId } });
  await db.booking.deleteMany({ where: { companyId } });
  await db.quotation.deleteMany({ where: { companyId } });
  await db.enquiry.deleteMany({ where: { companyId } });
  await db.freightContract.deleteMany({ where: { companyId } });
  await db.freightRateCard.deleteMany({ where: { companyId } });
  await db.documentSequence.deleteMany({ where: { companyId } });
  await db.customerContact.deleteMany({ where: { customerId: { in: customers.map(x => x.id) } } });
  await db.customerAddress.deleteMany({ where: { customerId: { in: customers.map(x => x.id) } } });
  await db.userBranch.deleteMany({ where: { userId: { in: users.map(x => x.id) } } });
  await db.session.deleteMany({ where: { companyId } });
  await db.passwordReset.deleteMany({ where: { companyId } });
  await db.auditEvent.deleteMany({ where: { companyId } });
  await db.driver.deleteMany({ where: { companyId } });
  await db.vehicle.deleteMany({ where: { companyId } });
  await db.transporter.deleteMany({ where: { companyId } });
  await db.customer.deleteMany({ where: { companyId } });
  await db.masterRecord.deleteMany({ where: { companyId } });
  await db.branch.deleteMany({ where: { companyId } });
  await db.user.deleteMany({ where: { companyId } });
  await db.role.deleteMany({ where: { companyId } });
  await db.company.delete({ where: { id: companyId } });
}

describe.sequential('Phase 3 Transportation Operations PostgreSQL API integration', () => {
  beforeAll(async () => {
    const parsed = new URL(testUrl);
    if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55432' || parsed.pathname !== '/webd3_transport_test' || process.env.DATABASE_URL !== testUrl) {
      throw new Error('Integration tests require isolated webd3_transport_test on 127.0.0.1:55432');
    }
    db = new PrismaClient();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();

    ownerA = request.agent(app.getHttpServer());
    ownerB = request.agent(app.getHttpServer());
    loaderA = request.agent(app.getHttpServer());
    trackerA = request.agent(app.getHttpServer());

    const onboard = (name: string) =>
      request(app.getHttpServer()).post('/api/auth/onboard').send({
        companyName: name,
        address: 'Transport Nagar, Pune',
        phone: '9876500000',
        companyEmail: `${name.toLowerCase().replaceAll(' ', '')}@example.test`,
        ownerName: 'Owner',
        ownerEmail: `owner-${name.toLowerCase().replaceAll(' ', '')}@example.test`,
        password
      });
    companyA = (await onboard('P3 Co A ' + suffix).expect(201)).body.companyId;
    companyB = (await onboard('P3 Co B ' + suffix).expect(201)).body.companyId;
    await ownerA.post('/api/auth/login').send({ email: `owner-p3coa${suffix}@example.test`, password }).expect(200);
    await ownerB.post('/api/auth/login').send({ email: `owner-p3cob${suffix}@example.test`, password }).expect(200);

    branchA = (await ownerA.post('/api/branches').send({ code: 'PNQ', name: 'Pune Hub', address: 'Chakan', pinCode: '411001' }).expect(201)).body.id;
    customerA = (await ownerA.post('/api/customers').send({ branchId: branchA, code: 'C1', legalName: 'Bharat Auto Ltd', displayName: 'Bharat Auto', category: 'Manufacturer' }).expect(201)).body.id;
    transporterA = (await ownerA.post('/api/transporters').send({ branchId: branchA, code: 'TR1', category: 'Fleet operator', legalName: 'Deccan Fleet' }).expect(201)).body.id;

    // Create specialized Phase 3 role users (Loading Supervisor & Tracking Operator)
    const roles = (await ownerA.get('/api/roles').expect(200)).body;
    const loaderRole = roles.find((r: any) => r.name === 'Loading Supervisor');
    const trackerRole = roles.find((r: any) => r.name === 'Tracking Operator');
    await ownerA.post('/api/users').send({ name: 'Loader', email: `loader-${suffix}@example.test`, password, roleId: loaderRole.id, branchIds: [branchA] }).expect(201);
    await ownerA.post('/api/users').send({ name: 'Tracker', email: `tracker-${suffix}@example.test`, password, roleId: trackerRole.id, branchIds: [branchA] }).expect(201);
    await loaderA.post('/api/auth/login').send({ email: `loader-${suffix}@example.test`, password }).expect(200);
    await trackerA.post('/api/auth/login').send({ email: `tracker-${suffix}@example.test`, password }).expect(200);

    // Vehicles: owned (capacity 10000), backup owned (15000), hired (12000), and one with expired RC
    ownedVeh1 = (await ownerA.post('/api/vehicles').send({ branchId: branchA, registrationNumber: 'MH12P30001', vehicleType: '19FT', loadCapacity: '10000', ownershipType: 'OWNED' }).expect(201)).body.id;
    ownedVeh2 = (await ownerA.post('/api/vehicles').send({ branchId: branchA, registrationNumber: 'MH12P30002', vehicleType: '32FT', loadCapacity: '15000', ownershipType: 'OWNED' }).expect(201)).body.id;
    hiredVeh = (await ownerA.post('/api/vehicles').send({ branchId: branchA, transporterId: transporterA, registrationNumber: 'MH04P30003', vehicleType: '22FT', loadCapacity: '12000', ownershipType: 'HIRED' }).expect(201)).body.id;
    expiredDocVeh = (await ownerA.post('/api/vehicles').send({ branchId: branchA, registrationNumber: 'MH12P3EXP9', vehicleType: '19FT', loadCapacity: '10000', ownershipType: 'OWNED' }).expect(201)).body.id;
    await ownerA.post('/api/documents').field('kind', 'vehicle').field('recordId', expiredDocVeh).field('type', 'INSURANCE').field('expiryDate', '2020-01-01T00:00:00.000Z').attach('file', Buffer.from('%PDF-1.4\n%%EOF'), 'ins.pdf').expect(201);

    // Drivers: two valid, one with expired licence
    driver1 = (await ownerA.post('/api/drivers').send({ branchId: branchA, code: 'D1', name: 'Driver One', phone: '9876501111', employmentType: 'EMPLOYEE', licenceNumber: 'MH12DRV001', licenceExpiry: '2029-12-31T00:00:00.000Z' }).expect(201)).body.id;
    driver2 = (await ownerA.post('/api/drivers').send({ branchId: branchA, code: 'D2', name: 'Driver Two', phone: '9876502222', employmentType: 'TRANSPORTER', transporterId: transporterA, licenceNumber: 'MH12DRV002', licenceExpiry: '2029-12-31T00:00:00.000Z' }).expect(201)).body.id;
    expiredDriver = (await ownerA.post('/api/drivers').send({ branchId: branchA, code: 'DEXP', name: 'Expired Driver', phone: '9876503333', employmentType: 'EMPLOYEE', licenceNumber: 'MH12DRVEXP', licenceExpiry: '2021-01-01T00:00:00.000Z' }).expect(201)).body.id;

    // Two confirmed bookings & three consignments + draft LR
    booking1 = (await ownerA.post('/api/bookings').send({ branchId: branchA, customerId: customerA, serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Bhiwandi', deliveryCity: 'Mumbai', totalPackages: 10, actualWeight: '6000', chargeableWeight: '6000', baseFreight: '20000' }).expect(201)).body.id;
    booking2 = (await ownerA.post('/api/bookings').send({ branchId: branchA, customerId: customerA, serviceCategory: 'PTL', loadType: 'PTL', pickupAddress: 'Bhosari', pickupCity: 'Pune', deliveryAddress: 'Thane', deliveryCity: 'Mumbai', totalPackages: 8, actualWeight: '5000', chargeableWeight: '5000', baseFreight: '15000' }).expect(201)).body.id;
    await ownerA.patch(`/api/bookings/${booking1}/status`).send({ status: 'CONFIRMED' }).expect(200);
    await ownerA.patch(`/api/bookings/${booking2}/status`).send({ status: 'CONFIRMED' }).expect(200);

    cn1 = (await ownerA.post('/api/consignments').send({ bookingId: booking1, consignorName: 'Bharat Auto', consignorAddress: 'Chakan', consigneeName: 'Mumbai Plant', consigneeAddress: 'Bhiwandi', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi', goodsDescription: 'Axles', packageCount: 10, actualWeight: '6000', chargeableWeight: '6000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '20000' }).expect(201)).body.id;
    cn2 = (await ownerA.post('/api/consignments').send({ bookingId: booking2, consignorName: 'Bharat Auto', consignorAddress: 'Bhosari', consigneeName: 'Thane Depot', consigneeAddress: 'Thane', originCity: 'Pune', originAddress: 'Bhosari', destinationCity: 'Mumbai', destinationAddress: 'Thane', goodsDescription: 'Bearings', packageCount: 8, actualWeight: '5000', chargeableWeight: '5000', freightPaymentMode: 'TO_PAY', freightAmount: '15000' }).expect(201)).body.id;
    cn3 = (await ownerA.post('/api/consignments').send({ bookingId: booking2, consignorName: 'Bharat Auto', consignorAddress: 'Bhosari', consigneeName: 'Nashik Plant', consigneeAddress: 'Satpur', originCity: 'Pune', originAddress: 'Bhosari', destinationCity: 'Nashik', destinationAddress: 'Satpur', goodsDescription: 'Valves', packageCount: 4, actualWeight: '2000', chargeableWeight: '2000', freightPaymentMode: 'PAID', freightAmount: '8000' }).expect(201)).body.id;
    lr1 = (await ownerA.post('/api/lorry-receipts').send({ consignmentId: cn1 }).expect(201)).body.id;
  });

  afterAll(async () => {
    try {
      await cleanupCompany(companyA);
      await cleanupCompany(companyB);
    } finally {
      await app?.close();
      await db?.$disconnect();
    }
  });

  it('Module 13: validates capacity, expired docs/licence, concurrent double allocation, and supports consolidated PTL trips', async () => {
    const dep = new Date(Date.now() + 3600000).toISOString();
    const arr = new Date(Date.now() + 24 * 3600000).toISOString();

    // 1. Capacity violation: cn1 (6000kg) + cn2 (5000kg) = 11000kg > ownedVeh1 capacity (10000kg)
    await ownerA.post('/api/trips').send({
      branchId: branchA, tripType: 'PTL', serviceMode: 'OWNED',
      originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: ownedVeh1, driverId: driver1,
      consignments: [{ consignmentId: cn1 }, { consignmentId: cn2 }]
    }).expect(400);

    // 2. Expired vehicle document rejected (400) & expired driver licence rejected (400)
    await ownerA.post('/api/trips').send({
      branchId: branchA, tripType: 'FTL', serviceMode: 'OWNED',
      originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: expiredDocVeh, driverId: driver1,
      consignments: [{ consignmentId: cn1 }]
    }).expect(400);

    await ownerA.post('/api/trips').send({
      branchId: branchA, tripType: 'FTL', serviceMode: 'OWNED',
      originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: ownedVeh1, driverId: expiredDriver,
      consignments: [{ consignmentId: cn1 }]
    }).expect(400);

    // 3. Create two PLANNED trips with overlapping windows, then attempt concurrent allocation of the SAME vehicle
    const tA = (await ownerA.post('/api/trips').send({
      branchId: branchA, tripType: 'PTL', serviceMode: 'HIRED', transporterId: transporterA, agreedHireFreight: '18500',
      originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi',
      plannedDepartureAt: dep, plannedArrivalAt: arr,
      consignments: [{ consignmentId: cn1 }, { consignmentId: cn2 }]
    }).expect(201)).body;

    const tB = (await ownerA.post('/api/trips').send({
      branchId: branchA, tripType: 'FTL', serviceMode: 'OWNED',
      originCity: 'Pune', originAddress: 'Bhosari', destinationCity: 'Nashik', destinationAddress: 'Satpur',
      plannedDepartureAt: dep, plannedArrivalAt: arr,
      consignments: [{ consignmentId: cn3 }]
    }).expect(201)).body;

    // Concurrent allocation of hiredVeh (12000kg) to both tA and tB: exactly 1 succeeds (201) and 1 fails (409)
    const [r1, r2] = await Promise.all([
      ownerA.post(`/api/trips/${tA.id}/allocate`).send({ vehicleId: hiredVeh, driverId: driver2 }),
      ownerA.post(`/api/trips/${tB.id}/allocate`).send({ vehicleId: hiredVeh, driverId: driver1 })
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Cancel tB (pre-dispatch) and ensure tA has hiredVeh allocated (or reallocate tA cleanly)
    await ownerA.post(`/api/trips/${tB.id}/cancel`).send({ reason: 'Consolidating later' }).expect(201);
    const tADetail = (await ownerA.get(`/api/trips/${tA.id}`).expect(200)).body;
    if (!tADetail.vehicleId) {
      await ownerA.post(`/api/trips/${tA.id}/allocate`).send({ vehicleId: hiredVeh, driverId: driver2 }).expect(201);
    }

    // Cross-tenant isolation
    await ownerB.get(`/api/trips/${tA.id}`).expect(404);
  });

  it('Modules 14, 15, 16 & 17: loading, LR finalization, idempotent dispatch, GPS webhook, partial/complete delivery, POD verification, replacement, transfer, incident & return', async () => {
    const dep = new Date(Date.now() + 7200000).toISOString();
    const arr = new Date(Date.now() + 30 * 3600000).toISOString();

    // Find the active PTL trip created above
    const list = (await ownerA.get('/api/trips?status=VEHICLE_ALLOCATED').expect(200)).body.items;
    const tripId = list[0].id;
    const trip = (await ownerA.get(`/api/trips/${tripId}`).expect(200)).body;
    const leg1 = trip.consignments.find((l: any) => l.consignmentId === cn1);
    const leg2 = trip.consignments.find((l: any) => l.consignmentId === cn2);

    // Invalid dispatch before loading/checklist must fail (400)
    await ownerA.post(`/api/trips/${tripId}/dispatch`).send({ dispatchOdometer: 12000 }).expect(400);
    // Loading Supervisor lacks trips.dispatch (403)
    await loaderA.post(`/api/trips/${tripId}/dispatch`).send({ dispatchOdometer: 12000 }).expect(403);

    // Record loading (as Loading Supervisor)
    await loaderA.post(`/api/trips/${tripId}/loading`).send({
      loadingSupervisor: 'Mahesh',
      sealNumber: 'SEAL-991',
      vehicleInspectionPassed: true,
      items: [
        { tripConsignmentId: leg1.id, loadedPackages: 10, loadedWeightKg: '6000', customerInvoiceNumber: 'INV-101', ewayBillNumber: 'EWB111222333' },
        { tripConsignmentId: leg2.id, loadedPackages: 8, loadedWeightKg: '5000', customerInvoiceNumber: 'INV-102' }
      ]
    }).expect(201);

    // Complete mandatory checklist
    await loaderA.post(`/api/trips/${tripId}/checklist`).send({
      items: [
        { code: 'DRIVER_DOCS', label: 'Driver docs', mandatory: true, checked: true },
        { code: 'VEHICLE_DOCS', label: 'Vehicle docs', mandatory: true, checked: true }
      ]
    }).expect(201);

    // Finalize draft LR with allocated vehicle & driver (idempotent)
    const lrRes = (await ownerA.post(`/api/trips/${tripId}/issue-lrs`).set('Idempotency-Key', 'lr-key-1').expect(201)).body;
    expect(lrRes.issuedCount).toBe(1);
    const finalizedLr = (await ownerA.get(`/api/lorry-receipts/${lr1}`).expect(200)).body;
    expect(finalizedLr.status).toBe('ISSUED');
    expect(finalizedLr.vehicleNumber).toBe('MH04P30003');

    // Generate Loading Manifest PDF
    const man = (await loaderA.post(`/api/trips/${tripId}/documents`).send({ documentType: 'LOADING_MANIFEST' }).expect(201)).body;
    const manPdf = await ownerA.get(`/api/trips/${tripId}/documents/${man.id}/pdf`).expect(200);
    expect(manPdf.headers['content-type']).toContain('application/pdf');

    // Idempotent dispatch
    const disp1 = (await ownerA.post(`/api/trips/${tripId}/dispatch`).set('Idempotency-Key', 'disp-key-1').send({ dispatchOdometer: 50000, dispatchRemarks: 'Departed on time' }).expect(201)).body;
    const disp2 = (await ownerA.post(`/api/trips/${tripId}/dispatch`).set('Idempotency-Key', 'disp-key-1').send({ dispatchOdometer: 50000, dispatchRemarks: 'Departed on time' }).expect(201)).body;
    expect(disp1.id).toBe(disp2.id);
    expect(disp1.status).toBe('DISPATCHED');

    // Manual tracking update (Tracking Operator) -> isGpsVerified = false
    const ev = (await trackerA.post(`/api/tracking/trips/${tripId}/events`).send({ location: 'Lonavala Expressway', status: 'IN_TRANSIT', source: 'MANUAL_CALL', remarks: 'Driver check call' }).expect(201)).body;
    expect(ev.isGpsVerified).toBe(false);

    // Authenticated GPS Webhook + duplicate-event prevention + bad secret rejected
    const integ = (await ownerA.post('/api/tracking/integrations').send({ provider: 'gps_sim', name: 'GPS Sim' }).expect(201)).body;
    await request(app.getHttpServer()).post('/api/tracking/webhooks/gps_sim').set('x-company-id', companyA).set('x-webhook-secret', 'wrong').send({}).expect(401);
    const wh1 = (await request(app.getHttpServer()).post('/api/tracking/webhooks/gps_sim').set('x-company-id', companyA).set('x-webhook-secret', integ.webhookSecret).send({
      tripNumber: trip.tripNumber, externalEventId: 'evt-001', reportedAt: new Date().toISOString(), location: 'Khalapur Toll', latitude: 18.8211, longitude: 73.2844, status: 'IN_TRANSIT'
    }).expect(201)).body;
    expect(wh1.duplicate).toBe(false);
    const wh2 = (await request(app.getHttpServer()).post('/api/tracking/webhooks/gps_sim').set('x-company-id', companyA).set('x-webhook-secret', integ.webhookSecret).send({
      tripNumber: trip.tripNumber, externalEventId: 'evt-001', reportedAt: new Date().toISOString(), location: 'Khalapur Toll', latitude: 18.8211, longitude: 73.2844, status: 'IN_TRANSIT'
    }).expect(201)).body;
    expect(wh2.duplicate).toBe(true);

    // Breakdown incident & controlled vehicle replacement (preserves history!)
    const inc = (await ownerA.post('/api/incidents').send({ branchId: branchA, category: 'VEHICLE_BREAKDOWN', severity: 'HIGH', tripId, vehicleId: hiredVeh, location: 'Panvel', description: 'Clutch failure' }).expect(201)).body;
    const replaced = (await ownerA.post(`/api/trips/${tripId}/replace-vehicle`).send({ vehicleId: ownedVeh2, reason: 'Clutch breakdown at Panvel' }).expect(201)).body;
    expect(replaced.vehicleId).toBe(ownedVeh2);
    expect(replaced.vehicleAssignments.length).toBeGreaterThanOrEqual(2);
    await ownerA.patch(`/api/incidents/${inc.id}`).send({ status: 'RESOLVED', resolutionActions: 'Transshipped to backup vehicle MH12P30002' }).expect(200);

    // Partial delivery (6/10) + over-delivery rejected (400) + remaining delivery (4/4) on leg1
    const del1 = (await ownerA.post('/api/deliveries').send({
      tripId, tripConsignmentId: leg1.id, recipientName: 'Store Mgr', attemptedPackages: 10, acceptedPackages: 6, damagedPackages: 0, shortagePackages: 0, deliveredWeightKg: '3600', outcome: 'PARTIAL'
    }).expect(201)).body;
    expect(del1.remainingPackages).toBe(4);

    // Over-delivery attempt (5 > 4 remaining) rejected
    await ownerA.post('/api/deliveries').send({
      tripId, tripConsignmentId: leg1.id, recipientName: 'Store Mgr', attemptedPackages: 5, acceptedPackages: 5, deliveredWeightKg: '3000', outcome: 'COMPLETE'
    }).expect(400);

    // Deliver remaining 4 packages
    const del2 = (await ownerA.post('/api/deliveries').send({
      tripId, tripConsignmentId: leg1.id, recipientName: 'Store Mgr', attemptedPackages: 4, acceptedPackages: 4, deliveredWeightKg: '2400', outcome: 'COMPLETE'
    }).expect(201)).body;
    expect(del2.attemptNumber).toBe(2);
    expect(del2.remainingPackages).toBe(0);

    // Cannot cancel trip after deliveries have been recorded (400)
    await ownerA.post(`/api/trips/${tripId}/cancel`).send({ reason: 'Invalid cancel after delivery' }).expect(400);

    // Cannot verify POD before upload (400); upload POD, cross-tenant blocked (404), Tracker blocked (403), Owner verifies
    await ownerA.patch(`/api/deliveries/${del2.id}/pod-verify`).send({ podStatus: 'VERIFIED' }).expect(400);
    const podDoc = (await ownerA.post('/api/documents').field('kind', 'delivery').field('recordId', del2.id).field('type', 'SIGNED_LR_POD').attach('file', Buffer.from('%PDF-1.4\n%%EOF'), 'pod.pdf').expect(201)).body;
    await ownerB.get(`/api/documents/${podDoc.id}`).expect(404);
    await trackerA.patch(`/api/deliveries/${del2.id}/pod-verify`).send({ podStatus: 'VERIFIED' }).expect(403);
    const verified = (await ownerA.patch(`/api/deliveries/${del2.id}/pod-verify`).send({ podStatus: 'VERIFIED', podReviewNotes: 'Signed LR matched' }).expect(200)).body;
    expect(verified.podStatus).toBe('VERIFIED');

    // Delivery Acknowledgement PDF
    const ackPdf = await ownerA.get(`/api/deliveries/${del2.id}/pdf`).expect(200);
    expect(ackPdf.headers['content-type']).toContain('application/pdf');

    // Cannot complete trip while leg2 is still unresolved (400)
    await ownerA.post(`/api/trips/${tripId}/complete`).expect(400);

    // Refuse leg2 and initiate Return-to-Origin movement (preserves original consignment/LR)
    await ownerA.post('/api/deliveries').send({
      tripId, tripConsignmentId: leg2.id, recipientName: 'Thane Gate', attemptedPackages: 8, acceptedPackages: 0, deliveredWeightKg: '0', outcome: 'REFUSED', remarks: 'PO mismatch'
    }).expect(201);
    const ret = (await ownerA.post('/api/returns').send({
      returnType: 'RETURN_TO_ORIGIN', originalConsignmentId: cn2, originalTripId: tripId, returnPackages: 8, returnWeightKg: '5000', destinationCity: 'Pune', destinationAddress: 'Bhosari', consigneeName: 'Bharat Auto', reason: 'Consignee refused delivery'
    }).expect(201)).body;
    await ownerA.patch(`/api/returns/${ret.id}/status`).send({ status: 'APPROVED' }).expect(200);
    await ownerB.get(`/api/returns/${ret.id}`).expect(404);

    // Now all legs on tripId are resolved (leg1 DELIVERED, leg2 RETURN_INITIATED) -> trip completion succeeds!
    const completed = (await ownerA.post(`/api/trips/${tripId}/complete`).set('Idempotency-Key', 'comp-1').expect(201)).body;
    expect(completed.status).toBe('COMPLETED');
    expect(completed.financialSettlementStatus).toBe('PENDING'); // Distinct from operational completion!

    // Shipment transfer / transshipment test on cn3 (create trip 1 & trip 2, transfer leg to trip 2)
    const tr1 = (await ownerA.post('/api/trips').send({ branchId: branchA, tripType: 'FTL', serviceMode: 'OWNED', originCity: 'Pune', originAddress: 'Bhosari', destinationCity: 'Nashik', destinationAddress: 'Satpur', plannedDepartureAt: dep, plannedArrivalAt: arr, consignments: [{ consignmentId: cn3 }] }).expect(201)).body;
    const tr2 = (await ownerA.post('/api/trips').send({ branchId: branchA, tripType: 'PTL', serviceMode: 'OWNED', originCity: 'Pune', originAddress: 'Bhosari', destinationCity: 'Nashik', destinationAddress: 'Satpur', plannedDepartureAt: dep, plannedArrivalAt: arr, consignments: [{ consignmentId: cn3 }] }).expect(201)).body;
    const xfer = (await ownerA.post(`/api/trips/${tr1.id}/transfer-consignment`).send({ tripConsignmentId: tr1.consignments[0].id, targetTripId: tr2.id, reason: 'Hub transshipment' }).expect(201)).body;
    expect(xfer.newLeg.legNumber).toBeGreaterThan(1);
    expect(xfer.newLeg.transferredFromLegId).toBe(tr1.consignments[0].id);
  });
});
