import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';

const ADMIN_ORIGIN = process.env.STAGING_ADMIN_ORIGIN || 'https://127.0.0.1:8443';
const PORTAL_ORIGIN = process.env.STAGING_PORTAL_ORIGIN || 'https://127.0.0.1:8444';
const HTTP_ORIGIN = process.env.STAGING_HTTP_ORIGIN || 'http://127.0.0.1:8088';
const DEMO_PASS = process.env.DEMO_PASSWORD;
if (!DEMO_PASS) throw new Error('Set DEMO_PASSWORD to run staging verification');

async function req(url, opts = {}) {
  const res = await fetch(url, { redirect: 'manual', ...opts });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, headers: res.headers, text, json };
}

function assertStatus(r, expected, label) {
  if (r.status !== expected) {
    throw new Error(`${label}: expected HTTP ${expected}, got ${r.status}: ${r.text.slice(0, 400)}`);
  }
}

async function main() {
  const results = {};

  // 1. Reverse proxy HTTP->HTTPS redirect, TLS, security headers, PWA SW no-store, and /api/health
  const rHttp = await req(`${HTTP_ORIGIN}/`);
  assert.equal(rHttp.status, 301, 'HTTP should 301 redirect to HTTPS');

  const rAdminHtml = await req(`${ADMIN_ORIGIN}/`);
  assertStatus(rAdminHtml, 200, 'Admin HTTPS root');
  assert.ok(rAdminHtml.headers.get('strict-transport-security')?.includes('max-age=31536000'), 'Admin HSTS header missing');
  assert.equal(rAdminHtml.headers.get('x-frame-options'), 'DENY');
  assert.equal(rAdminHtml.headers.get('x-content-type-options'), 'nosniff');

  const rPortalHtml = await req(`${PORTAL_ORIGIN}/`);
  assertStatus(rPortalHtml, 200, 'Customer Portal HTTPS root');
  const rSw = await req(`${PORTAL_ORIGIN}/sw.js`);
  assertStatus(rSw, 200, 'Customer Portal sw.js');
  assert.ok(rSw.headers.get('cache-control')?.includes('no-store'), 'sw.js must be no-store');

  const rHealth = await req(`${ADMIN_ORIGIN}/api/health`);
  assertStatus(rHealth, 200, 'API health');
  assert.equal(rHealth.json?.status, 'ok');
  assert.equal(rHealth.json?.db, 'ok');
  results.proxyAndHealth = 'PASS';

  // 2. Authentication, Secure Cookie & RBAC Isolation
  const rAdminLogin = await req(`${ADMIN_ORIGIN}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ADMIN_ORIGIN },
    body: JSON.stringify({ email: 'owner@vaigai-demo.test', password: DEMO_PASS })
  });
  assertStatus(rAdminLogin, 200, 'Admin login');
  const adminSetCookie = rAdminLogin.headers.get('set-cookie') || '';
  assert.ok(/httponly/i.test(adminSetCookie) && /secure/i.test(adminSetCookie), `Expected HttpOnly+Secure cookie, got: ${adminSetCookie}`);
  const adminCookie = adminSetCookie.split(';')[0];

  const rCustLogin = await req(`${PORTAL_ORIGIN}/api/customer-portal/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: PORTAL_ORIGIN },
    body: JSON.stringify({ email: 'cust.admin@pandian-demo.test', password: DEMO_PASS })
  });
  assertStatus(rCustLogin, 200, 'Customer Admin login');
  const custToken = rCustLogin.json.accessToken;

  const rViewerLogin = await req(`${PORTAL_ORIGIN}/api/customer-portal/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: PORTAL_ORIGIN },
    body: JSON.stringify({ email: 'cust.viewer@pandian-demo.test', password: DEMO_PASS })
  });
  assertStatus(rViewerLogin, 200, 'Customer Viewer login');
  const viewerToken = rViewerLogin.json.accessToken;

  const rDrvLogin = await req(`${ADMIN_ORIGIN}/api/driver/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: 'driver.muthu@vaigai-demo.test', password: DEMO_PASS, deviceId: 'staging-verify-device' })
  });
  assertStatus(rDrvLogin, 200, 'Driver login');
  const drvToken = rDrvLogin.json.accessToken;

  // Negative RBAC & cross-app checks
  assertStatus(await req(`${PORTAL_ORIGIN}/api/customer-portal/finance/invoices`, { headers: { authorization: `Bearer ${viewerToken}` } }), 403, 'Viewer blocked from finance');
  const viewerDash = await req(`${PORTAL_ORIGIN}/api/customer-portal/dashboard`, { headers: { authorization: `Bearer ${viewerToken}` } });
  assertStatus(viewerDash, 200, 'Viewer dashboard');
  assert.equal(viewerDash.json.financial, null, 'Viewer financial summary must be null');
  assertStatus(await req(`${ADMIN_ORIGIN}/api/bookings`, { headers: { authorization: `Bearer ${custToken}` } }), 403, 'Customer blocked from admin bookings');
  assertStatus(await req(`${ADMIN_ORIGIN}/api/driver/profile`, { headers: { authorization: `Bearer ${custToken}` } }), 403, 'Customer blocked from driver API');
  assertStatus(await req(`${ADMIN_ORIGIN}/api/customers`, { headers: { authorization: `Bearer ${drvToken}` } }), 403, 'Driver blocked from admin customers');
  assertStatus(await req(`${ADMIN_ORIGIN}/api/ledger/trial-balance`, { headers: { authorization: `Bearer ${drvToken}` } }), 403, 'Driver blocked from trial balance');
  results.authAndRbac = 'PASS';

  // 3. LIVE ClamAV Scan + Private MinIO S3 SSE-S3 Upload & Quarantine
  const cleanPdfBytes = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'utf8');
  const cleanSha = crypto.createHash('sha256').update(cleanPdfBytes).digest('hex');
  const cleanFd = new FormData();
  cleanFd.append('file', new Blob([cleanPdfBytes], { type: 'application/pdf' }), 'staging-po-clean.pdf');
  cleanFd.append('type', 'CUSTOMER_PO');
  cleanFd.append('referenceNumber', 'STG-PO-001');
  const rCleanUpload = await req(`${PORTAL_ORIGIN}/api/customer-portal/documents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${custToken}`, origin: PORTAL_ORIGIN },
    body: cleanFd
  });
  assertStatus(rCleanUpload, 201, 'Clean PDF S3+ClamAV upload');
  assert.equal(rCleanUpload.json.scanStatus, 'CLEAN', `Expected CLEAN from live ClamAV, got ${rCleanUpload.json.scanStatus}`);
  assert.equal(rCleanUpload.json.quarantined, false);
  assert.equal(rCleanUpload.json.storageProvider, 'S3');
  const cleanStoragePath = rCleanUpload.json.storagePath;

  const rDl = await fetch(`${PORTAL_ORIGIN}/api/customer-portal/documents/${rCleanUpload.json.id}/download`, {
    headers: { authorization: `Bearer ${custToken}` }
  });
  assert.equal(rDl.status, 200, 'Authenticated S3 download should succeed');
  const dlBuf = Buffer.from(await rDl.arrayBuffer());
  assert.equal(crypto.createHash('sha256').update(dlBuf).digest('hex'), cleanSha, 'Downloaded S3 PDF SHA-256 mismatch');

  // Standard EICAR antivirus test pattern reconstructed dynamically inside a valid PDF stream object so ClamAV's PDF parser inspects it
  const eicarB64 = 'WDVPIVAlQEFQWzRcUFpYNTQoUF4pN0NDKTd9JEVJQ0FSLVNUQU5EQVJELUFOVElWSVJVUy1URVNULUZJTEUhJEgrSCo=';
  const eicarStr = Buffer.from(eicarB64, 'base64');
  const eicarPdfBytes = Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${eicarStr.length} >>\nstream\n`, 'utf8'),
    eicarStr,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'utf8')
  ]);
  const infFd = new FormData();
  infFd.append('file', new Blob([eicarPdfBytes], { type: 'application/pdf' }), 'eicar-test-fixture.pdf');
  infFd.append('type', 'CUSTOMER_PO');
  const rInfUpload = await req(`${PORTAL_ORIGIN}/api/customer-portal/documents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${custToken}`, origin: PORTAL_ORIGIN },
    body: infFd
  });
  assertStatus(rInfUpload, 400, 'Infected EICAR fixture must be quarantined by live ClamAV');
  assert.ok(/INFECTED|quarantined/i.test(rInfUpload.text), `Expected INFECTED quarantine message, got: ${rInfUpload.text}`);
  results.clamAvAndS3 = { status: 'PASS', cleanScanStatus: rCleanUpload.json.scanStatus, storageProvider: rCleanUpload.json.storageProvider, sampleS3Key: cleanStoragePath, eicarRejectedHttp: rInfUpload.status };

  // 4. Full Cross-App Lifecycle on Live Staging (Customer -> Admin -> Driver -> Admin -> Customer)
  const suffix = Date.now().toString(36);
  const adminHeaders = { 'content-type': 'application/json', cookie: adminCookie, origin: ADMIN_ORIGIN };
  const custHeaders = { 'content-type': 'application/json', authorization: `Bearer ${custToken}`, origin: PORTAL_ORIGIN };
  const drvHeaders = { 'content-type': 'application/json', authorization: `Bearer ${drvToken}` };

  // Fetch Madurai branch, Pandian customer, owned available vehicle, driver, and SBI bank account
  const branches = (await req(`${ADMIN_ORIGIN}/api/branches`, { headers: { cookie: adminCookie } })).json.items;
  const mduBranch = branches.find(b => b.code === 'MDU') || branches[0];
  const customers = (await req(`${ADMIN_ORIGIN}/api/customers`, { headers: { cookie: adminCookie } })).json.items;
  const pandian = customers.find(c => c.code === 'CUST-PANDIAN');
  const vehicles = (await req(`${ADMIN_ORIGIN}/api/vehicles`, { headers: { cookie: adminCookie } })).json.items;
  const vehAvail = vehicles.find(v => v.registrationNumber === 'TN58VA1002') || vehicles.find(v => v.status === 'AVAILABLE');
  const drivers = (await req(`${ADMIN_ORIGIN}/api/drivers`, { headers: { cookie: adminCookie } })).json.items;
  const drvMuthu = drivers.find(d => d.code === 'DRV-MDU-01');
  const accountsRes = await req(`${ADMIN_ORIGIN}/api/ledger/cash-bank`, { headers: { cookie: adminCookie } });
  const bankAcc = (Array.isArray(accountsRes.json) ? accountsRes.json : accountsRes.json.items)[0];

  // 4a. Customer submits Enquiry
  const enq = await req(`${PORTAL_ORIGIN}/api/customer-portal/enquiries`, {
    method: 'POST', headers: custHeaders,
    body: JSON.stringify({
      pickupCity: 'Madurai', pickupAddress: 'Kappalur SIDCO Gate 2',
      deliveryCity: 'Coimbatore', deliveryAddress: 'Neelambur Textile Park',
      expectedPickupDate: new Date(Date.now() + 86400_000).toISOString(),
      expectedDeliveryDate: new Date(Date.now() + 2 * 86400_000).toISOString(),
      serviceType: 'FTL', loadType: 'FTL', requiredVehicleType: '20 Ft Closed Container',
      items: [{ description: 'Staging Yarn Pallets', packageCount: 20, actualWeight: 5000 }]
    })
  });
  assertStatus(enq, 201, 'Customer enquiry');

  // 4b. Admin creates & sends Quotation with confidential purchase cost
  const qtn = await req(`${ADMIN_ORIGIN}/api/quotations`, {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({
      branchId: mduBranch.id, enquiryId: enq.json.id, customerId: pandian.id,
      validUntil: new Date(Date.now() + 14 * 86400_000).toISOString(),
      originAddress: 'Kappalur SIDCO Gate 2', originCity: 'Madurai',
      destinationAddress: 'Neelambur Textile Park', destinationCity: 'Coimbatore',
      serviceType: 'FTL', loadType: 'FTL', requiredVehicleType: '20 Ft Closed Container',
      baseFreight: 22000, taxRatePct: 12, estimatedTransporterCost: 15500, estimatedDirectExpenses: 1000,
      items: [{ description: 'Staging Yarn Pallets', packageCount: 20, actualWeight: 5000, chargeableWeight: 5000 }]
    })
  });
  assertStatus(qtn, 201, 'Admin quotation');
  assertStatus(await req(`${ADMIN_ORIGIN}/api/quotations/${qtn.json.id}/status`, { method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ status: 'SENT' }) }), 200, 'Send quotation');

  // 4c. Customer inspects (no purchase cost!), accepts quotation, submits booking request
  const custQ = await req(`${PORTAL_ORIGIN}/api/customer-portal/quotations/${qtn.json.id}`, { headers: { authorization: `Bearer ${custToken}` } });
  assertStatus(custQ, 200, 'Customer view quotation');
  assert.equal(custQ.json.estimatedTransporterCost, undefined, 'Purchase cost must never leak to customer');

  assertStatus(await req(`${PORTAL_ORIGIN}/api/customer-portal/quotations/${qtn.json.id}/respond`, {
    method: 'POST', headers: custHeaders, body: JSON.stringify({ action: 'ACCEPT', versionNumber: 1, note: 'Accepted in staging verification' })
  }), 200, 'Customer accept quotation');

  const bkg = await req(`${PORTAL_ORIGIN}/api/customer-portal/bookings`, {
    method: 'POST', headers: custHeaders,
    body: JSON.stringify({
      quotationId: qtn.json.id, submitImmediately: true, customerPoNumber: `STG-PO-${suffix}`,
      serviceCategory: 'FTL', loadType: 'FTL',
      pickupCity: 'Madurai', pickupAddress: 'Kappalur SIDCO Gate 2',
      deliveryCity: 'Coimbatore', deliveryAddress: 'Neelambur Textile Park',
      consignments: [{
        consignorName: 'Pandian Textiles Madurai', consignorAddress: 'Kappalur SIDCO Gate 2',
        consigneeName: 'Pandian Spinning Coimbatore', consigneeAddress: 'Neelambur Textile Park',
        goodsDescription: 'Staging Yarn Pallets', packageCount: 20, actualWeight: 5000, freightPaymentMode: 'TO_BE_BILLED'
      }]
    })
  });
  assertStatus(bkg, 201, 'Customer booking request');
  const cnId = bkg.json.consignments[0].id;

  // 4d. Admin confirms booking, creates trip (using available vehicle & available driver), issues LR, loads, checks, dispatches
  assertStatus(await req(`${ADMIN_ORIGIN}/api/admin/customer-portal/bookings/${bkg.json.id}/review`, {
    method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ decision: 'CONFIRM' })
  }), 200, 'Admin confirm booking');

  // Create a dedicated staging test driver so we don't collide with DRV-MDU-01's active demo trip
  const stgDrv = await req(`${ADMIN_ORIGIN}/api/drivers`, {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({
      branchId: mduBranch.id, code: `DRV-STG-${suffix.slice(-4)}`, name: 'Staging Test Driver', phone: '9842109988',
      employmentType: 'EMPLOYEE', licenceNumber: `TN582021${suffix.slice(-5)}`, licenceExpiry: new Date(Date.now() + 365 * 86400_000).toISOString()
    })
  });
  assertStatus(stgDrv, 201, 'Create staging driver');
  const stgDrvEmail = `drv-stg-${suffix}@vaigai-demo.test`;
  assertStatus(await req(`${ADMIN_ORIGIN}/api/admin/driver-app/drivers/${stgDrv.json.id}/activate`, {
    method: 'POST', headers: adminHeaders, body: JSON.stringify({ email: stgDrvEmail, phone: '9842109988', initialPassword: DEMO_PASS })
  }), 201, 'Activate staging driver');
  const stgDrvLogin = await req(`${ADMIN_ORIGIN}/api/driver/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: stgDrvEmail, password: DEMO_PASS, deviceId: `stg-dev-${suffix}` })
  });
  assertStatus(stgDrvLogin, 200, 'Staging driver login');
  const stgDrvHeaders = { 'content-type': 'application/json', authorization: `Bearer ${stgDrvLogin.json.accessToken}` };

  const trip = await req(`${ADMIN_ORIGIN}/api/trips`, {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({
      branchId: mduBranch.id, tripType: 'FTL', serviceMode: 'OWNED',
      originCity: 'Madurai', originAddress: 'Kappalur SIDCO', destinationCity: 'Coimbatore', destinationAddress: 'Neelambur Park',
      plannedDepartureAt: new Date().toISOString(), plannedArrivalAt: new Date(Date.now() + 86400_000).toISOString(),
      vehicleId: vehAvail.id, driverId: stgDrv.json.id, consignments: [{ consignmentId: cnId }]
    })
  });
  assertStatus(trip, 201, 'Admin create trip');
  const legId = trip.json.consignments[0].id;

  const lr = await req(`${ADMIN_ORIGIN}/api/lorry-receipts`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ consignmentId: cnId }) });
  assertStatus(lr, 201, 'Create LR');
  assertStatus(await req(`${ADMIN_ORIGIN}/api/lorry-receipts/${lr.json.id}/issue`, {
    method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ vehicleNumber: vehAvail.registrationNumber, driverName: 'Staging Test Driver' })
  }), 200, 'Issue final LR');

  assertStatus(await req(`${ADMIN_ORIGIN}/api/trips/${trip.json.id}/loading`, {
    method: 'POST', headers: adminHeaders, body: JSON.stringify({ loadingSupervisor: 'Madurai Hub Sup', vehicleInspectionPassed: true, items: [{ tripConsignmentId: legId, loadedPackages: 20, loadedWeightKg: '5000' }] })
  }), 201, 'Record loading');
  assertStatus(await req(`${ADMIN_ORIGIN}/api/trips/${trip.json.id}/checklist`, {
    method: 'POST', headers: adminHeaders, body: JSON.stringify({ items: [{ code: 'DOC', label: 'Docs verified', mandatory: true, checked: true }] })
  }), 201, 'Complete pre-dispatch checklist');
  assertStatus(await req(`${ADMIN_ORIGIN}/api/trips/${trip.json.id}/dispatch`, {
    method: 'POST', headers: adminHeaders, body: JSON.stringify({ dispatchOdometer: 61550 })
  }), 201, 'Dispatch trip');

  // 4e. Driver posts GPS batch, fuel expense, and delivery confirmation
  assertStatus(await req(`${ADMIN_ORIGIN}/api/driver/trips/${trip.json.id}/locations/batch`, {
    method: 'POST', headers: stgDrvHeaders,
    body: JSON.stringify({ points: [{ clientEventId: `stg-gps-${suffix}`, latitude: 10.4521, longitude: 77.5189, accuracyMeters: 10, speedKmh: 54, recordedAt: new Date().toISOString() }] })
  }), 201, 'Driver GPS batch');

  assertStatus(await req(`${ADMIN_ORIGIN}/api/driver/expenses`, {
    method: 'POST', headers: stgDrvHeaders,
    body: JSON.stringify({ tripId: trip.json.id, category: 'DIESEL', paidBy: 'DRIVER', quantity: 30, unitPrice: 94.5, fuelStation: 'BPCL Palani', receiptRef: `STG-FUEL-${suffix}` })
  }), 201, 'Driver fuel expense');

  const deliv = await req(`${ADMIN_ORIGIN}/api/driver/trips/${trip.json.id}/deliveries`, {
    method: 'POST', headers: stgDrvHeaders,
    body: JSON.stringify({ tripConsignmentId: legId, outcome: 'COMPLETE', attemptedPackages: 20, acceptedPackages: 20, deliveredWeightKg: 5000, recipientName: 'Coimbatore Store Head' })
  });
  assertStatus(deliv, 201, 'Driver delivery confirmation');

  // Driver uploads real POD PDF through live ClamAV + MinIO S3 SSE-S3
  const podFd = new FormData();
  podFd.append('file', new Blob([cleanPdfBytes], { type: 'application/pdf' }), 'signed-pod.pdf');
  podFd.append('kind', 'delivery');
  podFd.append('recordId', deliv.json.id);
  podFd.append('type', 'POD');
  const podUp = await req(`${ADMIN_ORIGIN}/api/driver/documents`, {
    method: 'POST', headers: { authorization: `Bearer ${stgDrvLogin.json.accessToken}` }, body: podFd
  });
  assertStatus(podUp, 201, 'Driver POD upload via ClamAV + S3');

  // 4f. Customer verifies DRIVER_APP_GPS tracking + creates & revokes Public Share Link
  const custTrack = await req(`${PORTAL_ORIGIN}/api/customer-portal/shipments/${cnId}`, { headers: { authorization: `Bearer ${custToken}` } });
  assertStatus(custTrack, 200, 'Customer tracking');
  assert.ok(custTrack.json.timeline.some(e => e.source === 'DRIVER_APP_GPS'), 'Expected DRIVER_APP_GPS in customer timeline');

  const share = await req(`${PORTAL_ORIGIN}/api/customer-portal/shipments/${cnId}/share-link`, {
    method: 'POST', headers: custHeaders, body: JSON.stringify({ label: 'Staging Share', expiresInHours: 24 })
  });
  assertStatus(share, 201, 'Create public share link');
  assertStatus(await req(`${PORTAL_ORIGIN}/api/public/track/${share.json.token}`), 200, 'Unauthenticated public tracking');
  assertStatus(await req(`${PORTAL_ORIGIN}/api/customer-portal/share-links/${share.json.id}`, { method: 'DELETE', headers: custHeaders }), 200, 'Revoke share link');
  assertStatus(await req(`${PORTAL_ORIGIN}/api/public/track/${share.json.token}`), 404, 'Revoked link must 404');

  // 4g. Admin verifies POD, creates & finalizes Invoice, Customer reports payment, Admin verifies payment -> balanced Trial Balance!
  assertStatus(await req(`${ADMIN_ORIGIN}/api/deliveries/${deliv.json.id}/pod-verify`, {
    method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ podStatus: 'VERIFIED', notes: 'Staging POD verified' })
  }), 200, 'Admin verify POD');

  const inv = await req(`${ADMIN_ORIGIN}/api/invoices`, {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({
      branchId: mduBranch.id, customerId: pandian.id, dueDate: new Date(Date.now() + 15 * 86400_000).toISOString(),
      taxTreatment: 'FORWARD_CHARGE', taxRatePct: 12,
      lines: [{ bookingId: bkg.json.id, consignmentId: cnId, tripId: trip.json.id, lrNumber: lr.json.lrNumber, description: 'FTL Madurai-Coimbatore', baseFreight: 22000 }]
    })
  });
  assertStatus(inv, 201, 'Create invoice');
  const finInv = await req(`${ADMIN_ORIGIN}/api/invoices/${inv.json.id}/finalize`, { method: 'PATCH', headers: adminHeaders, body: '{}' });
  assertStatus(finInv, 200, 'Finalize invoice');

  const payRep = await req(`${PORTAL_ORIGIN}/api/customer-portal/finance/payment-reports`, {
    method: 'POST', headers: custHeaders,
    body: JSON.stringify({
      invoiceId: inv.json.id, amount: Number(finInv.json.totalAmount), paymentDate: new Date().toISOString(),
      paymentMethod: 'NEFT_RTGS', paymentReference: `STG-UTR-${suffix}`
    })
  });
  assertStatus(payRep, 201, 'Customer payment report');
  assert.equal(payRep.json.status, 'PENDING_VERIFICATION');

  assertStatus(await req(`${ADMIN_ORIGIN}/api/admin/customer-portal/payment-reports/${payRep.json.id}/verify`, {
    method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ status: 'VERIFIED', cashBankAccountId: bankAcc.id })
  }), 200, 'Admin verify customer payment');

  const tb = await req(`${ADMIN_ORIGIN}/api/ledger/trial-balance`, { headers: { cookie: adminCookie } });
  assertStatus(tb, 200, 'Admin trial balance');
  assert.equal(tb.json.isBalanced, true, 'Trial balance must be balanced');
  assert.equal(tb.json.totalDebit, tb.json.totalCredit);

  // 4h. Completing the trip ends tracking authorization, and frees the vehicle so this script can run again
  assertStatus(await req(`${ADMIN_ORIGIN}/api/trips/${trip.json.id}/complete`, { method: 'POST', headers: adminHeaders, body: '{}' }), 201, 'Complete trip');
  const afterTrip = await req(`${ADMIN_ORIGIN}/api/driver/trips/${trip.json.id}/locations/batch`, {
    method: 'POST', headers: stgDrvHeaders,
    body: JSON.stringify({ points: [{ clientEventId: `stg-late-${suffix}`, latitude: 10.5, longitude: 77.5, accuracyMeters: 10, recordedAt: new Date(Date.now() + 1000).toISOString() }] })
  });
  assertStatus(afterTrip, 201, 'GPS after completion is answered');
  assert.equal(afterTrip.json.trackingAllowed, false, 'Tracking must end with the trip');
  assert.equal(afterTrip.json.rejected?.[0]?.reason, 'OUTSIDE_TRIP', 'Movement after completion must be refused');

  results.crossAppLifecycle = {
    status: 'PASS',
    enquiry: enq.json.enquiryNumber,
    quotation: qtn.json.quotationNumber,
    booking: bkg.json.bookingNumber,
    trip: trip.json.tripNumber,
    lr: lr.json.lrNumber,
    invoice: finInv.json.invoiceNumber,
    invoiceTotal: finInv.json.totalAmount,
    trialBalance: { totalDebit: tb.json.totalDebit, totalCredit: tb.json.totalCredit, isBalanced: tb.json.isBalanced }
  };

  console.log(JSON.stringify(results, null, 2));
}

main().catch(err => {
  console.error('STAGING_VERIFY_FAILED:', err);
  process.exit(1);
});
