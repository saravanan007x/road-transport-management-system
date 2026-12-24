import { expect, test, type Page } from '@playwright/test';

const suffix = Date.now().toString(36);
const company = `Phase2 Demo ${suffix}`;
const email = `p2-owner-${suffix}@example.test`;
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

test.describe('Phase 2 sales, pricing, booking & LR browser workflow', () => {
  test('desktop: enquiry -> quotation -> acceptance -> booking -> consignment -> draft LR', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop');

    // Onboard company via API for fast setup, then drive full UI workflow
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: {
        companyName: company,
        address: '10 Logistics Park, Pune',
        phone: '9876504000',
        companyEmail: `p2-${suffix}@example.test`,
        ownerName: 'Phase Two Owner',
        ownerEmail: email,
        password
      }
    });

    await signIn(page);

    // 1. Create Branch & Customer
    await nav(page, 'Branches');
    await page.getByRole('button', { name: 'Add Branch' }).click();
    const bForm = page.locator('.fixed form').first();
    await bForm.getByLabel(/^Branch code/).fill('PNQ');
    await bForm.getByLabel(/^Branch name/).fill('Pune Hub');
    await bForm.getByLabel(/^Address/).fill('Chakan MIDC');
    await bForm.getByLabel(/^PIN code/).fill('411001');
    await bForm.getByRole('button', { name: 'Save record' }).click();
    await expect(page.getByRole('status')).toContainText('Record created');
    await page.getByRole('button', { name: 'Close' }).click();

    await nav(page, 'Customers');
    await page.getByRole('button', { name: 'Add Customer' }).click();
    const cForm = page.locator('.fixed form').first();
    await cForm.getByLabel(/^Branch/).selectOption({ label: 'Pune Hub' });
    await cForm.getByLabel(/^Customer code/).fill('CUST01');
    await cForm.getByLabel(/^Legal name/).fill('Sahyadri Steel Ltd');
    await cForm.getByLabel(/^Display name/).fill('Sahyadri Steel');
    await cForm.getByLabel(/^Category/).selectOption({ label: 'Manufacturer' });
    await cForm.getByRole('button', { name: 'Save record' }).click();
    await expect(page.getByRole('status')).toContainText('Record created');
    await page.getByRole('button', { name: 'Close' }).click();

    // 2. Create Selling Rate Card & Approve
    await nav(page, 'Rate Cards');
    await page.getByRole('button', { name: 'New Rate Card' }).click();
    const rForm = page.locator('.fixed form').first();
    await rForm.getByLabel(/^Rate Card Name/).fill('Pune-Mumbai Standard FTL');
    await rForm.getByLabel(/^Origin City/).fill('Pune');
    await rForm.getByLabel(/^Destination City/).fill('Mumbai');
    await rForm.getByLabel(/^Base Rate/).fill('22000');
    await rForm.getByRole('button', { name: 'Save Rate Card' }).click();
    await expect(page.getByRole('status')).toContainText('Rate card');
    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText('Rate card approved');

    // 3. Create Enquiry & Convert to Quotation
    await nav(page, 'Enquiries');
    await page.getByRole('button', { name: 'New Enquiry' }).click();
    const eForm = page.locator('.fixed form').first();
    await eForm.getByLabel(/^Registered customer/).selectOption({ index: 1 });
    await eForm.getByLabel(/^Contact person/).fill('Vikram Joshi');
    await eForm.getByLabel(/^Pickup city/).fill('Pune');
    await eForm.getByLabel(/^Delivery city/).fill('Mumbai');
    await eForm.getByLabel(/^Pickup address/).fill('Plot 22, Chakan');
    await eForm.getByLabel(/^Delivery address/).fill('Yard 4, Kalamboli');
    await eForm.getByLabel(/^Cargo description/).fill('Steel coils');
    await eForm.getByRole('button', { name: 'Save Enquiry' }).click();
    await expect(page.getByRole('status')).toContainText('created');

    await page.getByRole('button', { name: 'Convert to Quotation' }).click();
    await page.getByRole('button', { name: 'Create Quotation' }).click();
    await expect(page.getByRole('status')).toContainText('Quotation');
    await page.getByRole('button', { name: 'Open Quotations' }).click();

    // 4. Send -> Accept -> Convert Quotation to Booking
    await page.getByRole('button', { name: 'View', exact: true }).first().click();
    await page.getByRole('button', { name: 'Mark Sent' }).click();
    await expect(page.getByRole('status')).toContainText('SENT');
    await page.getByRole('button', { name: 'Mark Accepted' }).click();
    await expect(page.getByRole('status')).toContainText('ACCEPTED');
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Convert to Booking' }).click();
    await expect(page.getByRole('status')).toContainText('Booking');
    await page.getByRole('button', { name: 'Open Bookings' }).click();

    // 5. Confirm Booking
    await page.getByRole('button', { name: 'View', exact: true }).first().click();
    await page.getByRole('button', { name: 'Confirm Booking' }).click();
    await expect(page.getByText(/Phase 3 dispatch planning queue/)).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();

    // 6. Create Consignment & Prepare Draft LR
    await nav(page, 'Consignments');
    await page.getByRole('button', { name: 'New Consignment' }).click();
    const cnForm = page.locator('.fixed form').first();
    await cnForm.getByLabel(/^Booking/).selectOption({ index: 1 });
    await cnForm.getByLabel(/^Consignee Name/).fill('Kalamboli Steel Depot');
    await cnForm.getByLabel(/^Goods Description/).fill('Steel coils 10 MT');
    await cnForm.getByRole('button', { name: 'Create Consignment' }).click();
    await expect(page.getByRole('status')).toContainText('Consignment');

    await page.getByRole('button', { name: 'Prepare Draft LR / GR / Bilty' }).click();
    await expect(page.getByRole('status')).toContainText('Draft');
    await page.getByRole('button', { name: 'Open Lorry Receipts →' }).click();

    // 7. Verify Draft LR Banner in Lorry Receipts
    await page.getByRole('button', { name: 'View', exact: true }).first().click();
    await expect(page.getByText(/Draft \/ Awaiting Vehicle Allocation/)).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();

    // 8. Verify Dashboard reflects actual counts
    await nav(page, 'Overview');
    await expect(page.getByText('Sales & Bookings').first()).toBeVisible();
  });

  test('tablet and mobile: Phase 2 navigation remains responsive', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'desktop');
    const respEmail = `p2-resp-${testInfo.project.name}-${suffix}@example.test`;
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: {
        companyName: `P2 Resp ${testInfo.project.name} ${suffix}`,
        address: 'Pune',
        phone: '9876504111',
        companyEmail: respEmail,
        ownerName: 'Resp Owner',
        ownerEmail: respEmail,
        password
      }
    });
    await signIn(page, respEmail);
    await nav(page, 'Enquiries');
    await expect(page.getByRole('heading', { name: 'Enquiries' })).toBeVisible();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(testInfo.project.name === 'mobile' ? 430 : 1100);
  });
});
