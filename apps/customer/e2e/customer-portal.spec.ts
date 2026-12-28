import { expect, test } from '@playwright/test';

const API = 'http://127.0.0.1:3000/api';

test('Phase 8 Customer Portal: complete responsive E2E workflow across desktop, tablet, and mobile + public tracking + role gating', async ({ page, request }) => {
  const suffix = Date.now().toString(36);
  const ownerEmail = `p8e2e-owner-${suffix}@webd3.local`;
  const pass = 'StrongPassword#2026!';

  // 1. Provision transporter, branch, customer, and customer portal users via API
  await request.post(`${API}/auth/onboard`, {
    data: {
      companyName: `WebD3 E2E Logistics ${suffix}`,
      address: 'Chennai Hub',
      phone: '9840011223',
      companyEmail: `info-${suffix}@webd3.local`,
      ownerName: 'Admin E2E',
      ownerEmail,
      password: pass
    }
  });
  await request.post(`${API}/auth/login`, { data: { email: ownerEmail, password: pass } });
  const br = await (await request.post(`${API}/branches`, {
    data: { code: `B${suffix.slice(-4)}`, name: 'Chennai Main', address: 'Ambattur', city: 'Chennai', state: 'TN', pinCode: '600058' }
  })).json();
  const cust = await (await request.post(`${API}/customers`, {
    data: { branchId: br.id, code: `C${suffix.slice(-4)}`, legalName: 'Zenith Precision Pvt Ltd', displayName: 'Zenith Precision', category: 'Manufacturer', email: `zenith-${suffix}@cust.local` }
  })).json();
  const custEmail = `zenith-admin-${suffix}@cust.local`;
  const custViewerEmail = `zenith-viewer-${suffix}@cust.local`;
  await request.post(`${API}/admin/customer-portal/customers/${cust.id}/invite-user`, {
    data: { name: 'Ananya Admin', email: custEmail, roleName: 'Customer Administrator', initialPassword: pass }
  });
  await request.post(`${API}/admin/customer-portal/customers/${cust.id}/invite-user`, {
    data: { name: 'Vikram Viewer', email: custViewerEmail, roleName: 'Customer Shipment Viewer', initialPassword: pass }
  });

  // 2. Desktop sign-in as Customer Administrator
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Work Email').fill(custEmail);
  await page.getByLabel('Password').fill(pass);
  await page.locator('form').getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByText('Transportation Overview')).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('banner').getByText('Zenith Precision')).toBeVisible();
  await expect(page.getByText('No shipments recorded for this organization yet')).toBeVisible();

  // 3. Submit Freight Enquiry via Quotations page
  await page.getByRole('link', { name: 'Quotations' }).click();
  await page.getByRole('button', { name: 'New Freight Enquiry' }).click();
  await page.getByLabel('Pickup City *').fill('Chennai');
  await page.getByLabel('Delivery City *').fill('Bengaluru');
  await page.getByLabel('Pickup Address *').fill('Ambattur Industrial Estate');
  await page.getByLabel('Delivery Address *').fill('Peenya Industrial Area');
  await page.getByLabel('Cargo Description *').fill('CNC Shafts');
  await page.getByRole('button', { name: 'Submit Enquiry' }).click();
  await expect(page.getByText(/submitted to transport office/i)).toBeVisible();

  // 4. Submit Booking Request & verify Booking Register
  await page.getByRole('link', { name: 'Bookings' }).click();
  await page.getByRole('button', { name: 'New Booking Request' }).click();
  await page.getByLabel('Pickup City *').fill('Chennai');
  await page.getByLabel('Delivery City *').fill('Bengaluru');
  await page.getByLabel('Pickup Address *').fill('Ambattur IE');
  await page.getByLabel('Delivery Address *').fill('Peenya Phase 2');
  await page.getByLabel('Consignee Name *').fill('Zenith Bengaluru Plant');
  await page.getByLabel('Goods Description *').fill('CNC Shafts');
  await page.getByRole('button', { name: 'Submit Booking Request' }).click();
  await expect(page.getByText(/CUSTOMER_SUBMITTED/i)).toBeVisible();

  // 5. Track Shipment & Create/Open Public Tracking Link
  await page.getByRole('link', { name: 'Shipments' }).click();
  await page.getByText(/CN\//).first().click();
  await page.getByRole('button', { name: 'Create Public Share Link' }).click();
  const shareAnchor = page.locator('a[href*="/track/"]');
  await expect(shareAnchor).toBeVisible();
  const shareHref = await shareAnchor.getAttribute('href');
  expect(shareHref).toBeTruthy();

  // 6. Support Ticket creation
  await page.getByRole('link', { name: 'Support' }).click();
  await page.getByRole('button', { name: 'New Support Ticket' }).click();
  await page.getByLabel('Subject *').fill('Confirm pickup slot');
  await page.getByLabel('Message *').fill('Please confirm truck arrival before 10 AM.');
  await page.getByRole('button', { name: 'Submit Ticket' }).click();
  await expect(page.getByRole('cell', { name: 'Confirm pickup slot' })).toBeVisible();

  // 7. Tablet & Mobile responsive check + Tamil language switch
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByRole('link', { name: 'Reports' }).click();
  await expect(page.getByText('Customer Reports & Analytics')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'தமிழ்' }).click();
  await expect(page.getByRole('link', { name: 'முகப்பு' })).toBeVisible();

  // 8. Sign out & open public tracking link unauthenticated
  await page.getByRole('button', { name: 'வெளியேறு' }).click();
  await expect(page.locator('form').getByRole('button', { name: /Sign in|உள்நுழைக/ })).toBeVisible();

  await page.goto(shareHref!);
  await expect(page.getByText('Web D3 Shared Shipment Tracking')).toBeVisible();
  await expect(page.getByText('Chennai → Bengaluru')).toBeVisible();

  // 9. Role gating: Shipment Viewer does NOT see Finance tab
  await page.goto('/');
  await page.getByLabel('Work Email').fill(custViewerEmail);
  await page.getByLabel('Password').fill(pass);
  await page.locator('form').getByRole('button', { name: /Sign in|உள்நுழைக/ }).click();
  await expect(page.getByText('Transportation Overview')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Finance' })).toHaveCount(0);
});
