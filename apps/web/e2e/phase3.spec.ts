import { expect, test, type Page } from '@playwright/test';

const suffix = Date.now().toString(36);
const company = `Phase3 Ops ${suffix}`;
const email = `p3-owner-${suffix}@example.test`;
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

test.describe('Phase 3 Transportation Operations browser E2E', () => {
  test('desktop: full booking -> trip -> loading -> dispatch -> tracking -> delivery -> POD -> trip complete -> incident', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop');

    // Seed clean tenant + confirmed booking + consignment + draft LR + vehicle + driver via API, then run full Phase 3 UI lifecycle
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: { companyName: company, address: 'Transport Nagar, Pune', phone: '9876505000', companyEmail: `p3-${suffix}@example.test`, ownerName: 'Ops Owner', ownerEmail: email, password }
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
    const customer = await apiPost('/customers', { branchId: branch.id, code: 'C01', legalName: 'Pune Gears Pvt Ltd', displayName: 'Pune Gears', category: 'Manufacturer' });
    await apiPost('/vehicles', { branchId: branch.id, registrationNumber: 'MH12OP7701', vehicleType: '19FT', loadCapacity: '10000', ownershipType: 'OWNED' });
    await apiPost('/drivers', { branchId: branch.id, code: 'DR01', name: 'Suresh Patil', phone: '9876507701', employmentType: 'EMPLOYEE', licenceNumber: 'MH12LIC7701', licenceExpiry: '2029-12-31T00:00:00.000Z' });
    const booking = await apiPost('/bookings', { branchId: branch.id, customerId: customer.id, serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Bhiwandi', deliveryCity: 'Mumbai', totalPackages: 12, actualWeight: '4500', chargeableWeight: '4500', baseFreight: '19000' });
    await apiPatch(`/bookings/${booking.id}/status`, { status: 'CONFIRMED' });
    const cn = await apiPost('/consignments', { bookingId: booking.id, consignorName: 'Pune Gears', consignorAddress: 'Chakan', consigneeName: 'Mumbai Assembly', consigneeAddress: 'Bhiwandi', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi', goodsDescription: 'Gear assemblies', packageCount: 12, actualWeight: '4500', chargeableWeight: '4500', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '19000' });
    await apiPost('/lorry-receipts', { consignmentId: cn.id });

    // 1. Trip Planning & Vehicle Allocation
    await nav(page, 'Trip Planning');
    await page.getByRole('button', { name: 'Plan Trip' }).first().click();
    const tForm = page.locator('.fixed form').first();
    await tForm.locator('input[type="checkbox"]').first().check();
    await tForm.getByLabel(/Allocate Vehicle/).selectOption({ index: 1 });
    await tForm.getByLabel(/Assign Driver/).selectOption({ index: 1 });
    await tForm.getByRole('button', { name: 'Create Trip' }).click();
    await expect(page.getByRole('status')).toContainText('planned');
    await page.getByRole('button', { name: 'Go to Loading & Dispatch →' }).click();

    // 2. Loading, Checklist, Final LR, Challan & Dispatch
    await page.getByRole('button', { name: 'Manage', exact: true }).first().click();
    await page.getByLabel('Vehicle physical inspection passed').check();
    await page.getByRole('button', { name: 'Record Loading' }).click();
    await expect(page.getByRole('status')).toContainText('Loading details');

    const checklistForm = page.locator('form').filter({ hasText: '2. Pre-Dispatch Checklist' });
    const boxes = checklistForm.locator('input[type="checkbox"]');
    const count = await boxes.count();
    for (let i = 0; i < count; i++) await boxes.nth(i).check();
    await checklistForm.getByRole('button', { name: 'Save Checklist' }).click();
    await expect(page.getByRole('status')).toContainText('checklist saved');

    await page.getByRole('button', { name: 'Issue Final Lorry Receipts' }).click();
    await expect(page.getByRole('status')).toContainText('Issued 1 final Lorry Receipt');

    await page.getByRole('button', { name: 'Generate Challan' }).click();
    await expect(page.getByRole('status')).toContainText('Generated CHALLAN');

    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Dispatch Trip' }).click();
    await expect(page.getByRole('status')).toContainText('dispatched');
    await page.getByRole('button', { name: 'Track Trip →' }).click();

    // 3. Shipment Tracking Control Tower
    await expect(page.getByRole('heading', { name: 'Control Tower & Shipment Tracking' })).toBeVisible();
    await page.getByRole('button', { name: 'Update / Timeline' }).first().click();
    await page.getByLabel(/Reported Location/).fill('Lonavala Toll Plaza');
    await page.getByRole('button', { name: 'Record Update' }).click();
    await expect(page.getByRole('status')).toContainText('Manual tracking update recorded');
    await page.getByRole('button', { name: 'Close' }).click();

    // 4. Delivery Confirmation, POD Upload & Verification, and Trip Completion
    await nav(page, 'Delivery Management');
    await page.getByRole('button', { name: 'Record Delivery' }).click();
    const dForm = page.locator('.fixed form').first();
    await dForm.getByLabel(/Active Trip/).selectOption({ index: 1 });
    await expect(dForm.getByLabel(/Recipient Name/)).not.toHaveValue('');
    await dForm.getByRole('button', { name: 'Save Delivery' }).click();
    await expect(page.getByRole('status')).toContainText('recorded (COMPLETE)');

    await page.getByLabel('POD file').setInputFiles({ name: 'signed-pod.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') });
    await page.getByRole('button', { name: 'Upload POD' }).click();
    await expect(page.getByRole('status')).toContainText('POD document uploaded');
    await page.getByRole('button', { name: 'Verify & Approve POD' }).click();
    await expect(page.getByRole('status')).toContainText('POD marked VERIFIED');

    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Complete Trip' }).click();
    await expect(page.getByRole('status')).toContainText('Trip operationally completed');
    await page.getByRole('button', { name: 'Close' }).click();

    // 5. Log Operational Incident
    await nav(page, 'Incidents and Returns');
    await page.getByRole('button', { name: 'Log Incident' }).click();
    const iForm = page.locator('.fixed form').first();
    await iForm.getByLabel(/^Branch/).selectOption({ index: 1 });
    await iForm.getByLabel(/^Location/).fill('Khalapur Plaza');
    await iForm.getByLabel(/^Description/).fill('Minor tyre puncture repaired in 30 mins');
    await iForm.getByRole('button', { name: 'Save Incident' }).click();
    await expect(page.getByRole('status')).toContainText('logged');
  });

  test('tablet and mobile: Transportation Operations pages remain responsive', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'desktop');
    const respEmail = `p3-resp-${testInfo.project.name}-${suffix}@example.test`;
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: { companyName: `P3 Resp ${testInfo.project.name} ${suffix}`, address: 'Pune', phone: '9876505111', companyEmail: respEmail, ownerName: 'Resp Owner', ownerEmail: respEmail, password }
    });
    await signIn(page, respEmail);
    await nav(page, 'Trip Planning');
    await expect(page.getByRole('heading', { name: 'Trip Planning Board' })).toBeVisible();
    await nav(page, 'Shipment Tracking');
    await expect(page.getByRole('heading', { name: 'Control Tower & Shipment Tracking' })).toBeVisible();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(testInfo.project.name === 'mobile' ? 430 : 1100);
  });
});
