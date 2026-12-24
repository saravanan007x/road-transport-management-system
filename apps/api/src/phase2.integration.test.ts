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
let operatorA: ReturnType<typeof request.agent>;

let companyA = '';
let companyB = '';
let branchA = '';
let branchA2 = '';
let customerA = '';
let transporterA = '';
let sellingCardId = '';
let purchaseCardId = '';
let contractId = '';
let enquiryId = '';
let quotationId = '';
let bookingId = '';
let consignmentId = '';
let lrId = '';

async function cleanupCompany(companyId: string) {
  if (!companyId) return;
  const customers = await db.customer.findMany({ where: { companyId }, select: { id: true } });
  const users = await db.user.findMany({ where: { companyId }, select: { id: true } });
  await db.recordActivity.deleteMany({ where: { companyId } });
  await db.lorryReceipt.deleteMany({ where: { companyId } });
  await db.consignment.deleteMany({ where: { companyId } });
  await db.booking.deleteMany({ where: { companyId } });
  await db.quotation.deleteMany({ where: { companyId } });
  await db.enquiry.deleteMany({ where: { companyId } });
  await db.freightContract.deleteMany({ where: { companyId } });
  await db.freightRateCard.deleteMany({ where: { companyId } });
  await db.documentSequence.deleteMany({ where: { companyId } });
  await db.document.deleteMany({ where: { companyId } });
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

describe.sequential('Phase 2 real PostgreSQL API integration', () => {
  beforeAll(async () => {
    const parsed = new URL(testUrl);
    if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55432' || parsed.pathname !== '/webd3_transport_test' || process.env.DATABASE_URL !== testUrl) {
      throw new Error('Integration tests require the isolated webd3_transport_test database on 127.0.0.1:55432');
    }
    db = new PrismaClient();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();

    ownerA = request.agent(app.getHttpServer());
    ownerB = request.agent(app.getHttpServer());
    operatorA = request.agent(app.getHttpServer());

    const onboard = (name: string) =>
      request(app.getHttpServer())
        .post('/api/auth/onboard')
        .send({
          companyName: name,
          address: '12 Transport Nagar, Pune',
          phone: '9876500000',
          companyEmail: `${name.toLowerCase().replaceAll(' ', '')}@example.test`,
          ownerName: 'Owner',
          ownerEmail: `owner-${name.toLowerCase().replaceAll(' ', '')}@example.test`,
          password
        });
    companyA = (await onboard('P2 Co A ' + suffix).expect(201)).body.companyId;
    companyB = (await onboard('P2 Co B ' + suffix).expect(201)).body.companyId;

    await ownerA.post('/api/auth/login').send({ email: `owner-p2coa${suffix}@example.test`, password }).expect(200);
    await ownerB.post('/api/auth/login').send({ email: `owner-p2cob${suffix}@example.test`, password }).expect(200);

    // Configure company preferences (minimum quotation margin = 15%, terminology = BILTY)
    await ownerA.patch('/api/company').send({ preferences: { minQuotationMarginPct: 15, lrTerminology: 'BILTY' } }).expect(200);

    branchA = (await ownerA.post('/api/branches').send({ code: 'PNQ', name: 'Pune Hub', address: 'Chakan', pinCode: '411001' }).expect(201)).body.id;
    branchA2 = (await ownerA.post('/api/branches').send({ code: 'MUM', name: 'Mumbai Hub', address: 'Bhiwandi', pinCode: '400001' }).expect(201)).body.id;
    customerA = (await ownerA.post('/api/customers').send({ branchId: branchA, code: 'CUST1', legalName: 'Bharat Components Pvt Ltd', displayName: 'Bharat Components', category: 'Manufacturer', creditLimit: '20000', paymentTerms: 'Net 15 days' }).expect(201)).body.id;
    transporterA = (await ownerA.post('/api/transporters').send({ branchId: branchA, code: 'TR1', category: 'Fleet operator', legalName: 'Deccan Roadways' }).expect(201)).body.id;

    // Create a Booking Operator scoped ONLY to branchA (no rates.cost, no quotations.margin, no quotations.approve)
    const roles = (await ownerA.get('/api/roles').expect(200)).body;
    const opRole = roles.find((r: any) => r.name === 'Booking Operator');
    const opEmail = `op-${suffix}@example.test`;
    await ownerA.post('/api/users').send({ name: 'Booking Op', email: opEmail, password, roleId: opRole.id, branchIds: [branchA] }).expect(201);
    await operatorA.post('/api/auth/login').send({ email: opEmail, password }).expect(200);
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

  it('Module 9: creates selling & purchase rate cards, prevents overlaps, and enforces confidential cost restrictions', async () => {
    sellingCardId = (await ownerA.post('/api/rate-cards').send({
      name: 'Pune-Mumbai FTL Selling',
      rateScope: 'CUSTOMER',
      side: 'SELLING',
      customerId: customerA,
      originCity: 'Pune',
      destinationCity: 'Mumbai',
      serviceType: 'FTL',
      pricingMethod: 'FIXED_TRIP',
      baseRate: '25000',
      loadingCharge: '1000',
      fuelSurchargePct: '5',
      effectiveFrom: '2026-04-01T00:00:00.000Z',
      effectiveTo: '2027-03-31T23:59:59.000Z'
    }).expect(201)).body.id;

    // Overlapping active rate card for same scope/route/dates must fail with 409
    await ownerA.post('/api/rate-cards').send({
      name: 'Conflicting Pune-Mumbai',
      rateScope: 'CUSTOMER',
      side: 'SELLING',
      customerId: customerA,
      originCity: 'Pune',
      destinationCity: 'Mumbai',
      serviceType: 'FTL',
      pricingMethod: 'FIXED_TRIP',
      baseRate: '26000',
      effectiveFrom: '2026-06-01T00:00:00.000Z',
      effectiveTo: '2026-12-31T23:59:59.000Z'
    }).expect(409);

    purchaseCardId = (await ownerA.post('/api/rate-cards').send({
      name: 'Pune-Mumbai Transporter Purchase',
      rateScope: 'TRANSPORTER',
      side: 'PURCHASE',
      transporterId: transporterA,
      originCity: 'Pune',
      destinationCity: 'Mumbai',
      serviceType: 'FTL',
      pricingMethod: 'FIXED_TRIP',
      baseRate: '20000',
      effectiveFrom: '2026-04-01T00:00:00.000Z',
      effectiveTo: '2027-03-31T23:59:59.000Z'
    }).expect(201)).body.id;

    await ownerA.patch(`/api/rate-cards/${sellingCardId}/approve`).send({ approvalStatus: 'APPROVED' }).expect(200);

    // Booking Operator cannot read purchase rate cards (403) and list excludes PURCHASE cards
    await operatorA.get(`/api/rate-cards/${purchaseCardId}`).expect(403);
    const opList = (await operatorA.get('/api/rate-cards').expect(200)).body.items;
    expect(opList.every((x: any) => x.side === 'SELLING')).toBe(true);

    // Cross-tenant isolation
    await ownerB.get(`/api/rate-cards/${sellingCardId}`).expect(404);

    // Versioned Freight Contract
    contractId = (await ownerA.post('/api/contracts').send({
      title: 'FY26-27 Annual Freight Contract',
      side: 'SELLING',
      customerId: customerA,
      effectiveFrom: '2026-04-01T00:00:00.000Z',
      effectiveTo: '2027-03-31T23:59:59.000Z',
      rateCardIds: [sellingCardId]
    }).expect(201)).body.id;

    const v2 = (await ownerA.post(`/api/contracts/${contractId}/versions`).send({
      effectiveFrom: '2026-04-01T00:00:00.000Z',
      effectiveTo: '2027-03-31T23:59:59.000Z',
      rateCardIds: [sellingCardId],
      changeNotes: 'Updated detention terms'
    }).expect(201)).body;
    expect(v2.currentVersion).toBe(2);
    expect(v2.versions).toHaveLength(2);
  });

  it('Module 8: creates multi-item enquiry, enforces branch & tenant scope, and converts to quotation', async () => {
    // Operator assigned to branchA cannot create enquiry in branchA2
    await operatorA.post('/api/enquiries').send({
      branchId: branchA2,
      customerId: customerA,
      customerName: 'Bharat Components',
      contactPerson: 'Rohan',
      source: 'WHATSAPP',
      pickupAddress: 'Bhiwandi',
      pickupCity: 'Mumbai',
      deliveryAddress: 'Chakan',
      deliveryCity: 'Pune',
      serviceType: 'FTL',
      loadType: 'FTL',
      cargoDescription: 'Auto parts',
      actualWeight: '5000',
      chargeableWeight: '5000'
    }).expect(404);

    const enq = (await operatorA.post('/api/enquiries').send({
      branchId: branchA,
      customerId: customerA,
      customerName: 'Bharat Components',
      contactPerson: 'Rohan',
      source: 'TELEPHONE',
      pickupAddress: 'Plot 14, Chakan MIDC',
      pickupCity: 'Pune',
      deliveryAddress: 'Warehouse 9, Bhiwandi',
      deliveryCity: 'Mumbai',
      serviceType: 'FTL',
      loadType: 'FTL',
      cargoDescription: 'Precision machined components',
      items: [
        { description: 'Gearbox housings', packageCount: 10, actualWeight: '3000', chargeableWeight: '3000' },
        { description: 'Steel shafts', packageCount: 5, actualWeight: '2000', chargeableWeight: '2000' }
      ]
    }).expect(201)).body;
    enquiryId = enq.id;
    expect(enq.enquiryNumber).toMatch(/^ENQ\/PNQ\//);
    expect(enq.items).toHaveLength(2);

    await ownerB.get(`/api/enquiries/${enquiryId}`).expect(404);
    await operatorA.patch(`/api/enquiries/${enquiryId}/status`).send({ status: 'UNDER_REVIEW' }).expect(200);

    // Convert enquiry to quotation with pricing override (triggers requiresApproval)
    const qtn = (await ownerA.post(`/api/enquiries/${enquiryId}/convert-to-quotation`).send({
      rateCardId: sellingCardId,
      purchaseRateCardId: purchaseCardId,
      baseFreight: '23000', // Override below base rate 25000 -> requiresApproval = true
      taxRatePct: '12',
      validUntil: new Date(Date.now() + 10 * 86400000).toISOString()
    }).expect(201)).body;
    quotationId = qtn.id;
    expect(qtn.requiresApproval).toBe(true);
    expect(qtn.estimatedGrossProfit).toBeTruthy();
  });

  it('Module 10: enforces margin redaction, approval rules, revisions, PDF, share logs, rate immutability and duplicate conversion prevention', async () => {
    // Booking Operator must NOT see confidential margin / transporter cost fields
    const opView = (await operatorA.get(`/api/quotations/${quotationId}`).expect(200)).body;
    expect(opView.estimatedTransporterCost).toBeUndefined();
    expect(opView.estimatedGrossProfit).toBeUndefined();
    expect(opView.estimatedMarginPct).toBeUndefined();

    // Operator cannot send unapproved quotation requiring approval (403) and cannot approve (403)
    await operatorA.patch(`/api/quotations/${quotationId}/status`).send({ status: 'SENT' }).expect(403);
    await operatorA.patch(`/api/quotations/${quotationId}/status`).send({ status: 'APPROVED' }).expect(403);

    // Revise quotation -> preserves v1 and creates v2
    const rev = (await ownerA.patch(`/api/quotations/${quotationId}`).send({ changeSummary: 'Revised freight after negotiation', baseFreight: '24000' }).expect(200)).body;
    expect(rev.versionNumber).toBe(2);

    // Owner approves -> sends -> records manual share -> accepts
    await ownerA.patch(`/api/quotations/${quotationId}/status`).send({ status: 'APPROVED' }).expect(200);
    await ownerA.patch(`/api/quotations/${quotationId}/status`).send({ status: 'SENT' }).expect(200);
    const share = (await ownerA.post(`/api/quotations/${quotationId}/share`).send({ channel: 'WHATSAPP', recipient: '9876500099' }).expect(201)).body;
    expect(share.deliveryStatus).toBe('RECORDED_EXTERNALLY');
    await ownerA.patch(`/api/quotations/${quotationId}/status`).send({ status: 'ACCEPTED' }).expect(200);

    // PDF download returns valid PDF
    const pdfRes = await ownerA.get(`/api/quotations/${quotationId}/pdf`).expect(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.body.toString('utf8').startsWith('%PDF-1.4')).toBe(true);

    // Convert to booking -> succeeds once, second attempt blocked with 409
    const booking = (await ownerA.post(`/api/quotations/${quotationId}/convert-to-booking`).send({ customerPoNumber: 'PO-2026-88' }).expect(201)).body;
    bookingId = booking.id;
    expect(booking.creditCheckStatus).toBe('WARNING'); // Exceeds customer's 20,000 configured credit limit
    await ownerA.post(`/api/quotations/${quotationId}/convert-to-booking`).send({}).expect(409);

    // Modifying master rate card must NOT alter historical quotation or booking totals
    const originalTotal = booking.totalFreight;
    await ownerA.patch(`/api/rate-cards/${sellingCardId}`).send({ baseRate: '99999' }).expect(200);
    const bookingAfter = (await ownerA.get(`/api/bookings/${bookingId}`).expect(200)).body;
    expect(bookingAfter.totalFreight).toBe(originalTotal);
    expect(bookingAfter.rateSnapshot.baseRate).toBe('25000');

    await ownerB.get(`/api/quotations/${quotationId}`).expect(404);
  });

  it('Module 11 & 12: confirms booking, creates multiple consignments, enforces draft LR validation & concurrent unique LR numbering', async () => {
    const confirmed = (await ownerA.patch(`/api/bookings/${bookingId}/status`).send({ status: 'CONFIRMED' }).expect(200)).body;
    expect(confirmed.readyForDispatch).toBe(true);
    await ownerB.get(`/api/bookings/${bookingId}`).expect(404);

    const cn1 = (await operatorA.post('/api/consignments').send({
      bookingId,
      consignorName: 'Bharat Components',
      consignorAddress: 'Chakan, Pune',
      consigneeName: 'Western Auto Assembly',
      consigneeAddress: 'Bhiwandi, Mumbai',
      originCity: 'Pune',
      originAddress: 'Chakan, Pune',
      destinationCity: 'Mumbai',
      destinationAddress: 'Bhiwandi, Mumbai',
      goodsDescription: 'Gearbox housings',
      packageCount: 10,
      actualWeight: '3000',
      chargeableWeight: '3000',
      customerInvoiceNumber: 'INV-9001',
      ewayBillNumber: 'EWB123456789012',
      freightPaymentMode: 'TO_BE_BILLED',
      freightAmount: '16000'
    }).expect(201)).body;
    consignmentId = cn1.id;

    // Second consignment under same booking
    await operatorA.post('/api/consignments').send({
      bookingId,
      consignorName: 'Bharat Components',
      consignorAddress: 'Chakan, Pune',
      consigneeName: 'Metro Spares',
      consigneeAddress: 'Thane, Mumbai',
      originCity: 'Pune',
      originAddress: 'Chakan, Pune',
      destinationCity: 'Mumbai',
      destinationAddress: 'Thane, Mumbai',
      goodsDescription: 'Steel shafts',
      packageCount: 5,
      actualWeight: '2000',
      chargeableWeight: '2000',
      freightPaymentMode: 'TO_PAY',
      freightAmount: '10000'
    }).expect(201);

    const reg = (await operatorA.get(`/api/consignments?bookingId=${bookingId}`).expect(200)).body;
    expect(reg.total).toBe(2);

    // Prepare draft LR (respects company preference BILTY, stays AWAITING_VEHICLE_ALLOCATION)
    const lr = (await operatorA.post('/api/lorry-receipts').send({ consignmentId }).expect(201)).body;
    lrId = lr.id;
    expect(lr.terminology).toBe('BILTY');
    expect(lr.status).toBe('AWAITING_VEHICLE_ALLOCATION');

    // Issuing final LR without vehicle/driver must fail (400)
    await operatorA.patch(`/api/lorry-receipts/${lrId}/issue`).send({ finalize: true }).expect(400);

    // PDF download returns valid PDF with DRAFT watermark
    const lrPdf = await operatorA.get(`/api/lorry-receipts/${lrId}/pdf?copies=CONSIGNOR,DRIVER`).expect(200);
    expect(lrPdf.headers['content-type']).toContain('application/pdf');
    expect(lrPdf.body.toString('utf8')).toContain('DRAFT / AWAITING VEHICLE ALLOCATION');

    // Amend preserves versions; Cancel requires reason and never reuses cancelled LR number
    const amended = (await operatorA.patch(`/api/lorry-receipts/${lrId}/amend`).send({ reason: 'Corrected payment mode', freightPaymentMode: 'PAID' }).expect(200)).body;
    expect(amended.versionNumber).toBe(2);
    expect(amended.versions).toHaveLength(2);

    await ownerA.patch(`/api/lorry-receipts/${lrId}/cancel`).send({ reason: 'Prepared in error' }).expect(200);

    // Concurrent LR creation -> strictly unique numbers, never reusing cancelled LR number
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () => ownerA.post('/api/lorry-receipts').send({ consignmentId }).expect(201))
    );
    const numbers = concurrent.map(r => r.body.lrNumber);
    expect(new Set(numbers).size).toBe(5);
    expect(numbers).not.toContain(lr.lrNumber);

    await ownerB.get(`/api/lorry-receipts/${lrId}`).expect(404);
  });
});
