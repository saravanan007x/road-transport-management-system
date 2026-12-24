import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NestFactory } from '@nestjs/core';
import { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from './module';
import { Db } from './db';
import { clearCustomerPortalRateLimits } from './customer-portal';

const hasDb = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);
const describeDb = hasDb ? describe : describe.skip;

describeDb('Phase 8 Customer Portal — Cross-App End-to-End & Security Isolation Integration', () => {
  let app: INestApplication;
  let db: Db;
  let api: any;
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    clearCustomerPortalRateLimits();
    app = await NestFactory.create(AppModule, { logger: false });
    app.use(cookieParser());
    await app.init();
    db = app.get(Db);
    api = request(app.getHttpServer());
  }, 30000);

  afterAll(async () => {
    await app?.close();
  });

  async function onboardCompany(tag: string) {
    const email = `owner-${tag}-${suffix}@webd3test.local`;
    const password = 'StrongPassword#2026!';
    const ob = await api.post('/api/auth/onboard').send({
      companyName: `Transporter ${tag} ${suffix}`,
      address: '100 Transport Nagar, Chennai',
      phone: '9840011223',
      companyEmail: `info-${tag}-${suffix}@webd3test.local`,
      gstin: '33AABCU9603R1ZM',
      ownerName: `Owner ${tag}`,
      ownerEmail: email,
      password
    });
    expect(ob.status).toBe(201);
    const login = await api.post('/api/auth/login').send({ email, password });
    expect(login.status).toBe(200);
    const cookie = login.headers['set-cookie'];
    const branch = await api.post('/api/branches').set('Cookie', cookie).send({
      code: `BR-${tag}`,
      name: `Main Branch ${tag}`,
      address: 'Chennai Hub',
      city: 'Chennai',
      state: 'Tamil Nadu',
      pinCode: '600001'
    });
    expect(branch.status).toBe(201);
    return { cookie, branchId: branch.body.id };
  }

  it('executes full cross-application lifecycle (Customer -> Admin -> Driver -> Admin -> Customer) and enforces strict isolation', async () => {
    const t1 = await onboardCompany('p8a');
    const t2 = await onboardCompany('p8b');

    // 1. Setup Customer A (active), Customer B (same tenant), Customer Empty (empty state), Vehicle, Driver, Selling Rate Card, Cash/Bank account
    const custA = (await api.post('/api/customers').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      code: `CUSTA-${suffix}`,
      legalName: 'Apex Auto Components Pvt Ltd',
      displayName: 'Apex Auto',
      category: 'Manufacturer',
      gstin: '33AAACA1234A1Z5',
      phone: '9840123456',
      email: `apex-${suffix}@cust.local`
    })).body;

    const custB = (await api.post('/api/customers').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      code: `CUSTB-${suffix}`,
      legalName: 'Beta Textiles Ltd',
      displayName: 'Beta Textiles',
      category: 'Distributor',
      phone: '9840999888',
      email: `beta-${suffix}@cust.local`
    })).body;

    const custEmpty = (await api.post('/api/customers').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      code: `CUSTE-${suffix}`,
      legalName: 'Empty Logistics Client',
      displayName: 'Empty Client',
      category: 'Retailer'
    })).body;

    const custT2 = (await api.post('/api/customers').set('Cookie', t2.cookie).send({
      branchId: t2.branchId,
      code: `CUST2-${suffix}`,
      legalName: 'Tenant 2 Customer',
      displayName: 'T2 Client',
      category: 'Business'
    })).body;

    // Create selling rate card (Chennai -> Bengaluru)
    const rateCard = await api.post('/api/rate-cards').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      code: `RC-P8-${suffix}`,
      name: 'Apex Chennai-Bengaluru FTL',
      rateScope: 'CUSTOMER',
      side: 'SELLING',
      customerId: custA.id,
      originCity: 'Chennai',
      destinationCity: 'Bengaluru',
      vehicleCategory: '32FT',
      pricingMethod: 'FIXED_TRIP',
      baseRate: 25000,
      loadingCharge: 1000,
      unloadingCharge: 500,
      effectiveFrom: new Date(Date.now() - 86400_000).toISOString(),
      effectiveTo: new Date(Date.now() + 90 * 86400_000).toISOString()
    });
    expect(rateCard.status).toBe(201);
    await api.patch(`/api/rate-cards/${rateCard.body.id}/approve`).set('Cookie', t1.cookie).send({ approvalStatus: 'APPROVED' });

    // Create vehicle, driver, and driver mobile account
    const vehicle = (await api.post('/api/vehicles').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      registrationNumber: `TN09P8${suffix.slice(-4).toUpperCase()}`,
      vehicleType: '32FT',
      loadCapacity: 15000,
      ownershipType: 'OWNED',
      status: 'AVAILABLE'
    })).body;
    const driver = (await api.post('/api/drivers').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      code: `DRV-P8-${suffix}`,
      name: 'Suresh Kumar',
      phone: '9840777666',
      employmentType: 'EMPLOYEE',
      licenceNumber: `TN092020${suffix.slice(-4)}`,
      licenceExpiry: new Date(Date.now() + 365 * 86400_000).toISOString()
    })).body;
    const driverPass = 'DriverPass#2026!';
    const driverEmail = `driver-p8-${suffix}@webd3test.local`;
    const drvAct = await api.post(`/api/admin/driver-app/drivers/${driver.id}/activate`).set('Cookie', t1.cookie).send({
      email: driverEmail,
      phone: '9840777666',
      initialPassword: driverPass
    });
    expect(drvAct.status).toBe(201);

    // Cash/bank account for payment verification
    const bankAcc = (await api.post('/api/ledger/cash-bank').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      code: `HDFC-P8-${suffix}`,
      name: 'HDFC Current Account',
      accountType: 'BANK',
      openingBalance: 100000
    })).body;
    expect(bankAcc.id).toBeTruthy();

    // 2. Admin enables Customer Portal & invites Customer A Admin, Customer A Shipment Viewer, Customer B Admin, Empty Client Admin, Tenant 2 Customer Admin
    const enableA = await api.post(`/api/admin/customer-portal/customers/${custA.id}/enable`).set('Cookie', t1.cookie).send({
      portalEnabled: true,
      portalVisibilityPolicy: { showDriverContact: false, showExactGps: true, allowPublicTrackingShare: true }
    });
    expect(enableA.status).toBe(200);

    const custPass = 'CustomerPass#2026!';
    const custAdminEmail = `apex-admin-${suffix}@cust.local`;
    const custViewerEmail = `apex-viewer-${suffix}@cust.local`;
    const custBEmail = `beta-admin-${suffix}@cust.local`;
    const custEmptyEmail = `empty-admin-${suffix}@cust.local`;
    const custT2Email = `t2-admin-${suffix}@cust.local`;

    const invA = await api.post(`/api/admin/customer-portal/customers/${custA.id}/invite-user`).set('Cookie', t1.cookie).send({
      name: 'Priya Menon',
      email: custAdminEmail,
      roleName: 'Customer Administrator',
      initialPassword: custPass
    });
    expect(invA.status).toBe(201);

    const invViewer = await api.post(`/api/admin/customer-portal/customers/${custA.id}/invite-user`).set('Cookie', t1.cookie).send({
      name: 'Karthik Viewer',
      email: custViewerEmail,
      roleName: 'Customer Shipment Viewer',
      initialPassword: custPass
    });
    expect(invViewer.status).toBe(201);

    await api.post(`/api/admin/customer-portal/customers/${custB.id}/invite-user`).set('Cookie', t1.cookie).send({
      name: 'Beta Manager',
      email: custBEmail,
      roleName: 'Customer Administrator',
      initialPassword: custPass
    });
    await api.post(`/api/admin/customer-portal/customers/${custEmpty.id}/invite-user`).set('Cookie', t1.cookie).send({
      name: 'Empty User',
      email: custEmptyEmail,
      roleName: 'Customer Administrator',
      initialPassword: custPass
    });
    await api.post(`/api/admin/customer-portal/customers/${custT2.id}/invite-user`).set('Cookie', t2.cookie).send({
      name: 'T2 User',
      email: custT2Email,
      roleName: 'Customer Administrator',
      initialPassword: custPass
    });

    // Customer logins
    const loginA = await api.post('/api/customer-portal/auth/login').send({ email: custAdminEmail, password: custPass });
    expect(loginA.status).toBe(200);
    const tokenA = loginA.body.accessToken;

    const loginViewer = await api.post('/api/customer-portal/auth/login').send({ email: custViewerEmail, password: custPass });
    expect(loginViewer.status).toBe(200);
    const tokenViewer = loginViewer.body.accessToken;

    const loginB = await api.post('/api/customer-portal/auth/login').send({ email: custBEmail, password: custPass });
    expect(loginB.status).toBe(200);
    const tokenB = loginB.body.accessToken;

    const loginEmpty = await api.post('/api/customer-portal/auth/login').send({ email: custEmptyEmail, password: custPass });
    const tokenEmpty = loginEmpty.body.accessToken;

    const loginT2 = await api.post('/api/customer-portal/auth/login').send({ email: custT2Email, password: custPass });
    const tokenT2 = loginT2.body.accessToken;

    // Empty customer dashboard returns honest zeroes
    const emptyDash = await api.get('/api/customer-portal/dashboard').set('Authorization', `Bearer ${tokenEmpty}`);
    expect(emptyDash.status).toBe(200);
    expect(emptyDash.body.kpis.totalEnquiries).toBe(0);
    expect(emptyDash.body.recentShipments).toEqual([]);

    // Role gating: Customer Admin cannot hit internal admin APIs or driver APIs
    expect((await api.get('/api/bookings').set('Authorization', `Bearer ${tokenA}`)).status).toBe(403);
    expect((await api.get('/api/driver/profile').set('Authorization', `Bearer ${tokenA}`)).status).toBe(403);
    // Role gating: Shipment Viewer gets 403 on finance endpoints and financial=null on dashboard
    expect((await api.get('/api/customer-portal/finance/invoices').set('Authorization', `Bearer ${tokenViewer}`)).status).toBe(403);
    const viewerDash = await api.get('/api/customer-portal/dashboard').set('Authorization', `Bearer ${tokenViewer}`);
    expect(viewerDash.status).toBe(200);
    expect(viewerDash.body.financial).toBeNull();

    // 3. Customer A requests indicative estimate & submits Freight Enquiry
    const est = await api.post('/api/customer-portal/enquiries/estimate').set('Authorization', `Bearer ${tokenA}`).send({
      originCity: 'Chennai',
      destinationCity: 'Bengaluru',
      loadType: 'FTL',
      actualWeight: 8000,
      packageCount: 40
    });
    expect(est.status).toBe(200);
    expect(est.body.available).toBe(true);
    expect(est.body.indicativeOnly).toBe(true);
    expect(est.body.estimatedTransporterCost).toBeUndefined();

    const enq = await api.post('/api/customer-portal/enquiries').set('Authorization', `Bearer ${tokenA}`).send({
      pickupAddress: 'Ambattur Industrial Estate, Chennai',
      pickupCity: 'Chennai',
      deliveryAddress: 'Peenya Phase 2, Bengaluru',
      deliveryCity: 'Bengaluru',
      expectedPickupDate: new Date(Date.now() + 86400_000).toISOString(),
      expectedDeliveryDate: new Date(Date.now() + 3 * 86400_000).toISOString(),
      serviceType: 'FTL',
      loadType: 'FTL',
      requiredVehicleType: '32FT',
      items: [{ description: 'Precision Gears', packageCount: 40, actualWeight: 8000 }]
    });
    expect(enq.status).toBe(201);

    // 4. Transporter Admin creates & approves Quotation with internal purchase cost / margin
    const qtn = await api.post('/api/quotations').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      enquiryId: enq.body.id,
      customerId: custA.id,
      validUntil: new Date(Date.now() + 14 * 86400_000).toISOString(),
      originAddress: 'Ambattur Industrial Estate',
      originCity: 'Chennai',
      destinationAddress: 'Peenya Phase 2',
      destinationCity: 'Bengaluru',
      serviceType: 'FTL',
      loadType: 'FTL',
      requiredVehicleType: '32FT',
      baseFreight: 26500,
      taxRatePct: 12,
      estimatedTransporterCost: 19000,
      estimatedDirectExpenses: 1500,
      items: [{ description: 'Precision Gears', packageCount: 40, actualWeight: 8000, chargeableWeight: 8000 }]
    });
    expect(qtn.status).toBe(201);
    await api.patch(`/api/quotations/${qtn.body.id}/status`).set('Cookie', t1.cookie).send({ status: 'SENT' });

    // Customer A fetches quotation — internal cost & margin MUST be stripped!
    const custQtn = await api.get(`/api/customer-portal/quotations/${qtn.body.id}`).set('Authorization', `Bearer ${tokenA}`);
    expect(custQtn.status).toBe(200);
    expect(custQtn.body.estimatedTransporterCost).toBeUndefined();
    expect(custQtn.body.estimatedGrossProfit).toBeUndefined();
    expect(custQtn.body.estimatedMarginPct).toBeUndefined();

    // Customer A downloads quotation PDF
    const qtnPdf = await api.get(`/api/customer-portal/quotations/${qtn.body.id}/pdf`).set('Authorization', `Bearer ${tokenA}`);
    expect(qtnPdf.status).toBe(200);
    expect(qtnPdf.headers['content-type']).toContain('application/pdf');

    // Customer A accepts quotation with version lock
    const acc = await api.post(`/api/customer-portal/quotations/${qtn.body.id}/respond`).set('Authorization', `Bearer ${tokenA}`).send({
      action: 'ACCEPT',
      versionNumber: 1,
      note: 'Approved by Apex procurement'
    });
    expect(acc.status).toBe(200);
    expect(acc.body.status).toBe('ACCEPTED');
    expect(acc.body.customerAcceptedVersion).toBe(1);

    // 5. Customer A submits Booking Request from accepted quotation (stays PENDING_CONFIRMATION, readyForDispatch=false)
    const bkg = await api.post('/api/customer-portal/bookings').set('Authorization', `Bearer ${tokenA}`).send({
      quotationId: qtn.body.id,
      submitImmediately: true,
      customerPoNumber: 'APEX-PO-8899',
      serviceCategory: 'FTL',
      loadType: 'FTL',
      pickupAddress: 'Ambattur Industrial Estate, Chennai',
      pickupCity: 'Chennai',
      deliveryAddress: 'Peenya Phase 2, Bengaluru',
      deliveryCity: 'Bengaluru',
      scheduledPickupDate: new Date(Date.now() + 86400_000).toISOString(),
      expectedDeliveryDate: new Date(Date.now() + 3 * 86400_000).toISOString(),
      consignments: [{
        consignorName: 'Apex Auto Chennai',
        consignorAddress: 'Ambattur IE, Chennai',
        consigneeName: 'Apex Auto Bengaluru Plant',
        consigneeAddress: 'Peenya Phase 2, Bengaluru',
        goodsDescription: 'Precision Gears',
        packageCount: 40,
        actualWeight: 8000,
        customerInvoiceNumber: 'APEX-INV-101',
        freightPaymentMode: 'TO_BE_BILLED'
      }]
    });
    expect(bkg.status).toBe(201);
    expect(bkg.body.status).toBe('PENDING_CONFIRMATION');
    expect(bkg.body.readyForDispatch).toBe(false);
    const bookingId = bkg.body.id;
    const cnId = bkg.body.consignments[0].id;

    // Duplicate quotation conversion blocked with 409
    const dupBkg = await api.post('/api/customer-portal/bookings').set('Authorization', `Bearer ${tokenA}`).send({
      quotationId: qtn.body.id,
      pickupAddress: 'A', pickupCity: 'Chennai', deliveryAddress: 'B', deliveryCity: 'Bengaluru',
      consignments: [{ consignorName: 'A', consignorAddress: 'A', consigneeName: 'B', consigneeAddress: 'B', goodsDescription: 'X', packageCount: 1, actualWeight: 100 }]
    });
    expect(dupBkg.status).toBe(409);

    // 6. Transporter Admin confirms booking, creates Trip, allocates vehicle/driver, issues LR, dispatches
    const conf = await api.patch(`/api/admin/customer-portal/bookings/${bookingId}/review`).set('Cookie', t1.cookie).send({ decision: 'CONFIRM' });
    expect(conf.status).toBe(200);
    expect(conf.body.readyForDispatch).toBe(true);

    const trip = (await api.post('/api/trips').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      tripType: 'FTL',
      serviceMode: 'OWNED',
      originCity: 'Chennai',
      originAddress: 'Ambattur IE, Chennai',
      destinationCity: 'Bengaluru',
      destinationAddress: 'Peenya Phase 2, Bengaluru',
      plannedDepartureAt: new Date().toISOString(),
      plannedArrivalAt: new Date(Date.now() + 2 * 86400_000).toISOString(),
      vehicleId: vehicle.id,
      driverId: driver.id,
      consignments: [{ consignmentId: cnId }]
    })).body;
    expect(trip.id).toBeTruthy();
    const tripLegId = trip.consignments[0].id;

    const lr = (await api.post('/api/lorry-receipts').set('Cookie', t1.cookie).send({ consignmentId: cnId })).body;
    await api.patch(`/api/lorry-receipts/${lr.id}/issue`).set('Cookie', t1.cookie).send({ vehicleNumber: vehicle.registrationNumber, driverName: driver.name });
    await api.post(`/api/trips/${trip.id}/loading`).set('Cookie', t1.cookie).send({
      loadingSupervisor: 'Chennai Hub Sup',
      vehicleInspectionPassed: true,
      items: [{ tripConsignmentId: tripLegId, loadedPackages: 40, loadedWeightKg: '8000' }]
    });
    await api.post(`/api/trips/${trip.id}/checklist`).set('Cookie', t1.cookie).send({
      items: [{ code: 'DOC', label: 'Docs verified', mandatory: true, checked: true }]
    });
    const disp = await api.post(`/api/trips/${trip.id}/dispatch`).set('Cookie', t1.cookie).send({ dispatchOdometer: 50000 });
    expect(disp.status).toBe(201);

    // 7. Driver App logs in, posts GPS observation & delivery confirmation
    const drvLogin = await api.post('/api/driver/auth/login').send({ identifier: driverEmail, password: driverPass, deviceId: 'e2e-phone-1' });
    expect(drvLogin.status).toBe(200);
    const drvToken = drvLogin.body.accessToken;

    const gps = await api.post(`/api/driver/trips/${trip.id}/locations/batch`).set('Authorization', `Bearer ${drvToken}`).send({
      points: [{ clientEventId: `gps-${suffix}`, latitude: 12.9165, longitude: 79.1325, accuracyMeters: 12, speedKmh: 58, recordedAt: new Date().toISOString() }]
    });
    expect(gps.status).toBe(201);

    // 8. Customer A tracks shipment (sees real DRIVER_APP_GPS, hidden driver phone per policy) & creates/revokes public tracking link
    const track = await api.get(`/api/customer-portal/shipments/${cnId}`).set('Authorization', `Bearer ${tokenA}`);
    expect(track.status).toBe(200);
    expect(track.body.tripSummary.driverPhone).toBeNull();
    expect(track.body.timeline.some((e: any) => e.source === 'DRIVER_APP_GPS')).toBe(true);

    const share = await api.post(`/api/customer-portal/shipments/${cnId}/share-link`).set('Authorization', `Bearer ${tokenA}`).send({ label: 'Consignee link', expiresInHours: 24 });
    expect(share.status).toBe(201);
    const pubTrack = await api.get(`/api/public/track/${share.body.token}`);
    expect(pubTrack.status).toBe(200);
    expect(pubTrack.body.consignmentNumber).toBeTruthy();
    expect(pubTrack.body.originAddress).toBeUndefined(); // minimal non-sensitive fields only!

    await api.delete(`/api/customer-portal/share-links/${share.body.id}`).set('Authorization', `Bearer ${tokenA}`);
    expect((await api.get(`/api/public/track/${share.body.token}`)).status).toBe(404);

    // Driver records delivery; Admin verifies POD & issues finalized Freight Invoice
    const deliv = await api.post(`/api/driver/trips/${trip.id}/deliveries`).set('Authorization', `Bearer ${drvToken}`).send({
      tripConsignmentId: tripLegId,
      outcome: 'COMPLETE',
      attemptedPackages: 40,
      acceptedPackages: 40,
      deliveredWeightKg: 8000,
      recipientName: 'Ramesh Storekeeper',
      remarks: 'Received intact'
    });
    expect(deliv.status).toBe(201);
    await api.patch(`/api/deliveries/${deliv.body.id}/pod-verify`).set('Cookie', t1.cookie).send({ status: 'VERIFIED', notes: 'Signed POD checked' });

    const inv = await api.post('/api/invoices').set('Cookie', t1.cookie).send({
      branchId: t1.branchId,
      customerId: custA.id,
      dueDate: new Date(Date.now() + 15 * 86400_000).toISOString(),
      taxTreatment: 'FORWARD_CHARGE',
      taxRatePct: 12,
      lines: [{ bookingId, consignmentId: cnId, tripId: trip.id, lrNumber: lr.lrNumber, description: 'Freight Chennai-Bengaluru', baseFreight: 26500 }]
    });
    expect(inv.status).toBe(201);
    const finInv = await api.patch(`/api/invoices/${inv.body.id}/finalize`).set('Cookie', t1.cookie).send({});
    expect(finInv.status).toBe(200);
    const invoiceTotal = finInv.body.totalAmount;

    // 9. Customer A downloads Invoice PDF & LR PDF, submits external payment report (remains PENDING_VERIFICATION — balance NOT auto-cleared!)
    expect((await api.get(`/api/customer-portal/finance/invoices/${inv.body.id}/pdf`).set('Authorization', `Bearer ${tokenA}`)).status).toBe(200);
    expect((await api.get(`/api/customer-portal/lorry-receipts/${lr.id}/pdf`).set('Authorization', `Bearer ${tokenA}`)).status).toBe(200);

    const payRep = await api.post('/api/customer-portal/finance/payment-reports').set('Authorization', `Bearer ${tokenA}`).send({
      invoiceId: inv.body.id,
      amount: invoiceTotal,
      paymentDate: new Date().toISOString(),
      paymentMethod: 'NEFT_RTGS',
      paymentReference: `UTR-P8-${suffix}`,
      bankOrUpiInfo: 'HDFC NEFT'
    });
    expect(payRep.status).toBe(201);
    expect(payRep.body.status).toBe('PENDING_VERIFICATION');

    const stmtBefore = await api.get('/api/customer-portal/finance/statement').set('Authorization', `Bearer ${tokenA}`);
    expect(Number(stmtBefore.body.summary.totalOutstanding)).toBeGreaterThan(0);

    // Transporter Finance verifies payment report -> posts real PaymentTransaction + balanced journal -> balance becomes 0.00!
    const verPay = await api.patch(`/api/admin/customer-portal/payment-reports/${payRep.body.id}/verify`).set('Cookie', t1.cookie).send({
      status: 'VERIFIED',
      cashBankAccountId: bankAcc.id,
      verificationNotes: 'Matched in HDFC bank statement'
    });
    expect(verPay.status).toBe(200);
    expect(verPay.body.report.status).toBe('VERIFIED');
    expect(verPay.body.payment.voucherNumber).toBeTruthy();

    const stmtAfter = await api.get('/api/customer-portal/finance/statement').set('Authorization', `Bearer ${tokenA}`);
    expect(stmtAfter.body.summary.totalOutstanding).toBe('0.00');

    // 10. Support ticket: Admin internal note MUST NEVER be exposed to Customer A!
    const ticket = await api.post('/api/customer-portal/support/tickets').set('Authorization', `Bearer ${tokenA}`).send({
      category: 'POD_REQUEST',
      priority: 'MEDIUM',
      subject: 'Need stamped POD copy',
      message: 'Please share stamped POD for consignment.',
      consignmentId: cnId
    });
    expect(ticket.status).toBe(201);
    await api.post(`/api/admin/customer-portal/tickets/${ticket.body.id}/messages`).set('Cookie', t1.cookie).send({
      body: 'CONFIDENTIAL INTERNAL NOTE: driver delayed at toll',
      isInternalNote: true
    });
    await api.post(`/api/admin/customer-portal/tickets/${ticket.body.id}/messages`).set('Cookie', t1.cookie).send({
      body: 'Your verified POD is now available in the Document Centre.',
      isInternalNote: false
    });
    const custTicket = await api.get(`/api/customer-portal/support/tickets/${ticket.body.id}`).set('Authorization', `Bearer ${tokenA}`);
    expect(custTicket.status).toBe(200);
    expect(custTicket.body.messages.every((m: any) => !m.isInternalNote)).toBe(true);
    expect(custTicket.body.messages.some((m: any) => m.body.includes('CONFIDENTIAL INTERNAL NOTE'))).toBe(false);

    // 11. Reports & CSV export
    const rep = await api.get('/api/customer-portal/reports/overview').set('Authorization', `Bearer ${tokenA}`);
    expect(rep.status).toBe(200);
    expect(rep.body.totalShipments).toBe(1);
    const csvExp = await api.get('/api/customer-portal/reports/shipments/export?format=csv').set('Authorization', `Bearer ${tokenA}`);
    expect(csvExp.status).toBe(200);
    expect(csvExp.text).toContain('Consignment No');

    // 12. STRICT CROSS-CUSTOMER & CROSS-TENANT IDOR ISOLATION
    expect((await api.get(`/api/customer-portal/quotations/${qtn.body.id}`).set('Authorization', `Bearer ${tokenB}`)).status).toBe(404);
    expect((await api.get(`/api/customer-portal/bookings/${bookingId}`).set('Authorization', `Bearer ${tokenB}`)).status).toBe(404);
    expect((await api.get(`/api/customer-portal/shipments/${cnId}`).set('Authorization', `Bearer ${tokenB}`)).status).toBe(404);
    expect((await api.get(`/api/customer-portal/finance/invoices/${inv.body.id}/pdf`).set('Authorization', `Bearer ${tokenB}`)).status).toBe(404);
    expect((await api.get(`/api/customer-portal/support/tickets/${ticket.body.id}`).set('Authorization', `Bearer ${tokenB}`)).status).toBe(404);
    expect((await api.get(`/api/customer-portal/shipments/${cnId}`).set('Authorization', `Bearer ${tokenT2}`)).status).toBe(404);

    // 13. Session revocation on disabling Customer Portal
    await api.post(`/api/admin/customer-portal/customers/${custA.id}/enable`).set('Cookie', t1.cookie).send({ portalEnabled: false });
    expect((await api.get('/api/customer-portal/dashboard').set('Authorization', `Bearer ${tokenA}`)).status).toBe(401);
  }, 60000);
});
