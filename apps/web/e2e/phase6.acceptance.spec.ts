import { expect, test, type Page } from '@playwright/test';

const suffix = `p6acc_${Date.now().toString(36)}`;
const password = 'AcceptancePassword#2026!';

async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.locator('form').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Good day/ })).toBeVisible();
}

async function nav(page: Page, title: string, heading?: string | RegExp) {
  await page.getByRole('button', { name: title, exact: true }).first().click();
  await expect(page.getByRole('heading', { name: heading || new RegExp(title, 'i') }).first()).toBeVisible();
}

test.describe('Phase 6 Complete Business Acceptance, Archetypes & UX Hardening E2E', () => {
  test('desktop: newly registered empty company, browser refresh persistence, session expiry UX, and role-based UI/API enforcement', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop');
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    const emptyEmail = `empty-${suffix}@example.test`;

    // 1. Onboard brand-new empty company directly via UI form
    await page.goto('/');
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.getByLabel('Business name').fill(`Fresh Transport ${suffix}`);
    await page.getByLabel('Registered address').fill('Sector 18, Gurugram');
    await page.getByLabel('Business phone').fill('9811009900');
    await page.getByLabel('Business email').fill(emptyEmail);
    await page.getByLabel('Your name').fill('Fresh Owner');
    await page.getByLabel('Your email').fill(emptyEmail);
    await page.getByLabel(/Password/).fill(password);
    await page.locator('form').getByRole('button', { name: 'Create company' }).click();
    await expect(page.getByRole('status')).toContainText('Company created');

    // 2. Sign in and verify honest empty states across lazy-loaded modules
    await signIn(page, emptyEmail);
    await expect(page.getByText(/currently has no operational transactions/i)).toBeVisible();

    await nav(page, 'Bookings');
    await nav(page, 'Trip Planning');
    await nav(page, 'Freight Invoices');
    await nav(page, 'Reports Center');

    // 3. Browser reload preserves authenticated HttpOnly session cleanly
    await page.reload();
    await expect(page.getByRole('heading', { name: /Good day/ })).toBeVisible();

    // 4. Session expiry UX: revoke session server-side, then navigate -> app transitions cleanly to Sign In with clear notice
    await page.request.post('http://127.0.0.1:3000/api/auth/logout');
    await page.getByRole('button', { name: 'Customers', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText(/session expired/i);

    // 5. Re-sign in as Owner, create restricted Booking Operator, verify finance restrictions in both UI and API
    await signIn(page, emptyEmail);
    const br = await (await page.request.post('http://127.0.0.1:3000/api/branches', {
      data: { code: 'GGN', name: 'Gurugram HQ', address: 'Sector 18', city: 'Gurugram', state: 'HR', pinCode: '122015' }
    })).json();
    const roles = await (await page.request.get('http://127.0.0.1:3000/api/roles')).json() as Array<{ id: string; name: string }>;
    const boRole = roles.find(r => r.name === 'Booking Operator')!;
    const boEmail = `bo-${suffix}@example.test`;
    await page.request.post('http://127.0.0.1:3000/api/users', {
      data: { name: 'Booking Op', email: boEmail, password, roleId: boRole.id, branchIds: [br.id] }
    });
    await page.request.post('http://127.0.0.1:3000/api/auth/logout');
    await signIn(page, boEmail);

    // Finance menus hidden for Booking Operator & backend enforces 403 on ledger endpoints
    await expect(page.getByRole('button', { name: 'Trip Profitability', exact: true })).toHaveCount(0);
    const ledgerProbe = await page.request.get('http://127.0.0.1:3000/api/ledger/trial-balance');
    expect(ledgerProbe.status()).toBe(403);
    expect(pageErrors).toEqual([]);
  });

  test('desktop: multi-branch owned-fleet, hired-vehicle & consolidated PTL full 25-module business lifecycle and verified exports', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop');
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    const ownerEmail = `full-${suffix}@example.test`;
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: { companyName: `Bharat Multi-Branch Logistics ${suffix}`, address: 'Chakan, Pune', phone: '9876511122', companyEmail: ownerEmail, ownerName: 'Managing Director', ownerEmail, password }
    });
    await signIn(page, ownerEmail);

    // 1. Multi-branch setup (Pune HQ + Mumbai Hub), Master records, Customer, Transporter, Owned + Hired Fleet, Drivers, Cash/Bank
    const pnq = await (await page.request.post('http://127.0.0.1:3000/api/branches', { data: { code: 'PNQ', name: 'Pune HQ', address: 'Chakan', city: 'Pune', state: 'MH', pinCode: '411001' } })).json();
    const mum = await (await page.request.post('http://127.0.0.1:3000/api/branches', { data: { code: 'MUM', name: 'Mumbai Hub', address: 'Bhiwandi', city: 'Mumbai', state: 'MH', pinCode: '400001' } })).json();
    const cust = await (await page.request.post('http://127.0.0.1:3000/api/customers', { data: { branchId: pnq.id, code: 'AUTO-1', legalName: 'Bharat Auto OEM Ltd', displayName: 'Bharat Auto OEM', category: 'Manufacturer', gstin: '27AAACB1234F1Z5', creditLimit: '500000' } })).json();
    const trans = await (await page.request.post('http://127.0.0.1:3000/api/transporters', { data: { branchId: mum.id, code: 'TR-MUM', category: 'Fleet operator', legalName: 'Konkan Roadlines' } })).json();
    const ownedVeh = await (await page.request.post('http://127.0.0.1:3000/api/vehicles', { data: { branchId: pnq.id, registrationNumber: `MH12A${suffix.slice(-4).toUpperCase()}`, vehicleType: '32FT', ownershipType: 'OWNED', loadCapacity: 15000, odometer: 25000 } })).json();
    const hiredVeh = await (await page.request.post('http://127.0.0.1:3000/api/vehicles', { data: { branchId: mum.id, transporterId: trans.id, registrationNumber: `MH04H${suffix.slice(-4).toUpperCase()}`, vehicleType: '19FT', ownershipType: 'HIRED', loadCapacity: 10000 } })).json();
    const drvOwned = await (await page.request.post('http://127.0.0.1:3000/api/drivers', { data: { branchId: pnq.id, code: 'D-OWN', name: 'Vijay Patil', phone: '9822110011', employmentType: 'EMPLOYEE', licenceNumber: `DLOWN${suffix.slice(-5)}`, licenceExpiry: '2029-12-31T00:00:00.000Z' } })).json();
    const drvHired = await (await page.request.post('http://127.0.0.1:3000/api/drivers', { data: { branchId: mum.id, transporterId: trans.id, code: 'D-HIR', name: 'Raju More', phone: '9822110022', employmentType: 'TRANSPORTER', licenceNumber: `DLHIR${suffix.slice(-5)}`, licenceExpiry: '2029-12-31T00:00:00.000Z' } })).json();
    const cashAcc = await (await page.request.post('http://127.0.0.1:3000/api/ledger/cash-bank', { data: { branchId: pnq.id, code: 'CASH-P', name: 'Pune Cash', accountType: 'CASH', openingBalance: '100000' } })).json();
    const bankAcc = await (await page.request.post('http://127.0.0.1:3000/api/ledger/cash-bank', { data: { branchId: pnq.id, code: 'BANK-P', name: 'HDFC Main', accountType: 'BANK', openingBalance: '500000' } })).json();

    // 2. Sales & Bookings (Modules 8–12): Enquiry -> Quotation -> Booking 1 (PTL) + Direct Booking 2 (PTL) + Hired Booking 3 (FTL) -> Consignments + Draft LR
    const enqRes = await page.request.post('http://127.0.0.1:3000/api/enquiries', {
      data: { branchId: pnq.id, customerId: cust.id, customerName: 'Bharat Auto OEM', contactPerson: 'Arjun Deshmukh', source: 'TELEPHONE', pickupAddress: 'Chakan Gate 1', pickupCity: 'Pune', deliveryAddress: 'Peenya Hub', deliveryCity: 'Bengaluru', serviceType: 'PTL', loadType: 'PTL', cargoDescription: 'Gearboxes', totalPackages: 10, actualWeight: '4000', chargeableWeight: '4000' }
    });
    expect(enqRes.status()).toBe(201);
    const enq = await enqRes.json();
    await page.request.patch(`http://127.0.0.1:3000/api/enquiries/${enq.id}/status`, { data: { status: 'UNDER_REVIEW' } });
    await page.request.patch(`http://127.0.0.1:3000/api/enquiries/${enq.id}/status`, { data: { status: 'QUOTATION_PENDING' } });
    const qtnRes = await page.request.post(`http://127.0.0.1:3000/api/enquiries/${enq.id}/convert-to-quotation`, {
      data: { validUntil: new Date(Date.now() + 10 * 86400000).toISOString(), baseFreight: '32000', taxRatePct: '12' }
    });
    expect(qtnRes.status()).toBe(201);
    const qtn = await qtnRes.json();
    await page.request.patch(`http://127.0.0.1:3000/api/quotations/${qtn.id}/status`, { data: { status: 'APPROVED' } });
    await page.request.patch(`http://127.0.0.1:3000/api/quotations/${qtn.id}/status`, { data: { status: 'SENT' } });
    await page.request.patch(`http://127.0.0.1:3000/api/quotations/${qtn.id}/status`, { data: { status: 'ACCEPTED' } });
    const b1Res = await page.request.post(`http://127.0.0.1:3000/api/quotations/${qtn.id}/convert-to-booking`, { data: {} });
    expect(b1Res.status()).toBe(201);
    const b1 = await b1Res.json();
    const b2 = await (await page.request.post('http://127.0.0.1:3000/api/bookings', {
      data: { branchId: pnq.id, customerId: cust.id, serviceCategory: 'PTL', loadType: 'PTL', pickupAddress: 'Chakan Gate 2', pickupCity: 'Pune', deliveryAddress: 'Hosur Road', deliveryCity: 'Bengaluru', totalPackages: 6, actualWeight: '2000', chargeableWeight: '2000', baseFreight: '18000' }
    })).json();
    const b3 = await (await page.request.post('http://127.0.0.1:3000/api/bookings', {
      data: { branchId: mum.id, customerId: cust.id, serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Bhiwandi', pickupCity: 'Mumbai', deliveryAddress: 'Sanand', deliveryCity: 'Ahmedabad', totalPackages: 12, actualWeight: '8000', chargeableWeight: '8000', baseFreight: '30000' }
    })).json();
    for (const b of [b1, b2, b3]) {
      await page.request.patch(`http://127.0.0.1:3000/api/bookings/${b.id}/status`, { data: { status: 'CONFIRMED' } });
    }

    const cn1 = await (await page.request.post('http://127.0.0.1:3000/api/consignments', {
      data: { bookingId: b1.id, consignorName: 'Bharat Auto', consignorAddress: 'Chakan', consigneeName: 'Bengaluru OEM', consigneeAddress: 'Peenya', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya', goodsDescription: 'Gearboxes', packageCount: 10, actualWeight: '4000', chargeableWeight: '4000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '32000' }
    })).json();
    const cn2 = await (await page.request.post('http://127.0.0.1:3000/api/consignments', {
      data: { bookingId: b2.id, consignorName: 'Bharat Auto', consignorAddress: 'Chakan', consigneeName: 'Hosur OEM', consigneeAddress: 'Hosur', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Hosur', goodsDescription: 'Axles', packageCount: 6, actualWeight: '2000', chargeableWeight: '2000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '18000' }
    })).json();
    const cn3 = await (await page.request.post('http://127.0.0.1:3000/api/consignments', {
      data: { bookingId: b3.id, consignorName: 'Bharat Auto Mumbai', consignorAddress: 'Bhiwandi', consigneeName: 'Sanand Plant', consigneeAddress: 'Sanand', originCity: 'Mumbai', originAddress: 'Bhiwandi', destinationCity: 'Ahmedabad', destinationAddress: 'Sanand', goodsDescription: 'Chassis', packageCount: 12, actualWeight: '8000', chargeableWeight: '8000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '30000' }
    })).json();
    await page.request.post('http://127.0.0.1:3000/api/lorry-receipts', { data: { consignmentId: cn1.id } });

    // 3. Operations (Modules 13–17): Consolidated PTL Owned Trip + Hired FTL Trip -> Loading -> Checklist -> Final LR -> Dispatch -> Tracking -> Partial & Complete Delivery -> Incident
    const dep = new Date(Date.now() + 3600000).toISOString();
    const arr = new Date(Date.now() + 24 * 3600000).toISOString();
    const ptlTrip = await (await page.request.post('http://127.0.0.1:3000/api/trips', {
      data: { branchId: pnq.id, tripType: 'PTL', serviceMode: 'OWNED', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya', plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: ownedVeh.id, driverId: drvOwned.id, consignments: [{ consignmentId: cn1.id }, { consignmentId: cn2.id }] }
    })).json();
    const hiredTrip = await (await page.request.post('http://127.0.0.1:3000/api/trips', {
      data: { branchId: mum.id, tripType: 'FTL', serviceMode: 'HIRED', transporterId: trans.id, originCity: 'Mumbai', originAddress: 'Bhiwandi', destinationCity: 'Ahmedabad', destinationAddress: 'Sanand', plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId: hiredVeh.id, driverId: drvHired.id, agreedHireFreight: '21000', consignments: [{ consignmentId: cn3.id }] }
    })).json();

    const ptlDetail = await (await page.request.get(`http://127.0.0.1:3000/api/trips/${ptlTrip.id}`)).json();
    const leg1 = ptlDetail.consignments.find((c: any) => c.consignmentId === cn1.id);
    const leg2 = ptlDetail.consignments.find((c: any) => c.consignmentId === cn2.id);

    await page.request.post(`http://127.0.0.1:3000/api/trips/${ptlTrip.id}/loading`, {
      data: { loadingSupervisor: 'Ramesh', vehicleInspectionPassed: true, items: [{ tripConsignmentId: leg1.id, loadedPackages: 10, loadedWeightKg: '4000' }, { tripConsignmentId: leg2.id, loadedPackages: 6, loadedWeightKg: '2000' }] }
    });
    await page.request.post(`http://127.0.0.1:3000/api/trips/${ptlTrip.id}/checklist`, { data: { items: [{ code: 'DOC', label: 'Documents OK', mandatory: true, checked: true }] } });
    await page.request.post(`http://127.0.0.1:3000/api/trips/${ptlTrip.id}/issue-lrs`, { data: {} });
    await page.request.post(`http://127.0.0.1:3000/api/trips/${ptlTrip.id}/dispatch`, { data: { dispatchOdometer: 25100 } });
    await page.request.post(`http://127.0.0.1:3000/api/tracking/trips/${ptlTrip.id}/events`, { data: { location: 'Kolhapur Toll NH48', status: 'IN_TRANSIT', source: 'MANUAL_CALL' } });

    // Partial delivery (6/10) + Remaining delivery (4/10) on CN1, Complete delivery (6/6) on CN2
    const del1Res = await page.request.post('http://127.0.0.1:3000/api/deliveries', {
      data: { tripId: ptlTrip.id, tripConsignmentId: leg1.id, outcome: 'PARTIAL', attemptedPackages: 6, acceptedPackages: 6, deliveredWeightKg: '2400', recipientName: 'Dock A' }
    });
    expect(del1Res.status()).toBe(201);
    const del1 = await del1Res.json();
    const del2Res = await page.request.post('http://127.0.0.1:3000/api/deliveries', {
      data: { tripId: ptlTrip.id, tripConsignmentId: leg1.id, outcome: 'COMPLETE', attemptedPackages: 4, acceptedPackages: 4, deliveredWeightKg: '1600', recipientName: 'Dock A' }
    });
    expect(del2Res.status()).toBe(201);
    const del3Res = await page.request.post('http://127.0.0.1:3000/api/deliveries', {
      data: { tripId: ptlTrip.id, tripConsignmentId: leg2.id, outcome: 'COMPLETE', attemptedPackages: 6, acceptedPackages: 6, deliveredWeightKg: '2000', recipientName: 'Dock B' }
    });
    expect(del3Res.status()).toBe(201);
    expect(del1.outcome).toBe('PARTIAL');
    const cmpRes = await page.request.post(`http://127.0.0.1:3000/api/trips/${ptlTrip.id}/complete`, { data: {} });
    expect(cmpRes.status()).toBe(201);

    // 4. Finance (Modules 18–22): Advance, Diesel Expense, Settlement, Vehicle Hire, Vendor Bill, Consolidated Invoice, Receipt, Trip Financial Closure
    const adv = await (await page.request.post('http://127.0.0.1:3000/api/driver-advances', { data: { tripId: ptlTrip.id, requestedAmount: '10000', cashBankAccountId: cashAcc.id } })).json();
    await page.request.patch(`http://127.0.0.1:3000/api/driver-advances/${adv.id}/approve`, { data: { approve: true } });
    await page.request.post(`http://127.0.0.1:3000/api/driver-advances/${adv.id}/disburse`, { data: {} });
    const dsl = await (await page.request.post('http://127.0.0.1:3000/api/expenses', { data: { tripId: ptlTrip.id, category: 'DIESEL', paidBy: 'DRIVER', quantity: '80', unitPrice: '95' } })).json();
    await page.request.patch(`http://127.0.0.1:3000/api/expenses/${dsl.id}/approve`, { data: {} });
    const set = await (await page.request.post('http://127.0.0.1:3000/api/driver-settlements', { data: { tripId: ptlTrip.id } })).json();
    await page.request.patch(`http://127.0.0.1:3000/api/driver-settlements/${set.id}/approve`, { data: {} });
    await page.request.post(`http://127.0.0.1:3000/api/driver-settlements/${set.id}/transactions`, { data: { transactionType: 'CASH_RETURNED', amount: '2400', cashBankAccountId: cashAcc.id } });

    const hire = await (await page.request.post('http://127.0.0.1:3000/api/vehicle-hire', { data: { tripId: hiredTrip.id, transporterId: trans.id, baseHireAmount: '21000' } })).json();
    await page.request.patch(`http://127.0.0.1:3000/api/vehicle-hire/${hire.id}/approve`, { data: {} });
    const vb = await (await page.request.post('http://127.0.0.1:3000/api/vendor-bills', {
      data: { branchId: mum.id, transporterId: trans.id, vendorInvoiceNumber: `KR-${suffix}`, dueDate: new Date(Date.now() + 15 * 86400000).toISOString(), tdsRatePct: '2', lines: [{ tripId: hiredTrip.id, hireAgreementId: hire.id, description: 'Hired FTL Mumbai-Ahmedabad', amount: '21000' }] }
    })).json();
    await page.request.patch(`http://127.0.0.1:3000/api/vendor-bills/${vb.id}/approve`, { data: {} });

    const inv = await (await page.request.post('http://127.0.0.1:3000/api/invoices', {
      data: { branchId: pnq.id, customerId: cust.id, invoiceType: 'TAX_INVOICE', billingScope: 'CONSOLIDATED', dueDate: new Date(Date.now() + 15 * 86400000).toISOString(), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12', lines: [{ bookingId: b1.id, consignmentId: cn1.id, tripId: ptlTrip.id, description: 'PTL Gearboxes', baseFreight: '32000' }, { bookingId: b2.id, consignmentId: cn2.id, tripId: ptlTrip.id, description: 'PTL Axles', baseFreight: '18000' }] }
    })).json();
    await page.request.patch(`http://127.0.0.1:3000/api/invoices/${inv.id}/finalize`, { data: {} });
    await page.request.post('http://127.0.0.1:3000/api/payments', {
      data: { branchId: pnq.id, direction: 'RECEIPT', partyType: 'CUSTOMER', customerId: cust.id, cashBankAccountId: bankAcc.id, amount: '56000', allocations: [{ invoiceId: inv.id, amount: '56000' }] }
    });
    await page.request.post(`http://127.0.0.1:3000/api/finance/trips/${ptlTrip.id}/close`, { data: { ptlAllocationMethod: 'WEIGHT' } });

    // 5. Verify all code-split UI modules render live database figures with zero page errors
    await nav(page, 'Bookings');
    await expect(page.getByText(b1.bookingNumber)).toBeVisible();

    await nav(page, 'Trip Planning');
    await expect(page.getByText(ptlTrip.tripNumber)).toBeVisible();

    await nav(page, 'Delivery Management', /Delivery Register/i);
    await expect(page.getByText('Dock A').first()).toBeVisible();

    await nav(page, 'Freight Invoices');
    await expect(page.getByText(inv.invoiceNumber)).toBeVisible();

    await nav(page, 'Trip Profitability', /Trip Financial Summary/i);
    await nav(page, 'Reports Center');
    await page.getByRole('button', { name: /Trial Balance/ }).click();
    await expect(page.getByText('BALANCED', { exact: true })).toBeVisible();

    // Verify real CSV report export endpoint delivers 200 OK text/csv
    const csvRes = await page.request.get('http://127.0.0.1:3000/api/reports/trip_register/export?format=csv');
    expect(csvRes.status()).toBe(200);
    expect(csvRes.headers()['content-type']).toContain('text/csv');
    expect(await csvRes.text()).toContain(ptlTrip.tripNumber);

    // Return to Overview Executive Dashboard and verify real branch filter + KPIs
    await page.getByRole('button', { name: 'Overview', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: /Good day/ })).toBeVisible();
    await expect(page.getByText('50,000').first()).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test('tablet and mobile: code-split routes render cleanly with responsive layout', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'desktop');
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    const respEmail = `p6resp-${testInfo.project.name}-${suffix}@example.test`;
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: { companyName: `Resp Fleet ${testInfo.project.name} ${suffix}`, address: 'Pune', phone: '9876512233', companyEmail: respEmail, ownerName: 'Ops Lead', ownerEmail: respEmail, password }
    });
    await signIn(page, respEmail);
    await nav(page, 'Bookings');
    await nav(page, 'Trip Planning');
    await nav(page, 'Freight Invoices');
    await nav(page, 'Reports Center');

    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(testInfo.project.name === 'mobile' ? 430 : 1100);
    expect(pageErrors).toEqual([]);
  });
});
