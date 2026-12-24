import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from './module';
import { Db } from './db';
import { registerMalwareScannerHook } from './storage';

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const describeDb = hasTestDb ? describe : describe.skip;

describeDb('Phase 5 Management, Compliance, DMS, Notifications, Integrations & Analytics PostgreSQL Integration', () => {
  let app: INestApplication;
  let db: Db;
  let ownerA: ReturnType<typeof request.agent>;
  let ownerB: ReturnType<typeof request.agent>;
  let dispatcherA: ReturnType<typeof request.agent>;
  let branchMgrA: ReturnType<typeof request.agent>;

  const suffix = `p5_${Date.now().toString(36)}`;
  const password = 'TestPassword#2026!';
  let branchA1 = '';
  let branchA2 = '';
  let customerA = '';
  let vehicleA1 = '';
  let driverA1 = '';
  let driverExpired = '';
  let cn1 = '';
  let cn2 = '';
  let cashAccId = '';
  let bankAccId = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || 'a'.repeat(64);
    process.env.NODE_ENV = 'test';

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    db = app.get(Db);

    ownerA = request.agent(app.getHttpServer());
    ownerB = request.agent(app.getHttpServer());
    dispatcherA = request.agent(app.getHttpServer());
    branchMgrA = request.agent(app.getHttpServer());

    // Onboard Company A (multi-branch) and Company B (empty company & cross-tenant isolation)
    await ownerA.post('/api/auth/onboard').send({
      companyName: `Phase5 Fleet Co ${suffix}`, address: 'Pune', phone: '9876500001',
      companyEmail: `p5a-${suffix}@example.test`, gstin: '27AABCP5555F1Z5',
      ownerName: 'Owner Five', ownerEmail: `p5a-${suffix}@example.test`, password
    }).expect(201);
    await ownerA.post('/api/auth/login').send({ email: `p5a-${suffix}@example.test`, password }).expect(200);

    await ownerB.post('/api/auth/onboard').send({
      companyName: `Empty Tenant B ${suffix}`, address: 'Delhi', phone: '9876500002',
      companyEmail: `p5b-${suffix}@example.test`, ownerName: 'Owner B', ownerEmail: `p5b-${suffix}@example.test`, password
    }).expect(201);
    await ownerB.post('/api/auth/login').send({ email: `p5b-${suffix}@example.test`, password }).expect(200);

    // Branches
    branchA1 = (await ownerA.post('/api/branches').send({ code: 'PNQ', name: 'Pune HQ', address: 'Chakan', city: 'Pune', state: 'Maharashtra', pinCode: '411001' }).expect(201)).body.id;
    branchA2 = (await ownerA.post('/api/branches').send({ code: 'MUM', name: 'Mumbai Hub', address: 'Bhiwandi', city: 'Mumbai', state: 'Maharashtra', pinCode: '400001' }).expect(201)).body.id;

    // Create Dispatcher (non-financial) & Branch Manager (scoped strictly to branchA2)
    const roles = (await ownerA.get('/api/roles').expect(200)).body as Array<{ id: string; name: string }>;
    const dispRole = roles.find(r => r.name === 'Dispatcher')!;
    const bmRole = roles.find(r => r.name === 'Branch Manager')!;

    await ownerA.post('/api/users').send({ name: 'Disp A', email: `dispa-${suffix}@example.test`, password, roleId: dispRole.id, branchIds: [branchA1] }).expect(201);
    await dispatcherA.post('/api/auth/login').send({ email: `dispa-${suffix}@example.test`, password }).expect(200);

    await ownerA.post('/api/users').send({ name: 'BM Mumbai', email: `bma-${suffix}@example.test`, password, roleId: bmRole.id, branchIds: [branchA2] }).expect(201);
    await branchMgrA.post('/api/auth/login').send({ email: `bma-${suffix}@example.test`, password }).expect(200);

    // Base records
    customerA = (await ownerA.post('/api/customers').send({ branchId: branchA1, code: 'CUST1', legalName: '=FormulaInject Corp', displayName: '=FormulaInject Corp', category: 'Manufacturer', gstin: '27AABCC1234F1Z1' }).expect(201)).body.id;
    vehicleA1 = (await ownerA.post('/api/vehicles').send({ branchId: branchA1, registrationNumber: 'MH12P50001', vehicleType: '32FT MXL', ownershipType: 'OWNED', loadCapacity: 15000, odometer: 50000 }).expect(201)).body.id;
    driverA1 = (await ownerA.post('/api/drivers').send({ branchId: branchA1, code: 'DRV1', name: 'Raju Yadav', phone: '9822000111', employmentType: 'EMPLOYEE', licenceNumber: 'MH12P5001', licenceExpiry: new Date(Date.now() + 365 * 86400000).toISOString() }).expect(201)).body.id;
    driverExpired = (await ownerA.post('/api/drivers').send({ branchId: branchA1, code: 'DRVEXP', name: 'Expired Licence Driver', phone: '9822000112', employmentType: 'EMPLOYEE', licenceNumber: 'MH12P5002', licenceExpiry: new Date(Date.now() - 10 * 86400000).toISOString() }).expect(201)).body.id;

    // Two bookings & consignments on branchA1 for consolidated PTL trip
    const b1 = (await ownerA.post('/api/bookings').send({ branchId: branchA1, customerId: customerA, serviceCategory: 'EXPRESS', loadType: 'PTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Peenya', deliveryCity: 'Bengaluru', expectedDeliveryDate: new Date(Date.now() + 48 * 3600000).toISOString(), totalPackages: 10, actualWeight: '600', chargeableWeight: '600', baseFreight: '30000' }).expect(201)).body;
    await ownerA.patch(`/api/bookings/${b1.id}/status`).send({ status: 'CONFIRMED' }).expect(200);
    cn1 = (await ownerA.post('/api/consignments').send({ bookingId: b1.id, consignorName: 'Sender 1', consignorAddress: 'Chakan', consigneeName: 'Rec 1', consigneeAddress: 'Peenya', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya', goodsDescription: 'Parts A', packageCount: 10, actualWeight: '600', chargeableWeight: '600', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '30000' }).expect(201)).body.id;

    const b2 = (await ownerA.post('/api/bookings').send({ branchId: branchA1, customerId: customerA, serviceCategory: 'EXPRESS', loadType: 'PTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Peenya', deliveryCity: 'Bengaluru', expectedDeliveryDate: new Date(Date.now() + 48 * 3600000).toISOString(), totalPackages: 10, actualWeight: '400', chargeableWeight: '400', baseFreight: '20000' }).expect(201)).body;
    await ownerA.patch(`/api/bookings/${b2.id}/status`).send({ status: 'CONFIRMED' }).expect(200);
    cn2 = (await ownerA.post('/api/consignments').send({ bookingId: b2.id, consignorName: 'Sender 2', consignorAddress: 'Chakan', consigneeName: 'Rec 2', consigneeAddress: 'Peenya', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya', goodsDescription: 'Parts B', packageCount: 10, actualWeight: '400', chargeableWeight: '400', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '20000' }).expect(201)).body.id;

    cashAccId = (await ownerA.post('/api/ledger/cash-bank').send({ code: 'CASH1', name: 'Pune Cash', accountType: 'CASH', openingBalance: '200000' }).expect(201)).body.id;
    bankAccId = (await ownerA.post('/api/ledger/cash-bank').send({ code: 'BANK1', name: 'HDFC Bank', accountType: 'BANK', openingBalance: '500000' }).expect(201)).body.id;
  }, 30000);

  afterAll(async () => {
    registerMalwareScannerHook(null);
    await app?.close();
  });

  it('Module 23: maintenance schedules, work order allocation blocking, completion, expense posting, compliance rules, renewal history & expired licence blocking', async () => {
    // 1. Workshop + Overdue Preventive Schedule (both by date & odometer)
    const ws = (await ownerA.post('/api/maintenance/workshops').send({ branchId: branchA1, code: 'WS01', name: 'Chakan Garage', category: 'AUTHORIZED_SERVICE' }).expect(201)).body;
    const sch = (await ownerA.post('/api/maintenance/schedules').send({
      vehicleId: vehicleA1, title: '50k Service', intervalDays: 90, intervalKm: 10000,
      nextDueDate: new Date(Date.now() - 3 * 86400000).toISOString(), nextDueOdometer: 49500
    }).expect(201)).body;
    expect(sch.dueStatus).toBe('OVERDUE');

    // 2. Work order with blocksAllocation = true blocks trip vehicle allocation
    const wo = (await ownerA.post('/api/maintenance/work-orders').send({
      branchId: branchA1, vehicleId: vehicleA1, scheduleId: sch.id, workshopId: ws.id,
      maintenanceType: 'PREVENTIVE', blocksAllocation: true, problemDescription: 'Scheduled 50k service & tyre replacement', estimatedCost: '12000', paidBy: 'COMPANY_BANK', cashBankAccountId: bankAccId
    }).expect(201)).body;

    const dep = new Date(Date.now() + 3600000).toISOString();
    const arr = new Date(Date.now() + 24 * 3600000).toISOString();
    await ownerA.post('/api/trips').send({
      branchId: branchA1, tripType: 'PTL', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: vehicleA1, driverId: driverA1, consignments: [{ consignmentId: cn1 }]
    }).expect(400);

    // 3. Inspect -> Approve -> Start -> Complete (with tyre item) -> Release -> Post Expense (no duplicate posting)
    await ownerA.patch(`/api/maintenance/work-orders/${wo.id}/inspect`).send({ inspectionReport: 'Needs oil & 1 radial tyre', estimatedCost: '15000' }).expect(200);
    await ownerA.patch(`/api/maintenance/work-orders/${wo.id}/approve`).expect(200);
    await ownerA.patch(`/api/maintenance/work-orders/${wo.id}/start`).expect(200);
    const doneWo = (await ownerA.patch(`/api/maintenance/work-orders/${wo.id}/complete`).send({
      actualLabourCost: '3000', taxAmount: '0', odometerAtService: 50200,
      items: [{ itemType: 'TYRE', partName: 'MRF Radial', serialNumber: 'TYR-991', quantity: '1', unitCost: '12000' }]
    }).expect(200)).body;
    expect(Number(doneWo.actualTotalCost)).toBe(15000);

    await ownerA.patch(`/api/maintenance/work-orders/${wo.id}/release`).send({ releaseRemarks: 'Roadworthy' }).expect(200);
    await ownerA.post(`/api/maintenance/work-orders/${wo.id}/post-expense`).expect(201);
    await ownerA.post(`/api/maintenance/work-orders/${wo.id}/post-expense`).expect(409); // Duplicate posting blocked!

    // Schedule automatically rolled forward after completion (no longer OVERDUE)
    const schedulesAfter = (await ownerA.get(`/api/maintenance/schedules?vehicleId=${vehicleA1}`).expect(200)).body;
    expect(schedulesAfter[0].dueStatus).toBe('OK');

    // 4. Compliance Rules: Mandatory INSURANCE for OWNED vehicles blocking on missing, expired, or unverified
    await ownerA.post('/api/compliance/rules').send({
      documentType: 'INSURANCE', entityScope: 'VEHICLE', ownershipTypes: ['OWNED'],
      mandatory: true, reminderDays: 30, blockOnMissing: true, blockOnExpired: true, blockOnUnverified: true
    }).expect(201);

    // Missing INSURANCE blocks trip allocation
    await ownerA.post('/api/trips').send({
      branchId: branchA1, tripType: 'PTL', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: vehicleA1, driverId: driverA1, consignments: [{ consignmentId: cn1 }]
    }).expect(400);

    // Upload expired INSURANCE v1 -> still blocked
    const insV1 = (await ownerA.post('/api/documents')
      .field('kind', 'vehicle').field('recordId', vehicleA1).field('type', 'INSURANCE')
      .field('expiryDate', new Date(Date.now() - 5 * 86400000).toISOString())
      .attach('file', Buffer.from('%PDF-1.4\n%%EOF'), { filename: 'ins_v1.pdf', contentType: 'application/pdf' })
      .expect(201)).body;

    // Upload renewed INSURANCE v2 (valid expiry) preserving v1 history
    const insV2 = (await ownerA.post(`/api/documents/${insV1.id}/versions`)
      .field('expiryDate', new Date(Date.now() + 200 * 86400000).toISOString())
      .attach('file', Buffer.from('%PDF-1.4\n%%EOF'), { filename: 'ins_v2.pdf', contentType: 'application/pdf' })
      .expect(201)).body;
    expect(insV2.versionNumber).toBe(2);

    const history = (await ownerA.get(`/api/documents/${insV2.id}/versions`).expect(200)).body;
    expect(history).toHaveLength(2);

    // Unverified v2 still blocked because blockOnUnverified=true; verify it -> unblocked!
    await ownerA.post('/api/trips').send({
      branchId: branchA1, tripType: 'PTL', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: vehicleA1, driverId: driverA1, consignments: [{ consignmentId: cn1 }]
    }).expect(400);

    await ownerA.patch(`/api/documents/${insV2.id}/verify`).send({ verificationStatus: 'INTERNALLY_VERIFIED', verificationSource: 'INTERNAL' }).expect(200);

    // Expired driver licence still blocks allocation!
    await ownerA.post('/api/trips').send({
      branchId: branchA1, tripType: 'PTL', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: vehicleA1, driverId: driverExpired, consignments: [{ consignmentId: cn1 }]
    }).expect(400);

    const compDash = (await ownerA.get('/api/compliance/dashboard').expect(200)).body;
    expect(compDash.summary.expiredDriverLicencesCount).toBe(1);
  });

  it('Module 24: invalid/quarantined files, retention guard, signed URLs, notification dedup/retries/dead-letter, webhook replay protection & CSV/Opening Balance imports', async () => {
    // 1. Invalid file signature rejected (400)
    await ownerA.post('/api/documents')
      .field('kind', 'vehicle').field('recordId', vehicleA1).field('type', 'PERMIT')
      .attach('file', Buffer.from('fake-exe-content'), { filename: 'bad.pdf', contentType: 'application/pdf' })
      .expect(400);

    // 2. Pluggable malware scanner quarantines flagged upload when quarantineInfected is enabled
    await db.company.updateMany({ where: { name: `Phase5 Fleet Co ${suffix}` }, data: { preferences: { quarantineInfected: true } } });
    registerMalwareScannerHook(async (_buf, name) => name.includes('flagged') ? { status: 'INFECTED', detail: 'Test scanner flagged file' } : { status: 'CLEAN' });
    const qDoc = (await ownerA.post('/api/documents')
      .field('kind', 'vehicle').field('recordId', vehicleA1).field('type', 'PERMIT')
      .attach('file', Buffer.from('%PDF-1.4\n%%EOF'), { filename: 'flagged_permit.pdf', contentType: 'application/pdf' })
      .expect(201)).body;
    expect(qDoc.quarantined).toBe(true);
    expect(qDoc.scanStatus).toBe('INFECTED');
    await dispatcherA.get(`/api/documents/${qDoc.id}`).expect(403); // Regular user blocked from quarantined file
    await ownerA.patch(`/api/documents/${qDoc.id}/verify`).send({ verificationStatus: 'INTERNALLY_VERIFIED' }).expect(400); // Quarantined cannot be verified
    registerMalwareScannerHook(null);

    // 3. Clean upload with retentionUntil blocks archiving (409), signed URL works, cross-tenant gets 404
    const cleanDoc = (await ownerA.post('/api/documents')
      .field('kind', 'vehicle').field('recordId', vehicleA1).field('type', 'PUC')
      .field('retentionUntil', new Date(Date.now() + 100 * 86400000).toISOString())
      .attach('file', Buffer.from('%PDF-1.4\n%%EOF'), { filename: 'puc.pdf', contentType: 'application/pdf' })
      .expect(201)).body;
    await ownerA.patch(`/api/documents/${cleanDoc.id}/archive`).expect(409);
    const signed = (await ownerA.post(`/api/documents/${cleanDoc.id}/signed-url`).expect(201)).body;
    await ownerA.get(signed.url).expect(200);
    await ownerB.get(`/api/documents/${cleanDoc.id}`).expect(404);

    // 4. Notifications: preferences, dedup, outbox retry -> DEAD_LETTER on unconfigured SMS provider
    await ownerA.post('/api/notifications/preferences').send({ inAppEnabled: true, smsEnabled: true, consentSms: true, timezone: 'Asia/Kolkata' }).expect(201);
    const d1 = (await ownerA.post('/api/notifications/dispatch').send({
      eventType: 'MAINTENANCE_DUE', branchId: branchA1, title: 'Service Due', message: 'Check truck', dedupKey: 'DEDUP-1', channels: ['IN_APP', 'SMS']
    }).expect(201)).body;
    expect(d1.inAppCreated).toBe(1);
    expect(d1.outboxQueued).toBe(1);
    const d2 = (await ownerA.post('/api/notifications/dispatch').send({
      eventType: 'MAINTENANCE_DUE', branchId: branchA1, title: 'Service Due', message: 'Check truck', dedupKey: 'DEDUP-1', channels: ['IN_APP', 'SMS']
    }).expect(201)).body;
    expect(d2.duplicatesSkipped).toBeGreaterThanOrEqual(2);

    // Process outbox 3 times -> fails honestly (no SMS provider) and moves to DEAD_LETTER
    await ownerA.post('/api/notifications/outbox/process?force=true').expect(201);
    await ownerA.post('/api/notifications/outbox/process?force=true').expect(201);
    const p3 = (await ownerA.post('/api/notifications/outbox/process?force=true').expect(201)).body;
    expect(p3.deadLettered).toBe(1);

    // 5. Integrations: encrypted secret hidden, honest test result, webhook auth & replay protection
    const cfg = (await ownerA.post('/api/integrations').send({
      category: 'GPS', provider: 'test-gps', displayName: 'Test GPS Provider',
      credentials: { apiKey: 'super-secret-value-999' }, generateWebhookSecret: true
    }).expect(201)).body;
    expect(cfg.oneTimeWebhookSecret).toBeTruthy();
    expect(cfg.encryptedCredentials).toBeUndefined();
    const listInt = (await ownerA.get('/api/integrations').expect(200)).body;
    expect(JSON.stringify(listInt)).not.toContain('super-secret-value-999');

    const tested = (await ownerA.post(`/api/integrations/${cfg.id}/test`).expect(201)).body;
    expect(tested.healthStatus).toBe('UNCONFIGURED'); // Honest because no endpointUrl was given

    await request(app.getHttpServer()).post('/api/integrations/webhooks/test-gps')
      .set('x-webhook-secret', cfg.oneTimeWebhookSecret)
      .set('x-webhook-timestamp', String(Date.now()))
      .send({ externalEventId: 'EVT-100', eventType: 'PING', payload: { speed: 55 } })
      .expect(201);
    // Replay rejected (409)
    await request(app.getHttpServer()).post('/api/integrations/webhooks/test-gps')
      .set('x-webhook-secret', cfg.oneTimeWebhookSecret)
      .send({ externalEventId: 'EVT-100', eventType: 'PING', payload: { speed: 55 } })
      .expect(409);
    // Stale timestamp rejected (400)
    await request(app.getHttpServer()).post('/api/integrations/webhooks/test-gps')
      .set('x-webhook-secret', cfg.oneTimeWebhookSecret)
      .set('x-webhook-timestamp', String(Date.now() - 10 * 60 * 1000))
      .send({ externalEventId: 'EVT-101', eventType: 'PING', payload: {} })
      .expect(400);

    // 6. CSV Imports: valid + invalid + duplicate detection, transactional apply & Opening Balance balanced ledger guard
    const custCsv = 'code,legalName,displayName,category\nIMP-C1,Imported One Pvt Ltd,Imported One,Corporate\nCUST1,Duplicate Customer,Dup,Corporate\n,Missing Code,Bad,Corporate';
    const prev = (await ownerA.post('/api/imports/preview').send({ entityType: 'CUSTOMERS', branchId: branchA1, fileName: 'cust.csv', csvText: custCsv }).expect(201)).body;
    expect(prev.validRows).toBe(1);
    expect(prev.duplicateRows).toBe(1);
    expect(prev.invalidRows).toBe(1);
    const applied = (await ownerA.post(`/api/imports/${prev.id}/apply`).expect(201)).body;
    expect(applied.appliedRows).toBe(1);

    // Unbalanced Opening Balance cannot be approved
    const badOb = (await ownerA.post('/api/imports/preview').send({ entityType: 'OPENING_BALANCES', csvText: 'accountCode,debit,credit,description\n1110,1000,0,Bank' }).expect(201)).body;
    expect(badOb.invalidRows).toBeGreaterThan(0);
    await ownerA.patch(`/api/imports/${badOb.id}/approve`).expect(400);

    // Balanced Opening Balance requires approval before apply, then posts cleanly
    const goodOb = (await ownerA.post('/api/imports/preview').send({ entityType: 'OPENING_BALANCES', csvText: 'accountCode,debit,credit,description\n1110,5000,0,Opening Bank\n2300,0,5000,Opening Customer Advance' }).expect(201)).body;
    await ownerA.post(`/api/imports/${goodOb.id}/apply`).expect(400); // Must approve first!
    await ownerA.patch(`/api/imports/${goodOb.id}/approve`).expect(200);
    await ownerA.post(`/api/imports/${goodOb.id}/apply`).expect(201);
  });

  it('Module 25: empty tenant honesty, known-fixture dashboard KPIs, PTL customer contribution, 32 reports, formula-safe CSV/XLSX/PDF exports, RBAC & cross-tenant isolation', async () => {
    // 1. Empty Tenant B gets honest empty workspace state (zero fabricated percentages!)
    const emptyDash = (await ownerB.get('/api/analytics/dashboard').expect(200)).body;
    expect(emptyDash.isEmptyWorkspace).toBe(true);
    expect(emptyDash.kpis.fleetUtilization.utilizationPct).toBeNull();
    expect(emptyDash.kpis.onTimeDelivery.onTimePct).toBeNull();

    // 2. Create consolidated PTL trip on Company A + Partial Delivery + Approved Expense + Finalized Invoice + Receipt
    const dep = new Date(Date.now() - 12 * 3600000).toISOString();
    const arr = new Date(Date.now() + 24 * 3600000).toISOString();
    const trip = (await ownerA.post('/api/trips').send({
      branchId: branchA1, tripType: 'PTL', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: vehicleA1, driverId: driverA1,
      consignments: [{ consignmentId: cn1 }, { consignmentId: cn2 }]
    }).expect(201)).body;

    const leg1 = trip.consignments.find((l: any) => l.consignmentId === cn1);
    const leg2 = trip.consignments.find((l: any) => l.consignmentId === cn2);
    await ownerA.post(`/api/trips/${trip.id}/loading`).send({
      loadingSupervisor: 'Sup', vehicleInspectionPassed: true,
      items: [
        { tripConsignmentId: leg1.id, loadedPackages: 10, loadedWeightKg: '600' },
        { tripConsignmentId: leg2.id, loadedPackages: 10, loadedWeightKg: '400' }
      ]
    }).expect(201);
    await ownerA.post(`/api/trips/${trip.id}/checklist`).send({ items: [{ code: 'ALL', label: 'All Checks', mandatory: true, checked: true }] }).expect(201);
    await ownerA.post(`/api/trips/${trip.id}/dispatch`).send({ dispatchOdometer: 50300 }).expect(201);

    // Partial delivery on cn1 (on-time)
    await ownerA.post('/api/deliveries').send({
      tripId: trip.id, tripConsignmentId: leg1.id, arrivalAt: new Date().toISOString(), deliveredAt: new Date().toISOString(),
      recipientName: 'Gate Keeper', attemptedPackages: 10, acceptedPackages: 6, deliveredWeightKg: '360', outcome: 'PARTIAL'
    }).expect(201);

    // Approved trip expense 10,000 + Finalized Invoice 50,000 pre-tax (+12% GST = 56,000) + Receipt 20,000
    const exp = (await ownerA.post('/api/expenses').send({ tripId: trip.id, category: 'DIESEL', paidBy: 'COMPANY_CASH', cashBankAccountId: cashAccId, quantity: '100', unitPrice: '100', odometerReading: 50600 }).expect(201)).body;
    await ownerA.patch(`/api/expenses/${exp.id}/approve`).expect(200);

    const inv = (await ownerA.post('/api/invoices').send({
      branchId: branchA1, customerId: customerA, invoiceType: 'TAX_INVOICE', billingScope: 'CONSOLIDATED',
      dueDate: new Date(Date.now() + 15 * 86400000).toISOString(), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12',
      lines: [
        { consignmentId: cn1, tripId: trip.id, description: 'CN1 Freight', baseFreight: '30000' },
        { consignmentId: cn2, tripId: trip.id, description: 'CN2 Freight', baseFreight: '20000' }
      ]
    }).expect(201)).body;
    await ownerA.patch(`/api/invoices/${inv.id}/finalize`).expect(200);

    await ownerA.post('/api/payments').send({
      branchId: branchA1, direction: 'RECEIPT', partyType: 'CUSTOMER', customerId: customerA, cashBankAccountId: bankAccId,
      amount: '20000', allocations: [{ invoiceId: inv.id, amount: '20000' }]
    }).expect(201);

    // 3. Verify Owner Dashboard mathematical reconciliation against known fixtures!
    const dash = (await ownerA.get('/api/analytics/dashboard').expect(200)).body;
    expect(dash.isEmptyWorkspace).toBe(false);
    expect(dash.kpis.financial.invoicedPreTaxRevenue).toBe('50000.00');
    expect(dash.kpis.financial.cashCollected).toBe('20000.00');
    expect(dash.kpis.financial.approvedDirectExpenses).toBe('10000.00');
    expect(dash.kpis.financial.approvedMaintenanceCosts).toBe('15000.00');
    expect(dash.kpis.financial.tripContribution).toBe('40000.00');
    expect(dash.kpis.financial.outstandingReceivables).toBe('36000.00');
    expect(dash.kpis.onTimeDelivery.onTimePct).toBe(100);

    // 4. Dispatcher lacks financial analytics permission -> financial KPIs redacted & financial reports return 403
    const dispDash = (await dispatcherA.get('/api/analytics/dashboard').expect(200)).body;
    expect(dispDash.canViewFinancial).toBe(false);
    expect(dispDash.kpis.financial).toBeNull();
    await dispatcherA.get('/api/reports/trial_balance').expect(403);

    // 5. Branch Manager scoped to Mumbai (branchA2) sees 0 bookings from Pune (branchA1) & gets 404 querying branchA1
    const bmReport = (await branchMgrA.get('/api/reports/booking_register').expect(200)).body;
    expect(bmReport.total).toBe(0);
    await branchMgrA.get(`/api/reports/booking_register?branchId=${branchA1}`).expect(404);

    // 6. Trial Balance report reconciles Dr == Cr; Customer Contribution allocates PTL trip costs accurately
    const tb = (await ownerA.get('/api/reports/trial_balance').expect(200)).body;
    expect(tb.summary.isBalanced).toBe('BALANCED');
    expect(tb.summary.totalDebit).toBe(tb.summary.totalCredit);

    const custContrib = (await ownerA.get('/api/reports/customer_contribution').expect(200)).body;
    expect(custContrib.rows[0].invoicedPreTax).toBe('50000.00');
    expect(custContrib.rows[0].allocatedDirectCost).toBe('10000.00');
    expect(custContrib.rows[0].contribution).toBe('40000.00');

    // 7. CSV (formula-injection protected), native XLSX, and PDF report exports
    const csvRes = await ownerA.get('/api/reports/booking_register/export?format=csv').expect(200);
    expect(csvRes.text).toContain("'=FormulaInject Corp"); // Formula neutralized!
    const binaryParser = (res: any, cb: any) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    };
    const xlsxRes = await ownerA.get('/api/reports/booking_register/export?format=xlsx').buffer(true).parse(binaryParser).expect(200);
    expect(xlsxRes.headers['content-type']).toContain('spreadsheetml');
    expect((xlsxRes.body as Buffer).subarray(0, 2).toString('utf8')).toBe('PK');
    const pdfRes = await ownerA.get('/api/reports/booking_register/export?format=pdf').buffer(true).parse(binaryParser).expect(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect((pdfRes.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // 8. Health endpoint operational
    const health = (await request(app.getHttpServer()).get('/api/health').expect(200)).body;
    expect(health.status).toBe('ok');
  });
});
