import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { ApiInstance, ApiReply, TestTenant, call, createTenant, startApiInstance } from './testTenant';

// Two API instances share the database, so nothing here can pass because of in-process state.
let instances: ApiInstance[];
let t: TestTenant;
let customerId = '';
let transporterId = '';
let driverId = '';
let vehicleId = '';
let cashId = '';
let bankId = '';

const N = 6;
const db = () => instances[0].db;
const send = (method: string, path: string, body?: unknown, key?: string, i = 0) =>
  call(instances[i % instances.length].url, method, path, { cookie: t.cookie, body, key });
const race = (n: number, fn: (i: number) => Promise<ApiReply>) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
const ok = (replies: ApiReply[]) => replies.filter(r => r.status < 300);
const must = async (p: Promise<ApiReply>) => {
  const r = await p;
  if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const noServerErrors = (replies: ApiReply[]) => expect(replies.filter(r => r.status >= 500).map(r => r.body)).toEqual([]);
const dueDate = new Date(Date.now() + 15 * 86400000).toISOString();

const receipt = (amount: string, extra: Record<string, unknown> = {}) => ({
  branchId: t.branchId, direction: 'RECEIPT', partyType: 'CUSTOMER', customerId, cashBankAccountId: bankId, paymentMethod: 'NEFT_RTGS', amount, ...extra
});

async function newInvoice(amount: string, extra: Record<string, unknown> = {}) {
  const inv = await must(send('POST', '/api/invoices', {
    branchId: t.branchId, customerId, invoiceType: 'TAX_INVOICE', dueDate, taxTreatment: 'EXEMPT', taxRatePct: '0',
    lines: [{ description: 'Freight', baseFreight: amount }], ...extra
  }));
  return must(send('PATCH', `/api/invoices/${inv.id}/finalize`));
}

async function newTrip() {
  return db().trip.create({
    data: {
      companyId: t.companyId, branchId: t.branchId, tripNumber: `T-${randomUUID().slice(0, 8)}`, tripType: 'FTL', serviceMode: 'OWNED', status: 'IN_TRANSIT',
      originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi',
      plannedDepartureAt: new Date(), plannedArrivalAt: new Date(Date.now() + 86400000), vehicleId, driverId
    }
  });
}

async function newVendorBill(amount: string, hireAgreementId?: string) {
  return must(send('POST', '/api/vendor-bills', {
    branchId: t.branchId, transporterId, vendorInvoiceNumber: `V-${randomUUID().slice(0, 8)}`, dueDate, lines: [{ description: 'Hire', amount, hireAgreementId }]
  }));
}

/** Every journal balances, and each cash account still equals its opening balance plus its ledger movement. */
async function expectBooksReconciled() {
  const entries = await db().journalEntry.findMany({ where: { companyId: t.companyId }, include: { lines: { include: { ledgerAccount: true } } } });
  const movement: Record<string, number> = {};
  for (const e of entries) {
    const debit = e.lines.reduce((s, l) => s + Number(l.debit), 0);
    const credit = e.lines.reduce((s, l) => s + Number(l.credit), 0);
    expect(debit, e.entryNumber).toBeCloseTo(credit, 2);
    for (const l of e.lines) movement[l.ledgerAccount.code] = (movement[l.ledgerAccount.code] || 0) + Number(l.debit) - Number(l.credit);
  }
  for (const id of [cashId, bankId]) {
    const acc = await db().cashBankAccount.findUniqueOrThrow({ where: { id } });
    expect(Number(acc.currentBalance) - Number(acc.openingBalance), acc.code).toBeCloseTo(movement[acc.ledgerAccountCode] || 0, 2);
  }
  const open = await db().freightInvoice.findMany({ where: { companyId: t.companyId }, include: { allocations: true } });
  for (const inv of open) {
    expect(Number(inv.paidAmount), inv.invoiceNumber).toBeCloseTo(inv.allocations.reduce((s, a) => s + Number(a.amount), 0), 2);
  }
}

describe('Phase 9.2 concurrent financial operations', () => {
  beforeAll(async () => {
    instances = [await startApiInstance(), await startApiInstance()];
    t = await createTenant(instances[0], 'p92pay');
    customerId = (await must(send('POST', '/api/customers', { branchId: t.branchId, code: 'C1', legalName: 'Apex Demo Ltd', displayName: 'Apex Demo', category: 'Manufacturer' }))).id;
    transporterId = (await must(send('POST', '/api/transporters', { branchId: t.branchId, code: 'TR1', category: 'Fleet operator', legalName: 'Sahyadri Demo Carriers' }))).id;
    vehicleId = (await must(send('POST', '/api/vehicles', { branchId: t.branchId, registrationNumber: `MH12${t.suffix.slice(0, 6).toUpperCase()}`, vehicleType: '19FT', loadCapacity: '10000', ownershipType: 'OWNED' }))).id;
    driverId = (await must(send('POST', '/api/drivers', { branchId: t.branchId, code: 'D1', name: 'Demo Driver', phone: '9876500111', employmentType: 'EMPLOYEE', licenceNumber: `L-${t.suffix}`, licenceExpiry: '2029-12-31T00:00:00.000Z' }))).id;
    cashId = (await must(send('POST', '/api/ledger/cash-bank', { branchId: t.branchId, code: 'CASH1', name: 'Cash', accountType: 'CASH', openingBalance: '100000' }))).id;
    bankId = (await must(send('POST', '/api/ledger/cash-bank', { branchId: t.branchId, code: 'BANK1', name: 'Bank', accountType: 'BANK', openingBalance: '500000' }))).id;
  });
  afterAll(async () => { await Promise.all((instances || []).map(i => i.app.close())); });

  it('records one receipt when identical requests with one key arrive together', async () => {
    const inv = await newInvoice('10000');
    const body = receipt('4000', { referenceNumber: 'UTR-A', allocations: [{ invoiceId: inv.id, amount: '4000' }] });
    const key = randomUUID();
    const replies = await race(N, i => send('POST', '/api/payments', body, key, i));
    noServerErrors(replies);
    expect(ok(replies)).toHaveLength(N);
    expect(new Set(replies.map(r => r.body.id)).size).toBe(1);
    expect((await send('POST', '/api/payments', body, key)).body.id).toBe(replies[0].body.id);
    expect(await db().paymentTransaction.count({ where: { companyId: t.companyId, referenceNumber: 'UTR-A' } })).toBe(1);
    expect(await db().paymentAllocation.count({ where: { invoiceId: inv.id } })).toBe(1);
    expect(await db().journalEntry.count({ where: { companyId: t.companyId, sourceId: replies[0].body.id } })).toBe(1);
    expect(Number((await db().freightInvoice.findUniqueOrThrow({ where: { id: inv.id } })).balanceAmount)).toBe(6000);
    await expectBooksReconciled();
  });

  it('rejects a different payload under a used key, and leaves a failed request retryable', async () => {
    const key = randomUUID();
    await must(send('POST', '/api/payments', receipt('100', { referenceNumber: 'UTR-B' }), key));
    expect((await send('POST', '/api/payments', receipt('200', { referenceNumber: 'UTR-B' }), key)).status).toBe(409);
    expect(await db().paymentTransaction.count({ where: { companyId: t.companyId, referenceNumber: 'UTR-B' } })).toBe(1);

    const retry = randomUUID();
    const inv = await newInvoice('50');
    expect((await send('POST', '/api/payments', receipt('100', { allocations: [{ invoiceId: inv.id, amount: '100' }] }), retry)).status).toBe(400);
    expect((await send('POST', '/api/payments', receipt('50', { allocations: [{ invoiceId: inv.id, amount: '50' }] }), retry)).status).toBe(201);
    expect((await send('POST', '/api/payments', receipt('1'), 'x'.repeat(200))).status).toBe(400);
  });

  it('keeps separate payments of the same amount separate', async () => {
    const body = receipt('750', { referenceNumber: 'UTR-C' });
    const replies = await race(4, i => send('POST', '/api/payments', body, i < 2 ? randomUUID() : undefined, i));
    noServerErrors(replies);
    expect(new Set(ok(replies).map(r => r.body.id)).size).toBe(4);
    await expectBooksReconciled();
  });

  it('never applies an advance twice', async () => {
    const pay = await must(send('POST', '/api/payments', receipt('1000')));
    const inv = await newInvoice('5000');
    const body = { allocations: [{ invoiceId: inv.id, amount: '400' }] };
    const key = randomUUID();
    const same = await race(N, i => send('POST', `/api/payments/${pay.id}/allocate`, body, key, i));
    noServerErrors(same);
    expect(ok(same)).toHaveLength(N);
    expect(Number((await db().freightInvoice.findUniqueOrThrow({ where: { id: inv.id } })).balanceAmount)).toBe(4600);

    const separate = await race(N, i => send('POST', `/api/payments/${pay.id}/allocate`, { allocations: [{ invoiceId: inv.id, amount: '300' }] }, randomUUID(), i));
    noServerErrors(separate);
    expect(ok(separate)).toHaveLength(2);
    expect(Number((await db().paymentTransaction.findUniqueOrThrow({ where: { id: pay.id } })).unappliedAmount)).toBe(0);
    expect(await db().journalEntry.count({ where: { companyId: t.companyId, sourceType: 'PAYMENT_ALLOCATION', sourceId: pay.id } })).toBe(3);
    await expectBooksReconciled();
  });

  it('posts one receipt when a customer payment report is approved concurrently', async () => {
    const inv = await newInvoice('9000');
    const report = await db().customerPaymentReport.create({
      data: { companyId: t.companyId, customerId, invoiceId: inv.id, amount: '3000', paymentDate: new Date(), paymentMethod: 'UPI', paymentReference: `REP-${randomUUID()}`, submittedByUserId: randomUUID() }
    });
    const path = `/api/admin/customer-portal/payment-reports/${report.id}/verify`;
    const replies = await race(N, i => send('PATCH', path, { status: i === N - 1 ? 'REJECTED' : 'VERIFIED', cashBankAccountId: bankId }, undefined, i));
    noServerErrors(replies);
    expect(ok(replies)).toHaveLength(1);
    const final = await db().customerPaymentReport.findUniqueOrThrow({ where: { id: report.id } });
    const payments = await db().paymentTransaction.findMany({ where: { companyId: t.companyId, referenceNumber: report.paymentReference } });
    expect(payments).toHaveLength(final.status === 'VERIFIED' ? 1 : 0);
    expect(final.paymentTransactionId).toBe(payments[0]?.id ?? null);
    await expectBooksReconciled();
  });

  it('pays a vendor bill once per key and never beyond its balance', async () => {
    const bill = await newVendorBill('6000');
    const approvals = await race(N, i => send('PATCH', `/api/vendor-bills/${bill.id}/approve`, undefined, undefined, i));
    noServerErrors(approvals);
    const body = { branchId: t.branchId, direction: 'PAYMENT', partyType: 'TRANSPORTER', transporterId, cashBankAccountId: bankId, amount: '4000', allocations: [{ vendorBillId: bill.id, amount: '4000' }] };
    const key = randomUUID();
    const same = await race(N, i => send('POST', '/api/payments', body, key, i));
    noServerErrors(same);
    expect(new Set(ok(same).map(r => r.body.id)).size).toBe(1);
    expect(ok(await race(N, i => send('POST', '/api/payments', body, randomUUID(), i)))).toHaveLength(0);
    expect(Number((await db().vendorBill.findUniqueOrThrow({ where: { id: bill.id } })).balanceAmount)).toBe(2000);
    expect(await db().journalEntry.count({ where: { companyId: t.companyId, sourceType: 'VENDOR_BILL', sourceId: bill.id } })).toBe(1);
    await expectBooksReconciled();
  });

  it('disburses and reverses a driver advance once', async () => {
    const trip = await newTrip();
    const adv = await must(send('POST', '/api/driver-advances', { tripId: trip.id, driverId, requestedAmount: '2000', paymentMethod: 'CASH', cashBankAccountId: cashId }));
    await must(send('PATCH', `/api/driver-advances/${adv.id}/approve`, { approve: true }));
    const paid = await race(N, i => send('POST', `/api/driver-advances/${adv.id}/disburse`, {}, i % 2 ? randomUUID() : undefined, i));
    noServerErrors(paid);
    expect(ok(paid)).toHaveLength(1);
    await expectBooksReconciled();
    const reversed = await race(N, i => send('POST', `/api/driver-advances/${adv.id}/reverse`, { reason: 'Demo reversal' }, undefined, i));
    noServerErrors(reversed);
    expect(ok(reversed)).toHaveLength(1);
    await expectBooksReconciled();
  });

  it('settles a driver balance once per request and never beyond the outstanding amount', async () => {
    const trip = await newTrip();
    const adv = await must(send('POST', '/api/driver-advances', { tripId: trip.id, driverId, requestedAmount: '1000', paymentMethod: 'CASH', cashBankAccountId: cashId }));
    await must(send('PATCH', `/api/driver-advances/${adv.id}/approve`, { approve: true }));
    await must(send('POST', `/api/driver-advances/${adv.id}/disburse`, {}));
    const created = await race(3, i => send('POST', '/api/driver-settlements', { tripId: trip.id, driverId }, undefined, i));
    noServerErrors(created);
    expect(ok(created)).toHaveLength(1);
    const st = ok(created)[0].body;
    await must(send('PATCH', `/api/driver-settlements/${st.id}/approve`));
    const body = { transactionType: 'CASH_RETURNED', amount: '400', paymentMethod: 'CASH', cashBankAccountId: cashId };
    const key = randomUUID();
    const same = await race(N, i => send('POST', `/api/driver-settlements/${st.id}/transactions`, body, key, i));
    noServerErrors(same);
    expect(ok(same)).toHaveLength(N);
    expect(await db().driverSettlementTransaction.count({ where: { settlementId: st.id } })).toBe(1);
    const separate = await race(N, i => send('POST', `/api/driver-settlements/${st.id}/transactions`, { ...body, amount: '300' }, randomUUID(), i));
    noServerErrors(separate);
    expect(ok(separate)).toHaveLength(2);
    const after = await db().driverSettlement.findUniqueOrThrow({ where: { id: st.id } });
    expect([Number(after.outstandingBalance), after.status]).toEqual([0, 'SETTLED']);
    await expectBooksReconciled();
  });

  it('refunds customer credit once even from different cash accounts', async () => {
    const other = (await must(send('POST', '/api/customers', { branchId: t.branchId, code: `R${randomUUID().slice(0, 6)}`, legalName: 'Refund Demo', displayName: 'Refund Demo', category: 'Retailer' }))).id;
    await must(send('POST', '/api/payments', receipt('5000', { customerId: other })));
    const refunds = await race(N, i => send('POST', '/api/payments', { ...receipt('5000', { customerId: other }), direction: 'REFUND', cashBankAccountId: i % 2 ? cashId : bankId }, randomUUID(), i));
    noServerErrors(refunds);
    expect(ok(refunds)).toHaveLength(1);
    await expectBooksReconciled();
  });

  it('applies a credit note to its original invoice once', async () => {
    const inv = await newInvoice('8000');
    const note = await must(send('POST', '/api/invoices', {
      branchId: t.branchId, customerId, invoiceType: 'CREDIT_NOTE', originalInvoiceId: inv.id, dueDate, taxTreatment: 'EXEMPT', taxRatePct: '0', lines: [{ description: 'Adjustment', baseFreight: '1000' }]
    }));
    const replies = await race(N, i => send('PATCH', `/api/invoices/${note.id}/finalize`, undefined, undefined, i));
    noServerErrors(replies);
    expect(Number((await db().freightInvoice.findUniqueOrThrow({ where: { id: inv.id } })).balanceAmount)).toBe(7000);
    expect(await db().journalEntry.count({ where: { companyId: t.companyId, sourceId: note.id } })).toBe(1);
  });

  it('does not lose cash balance updates between different transactions', async () => {
    const trip = await newTrip();
    const expenses: any[] = [];
    for (let i = 0; i < N; i++) {
      expenses.push(await must(send('POST', '/api/expenses', { tripId: trip.id, category: 'TOLL', totalAmount: '100', paidBy: 'COMPANY_CASH', cashBankAccountId: cashId, paymentMethod: 'CASH' })));
    }
    const replies = await race(N * 2, i => i < N
      ? send('PATCH', `/api/expenses/${expenses[i].id}/approve`, undefined, undefined, i)
      : send('POST', '/api/payments', receipt('10', { cashBankAccountId: cashId, paymentMethod: 'CASH' }), randomUUID(), i));
    noServerErrors(replies);
    expect(ok(replies)).toHaveLength(N * 2);
    await expectBooksReconciled();

    const again = await race(N, i => send('POST', `/api/expenses/${expenses[0].id}/reverse`, { reason: 'Demo reversal' }, undefined, i));
    noServerErrors(again);
    expect(ok(again)).toHaveLength(1);
    await expectBooksReconciled();
  });

  it('bills a hire agreement and a booking once', async () => {
    const trip = await newTrip();
    const hire = await must(send('POST', '/api/vehicle-hire', { tripId: trip.id, transporterId, pricingMethod: 'FIXED_TRIP', baseHireAmount: '5000' }));
    const bills = await race(4, i => send('POST', '/api/vendor-bills', {
      branchId: t.branchId, transporterId, vendorInvoiceNumber: `H-${i}-${t.suffix}`, dueDate, lines: [{ description: 'Hire', amount: '5000', hireAgreementId: hire.id }]
    }, undefined, i));
    noServerErrors(bills);
    expect(ok(bills)).toHaveLength(1);

    const booking = await must(send('POST', '/api/bookings', { branchId: t.branchId, customerId, serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Bhiwandi', deliveryCity: 'Mumbai', totalPackages: 5, actualWeight: '1000', chargeableWeight: '1000', baseFreight: '2500' }));
    const invoices = await race(4, i => send('POST', '/api/invoices', {
      branchId: t.branchId, customerId, invoiceType: 'TAX_INVOICE', dueDate, taxTreatment: 'EXEMPT', taxRatePct: '0', lines: [{ bookingId: booking.id, description: 'Freight', baseFreight: '2500' }]
    }, undefined, i));
    noServerErrors(invoices);
    expect(ok(invoices)).toHaveLength(1);
  });

  it('accepts a repeated bank callback once', async () => {
    const cfg = await must(send('POST', '/api/integrations', { category: 'BANK_PAYMENT', provider: `BANK_${t.suffix}`, displayName: 'Demo bank', enabled: true, generateWebhookSecret: true }));
    const externalEventId = randomUUID();
    const before = await db().paymentTransaction.count({ where: { companyId: t.companyId } });
    const replies = await race(N, i => call(instances[i % 2].url, 'POST', `/api/integrations/webhooks/BANK_${t.suffix}`, {
      headers: { 'x-webhook-secret': cfg.oneTimeWebhookSecret }, body: { externalEventId, eventType: 'PAYMENT_CREDITED', payload: { amount: '10' } }
    }));
    noServerErrors(replies);
    expect(ok(replies)).toHaveLength(1);
    expect(await db().integrationEventLog.count({ where: { companyId: t.companyId, externalEventId } })).toBe(1);
    expect(await db().paymentTransaction.count({ where: { companyId: t.companyId } })).toBe(before);
  });

  it('refuses a payment for another company\'s customer', async () => {
    const other = await createTenant(instances[0], 'p92other');
    const foreign = await db().customer.create({ data: { companyId: other.companyId, branchId: other.branchId, code: 'X', legalName: 'X', displayName: 'X', category: 'Retailer' } });
    expect((await send('POST', '/api/payments', receipt('10', { customerId: foreign.id }))).status).toBe(400);
  });
});
