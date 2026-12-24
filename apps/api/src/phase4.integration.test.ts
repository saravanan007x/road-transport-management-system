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
let finMgrA: ReturnType<typeof request.agent>;
let billingOpA: ReturnType<typeof request.agent>;
let auditorA: ReturnType<typeof request.agent>;
let ownerB: ReturnType<typeof request.agent>;

let companyA = '';
let companyB = '';
let branchA = '';
let customerA = '';
let transporterA = '';
let cashAccId = '';
let bankAccId = '';
let vehicle1 = '';
let hiredVeh = '';
let driver1 = '';
let driver2 = '';
let booking1 = '';
let booking2 = '';
let cn1 = '';
let cn2 = '';
let trip1 = '';
let trip2 = '';

async function cleanupCompany(companyId: string) {
  if (!companyId) return;
  const customers = await db.customer.findMany({ where: { companyId }, select: { id: true } });
  const users = await db.user.findMany({ where: { companyId }, select: { id: true } });
  await db.idempotencyKey.deleteMany({ where: { companyId } });
  await db.document.deleteMany({ where: { companyId } });
  await db.paymentTransaction.deleteMany({ where: { companyId } });
  await db.freightInvoice.deleteMany({ where: { companyId } });
  await db.vendorBill.deleteMany({ where: { companyId } });
  await db.vehicleHireAgreement.deleteMany({ where: { companyId } });
  await db.driverSettlement.deleteMany({ where: { companyId } });
  await db.driverAdvance.deleteMany({ where: { companyId } });
  await db.tripExpense.deleteMany({ where: { companyId } });
  await db.journalEntry.deleteMany({ where: { companyId } });
  await db.financialPeriod.deleteMany({ where: { companyId } });
  await db.ledgerAccount.deleteMany({ where: { companyId } });
  await db.cashBankAccount.deleteMany({ where: { companyId } });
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

describe.sequential('Phase 4 Finance & Accounting PostgreSQL API integration', () => {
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
    finMgrA = request.agent(app.getHttpServer());
    billingOpA = request.agent(app.getHttpServer());
    auditorA = request.agent(app.getHttpServer());
    ownerB = request.agent(app.getHttpServer());

    const onboard = (name: string) =>
      request(app.getHttpServer()).post('/api/auth/onboard').send({
        companyName: name, address: 'Pune', phone: '9876500000',
        companyEmail: `${name.toLowerCase().replaceAll(' ', '')}@example.test`,
        ownerName: 'Owner', ownerEmail: `owner-${name.toLowerCase().replaceAll(' ', '')}@example.test`, password
      });
    companyA = (await onboard('P4 Co A ' + suffix).expect(201)).body.companyId;
    companyB = (await onboard('P4 Co B ' + suffix).expect(201)).body.companyId;
    await ownerA.post('/api/auth/login').send({ email: `owner-p4coa${suffix}@example.test`, password }).expect(200);
    await ownerB.post('/api/auth/login').send({ email: `owner-p4cob${suffix}@example.test`, password }).expect(200);

    // Enable maker-checker enforcement on Company A
    await ownerA.patch('/api/company').send({ gstin: '27AABCD4444E1Z5', preferences: { enforceMakerChecker: true } }).expect(200);

    branchA = (await ownerA.post('/api/branches').send({ code: 'PNQ', name: 'Pune', address: 'Chakan', pinCode: '411001' }).expect(201)).body.id;
    customerA = (await ownerA.post('/api/customers').send({ branchId: branchA, code: 'C1', legalName: 'Apex Engineering Ltd', displayName: 'Apex Engineering', category: 'Manufacturer', gstin: '27AAACA9999K1Z1', creditLimit: '60000' }).expect(201)).body.id;
    transporterA = (await ownerA.post('/api/transporters').send({ branchId: branchA, code: 'TR1', category: 'Fleet operator', legalName: 'Sahyadri Carriers' }).expect(201)).body.id;

    // Create Finance Manager, Billing Operator, Auditor roles
    const roles = (await ownerA.get('/api/roles').expect(200)).body;
    const fmRole = roles.find((r: any) => r.name === 'Finance Manager');
    const boRole = roles.find((r: any) => r.name === 'Billing Operator');
    const auRole = roles.find((r: any) => r.name === 'Auditor');
    await ownerA.post('/api/users').send({ name: 'Fin Mgr', email: `fm-${suffix}@example.test`, password, roleId: fmRole.id, branchIds: [branchA] }).expect(201);
    await ownerA.post('/api/users').send({ name: 'Billing Op', email: `bo-${suffix}@example.test`, password, roleId: boRole.id, branchIds: [branchA] }).expect(201);
    await ownerA.post('/api/users').send({ name: 'Auditor', email: `au-${suffix}@example.test`, password, roleId: auRole.id, branchIds: [branchA] }).expect(201);
    await finMgrA.post('/api/auth/login').send({ email: `fm-${suffix}@example.test`, password }).expect(200);
    await billingOpA.post('/api/auth/login').send({ email: `bo-${suffix}@example.test`, password }).expect(200);
    await auditorA.post('/api/auth/login').send({ email: `au-${suffix}@example.test`, password }).expect(200);

    cashAccId = (await ownerA.post('/api/ledger/cash-bank').send({ branchId: branchA, code: 'CASH1', name: 'Branch Cash', accountType: 'CASH', openingBalance: '100000' }).expect(201)).body.id;
    bankAccId = (await ownerA.post('/api/ledger/cash-bank').send({ branchId: branchA, code: 'BANK1', name: 'Main Bank', accountType: 'BANK', bankName: 'HDFC', accountNumber: '123456', ifscCode: 'HDFC0001', openingBalance: '500000' }).expect(201)).body.id;

    vehicle1 = (await ownerA.post('/api/vehicles').send({ branchId: branchA, registrationNumber: 'MH12F40001', vehicleType: '19FT', loadCapacity: '10000', ownershipType: 'OWNED' }).expect(201)).body.id;
    hiredVeh = (await ownerA.post('/api/vehicles').send({ branchId: branchA, transporterId: transporterA, registrationNumber: 'MH04F40002', vehicleType: '32FT', loadCapacity: '15000', ownershipType: 'HIRED' }).expect(201)).body.id;
    driver1 = (await ownerA.post('/api/drivers').send({ branchId: branchA, code: 'D1', name: 'Driver A', phone: '9876500111', employmentType: 'EMPLOYEE', licenceNumber: 'MH12F4DRV1', licenceExpiry: '2029-12-31T00:00:00.000Z' }).expect(201)).body.id;
    driver2 = (await ownerA.post('/api/drivers').send({ branchId: branchA, code: 'D2', name: 'Driver B', phone: '9876500222', employmentType: 'TRANSPORTER', transporterId: transporterA, licenceNumber: 'MH12F4DRV2', licenceExpiry: '2029-12-31T00:00:00.000Z' }).expect(201)).body.id;

    booking1 = (await ownerA.post('/api/bookings').send({ branchId: branchA, customerId: customerA, serviceCategory: 'PTL', loadType: 'PTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Bhiwandi', deliveryCity: 'Mumbai', totalPackages: 10, actualWeight: '4000', chargeableWeight: '4000', baseFreight: '30000' }).expect(201)).body.id;
    booking2 = (await ownerA.post('/api/bookings').send({ branchId: branchA, customerId: customerA, serviceCategory: 'PTL', loadType: 'PTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Thane', deliveryCity: 'Mumbai', totalPackages: 5, actualWeight: '2000', chargeableWeight: '2000', baseFreight: '20000' }).expect(201)).body.id;
    await ownerA.patch(`/api/bookings/${booking1}/status`).send({ status: 'CONFIRMED' }).expect(200);
    await ownerA.patch(`/api/bookings/${booking2}/status`).send({ status: 'CONFIRMED' }).expect(200);

    cn1 = (await ownerA.post('/api/consignments').send({ bookingId: booking1, consignorName: 'Apex', consignorAddress: 'Chakan', consigneeName: 'Mumbai', consigneeAddress: 'Bhiwandi', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi', goodsDescription: 'Parts A', packageCount: 10, actualWeight: '4000', chargeableWeight: '4000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '30000' }).expect(201)).body.id;
    cn2 = (await ownerA.post('/api/consignments').send({ bookingId: booking2, consignorName: 'Apex', consignorAddress: 'Chakan', consigneeName: 'Thane', consigneeAddress: 'Thane', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Thane', goodsDescription: 'Parts B', packageCount: 5, actualWeight: '2000', chargeableWeight: '2000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '20000' }).expect(201)).body.id;

    const dep = new Date(Date.now() + 3600000).toISOString();
    const arr = new Date(Date.now() + 24 * 3600000).toISOString();
    trip1 = (await ownerA.post('/api/trips').send({ branchId: branchA, tripType: 'PTL', serviceMode: 'OWNED', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi', plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: vehicle1, driverId: driver1, consignments: [{ consignmentId: cn1 }, { consignmentId: cn2 }] }).expect(201)).body.id;
    trip2 = (await ownerA.post('/api/trips').send({ branchId: branchA, tripType: 'FTL', serviceMode: 'HIRED', transporterId: transporterA, originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Thane', plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: hiredVeh, driverId: driver2, consignments: [{ consignmentId: cn2 }] }).expect(201)).body.id;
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

  it('Modules 18 & 19: maker-checker, fuel efficiency, duplicate receipt prevention, expense reversal, multiple driver advances & unused vs insufficient settlements', async () => {
    // Record 2 fuel fills for vehicle1 (odometer 10000 -> 10400 with 80L second fill => 5.00 km/L)
    const exp1 = (await ownerA.post('/api/expenses').send({ tripId: trip1, category: 'DIESEL', paidBy: 'DRIVER', quantity: '60', unitPrice: '90', odometerReading: 10000, receiptRef: 'RCP-F1' }).expect(201)).body;
    // Duplicate receipt reference rejected (409)
    await ownerA.post('/api/expenses').send({ tripId: trip1, category: 'DIESEL', paidBy: 'DRIVER', quantity: '60', unitPrice: '90', receiptRef: 'RCP-F1' }).expect(409);
    // Maker-checker: ownerA created exp1 so ownerA CANNOT approve exp1 (403); finMgrA CAN approve (200)
    await ownerA.patch(`/api/expenses/${exp1.id}/approve`).expect(403);
    await finMgrA.patch(`/api/expenses/${exp1.id}/approve`).expect(200);

    const exp2 = (await ownerA.post('/api/expenses').send({ tripId: trip1, category: 'DIESEL', paidBy: 'COMPANY_CASH', cashBankAccountId: cashAccId, quantity: '80', unitPrice: '90', odometerReading: 10400, receiptRef: 'RCP-F2' }).expect(201)).body;
    await finMgrA.patch(`/api/expenses/${exp2.id}/approve`).expect(200);

    const fuelRpt = (await finMgrA.get(`/api/expenses/fuel-report?vehicleId=${vehicle1}`).expect(200)).body;
    expect(fuelRpt[0].kmPerLitre).toBe('5.00');

    // Expense reversal restores cash account & posts mirror journal
    const toll = (await ownerA.post('/api/expenses').send({ tripId: trip1, category: 'TOLL', paidBy: 'COMPANY_CASH', cashBankAccountId: cashAccId, totalAmount: '500', receiptRef: 'TOLL-1' }).expect(201)).body;
    await finMgrA.patch(`/api/expenses/${toll.id}/approve`).expect(200);
    await finMgrA.post(`/api/expenses/${toll.id}/reverse`).send({ reason: 'Wrong trip charged' }).expect(201);

    // Module 19 Case A (Unused advance): Two advances on trip1 (5000 + 3000 = 8000) vs driver-paid exp1 (5400) => +2600 recoverable
    const adv1 = (await ownerA.post('/api/driver-advances').send({ tripId: trip1, requestedAmount: '5000', cashBankAccountId: cashAccId }).expect(201)).body;
    const adv2 = (await ownerA.post('/api/driver-advances').send({ tripId: trip1, requestedAmount: '3000', cashBankAccountId: cashAccId }).expect(201)).body;
    await finMgrA.patch(`/api/driver-advances/${adv1.id}/approve`).send({ approve: true }).expect(200);
    await finMgrA.patch(`/api/driver-advances/${adv2.id}/approve`).send({ approve: true }).expect(200);
    await finMgrA.post(`/api/driver-advances/${adv1.id}/disburse`).set('Idempotency-Key', 'disb-1').send({}).expect(201);
    await finMgrA.post(`/api/driver-advances/${adv2.id}/disburse`).set('Idempotency-Key', 'disb-2').send({}).expect(201);

    const setA = (await ownerA.post('/api/driver-settlements').send({ tripId: trip1 }).expect(201)).body;
    expect(Number(setA.totalAdvancesDisbursed)).toBe(8000);
    expect(Number(setA.totalApprovedExpenses)).toBe(5400);
    expect(Number(setA.netBalance)).toBe(2600);
    await finMgrA.patch(`/api/driver-settlements/${setA.id}/approve`).expect(200);
    const settledA = (await finMgrA.post(`/api/driver-settlements/${setA.id}/transactions`).send({ transactionType: 'CASH_RETURNED', amount: '2600', cashBankAccountId: cashAccId }).expect(201)).body;
    expect(settledA.status).toBe('SETTLED');

    // Module 19 Case B (Insufficient advance): trip2 advance 1000 vs driver-paid expense 2500 => -1500 reimbursable
    const advB = (await ownerA.post('/api/driver-advances').send({ tripId: trip2, requestedAmount: '1000', cashBankAccountId: cashAccId }).expect(201)).body;
    await finMgrA.patch(`/api/driver-advances/${advB.id}/approve`).send({ approve: true }).expect(200);
    await finMgrA.post(`/api/driver-advances/${advB.id}/disburse`).send({}).expect(201);
    const expB = (await ownerA.post('/api/expenses').send({ tripId: trip2, category: 'ROUTE_EXPENSE', paidBy: 'DRIVER', totalAmount: '2500' }).expect(201)).body;
    await finMgrA.patch(`/api/expenses/${expB.id}/approve`).expect(200);
    const setB = (await ownerA.post('/api/driver-settlements').send({ tripId: trip2 }).expect(201)).body;
    expect(Number(setB.netBalance)).toBe(-1500);
    await finMgrA.patch(`/api/driver-settlements/${setB.id}/approve`).expect(200);
    await finMgrA.post(`/api/driver-settlements/${setB.id}/transactions`).send({ transactionType: 'REIMBURSEMENT_PAID', amount: '1000', cashBankAccountId: cashAccId }).expect(201);
    const doneB = (await finMgrA.post(`/api/driver-settlements/${setB.id}/transactions`).send({ transactionType: 'REIMBURSEMENT_PAID', amount: '500', cashBankAccountId: cashAccId }).expect(201)).body;
    expect(doneB.status).toBe('SETTLED');

    // Cross-tenant isolation
    await ownerB.get(`/api/expenses/${exp1.id}`).expect(404);
  });

  it('Modules 20, 21 & 22: multi-trip vendor bill, duplicate checks, consolidated invoice, credit/debit notes, concurrent payments, overpayment/refund, locked periods, PTL profitability & balanced trial balance', async () => {
    // Module 20: Vehicle Hire Agreement + amendment + multi-trip vendor bill with TDS + duplicate rejection
    const hire = (await ownerA.post('/api/vehicle-hire').send({ tripId: trip2, transporterId: transporterA, baseHireAmount: '18000', detentionAmount: '1000' }).expect(201)).body;
    await ownerA.patch(`/api/vehicle-hire/${hire.id}/amend`).send({ reason: 'Approved detention revision', detentionAmount: '2000' }).expect(200);
    await finMgrA.patch(`/api/vehicle-hire/${hire.id}/approve`).expect(200);

    const vBill = (await ownerA.post('/api/vendor-bills').send({
      branchId: branchA, transporterId: transporterA, vendorInvoiceNumber: 'SC-INV-9001',
      dueDate: new Date(Date.now() + 15 * 86400000).toISOString(), tdsRatePct: '2',
      lines: [
        { tripId: trip2, hireAgreementId: hire.id, description: 'Trip 2 hire', amount: '20000' },
        { tripId: trip1, description: 'Support escort charge', amount: '2000' }
      ]
    }).expect(201)).body;
    expect(Number(vBill.tdsAmount)).toBe(440);
    expect(Number(vBill.netPayable)).toBe(21560);

    // Duplicate vendor invoice number (409) & duplicate hireAgreementId (409)
    await ownerA.post('/api/vendor-bills').send({ branchId: branchA, transporterId: transporterA, vendorInvoiceNumber: 'SC-INV-9001', dueDate: new Date().toISOString(), lines: [{ description: 'Dup', amount: '1000' }] }).expect(409);
    await ownerA.post('/api/vendor-bills').send({ branchId: branchA, transporterId: transporterA, vendorInvoiceNumber: 'SC-INV-9002', dueDate: new Date().toISOString(), lines: [{ hireAgreementId: hire.id, description: 'Dup hire', amount: '20000' }] }).expect(409);
    await finMgrA.patch(`/api/vendor-bills/${vBill.id}/approve`).expect(200);

    // Module 21: Consolidated Tax Invoice (FORWARD_CHARGE 12%), duplicate booking rejected (409), Pro Forma, Credit Note, PDF
    const inv = (await billingOpA.post('/api/invoices').send({
      branchId: branchA, customerId: customerA, invoiceType: 'TAX_INVOICE', billingScope: 'CONSOLIDATED',
      dueDate: new Date(Date.now() + 15 * 86400000).toISOString(), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12', sacCode: '996511', placeOfSupply: 'Maharashtra',
      lines: [
        { bookingId: booking1, consignmentId: cn1, tripId: trip1, description: 'Booking 1 PTL', baseFreight: '30000' },
        { bookingId: booking2, consignmentId: cn2, tripId: trip1, description: 'Booking 2 PTL', baseFreight: '20000' }
      ]
    }).expect(201)).body;
    expect(Number(inv.totalAmount)).toBe(56000);

    // Duplicate invoicing of cn1 rejected (409)
    await billingOpA.post('/api/invoices').send({ branchId: branchA, customerId: customerA, invoiceType: 'TAX_INVOICE', dueDate: new Date().toISOString(), lines: [{ consignmentId: cn1, description: 'Dup', baseFreight: '30000' }] }).expect(409);

    // Billing Operator lacks invoices.finalize (403); finMgrA finalizes (200)
    await billingOpA.patch(`/api/invoices/${inv.id}/finalize`).expect(403);
    await finMgrA.patch(`/api/invoices/${inv.id}/finalize`).expect(200);

    // Credit Note reduces invoice balance by 6000 (from 56000 -> 50000)
    const cnNote = (await billingOpA.post('/api/invoices').send({
      branchId: branchA, customerId: customerA, invoiceType: 'CREDIT_NOTE', originalInvoiceId: inv.id,
      dueDate: new Date().toISOString(), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '0',
      lines: [{ description: 'Rate rebate', baseFreight: '6000' }]
    }).expect(201)).body;
    await finMgrA.patch(`/api/invoices/${cnNote.id}/finalize`).expect(200);

    // Invoice PDF check
    const invPdf = await finMgrA.get(`/api/invoices/${inv.id}/pdf`).expect(200);
    expect(invPdf.headers['content-type']).toContain('application/pdf');

    // Module 22: Concurrent full-balance payment allocation -> exactly 1 succeeds (201), 1 fails (400)!
    const [p1, p2] = await Promise.all([
      finMgrA.post('/api/payments').send({ branchId: branchA, direction: 'RECEIPT', partyType: 'CUSTOMER', customerId: customerA, cashBankAccountId: bankAccId, amount: '50000', allocations: [{ invoiceId: inv.id, amount: '50000' }] }),
      finMgrA.post('/api/payments').send({ branchId: branchA, direction: 'RECEIPT', partyType: 'CUSTOMER', customerId: customerA, cashBankAccountId: bankAccId, amount: '50000', allocations: [{ invoiceId: inv.id, amount: '50000' }] })
    ]);
    expect([p1.status, p2.status].sort()).toEqual([201, 400]);

    // Customer overpayment / advance + Refund
    const advRcp = (await finMgrA.post('/api/payments').send({ branchId: branchA, direction: 'RECEIPT', partyType: 'CUSTOMER', customerId: customerA, cashBankAccountId: bankAccId, amount: '5000', allocations: [] }).expect(201)).body;
    expect(Number(advRcp.unappliedAmount)).toBe(5000);
    await finMgrA.post('/api/payments').send({ branchId: branchA, direction: 'REFUND', partyType: 'CUSTOMER', customerId: customerA, cashBankAccountId: bankAccId, amount: '2000', allocations: [] }).expect(201);

    // Vendor payment against vBill
    await finMgrA.post('/api/payments').send({ branchId: branchA, direction: 'PAYMENT', partyType: 'TRANSPORTER', transporterId: transporterA, cashBankAccountId: bankAccId, amount: '21560', allocations: [{ vendorBillId: vBill.id, amount: '21560' }] }).expect(201);

    // Locked Financial Period prohibits backdated/new postings
    const now = new Date();
    const period = (await finMgrA.post('/api/ledger/periods').send({ name: 'FY-LOCK-TEST', startDate: new Date(now.getTime() - 86400000).toISOString(), endDate: new Date(now.getTime() + 86400000).toISOString() }).expect(201)).body;
    await finMgrA.patch(`/api/ledger/periods/${period.id}/lock`).send({ locked: true }).expect(200);
    const lockedExp = (await ownerA.post('/api/expenses').send({ tripId: trip1, category: 'PARKING', paidBy: 'COMPANY_CASH', totalAmount: '100' }).expect(201)).body;
    await finMgrA.patch(`/api/expenses/${lockedExp.id}/approve`).expect(400);
    await finMgrA.patch(`/api/ledger/periods/${period.id}/lock`).send({ locked: false }).expect(200);
    await finMgrA.patch(`/api/expenses/${lockedExp.id}/approve`).expect(200);

    // Double-entry Trial Balance MUST balance exactly (Auditor can read, cannot write)
    const tb = (await auditorA.get('/api/ledger/trial-balance').expect(200)).body;
    expect(tb.isBalanced).toBe(true);
    expect(tb.totalDebit).toBe(tb.totalCredit);
    await auditorA.post('/api/invoices').send({}).expect(403);

    // Trip Financial Summary & PTL cost allocation + Financial Closure
    const summary = (await finMgrA.get(`/api/finance/trips/${trip1}/summary?method=WEIGHT`).expect(200)).body;
    // Invoiced pre-tax revenue = 50000; Approved direct expenses = 5400 + 7200 + 100 = 12700 (driver advances NOT double-counted!)
    expect(summary.revenue.invoicedPreTaxRevenue).toBe('50000.00');
    expect(summary.costs.approvedDirectExpensesPreTax).toBe('12700.00');
    expect(summary.ptlCostAllocations).toHaveLength(2);
    const closed = (await finMgrA.post(`/api/finance/trips/${trip1}/close`).set('Idempotency-Key', 'close-t1').send({ ptlAllocationMethod: 'WEIGHT' }).expect(201)).body;
    expect(closed.financialSettlementStatus).toBe('CLOSED');

    // Cross-tenant isolation
    await ownerB.get(`/api/invoices/${inv.id}`).expect(404);
    await ownerB.get(`/api/finance/trips/${trip1}/summary`).expect(404);
  });
});
