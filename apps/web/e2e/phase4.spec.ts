import { expect, test, type Page } from '@playwright/test';

const suffix = Date.now().toString(36);
const company = `Phase4 Fin ${suffix}`;
const email = `p4-owner-${suffix}@example.test`;
const password = 'Browser-only-password-123!';

async function signIn(page: Page, loginEmail = email) {
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill(loginEmail);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.locator('form').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Good day/ })).toBeVisible();
}

async function nav(page: Page, label: string) {
  await page.getByRole('button', { name: label, exact: true }).first().click();
}

test.describe('Phase 4 Finance & Accounting browser E2E', () => {
  test('desktop: cash/bank -> expense -> advance -> settlement -> invoice -> receipt -> trip profitability -> balanced ledger', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop');

    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: { companyName: company, address: 'Transport Nagar, Pune', phone: '9876506000', companyEmail: `p4-${suffix}@example.test`, ownerName: 'Finance Owner', ownerEmail: email, password }
    });
    await signIn(page);

    const apiPost = async (path: string, data: Record<string, any>) => {
      const res = await page.request.post('http://127.0.0.1:3000/api' + path, { data });
      expect(res.ok()).toBeTruthy();
      return res.json();
    };
    const apiPatch = async (path: string, data: Record<string, any>) => {
      const res = await page.request.patch('http://127.0.0.1:3000/api' + path, { data });
      expect(res.ok()).toBeTruthy();
      return res.json();
    };

    const branch = await apiPost('/branches', { code: 'PNQ', name: 'Pune Hub', address: 'Chakan', pinCode: '411001' });
    const customer = await apiPost('/customers', { branchId: branch.id, code: 'C01', legalName: 'Kalyani Forgings Ltd', displayName: 'Kalyani Forgings', category: 'Manufacturer' });
    const vehicle = await apiPost('/vehicles', { branchId: branch.id, registrationNumber: 'MH12FN8801', vehicleType: '19FT', loadCapacity: '10000', ownershipType: 'OWNED' });
    const driver = await apiPost('/drivers', { branchId: branch.id, code: 'DR01', name: 'Ramesh Shinde', phone: '9876508801', employmentType: 'EMPLOYEE', licenceNumber: 'MH12LIC8801', licenceExpiry: '2029-12-31T00:00:00.000Z' });
    const booking = await apiPost('/bookings', { branchId: branch.id, customerId: customer.id, serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Bhiwandi', deliveryCity: 'Mumbai', totalPackages: 10, actualWeight: '5000', chargeableWeight: '5000', baseFreight: '25000' });
    await apiPatch(`/bookings/${booking.id}/status`, { status: 'CONFIRMED' });
    const cn = await apiPost('/consignments', { bookingId: booking.id, consignorName: 'Kalyani Forgings', consignorAddress: 'Chakan', consigneeName: 'Mumbai Works', consigneeAddress: 'Bhiwandi', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi', goodsDescription: 'Forgings', packageCount: 10, actualWeight: '5000', chargeableWeight: '5000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '25000' });
    await apiPost('/trips', { branchId: branch.id, tripType: 'FTL', serviceMode: 'OWNED', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi', plannedDepartureAt: new Date(Date.now() + 3600000).toISOString(), plannedArrivalAt: new Date(Date.now() + 24 * 3600000).toISOString(), vehicleId: vehicle.id, driverId: driver.id, consignments: [{ consignmentId: cn.id }] });

    // 1. Add Cash & Bank Account
    await nav(page, 'Cash and Bank');
    await page.getByRole('button', { name: 'Add Cash / Bank Account' }).click();
    const accForm = page.locator('.fixed form').first();
    await accForm.getByLabel(/Account Code/).fill('BANK-01');
    await accForm.getByLabel(/Account Name/).fill('HDFC Main Current');
    await accForm.getByLabel(/Opening Balance/).fill('500000');
    await accForm.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toContainText('BANK-01 created');

    // 2. Record & Approve Trip Expense (Driver-paid)
    await nav(page, 'Trip Expenses');
    await page.getByRole('button', { name: 'Record Expense' }).click();
    const expForm = page.locator('.fixed form').first();
    await expForm.getByLabel(/Total Amount/).fill('3500');
    await expForm.getByRole('button', { name: 'Save Expense' }).click();
    await expect(page.getByRole('status')).toContainText('recorded');
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText('approved and posted');

    // 3. Driver Advance -> Approve -> Disburse
    await nav(page, 'Driver Advances');
    await page.getByRole('button', { name: 'Request Advance' }).click();
    const advForm = page.locator('.fixed form').first();
    await advForm.getByLabel(/Requested Amount/).fill('5000');
    await advForm.getByRole('button', { name: 'Submit Request' }).click();
    await expect(page.getByRole('status')).toContainText('requested');
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText('approved');
    await page.getByRole('button', { name: 'Disburse', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText('Advance disbursed');

    // 4. Driver Settlement -> Approve -> Settle Balance (5000 - 3500 = 1500 returned)
    await nav(page, 'Driver Settlements');
    await page.getByRole('button', { name: 'Prepare Settlement' }).click();
    await page.locator('.fixed form').getByRole('button', { name: 'Generate Settlement' }).click();
    await expect(page.getByRole('status')).toContainText('1500.00');
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText('approved');
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Settle Balance' }).first().click();
    await expect(page.getByRole('status')).toContainText('CASH RETURNED');

    // 5. Freight Invoice -> Create & Finalize
    await nav(page, 'Freight Invoices');
    await page.getByRole('button', { name: 'New Invoice' }).click();
    const invForm = page.locator('.fixed form').first();
    await invForm.getByLabel(/Link Booking/).selectOption({ index: 1 });
    await invForm.getByLabel(/Configured Tax Rate/).fill('12');
    await invForm.getByRole('button', { name: 'Create Draft' }).click();
    await expect(page.getByRole('status')).toContainText('created in DRAFT');
    await page.getByRole('button', { name: 'Finalize', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText('finalized and posted');

    // 6. Customer Receipt allocated to Invoice
    await nav(page, 'Customer Receipts');
    await page.getByRole('button', { name: 'Record Receipt' }).click();
    const rcpForm = page.locator('.fixed form').first();
    await rcpForm.getByLabel(/^Customer/).selectOption({ index: 1 });
    await rcpForm.getByLabel(/^Amount/).fill('28000');
    await rcpForm.getByLabel(/Allocate to Invoice/).selectOption({ index: 1 });
    await rcpForm.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toContainText('recorded and posted');

    // 7. Trip Profitability -> Close Trip Financially
    await nav(page, 'Trip Profitability');
    await expect(page.getByText('Trip Contribution & Margin')).toBeVisible();
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Close Trip Financially' }).click();
    await expect(page.getByRole('status')).toContainText('financially closed');

    // 8. Verify Double-Entry Trial Balance is BALANCED
    await nav(page, 'Cash and Bank');
    await expect(page.getByText(/BALANCED/)).toBeVisible();
  });

  test('tablet and mobile: Finance and Accounts pages remain responsive', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'desktop');
    const respEmail = `p4-resp-${testInfo.project.name}-${suffix}@example.test`;
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: { companyName: `P4 Resp ${testInfo.project.name} ${suffix}`, address: 'Pune', phone: '9876506111', companyEmail: respEmail, ownerName: 'Resp Owner', ownerEmail: respEmail, password }
    });
    await signIn(page, respEmail);
    await nav(page, 'Freight Invoices');
    await expect(page.getByRole('heading', { name: 'Freight Invoices' })).toBeVisible();
    await nav(page, 'Trip Profitability');
    await expect(page.getByRole('heading', { name: 'Trip Financial Summary & Profitability' })).toBeVisible();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(testInfo.project.name === 'mobile' ? 430 : 1100);
  });
});
