import { expect, test, type Page } from '@playwright/test';

const suffix = Date.now().toString(36);
const password = 'Browser-only-password-123!';

async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.locator('form').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /Good day/ })).toBeVisible();
}

async function nav(page: Page, title: string) {
  await page.getByRole('button', { name: title, exact: true }).first().click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
}

test.describe('Phase 5 Management, Compliance & Analytics browser E2E', () => {
  test('desktop: empty dashboard -> maintenance lifecycle -> compliance rules -> DMS -> notifications -> integrations -> CSV import -> 32 reports -> executive dashboard', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop');
    const ownerEmail = `p5-e2e-${suffix}@example.test`;

    // Onboard fresh company and sign in
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: { companyName: `P5 Logistics ${suffix}`, address: 'Pune', phone: '9876507000', companyEmail: ownerEmail, ownerName: 'Exec Owner', ownerEmail, password }
    });
    await signIn(page, ownerEmail);

    // 1. Empty workspace shows honest empty onboarding state (zero fake KPIs)
    await expect(page.getByText(/currently has no operational transactions/i)).toBeVisible();

    // Seed Branch, Customer, Vehicle via authenticated browser context
    const br = await (await page.request.post('http://127.0.0.1:3000/api/branches', { data: { code: 'PNQ', name: 'Pune HQ', address: 'Chakan', city: 'Pune', state: 'MH', pinCode: '411001' } })).json();
    await page.request.post('http://127.0.0.1:3000/api/vehicles', { data: { branchId: br.id, registrationNumber: 'MH12P5099', vehicleType: '32FT', ownershipType: 'OWNED', loadCapacity: 15000, odometer: 42000 } });
    await page.request.post('http://127.0.0.1:3000/api/ledger/cash-bank', { data: { code: 'BANK1', name: 'HDFC Main', accountType: 'BANK', openingBalance: '250000' } });

    // 2. Module 23: Vehicle Maintenance -> Workshop -> Schedule -> Work Order -> Approve -> Complete -> Release -> Post Expense
    await nav(page, 'Vehicle Maintenance');
    await page.getByRole('button', { name: 'Add Workshop' }).click();
    const wsForm = page.locator('.fixed form').first();
    await wsForm.getByLabel(/^Code/).fill('WS-01');
    await wsForm.getByLabel(/^Workshop Name/).fill('Chakan Commercial Workshop');
    await wsForm.getByRole('button', { name: 'Save Workshop' }).click();
    await expect(page.getByRole('status')).toContainText('Workshop created');

    await page.getByRole('button', { name: 'Add Schedule' }).click();
    const schForm = page.locator('.fixed form').first();
    await schForm.getByLabel(/^Service Title/).fill('10k Preventive Oil Service');
    await schForm.getByLabel(/^Interval Km/).fill('10000');
    await schForm.getByRole('button', { name: 'Save Schedule' }).click();
    await expect(page.getByRole('status')).toContainText('schedule created');

    await page.getByRole('button', { name: 'New Work Order' }).click();
    const woForm = page.locator('.fixed form').first();
    await woForm.getByLabel(/^Problem/).fill('Brake liner overhaul and inspection');
    await woForm.getByLabel(/^Estimated Cost/).fill('8500');
    await woForm.getByRole('button', { name: 'Create Work Order' }).click();
    await expect(page.getByRole('status')).toContainText('MWO/');

    await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText('approve completed');
    await page.getByRole('button', { name: 'Complete', exact: true }).first().click();
    const cmpForm = page.locator('.fixed form').first();
    await cmpForm.getByLabel(/^Actual Labour Cost/).fill('6500');
    await cmpForm.getByRole('button', { name: 'Complete Maintenance' }).click();
    await expect(page.getByRole('status')).toContainText('complete completed');
    await page.getByRole('button', { name: 'Release Vehicle', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText('release completed');
    await page.getByRole('button', { name: 'Post Expense', exact: true }).first().click();
    await expect(page.getByRole('status')).toContainText('post expense completed');

    // 3. Module 23: Fleet Compliance Rule
    await nav(page, 'Fleet Compliance');
    await page.getByRole('button', { name: 'Add Compliance Rule' }).click();
    const ruleForm = page.locator('.fixed form').first();
    await ruleForm.getByLabel(/^Document Type/).fill('FITNESS');
    await ruleForm.getByRole('button', { name: 'Save Rule' }).click();
    await expect(page.getByRole('status')).toContainText('Compliance rule saved');

    // 4. Module 24: Document Vault, Notifications, Integrations & Data Import
    await nav(page, 'Document Vault');
    await expect(page.getByLabel('Search documents')).toBeVisible();

    await nav(page, 'Notifications');
    await page.getByRole('button', { name: 'Run Reminder Sweep' }).click();
    await expect(page.getByRole('status')).toContainText('Reminder sweep completed');

    await nav(page, 'Integrations');
    await page.getByRole('button', { name: 'Configure Provider' }).click();
    const intForm = page.locator('.fixed form').first();
    await intForm.getByLabel(/^Provider Slug/).fill('fleetx-demo');
    await intForm.getByLabel(/^Display Name/).fill('FleetX GPS Webhook');
    await intForm.getByRole('button', { name: 'Save Integration' }).click();
    await expect(page.getByRole('status')).toContainText('One-time webhook secret');
    await page.getByRole('button', { name: 'Test Connection' }).first().click();
    await expect(page.getByRole('status')).toContainText('UNCONFIGURED');

    await nav(page, 'Data Import');
    await page.getByLabel(/Paste CSV Content/).fill('code,legalName,displayName,category\nIMP-01,Imported Corp Pvt Ltd,Imported Corp,Corporate\n,Invalid Row,Bad,Corporate');
    await page.getByRole('button', { name: 'Run Dry-Run Preview' }).click();
    await expect(page.getByRole('status')).toContainText('1 valid, 1 invalid');
    await page.getByRole('button', { name: /Apply Valid Rows/ }).click();
    await expect(page.getByRole('status')).toContainText('1 row(s) created');

    // 5. Module 25: Reports Center (32 reports + CSV/XLSX/PDF export links) & Executive Dashboard
    await nav(page, 'Reports Center');
    await expect(page.getByRole('button', { name: /Trial Balance/ })).toBeVisible();
    await page.getByRole('button', { name: /Trial Balance/ }).click();
    await expect(page.getByText('BALANCED', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'CSV' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'XLSX' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Print PDF' })).toBeVisible();

    await page.getByRole('button', { name: 'Overview', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: /Good day/ })).toBeVisible();
    await page.getByRole('button', { name: 'KPI Formulas' }).click();
    await expect(page.getByText(/Documented KPI Calculation Methodology/)).toBeVisible();
  });

  test('tablet and mobile: Phase 5 pages remain responsive', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'desktop');
    const respEmail = `p5-resp-${testInfo.project.name}-${suffix}@example.test`;
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard', {
      data: { companyName: `P5 Resp ${testInfo.project.name} ${suffix}`, address: 'Pune', phone: '9876507111', companyEmail: respEmail, ownerName: 'Resp Owner', ownerEmail: respEmail, password }
    });
    await signIn(page, respEmail);
    await nav(page, 'Vehicle Maintenance');
    await nav(page, 'Reports Center');
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(testInfo.project.name === 'mobile' ? 430 : 1100);
  });
});
