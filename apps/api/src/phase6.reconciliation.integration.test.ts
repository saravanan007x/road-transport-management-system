import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from './module';
import { Db } from './db';
import { SafeExceptionFilter } from './logger';

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const describeDb = hasTestDb ? describe : describe.skip;

describeDb('Phase 6 Concurrency Stress & Independent Financial Reconciliation Audit', () => {
  let app: INestApplication;
  let db: Db;
  let owner: ReturnType<typeof request.agent>;

  const suffix = `p6rec_${Date.now().toString(36)}`;
  const password = 'TestPassword#2026!';
  let companyId = '';
  let branchId = '';
  let customerId = '';
  let transporterId = '';
  let cashAccId = '';
  let bankAccId = '';
  let ownedVehicleId = '';
  let hiredVehicleId = '';
  let driver1Id = '';
  let driver2Id = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || 'b1c2d3e4f5a69788796a5b4c3d2e1f0a1b2c3d4e5f60718293a4b5c6d7e8f902';
    process.env.NODE_ENV = 'test';

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new SafeExceptionFilter());
    await app.init();
    db = app.get(Db);

    owner = request.agent(app.getHttpServer());
    const onboard = await owner.post('/api/auth/onboard').send({
      companyName: `P6 Reconcile Co ${suffix}`,
      address: 'Pune Logistics Hub',
      phone: '9876509100',
      companyEmail: `p6rec-${suffix}@example.test`,
      ownerName: 'Reconcile Owner',
      ownerEmail: `p6rec-${suffix}@example.test`,
      password
    }).expect(201);
    companyId = onboard.body.companyId;
    await owner.post('/api/auth/login').send({ email: `p6rec-${suffix}@example.test`, password }).expect(200);

    branchId = (await owner.post('/api/branches').send({ code: 'PNQ', name: 'Pune HQ', address: 'Chakan', city: 'Pune', state: 'MH', pinCode: '411001' }).expect(201)).body.id;
    customerId = (await owner.post('/api/customers').send({ branchId, code: 'REC-C1', legalName: 'Precision Motors Pvt Ltd', displayName: 'Precision Motors', category: 'OEM', creditLimit: '250000' }).expect(201)).body.id;
    transporterId = (await owner.post('/api/transporters').send({ branchId, code: 'REC-TR1', category: 'Fleet operator', legalName: 'Deccan Freightways' }).expect(201)).body.id;

    cashAccId = (await owner.post('/api/ledger/cash-bank').send({ branchId, code: 'CASH-HQ', name: 'HQ Cash', accountType: 'CASH', openingBalance: '100000' }).expect(201)).body.id;
    bankAccId = (await owner.post('/api/ledger/cash-bank').send({ branchId, code: 'BANK-HQ', name: 'HDFC Current', accountType: 'BANK', bankName: 'HDFC', accountNumber: '99887766', ifscCode: 'HDFC0001', openingBalance: '500000' }).expect(201)).body.id;

    ownedVehicleId = (await owner.post('/api/vehicles').send({ branchId, registrationNumber: `MH12R${suffix.slice(-4).toUpperCase()}1`, vehicleType: '32FT', ownershipType: 'OWNED', loadCapacity: '15000', odometer: 50000 }).expect(201)).body.id;
    hiredVehicleId = (await owner.post('/api/vehicles').send({ branchId, transporterId, registrationNumber: `MH04R${suffix.slice(-4).toUpperCase()}2`, vehicleType: '32FT', ownershipType: 'HIRED', loadCapacity: '15000' }).expect(201)).body.id;
    driver1Id = (await owner.post('/api/drivers').send({ branchId, code: 'DR-R1', name: 'Ramesh Driver', phone: '9822009101', employmentType: 'EMPLOYEE', licenceNumber: `MH12DL${suffix.slice(-4)}1`, licenceExpiry: '2029-12-31T00:00:00.000Z' }).expect(201)).body.id;
    driver2Id = (await owner.post('/api/drivers').send({ branchId, code: 'DR-R2', name: 'Suresh Hired', phone: '9822009102', employmentType: 'TRANSPORTER', transporterId, licenceNumber: `MH12DL${suffix.slice(-4)}2`, licenceExpiry: '2029-12-31T00:00:00.000Z' }).expect(201)).body.id;
  }, 30000);

  afterAll(async () => {
    await app?.close();
  });

  it('guarantees atomic unique numbering under 10x concurrent booking, trip, and invoice requests', async () => {
    // 10 simultaneous bookings
    const bookingResults = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        owner.post('/api/bookings').send({
          branchId,
          customerId,
          serviceCategory: 'FTL',
          loadType: 'FTL',
          pickupAddress: `Plant ${i + 1}`,
          pickupCity: 'Pune',
          deliveryAddress: `Depot ${i + 1}`,
          deliveryCity: 'Chennai',
          totalPackages: 10,
          actualWeight: '5000',
          chargeableWeight: '5000',
          baseFreight: '15000'
        })
      )
    );
    expect(bookingResults.every(r => r.status === 201)).toBe(true);
    const bookingNumbers = bookingResults.map(r => r.body.bookingNumber as string);
    expect(new Set(bookingNumbers).size).toBe(10);

    // Confirm all 10 and create 10 consignments
    const cnIds: string[] = [];
    for (const r of bookingResults) {
      await owner.patch(`/api/bookings/${r.body.id}/status`).send({ status: 'CONFIRMED' }).expect(200);
      const cn = await owner.post('/api/consignments').send({
        bookingId: r.body.id,
        consignorName: 'Precision Motors',
        consignorAddress: 'Chakan',
        consigneeName: 'Chennai Plant',
        consigneeAddress: 'Sriperumbudur',
        originCity: 'Pune',
        originAddress: 'Chakan',
        destinationCity: 'Chennai',
        destinationAddress: 'Sriperumbudur',
        goodsDescription: 'Auto Components',
        packageCount: 10,
        actualWeight: '5000',
        chargeableWeight: '5000',
        freightPaymentMode: 'TO_BE_BILLED',
        freightAmount: '15000'
      }).expect(201);
      cnIds.push(cn.body.id);
    }

    // 10 simultaneous Draft trips (no vehicle conflict) proving atomic TRIP sequence lock
    const dep = new Date(Date.now() + 7200000).toISOString();
    const arr = new Date(Date.now() + 48 * 3600000).toISOString();
    const tripResults = await Promise.all(
      cnIds.map(cnId =>
        owner.post('/api/trips').send({
          branchId,
          tripType: 'FTL',
          serviceMode: 'OWNED',
          originCity: 'Pune',
          originAddress: 'Chakan',
          destinationCity: 'Chennai',
          destinationAddress: 'Sriperumbudur',
          plannedDepartureAt: dep,
          plannedArrivalAt: arr,
          consignments: [{ consignmentId: cnId }]
        })
      )
    );
    expect(tripResults.every(r => r.status === 201)).toBe(true);
    expect(new Set(tripResults.map(r => r.body.tripNumber as string)).size).toBe(10);

    // 10 simultaneous Draft invoices proving atomic INVOICE sequence lock
    const invoiceResults = await Promise.all(
      cnIds.map((cnId, i) =>
        owner.post('/api/invoices').send({
          branchId,
          customerId,
          invoiceType: 'PRO_FORMA',
          dueDate: new Date(Date.now() + 15 * 86400000).toISOString(),
          taxTreatment: 'FORWARD_CHARGE',
          taxRatePct: '12',
          lines: [{ consignmentId: cnId, description: `Proforma ${i + 1}`, baseFreight: '15000' }]
        })
      )
    );
    expect(invoiceResults.every(r => r.status === 201)).toBe(true);
    expect(new Set(invoiceResults.map(r => r.body.invoiceNumber as string)).size).toBe(10);
  }, 40000);

  it('independently reconciles source documents, receivables, payables, driver balances, maintenance costs, cash/bank, journal entries, and trial balance to the exact paise', async () => {
    // 1. Setup 1 owned trip and 1 hired trip
    const b1 = (await owner.post('/api/bookings').send({
      branchId, customerId, serviceCategory: 'FTL', loadType: 'FTL',
      pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Peenya', deliveryCity: 'Bengaluru',
      totalPackages: 20, actualWeight: '10000', chargeableWeight: '10000', baseFreight: '100000'
    }).expect(201)).body.id;
    await owner.patch(`/api/bookings/${b1}/status`).send({ status: 'CONFIRMED' }).expect(200);
    const cn1 = (await owner.post('/api/consignments').send({
      bookingId: b1, consignorName: 'Precision Motors', consignorAddress: 'Chakan', consigneeName: 'Bengaluru Hub', consigneeAddress: 'Peenya',
      originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya',
      goodsDescription: 'Engines', packageCount: 20, actualWeight: '10000', chargeableWeight: '10000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '100000'
    }).expect(201)).body.id;

    const dep = new Date(Date.now() + 3600000).toISOString();
    const arr = new Date(Date.now() + 30 * 3600000).toISOString();
    const ownedTripId = (await owner.post('/api/trips').send({
      branchId, tripType: 'FTL', serviceMode: 'OWNED',
      originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: ownedVehicleId, driverId: driver1Id,
      consignments: [{ consignmentId: cn1 }]
    }).expect(201)).body.id;

    const b2 = (await owner.post('/api/bookings').send({
      branchId, customerId, serviceCategory: 'FTL', loadType: 'FTL',
      pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Sanand', deliveryCity: 'Ahmedabad',
      totalPackages: 10, actualWeight: '8000', chargeableWeight: '8000', baseFreight: '35000'
    }).expect(201)).body.id;
    await owner.patch(`/api/bookings/${b2}/status`).send({ status: 'CONFIRMED' }).expect(200);
    const cn2 = (await owner.post('/api/consignments').send({
      bookingId: b2, consignorName: 'Precision Motors', consignorAddress: 'Chakan', consigneeName: 'Sanand Hub', consigneeAddress: 'Sanand',
      originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Ahmedabad', destinationAddress: 'Sanand',
      goodsDescription: 'Assemblies', packageCount: 10, actualWeight: '8000', chargeableWeight: '8000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '35000'
    }).expect(201)).body.id;

    const hiredTripId = (await owner.post('/api/trips').send({
      branchId, tripType: 'FTL', serviceMode: 'HIRED', transporterId,
      originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Ahmedabad', destinationAddress: 'Sanand',
      plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: hiredVehicleId, driverId: driver2Id,
      consignments: [{ consignmentId: cn2 }]
    }).expect(201)).body.id;

    // 2. Freight Tax Invoice: 100,000 + 12% GST (12,000) = 112,000
    const inv = (await owner.post('/api/invoices').send({
      branchId, customerId, invoiceType: 'TAX_INVOICE', dueDate: new Date(Date.now() + 15 * 86400000).toISOString(),
      taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12', sacCode: '996511', placeOfSupply: 'Maharashtra',
      lines: [{ bookingId: b1, consignmentId: cn1, tripId: ownedTripId, description: 'Pune-Bengaluru FTL', baseFreight: '100000' }]
    }).expect(201)).body;
    await owner.patch(`/api/invoices/${inv.id}/finalize`).expect(200);

    // 3. Credit Note: 10,000 + 12% GST (1,200) = 11,200 => net invoice receivable = 100,800
    const creditNote = (await owner.post('/api/invoices').send({
      branchId, customerId, invoiceType: 'CREDIT_NOTE', originalInvoiceId: inv.id,
      dueDate: new Date().toISOString(), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12',
      lines: [{ description: 'Transit rebate', baseFreight: '10000' }]
    }).expect(201)).body;
    await owner.patch(`/api/invoices/${creditNote.id}/finalize`).expect(200);

    // 4. Customer Partial Receipt (Bank): 60,000 => Remaining Receivable = 40,800.00
    await owner.post('/api/payments').send({
      branchId, direction: 'RECEIPT', partyType: 'CUSTOMER', customerId,
      cashBankAccountId: bankAccId, amount: '60000',
      allocations: [{ invoiceId: inv.id, amount: '60000' }]
    }).expect(201);

    // 5. Driver Advances (Cash): 5,000 + 4,000 = 9,000
    const adv1 = (await owner.post('/api/driver-advances').send({ tripId: ownedTripId, requestedAmount: '5000', cashBankAccountId: cashAccId }).expect(201)).body;
    const adv2 = (await owner.post('/api/driver-advances').send({ tripId: ownedTripId, requestedAmount: '4000', cashBankAccountId: cashAccId }).expect(201)).body;
    await owner.patch(`/api/driver-advances/${adv1.id}/approve`).send({ approve: true }).expect(200);
    await owner.patch(`/api/driver-advances/${adv2.id}/approve`).send({ approve: true }).expect(200);
    await owner.post(`/api/driver-advances/${adv1.id}/disburse`).send({}).expect(201);
    await owner.post(`/api/driver-advances/${adv2.id}/disburse`).send({}).expect(201);

    // 6. Trip Expenses: Driver Diesel 6,500 + Cash Toll 800 + Reversed Cash Toll 500 => Approved Direct Expense = 7,300.00
    const diesel = (await owner.post('/api/expenses').send({ tripId: ownedTripId, category: 'DIESEL', paidBy: 'DRIVER', quantity: '65', unitPrice: '100', receiptRef: `DSL-${suffix}` }).expect(201)).body;
    await owner.patch(`/api/expenses/${diesel.id}/approve`).expect(200);

    const toll = (await owner.post('/api/expenses').send({ tripId: ownedTripId, category: 'TOLL', paidBy: 'COMPANY_CASH', cashBankAccountId: cashAccId, totalAmount: '800', receiptRef: `TL-${suffix}` }).expect(201)).body;
    await owner.patch(`/api/expenses/${toll.id}/approve`).expect(200);

    const revToll = (await owner.post('/api/expenses').send({ tripId: ownedTripId, category: 'TOLL', paidBy: 'COMPANY_CASH', cashBankAccountId: cashAccId, totalAmount: '500', receiptRef: `REV-${suffix}` }).expect(201)).body;
    await owner.patch(`/api/expenses/${revToll.id}/approve`).expect(200);
    await owner.post(`/api/expenses/${revToll.id}/reverse`).send({ reason: 'Duplicate FASTag charge' }).expect(201);

    // 7. Driver Settlement: 9,000 advanced - 6,500 driver-paid = 2,500 returned to HQ Cash => 1300 clears to 0.00
    const settlement = (await owner.post('/api/driver-settlements').send({ tripId: ownedTripId }).expect(201)).body;
    expect(Number(settlement.netBalance)).toBe(2500);
    await owner.patch(`/api/driver-settlements/${settlement.id}/approve`).expect(200);
    await owner.post(`/api/driver-settlements/${settlement.id}/transactions`).send({ transactionType: 'CASH_RETURNED', amount: '2500', cashBankAccountId: cashAccId }).expect(201);

    // 8. Hired Vehicle Agreement (20,000) + Vendor Bill (TDS 2% = 400, Net Payable = 19,600) + Partial Vendor Payment (10,000 Bank) => Payable 2100 = 9,600.00
    const hire = (await owner.post('/api/vehicle-hire').send({ tripId: hiredTripId, transporterId, baseHireAmount: '20000' }).expect(201)).body;
    await owner.patch(`/api/vehicle-hire/${hire.id}/approve`).expect(200);
    const vBill = (await owner.post('/api/vendor-bills').send({
      branchId, transporterId, vendorInvoiceNumber: `VB-REC-${suffix}`,
      dueDate: new Date(Date.now() + 15 * 86400000).toISOString(), tdsRatePct: '2',
      lines: [{ tripId: hiredTripId, hireAgreementId: hire.id, description: 'Hired Pune-Ahmedabad', amount: '20000' }]
    }).expect(201)).body;
    await owner.patch(`/api/vendor-bills/${vBill.id}/approve`).expect(200);
    await owner.post('/api/payments').send({
      branchId, direction: 'PAYMENT', partyType: 'TRANSPORTER', transporterId,
      cashBankAccountId: bankAccId, amount: '10000',
      allocations: [{ vendorBillId: vBill.id, amount: '10000' }]
    }).expect(201);

    // 9. Maintenance Work Order (Parts 8,000 + Labour 4,000 = 12,000 paid via Bank) + idempotent post-expense verification
    const wo = (await owner.post('/api/maintenance/work-orders').send({
      branchId, vehicleId: ownedVehicleId, maintenanceType: 'PREVENTIVE', priority: 'MEDIUM',
      blocksAllocation: false, problemDescription: 'Scheduled 50k service', estimatedCost: '12000',
      paidBy: 'COMPANY_BANK', cashBankAccountId: bankAccId
    }).expect(201)).body;
    await owner.patch(`/api/maintenance/work-orders/${wo.id}/approve`).expect(200);
    await owner.patch(`/api/maintenance/work-orders/${wo.id}/complete`).send({
      actualLabourCost: '4000',
      taxAmount: '0',
      items: [{ itemType: 'SPARE_PART', partName: 'Clutch Plate Set', quantity: 2, unit: 'SET', unitCost: '4000' }]
    }).expect(200);
    await owner.post(`/api/maintenance/work-orders/${wo.id}/post-expense`).expect(201);
    // Repeat posting MUST NOT double-post (returns 409 Conflict or idempotent error)
    const dupMaint = await owner.post(`/api/maintenance/work-orders/${wo.id}/post-expense`);
    expect([400, 409]).toContain(dupMaint.status);

    // 10. Verify locked financial period rejects backdated/new journal entries cleanly
    const now = new Date();
    const lockPeriod = (await owner.post('/api/ledger/periods').send({
      name: `LOCK-${suffix}`,
      startDate: new Date(now.getTime() - 2 * 86400000).toISOString(),
      endDate: new Date(now.getTime() + 2 * 86400000).toISOString()
    }).expect(201)).body;
    await owner.patch(`/api/ledger/periods/${lockPeriod.id}/lock`).send({ locked: true }).expect(200);
    const blockedExp = (await owner.post('/api/expenses').send({ tripId: ownedTripId, category: 'PARKING', paidBy: 'COMPANY_CASH', cashBankAccountId: cashAccId, totalAmount: '250' }).expect(201)).body;
    await owner.patch(`/api/expenses/${blockedExp.id}/approve`).expect(400);
    await owner.patch(`/api/ledger/periods/${lockPeriod.id}/lock`).send({ locked: false }).expect(200);

    // --- INDEPENDENT DATABASE & API NUMERICAL RECONCILIATION ---
    // A. Raw SQL check: EVERY individual JournalEntry for this company is strictly balanced (debit == credit)
    const entries = await db.journalEntry.findMany({ where: { companyId }, include: { lines: { include: { ledgerAccount: true } } } });
    expect(entries.length).toBeGreaterThanOrEqual(11);
    const accNet = new Map<string, number>();
    let grandDebitPaise = 0n;
    let grandCreditPaise = 0n;
    for (const e of entries) {
      let eD = 0n;
      let eC = 0n;
      for (const l of e.lines) {
        const d = BigInt(Math.round(Number(l.debit) * 100));
        const c = BigInt(Math.round(Number(l.credit) * 100));
        eD += d;
        eC += c;
        grandDebitPaise += d;
        grandCreditPaise += c;
        accNet.set(l.ledgerAccount.code, (accNet.get(l.ledgerAccount.code) ?? 0) + Number(d - c));
      }
      expect(eD).toBe(eC);
    }
    expect(grandDebitPaise).toBe(grandCreditPaise);

    // B. Verify exact paise balances against independent manual accounting calculations:
    // 1100 Cash net movement = -5000 - 4000 - 800 - 500 + 500 + 2500 = -7300.00 (-730000 paise)
    expect(accNet.get('1100')).toBe(-730000);
    // 1110 Bank net movement = +60000 - 10000 - 12000 = +38000.00 (+3800000 paise)
    expect(accNet.get('1110')).toBe(3800000);
    // 1200 Customer Receivables = +112000 - 11200 - 60000 = +40800.00 (+4080000 paise)
    expect(accNet.get('1200')).toBe(4080000);
    // 1300 Driver Advances Receivable = +5000 + 4000 - 6500 - 2500 = 0.00 (0 paise)
    expect(accNet.get('1300')).toBe(0);
    // 2100 Transporter Payables = -19600 + 10000 = -9600.00 (credit balance 9600.00)
    expect(accNet.get('2100')).toBe(-960000);
    // 2400 Output GST Payable = -12000 + 1200 = -10800.00 (credit balance 10800.00)
    expect(accNet.get('2400')).toBe(-1080000);
    // 2500 TDS Payable = -400.00 (credit balance 400.00)
    expect(accNet.get('2500')).toBe(-40000);
    // 4100 Freight Revenue = -100000 + 10000 = -90000.00 (credit balance 90000.00)
    expect(accNet.get('4100')).toBe(-9000000);
    // 5100 Direct Trip Expenses = +6500 + 800 + 500 - 500 = +7300.00 (NO double-counting of 9000 driver advances!)
    expect(accNet.get('5100')).toBe(730000);
    // 5200 Vehicle Hire Expense = +20000.00
    expect(accNet.get('5200')).toBe(2000000);
    // 5300 Maintenance Expense = +12000.00
    expect(accNet.get('5300')).toBe(1200000);

    // C. Reconcile CashBankAccount running balances with opening + ledger movements
    const [cashAcc, bankAcc] = await Promise.all([
      db.cashBankAccount.findUnique({ where: { id: cashAccId } }),
      db.cashBankAccount.findUnique({ where: { id: bankAccId } })
    ]);
    expect(Number(cashAcc?.currentBalance)).toBe(92700);  // 100,000 - 7,300
    expect(Number(bankAcc?.currentBalance)).toBe(538000); // 500,000 + 38,000

    // D. Reconcile Trial Balance API, Receivables Aging API, Payables Aging API, and Trip Financial Summary API
    const tb = (await owner.get('/api/ledger/trial-balance').expect(200)).body;
    expect(tb.isBalanced).toBe(true);
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect(tb.totalDebit).toBe((Number(grandDebitPaise) / 100).toFixed(2));

    const recAging = (await owner.get('/api/finance/receivables/aging').expect(200)).body;
    expect(Number(recAging.summary.totalOutstanding)).toBe(40800);

    const payAging = (await owner.get('/api/vendor-bills/aging').expect(200)).body;
    expect(Number(payAging.summary.totalOutstanding)).toBe(9600);

    const tripSummary = (await owner.get(`/api/finance/trips/${ownedTripId}/summary`).expect(200)).body;
    expect(tripSummary.costs.approvedDirectExpensesPreTax).toBe('7300.00');
  }, 40000);
});
