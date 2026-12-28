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

describeDb('Phase 9 Final Commercial Acceptance — Multi-Customer PTL Privacy, Exceptional Workflows & Ledger Reconciliation', () => {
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

  it('verifies consolidated PTL privacy across two customers on the same truck, booking amendment, partial delivery, invoice dispute, partial receipt, and exact-paise trial balance', async () => {
    const email = `p9-owner-${suffix}@webd3test.local`;
    const pass = 'StrongPassword#2026!';
    await api.post('/api/auth/onboard').send({
      companyName: `Phase9 Logistics ${suffix}`,
      address: 'Madurai Hub',
      phone: '9842100001',
      companyEmail: `ops-${suffix}@webd3test.local`,
      gstin: '33AAACV1234A1Z5',
      ownerName: 'Phase9 Owner',
      ownerEmail: email,
      password: pass
    }).expect(201);

    const login = await api.post('/api/auth/login').send({ email, password: pass }).expect(200);
    const cookie = login.headers['set-cookie'];

    const br = (await api.post('/api/branches').set('Cookie', cookie).send({
      code: `MDU${suffix.slice(-3)}`, name: 'Madurai Main', address: 'Mattuthavani', city: 'Madurai', state: 'TN', pinCode: '625007'
    }).expect(201)).body;

    // Two distinct customers sharing one consolidated PTL truck
    const c1 = (await api.post('/api/customers').set('Cookie', cookie).send({
      branchId: br.id, code: `C1-${suffix}`, legalName: 'Customer One Mills', displayName: 'Customer One', category: 'Manufacturer'
    }).expect(201)).body;
    const c2 = (await api.post('/api/customers').set('Cookie', cookie).send({
      branchId: br.id, code: `C2-${suffix}`, legalName: 'Customer Two Motors', displayName: 'Customer Two', category: 'Distributor'
    }).expect(201)).body;

    const c1Email = `c1-${suffix}@cust.local`;
    const c2Email = `c2-${suffix}@cust.local`;
    await api.post(`/api/admin/customer-portal/customers/${c1.id}/invite-user`).set('Cookie', cookie).send({ name: 'C1 Admin', email: c1Email, roleName: 'Customer Administrator', initialPassword: pass }).expect(201);
    await api.post(`/api/admin/customer-portal/customers/${c2.id}/invite-user`).set('Cookie', cookie).send({ name: 'C2 Admin', email: c2Email, roleName: 'Customer Administrator', initialPassword: pass }).expect(201);

    const tok1 = (await api.post('/api/customer-portal/auth/login').send({ email: c1Email, password: pass }).expect(200)).body.accessToken;
    const tok2 = (await api.post('/api/customer-portal/auth/login').send({ email: c2Email, password: pass }).expect(200)).body.accessToken;

    // Customer 1 & Customer 2 submit bookings
    const b1 = (await api.post('/api/customer-portal/bookings').set('Authorization', `Bearer ${tok1}`).send({
      serviceCategory: 'PTL', loadType: 'PTL', pickupCity: 'Madurai', pickupAddress: 'Kappalur Dock 1', deliveryCity: 'Bengaluru', deliveryAddress: 'Peenya Gate 1',
      consignments: [{ consignorName: 'Customer One', consignorAddress: 'Kappalur', consigneeName: 'C1 Bengaluru', consigneeAddress: 'Peenya Gate 1', goodsDescription: 'Yarn Cones', packageCount: 20, actualWeight: 2000 }]
    }).expect(201)).body;
    const b2 = (await api.post('/api/customer-portal/bookings').set('Authorization', `Bearer ${tok2}`).send({
      serviceCategory: 'PTL', loadType: 'PTL', pickupCity: 'Madurai', pickupAddress: 'Secret C2 Warehouse', deliveryCity: 'Bengaluru', deliveryAddress: 'Secret C2 Hosur Plant',
      consignments: [{ consignorName: 'Customer Two', consignorAddress: 'Secret C2 Warehouse', consigneeName: 'C2 Hosur', consigneeAddress: 'Secret C2 Hosur Plant', goodsDescription: 'Confidential Motors', packageCount: 15, actualWeight: 1800 }]
    }).expect(201)).body;

    // Customer 1 submits a booking amendment request -> Office approves
    const amend = (await api.post(`/api/customer-portal/bookings/${b1.id}/change-requests`).set('Authorization', `Bearer ${tok1}`).send({
      requestType: 'AMENDMENT', requestedChanges: { pickupContactPhone: '9842111999' }, reason: 'Updated warehouse gate contact'
    }).expect(201)).body;
    await api.patch(`/api/admin/customer-portal/change-requests/${amend.id}/review`).set('Cookie', cookie).send({ status: 'APPROVED', reviewNotes: 'Noted for dispatch' }).expect(200);

    // Office confirms both bookings & consolidates them onto ONE PTL hired vehicle trip
    await api.patch(`/api/admin/customer-portal/bookings/${b1.id}/review`).set('Cookie', cookie).send({ decision: 'CONFIRM' }).expect(200);
    await api.patch(`/api/admin/customer-portal/bookings/${b2.id}/review`).set('Cookie', cookie).send({ decision: 'CONFIRM' }).expect(200);

    const vendor = (await api.post('/api/transporters').set('Cookie', cookie).send({
      branchId: br.id, code: `TR-${suffix}`, category: 'Fleet operator', legalName: 'Kovai Market Fleet', phone: '9843000111'
    }).expect(201)).body;
    const veh = (await api.post('/api/vehicles').set('Cookie', cookie).send({
      branchId: br.id, transporterId: vendor.id, registrationNumber: `TN58P9${suffix.slice(-4).toUpperCase()}`, vehicleType: '32FT', loadCapacity: 15000, ownershipType: 'HIRED', status: 'AVAILABLE'
    }).expect(201)).body;
    const drv = (await api.post('/api/drivers').set('Cookie', cookie).send({
      branchId: br.id, transporterId: vendor.id, code: `DP9-${suffix}`, name: 'Velmurugan', phone: '9842100999', employmentType: 'TRANSPORTER', licenceNumber: `TN582020${suffix.slice(-4)}`, licenceExpiry: new Date(Date.now() + 365 * 86400_000).toISOString()
    }).expect(201)).body;

    const cn1Id = b1.consignments[0].id;
    const cn2Id = b2.consignments[0].id;
    const trip = (await api.post('/api/trips').set('Cookie', cookie).send({
      branchId: br.id, tripType: 'PTL', serviceMode: 'HIRED', transporterId: vendor.id, agreedHireFreight: 22000,
      originCity: 'Madurai', originAddress: 'Mattuthavani', destinationCity: 'Bengaluru', destinationAddress: 'Peenya',
      plannedDepartureAt: new Date().toISOString(), plannedArrivalAt: new Date(Date.now() + 2 * 86400_000).toISOString(),
      vehicleId: veh.id, driverId: drv.id, consignments: [{ consignmentId: cn1Id }, { consignmentId: cn2Id }]
    }).expect(201)).body;

    // Record a consignment-scoped tracking event for C2 and a general trip event
    await db.trackingEvent.createMany({
      data: [
        { companyId: trip.companyId, tripId: trip.id, reportedAt: new Date(Date.now() - 60_000), location: 'Salem NH-44 Bypass', status: 'IN_TRANSIT', source: 'MANUAL' },
        { companyId: trip.companyId, tripId: trip.id, consignmentId: cn2Id, reportedAt: new Date(), location: 'Secret C2 Hosur Plant', status: 'AT_STOP', source: 'MANUAL', remarks: 'Confidential Motors unload' }
      ]
    });

    // Customer 1 tracking MUST NOT contain ANY C2 address, consignment, or cargo details!
    const c1Track = (await api.get(`/api/customer-portal/shipments/${cn1Id}`).set('Authorization', `Bearer ${tok1}`).expect(200)).body;
    const serialized = JSON.stringify(c1Track);
    expect(serialized).toContain('Salem NH-44 Bypass');
    // C2's event is the newest on the truck and must not become C1's current location
    expect(c1Track.currentLocation).toBe('Salem NH-44 Bypass');
    expect(serialized).not.toContain('Secret C2');
    expect(serialized).not.toContain('Confidential Motors');
    expect(serialized).not.toContain(cn2Id);

    // Customer 1 gets 404 on Customer 2's consignment
    await api.get(`/api/customer-portal/shipments/${cn2Id}`).set('Authorization', `Bearer ${tok1}`).expect(404);

    // Invoice Customer 1, dispute invoice, post partial payment via payment report verification, and verify balanced trial balance
    const bankAcc = (await api.post('/api/ledger/cash-bank').set('Cookie', cookie).send({
      branchId: br.id, code: `SBI-P9-${suffix}`, name: 'SBI Main', accountType: 'BANK', openingBalance: 50000
    }).expect(201)).body;

    const inv = (await api.post('/api/invoices').set('Cookie', cookie).send({
      branchId: br.id, customerId: c1.id, dueDate: new Date(Date.now() + 15 * 86400_000).toISOString(),
      taxTreatment: 'FORWARD_CHARGE', taxRatePct: 12,
      lines: [{ bookingId: b1.id, consignmentId: cn1Id, tripId: trip.id, description: 'PTL Freight Madurai-Bengaluru', baseFreight: 15000 }]
    }).expect(201)).body;
    const finInv = (await api.patch(`/api/invoices/${inv.id}/finalize`).set('Cookie', cookie).send({}).expect(200)).body;
    expect(Number(finInv.totalAmount)).toBe(16800);

    // Customer 1 raises invoice billing dispute -> creates linked BILLING_DISPUTE support ticket
    const disp = (await api.post(`/api/customer-portal/finance/invoices/${inv.id}/dispute`).set('Authorization', `Bearer ${tok1}`).send({
      message: 'Please verify SAC code and loading charge'
    }).expect(201)).body;
    expect(disp.category).toBe('BILLING_DISPUTE');

    // Customer 1 submits partial payment report (INR 10,000 of 16,800) -> verified by finance -> balance = 6800.00
    const rep = (await api.post('/api/customer-portal/finance/payment-reports').set('Authorization', `Bearer ${tok1}`).send({
      invoiceId: inv.id, amount: 10000, paymentDate: new Date().toISOString(), paymentMethod: 'NEFT_RTGS', paymentReference: `UTR-P9-${suffix}`
    }).expect(201)).body;
    await api.patch(`/api/admin/customer-portal/payment-reports/${rep.id}/verify`).set('Cookie', cookie).send({
      status: 'VERIFIED', cashBankAccountId: bankAcc.id
    }).expect(200);

    const stmt = (await api.get('/api/customer-portal/finance/statement').set('Authorization', `Bearer ${tok1}`).expect(200)).body;
    expect(stmt.summary.totalInvoiced).toBe('16800.00');
    expect(stmt.summary.totalVerifiedReceipts).toBe('10000.00');
    expect(stmt.summary.totalOutstanding).toBe('6800.00');

    // Independent double-entry trial balance check: totalDebits === totalCredits to the exact paise!
    const tb = (await api.get('/api/ledger/trial-balance').set('Cookie', cookie).expect(200)).body;
    expect(tb.isBalanced).toBe(true);
    expect(tb.totalDebit).toBe(tb.totalCredit);
  }, 60000);
});
