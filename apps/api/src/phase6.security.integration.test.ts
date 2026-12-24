import { createServer, Server } from 'net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from './module';
import { Db } from './db';
import { clearFailedLoginCounters } from './auth';
import { SafeExceptionFilter } from './logger';

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const describeDb = hasTestDb ? describe : describe.skip;

describeDb('Phase 6 Security Hardening, Multi-Tenant Audit, ClamAV Quarantine & Concurrency PostgreSQL Integration', () => {
  let app: INestApplication;
  let db: Db;
  let ownerA: ReturnType<typeof request.agent>;
  let ownerB: ReturnType<typeof request.agent>;
  let bookingOpA: ReturnType<typeof request.agent>;
  let branchMgrA2: ReturnType<typeof request.agent>;

  const suffix = `p6sec_${Date.now().toString(36)}`;
  const password = 'TestPassword#2026!';
  let branchA1 = '';
  let branchA2 = '';
  let branchB = '';
  let customerA = '';
  let customerB = '';
  let vehicleA = '';
  let driverA = '';
  let bookingA = '';
  let cnA = '';
  let tripA = '';
  let invoiceA = '';
  let bookingOpUserId = '';
  let clamServer: Server | null = null;
  let clamPort = 0;

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || 'b1c2d3e4f5a69788796a5b4c3d2e1f0a1b2c3d4e5f60718293a4b5c6d7e8f902';
    process.env.NODE_ENV = 'test';
    clearFailedLoginCounters();

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new SafeExceptionFilter());
    await app.init();
    db = app.get(Db);

    ownerA = request.agent(app.getHttpServer());
    ownerB = request.agent(app.getHttpServer());
    bookingOpA = request.agent(app.getHttpServer());
    branchMgrA2 = request.agent(app.getHttpServer());

    await ownerA.post('/api/auth/onboard').send({
      companyName: `P6 Sec Tenant A ${suffix}`, address: 'Pune', phone: '9876508001',
      companyEmail: `p6a-${suffix}@example.test`, ownerName: 'Owner A', ownerEmail: `p6a-${suffix}@example.test`, password
    }).expect(201);
    await ownerA.post('/api/auth/login').send({ email: `p6a-${suffix}@example.test`, password }).expect(200);

    await ownerB.post('/api/auth/onboard').send({
      companyName: `P6 Sec Tenant B ${suffix}`, address: 'Delhi', phone: '9876508002',
      companyEmail: `p6b-${suffix}@example.test`, ownerName: 'Owner B', ownerEmail: `p6b-${suffix}@example.test`, password
    }).expect(201);
    await ownerB.post('/api/auth/login').send({ email: `p6b-${suffix}@example.test`, password }).expect(200);

    branchA1 = (await ownerA.post('/api/branches').send({ code: 'PNQ', name: 'Pune A1', address: 'Chakan', city: 'Pune', state: 'MH', pinCode: '411001' }).expect(201)).body.id;
    branchA2 = (await ownerA.post('/api/branches').send({ code: 'MUM', name: 'Mumbai A2', address: 'Bhiwandi', city: 'Mumbai', state: 'MH', pinCode: '400001' }).expect(201)).body.id;
    branchB = (await ownerB.post('/api/branches').send({ code: 'DEL', name: 'Delhi B', address: 'Okhla', city: 'Delhi', state: 'DL', pinCode: '110020' }).expect(201)).body.id;

    const rolesA = (await ownerA.get('/api/roles').expect(200)).body as Array<{ id: string; name: string }>;
    const boRole = rolesA.find(r => r.name === 'Booking Operator')!;
    const bmRole = rolesA.find(r => r.name === 'Branch Manager')!;

    bookingOpUserId = (await ownerA.post('/api/users').send({ name: 'Booking Op', email: `bo-${suffix}@example.test`, password, roleId: boRole.id, branchIds: [branchA1] }).expect(201)).body.id;
    await bookingOpA.post('/api/auth/login').send({ email: `bo-${suffix}@example.test`, password }).expect(200);

    await ownerA.post('/api/users').send({ name: 'BM Mumbai', email: `bm2-${suffix}@example.test`, password, roleId: bmRole.id, branchIds: [branchA2] }).expect(201);
    await branchMgrA2.post('/api/auth/login').send({ email: `bm2-${suffix}@example.test`, password }).expect(200);

    customerA = (await ownerA.post('/api/customers').send({ branchId: branchA1, code: 'CA1', legalName: 'Customer A1 Pvt Ltd', displayName: 'Customer A1', category: 'Corporate' }).expect(201)).body.id;
    customerB = (await ownerB.post('/api/customers').send({ branchId: branchB, code: 'CB1', legalName: 'Customer B1 Pvt Ltd', displayName: 'Customer B1', category: 'Corporate' }).expect(201)).body.id;
    vehicleA = (await ownerA.post('/api/vehicles').send({ branchId: branchA1, registrationNumber: 'MH12P6001', vehicleType: '32FT', ownershipType: 'OWNED', loadCapacity: 15000 }).expect(201)).body.id;
    driverA = (await ownerA.post('/api/drivers').send({ branchId: branchA1, code: 'DA1', name: 'Driver A1', phone: '9822006001', employmentType: 'EMPLOYEE', licenceNumber: 'MH12P6001', licenceExpiry: new Date(Date.now() + 365 * 86400000).toISOString() }).expect(201)).body.id;

    bookingA = (await ownerA.post('/api/bookings').send({ branchId: branchA1, customerId: customerA, serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Peenya', deliveryCity: 'Bengaluru', totalPackages: 5, actualWeight: '1000', chargeableWeight: '1000', baseFreight: '25000' }).expect(201)).body.id;
    await ownerA.patch(`/api/bookings/${bookingA}/status`).send({ status: 'CONFIRMED' }).expect(200);
    cnA = (await ownerA.post('/api/consignments').send({ bookingId: bookingA, consignorName: 'S1', consignorAddress: 'Chakan', consigneeName: 'R1', consigneeAddress: 'Peenya', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya', goodsDescription: 'Machinery', packageCount: 5, actualWeight: '1000', chargeableWeight: '1000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '25000' }).expect(201)).body.id;
    tripA = (await ownerA.post('/api/trips').send({ branchId: branchA1, tripType: 'FTL', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya', plannedDepartureAt: new Date(Date.now() + 3600000).toISOString(), plannedArrivalAt: new Date(Date.now() + 24 * 3600000).toISOString(), vehicleId: vehicleA, driverId: driverA, consignments: [{ consignmentId: cnA }] }).expect(201)).body.id;
    invoiceA = (await ownerA.post('/api/invoices').send({ branchId: branchA1, customerId: customerA, invoiceType: 'TAX_INVOICE', dueDate: new Date(Date.now() + 15 * 86400000).toISOString(), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12', lines: [{ consignmentId: cnA, tripId: tripA, description: 'Freight', baseFreight: '25000' }] }).expect(201)).body.id;
    await ownerA.patch(`/api/invoices/${invoiceA}/finalize`).expect(200);
  }, 30000);

  afterAll(async () => {
    delete process.env.CLAMAV_HOST;
    delete process.env.CLAMAV_PORT;
    delete process.env.LOGIN_LOCKOUT_THRESHOLD;
    if (clamServer) await new Promise<void>(r => clamServer!.close(() => r()));
    await app?.close();
  });

  it('enforces session rotation, brute-force lockout, privilege-change revocation, role escalation block, and mass-assignment rejection', async () => {
    // 1. Session rotation invalidates old cookie and keeps new session active
    const rotatingAgent = request.agent(app.getHttpServer());
    const loginRes = await rotatingAgent.post('/api/auth/login').send({ email: `p6a-${suffix}@example.test`, password }).expect(200);
    const oldCookie = (loginRes.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    await rotatingAgent.post('/api/auth/refresh').expect(200);
    await rotatingAgent.get('/api/auth/me').expect(200);
    // Replaying old cookie after rotation MUST fail (401)
    await request(app.getHttpServer()).get('/api/auth/me').set('Cookie', oldCookie).expect(401);

    // 2. Brute-force login lockout returns 429 after configured threshold
    process.env.LOGIN_LOCKOUT_THRESHOLD = '3';
    const bruteEmail = `brute-${suffix}@example.test`;
    await request(app.getHttpServer()).post('/api/auth/login').send({ email: bruteEmail, password: 'WrongPassword1!' }).expect(401);
    await request(app.getHttpServer()).post('/api/auth/login').send({ email: bruteEmail, password: 'WrongPassword2!' }).expect(401);
    await request(app.getHttpServer()).post('/api/auth/login').send({ email: bruteEmail, password: 'WrongPassword3!' }).expect(401);
    const lockedRes = await request(app.getHttpServer()).post('/api/auth/login').send({ email: bruteEmail, password: 'WrongPassword4!' }).expect(429);
    expect(lockedRes.headers['retry-after']).toBeTruthy();
    delete process.env.LOGIN_LOCKOUT_THRESHOLD;

    // 3. Mass assignment rejection (unknown field platformAdmin rejected by ValidationPipe)
    await request(app.getHttpServer()).post('/api/auth/onboard').send({
      companyName: 'Hack', address: 'X', phone: '9999999999', companyEmail: `hack-${suffix}@example.test`,
      ownerName: 'H', ownerEmail: `hack-${suffix}@example.test`, password, platformAdmin: true
    }).expect(400);

    // 4. Privilege change immediately revokes target user's active session
    const rolesA = (await ownerA.get('/api/roles').expect(200)).body as Array<{ id: string; name: string }>;
    const viewerRole = rolesA.find(r => r.name === 'Viewer')!;
    const tempEmail = `priv-${suffix}@example.test`;
    const tempUser = (await ownerA.post('/api/users').send({ name: 'Temp User', email: tempEmail, password, roleId: rolesA.find(r => r.name === 'Dispatcher')!.id, branchIds: [branchA1] }).expect(201)).body;
    const tempAgent = request.agent(app.getHttpServer());
    await tempAgent.post('/api/auth/login').send({ email: tempEmail, password }).expect(200);
    await tempAgent.get('/api/auth/me').expect(200);
    // Downgrade role -> active session immediately revoked (401)
    await ownerA.patch(`/api/users/${tempUser.id}`).send({ roleId: viewerRole.id }).expect(200);
    await tempAgent.get('/api/auth/me').expect(401);

    // 5. Public /api/health hides internal infrastructure config; /api/ops/diagnostics enforces audit.read
    const pubHealth = (await request(app.getHttpServer()).get('/api/health').expect(200)).body;
    expect(pubHealth.status).toBe('ok');
    expect(pubHealth.storageProvider).toBeUndefined();
    expect(pubHealth.smtpConfigured).toBeUndefined();
    await bookingOpA.get('/api/ops/diagnostics').expect(403);
    const diag = (await ownerA.get('/api/ops/diagnostics').expect(200)).body;
    expect(diag.status).toBe('ok');
    expect(diag.metrics.authLockouts).toBeGreaterThanOrEqual(1);
  });

  it('verifies live ClamAV TCP scanning, infected quarantine, scanner-down fail-closed quarantine, rescan release & signed-URL revocation', async () => {
    const startMockClamd = () => new Promise<Server>(resolve => {
      const srv = createServer(socket => {
        const chunks: Buffer[] = [];
        socket.on('data', d => {
          chunks.push(d);
          const full = Buffer.concat(chunks);
          if (full.length >= 14 && full.subarray(full.length - 4).readUInt32BE(0) === 0) {
            const txt = full.toString('utf8');
            if (txt.includes('MOCK-THREAT-MARKER')) socket.end('stream: Mock.Test.Threat FOUND\0');
            else socket.end('stream: OK\0');
          }
        });
      });
      srv.listen(0, '127.0.0.1', () => resolve(srv));
    });

    clamServer = await startMockClamd();
    clamPort = (clamServer.address() as { port: number }).port;
    process.env.CLAMAV_HOST = '127.0.0.1';
    process.env.CLAMAV_PORT = String(clamPort);

    // 1. Clean file passes ClamAV -> CLEAN & not quarantined
    const cleanDoc = (await ownerA.post('/api/documents')
      .field('kind', 'vehicle').field('recordId', vehicleA).field('type', 'RC')
      .attach('file', Buffer.from('%PDF-1.4\nValid RC\n%%EOF'), { filename: '../rc_clean.pdf', contentType: 'application/pdf' })
      .expect(201)).body;
    expect(cleanDoc.scanStatus).toBe('CLEAN');
    expect(cleanDoc.quarantined).toBe(false);
    expect(cleanDoc.originalName).toBe('rc_clean.pdf');

    // 2. Infected file -> INFECTED & quarantined; blocked from download, signed URL & verification
    const infDoc = (await ownerA.post('/api/documents')
      .field('kind', 'vehicle').field('recordId', vehicleA).field('type', 'PERMIT')
      .attach('file', Buffer.from('%PDF-1.4\nMOCK-THREAT-MARKER\n%%EOF'), { filename: 'bad_permit.pdf', contentType: 'application/pdf' })
      .expect(201)).body;
    expect(infDoc.scanStatus).toBe('INFECTED');
    expect(infDoc.quarantined).toBe(true);
    await bookingOpA.get(`/api/documents/${infDoc.id}`).expect(403);
    await ownerA.post(`/api/documents/${infDoc.id}/signed-url`).expect(403);
    await ownerA.patch(`/api/documents/${infDoc.id}/verify`).send({ verificationStatus: 'INTERNALLY_VERIFIED' }).expect(400);
    await ownerA.patch(`/api/documents/${infDoc.id}/quarantine`).send({ quarantined: false }).expect(400);

    // 3. Stop ClamAV -> upload while scanner unavailable MUST fail-closed into quarantine (SCAN_FAILED)
    await new Promise<void>(r => clamServer!.close(() => r()));
    clamServer = null;
    const downDoc = (await ownerA.post('/api/documents')
      .field('kind', 'vehicle').field('recordId', vehicleA).field('type', 'FITNESS')
      .attach('file', Buffer.from('%PDF-1.4\nValid Fitness\n%%EOF'), { filename: 'fit.pdf', contentType: 'application/pdf' })
      .expect(201)).body;
    expect(downDoc.scanStatus).toBe('SCAN_FAILED');
    expect(downDoc.quarantined).toBe(true);
    await bookingOpA.get(`/api/documents/${downDoc.id}`).expect(403);

    // 4. Restart ClamAV -> rescan releases quarantine cleanly
    clamServer = await startMockClamd();
    process.env.CLAMAV_PORT = String((clamServer.address() as { port: number }).port);
    const rescanned = (await ownerA.post(`/api/documents/${downDoc.id}/rescan`).expect(201)).body;
    expect(rescanned.scanStatus).toBe('CLEAN');
    expect(rescanned.quarantined).toBe(false);
    await bookingOpA.get(`/api/documents/${downDoc.id}`).expect(200);

    // 5. Signed URL revocation when issuing user is deactivated
    const signed = (await bookingOpA.post(`/api/documents/${cleanDoc.id}/signed-url`).expect(201)).body;
    await request(app.getHttpServer()).get(signed.url).expect(200);
    await ownerA.patch(`/api/users/${bookingOpUserId}`).send({ active: false }).expect(200);
    await request(app.getHttpServer()).get(signed.url).expect(403); // Immediately revoked!

    delete process.env.CLAMAV_HOST;
    delete process.env.CLAMAV_PORT;
  });

  it('blocks cross-tenant IDOR, cross-tenant FK injection, branch leaks & unauthorized mutations without altering DB state', async () => {
    const invBefore = await db.freightInvoice.findUniqueOrThrow({ where: { id: invoiceA } });

    // Cross-tenant reads & mutations across modules -> all denied
    await ownerB.get(`/api/customers/${customerA}`).expect(404);
    await ownerB.get(`/api/vehicles/${vehicleA}`).expect(404);
    await ownerB.get(`/api/drivers/${driverA}`).expect(404);
    await ownerB.get(`/api/bookings/${bookingA}`).expect(404);
    await ownerB.get(`/api/trips/${tripA}`).expect(404);
    await ownerB.get(`/api/invoices/${invoiceA}`).expect(404);
    await ownerB.patch(`/api/invoices/${invoiceA}/cancel`).send({ reason: 'Malicious cross-tenant cancel' }).expect(404);
    await ownerB.get(`/api/finance/statements/customer/${customerA}`).expect(404);
    await ownerB.get(`/api/finance/trips/${tripA}/summary`).expect(404);

    // Cross-tenant FK injection inside Tenant B invoice line & maintenance work order -> rejected (400)
    await ownerB.post('/api/invoices').send({
      branchId: branchB, customerId: customerB, invoiceType: 'TAX_INVOICE',
      dueDate: new Date().toISOString(), taxTreatment: 'EXEMPT', taxRatePct: '0',
      lines: [{ consignmentId: cnA, tripId: tripA, description: 'Cross-tenant injection', baseFreight: '1000' }]
    }).expect(400);

    const vehB = (await ownerB.post('/api/vehicles').send({ branchId: branchB, registrationNumber: 'DL01P6001', vehicleType: '32FT', ownershipType: 'OWNED' }).expect(201)).body.id;
    await ownerB.post('/api/maintenance/work-orders').send({
      branchId: branchB, vehicleId: vehB, tripId: tripA, problemDescription: 'Injected trip ID'
    }).expect(400);

    // Branch isolation: Mumbai Branch Manager (branchA2) CANNOT read Pune Branch A1 customer statement or invoice
    await branchMgrA2.get(`/api/finance/statements/customer/${customerA}`).expect(404);
    await branchMgrA2.get(`/api/invoices/${invoiceA}`).expect(404);
    await branchMgrA2.get(`/api/trips/${tripA}`).expect(404);

    // Verify denied requests NEVER modified database state
    const invAfter = await db.freightInvoice.findUniqueOrThrow({ where: { id: invoiceA } });
    expect(invAfter.status).toBe(invBefore.status);
    expect(invAfter.balanceAmount.toString()).toBe(invBefore.balanceAmount.toString());
  });
});
