// Prepares and follows the consolidated (PTL) trip used for handset testing, on the local staging stack only.
//   create   two customers, enquiry to booking, trip with driver and vehicle, LRs issued (driver can now acknowledge)
//   next     the same with the driver of the last trip, who then needs no new sign-in
//   dispatch office loading, checklist and dispatch (driver can now start the journey)
//   access   checks what the handset driver must not be able to reach
//   status   what the office and each customer see now
//   deactivate | activate   the handset driver's account
//   complete complete the trip, which must end tracking on the phone
// Needs DEMO_PASSWORD. State, including the handset driver's test password, is kept outside the repository.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ADMIN = 'https://127.0.0.1:8443';
const PORTAL = 'https://127.0.0.1:8444';
const PASSWORD = process.env.DEMO_PASSWORD;
if (!PASSWORD) throw new Error('Set DEMO_PASSWORD');
const STATE = path.join(process.env.LOCALAPPDATA || '.', 'WebD3Staging', 'device-test.json');
const DAY = 86400_000;
const iso = ms => new Date(Date.now() + ms).toISOString();

async function http(url, { method = 'GET', headers = {}, body } = {}, expected) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json', origin: new URL(url).origin, ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (expected && !expected.includes(res.status)) throw new Error(`${method} ${new URL(url).pathname}: ${res.status} ${text.slice(0, 400)}`);
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}
const OK = [200, 201];
const login = await http(`${ADMIN}/api/auth/login`, { method: 'POST', body: { email: 'owner@vaigai-demo.test', password: PASSWORD } }, OK);
const cookie = login.headers.get('set-cookie').split(';')[0];
const admin = async (method, p, body) => (await http(`${ADMIN}/api${p}`, { method, headers: { cookie }, body }, OK)).json;
const items = r => (Array.isArray(r) ? r : r.items);
const portal = token => async (method, p, body) => (await http(`${PORTAL}/api/customer-portal${p}`, { method, headers: { authorization: `Bearer ${token}` }, body }, OK)).json;
const portalLogin = async (email, password) => (await http(`${PORTAL}/api/customer-portal/auth/login`, { method: 'POST', body: { email, password } }, OK)).json.accessToken;
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));

async function create(sameDriver = false) {
  const suffix = Date.now().toString(36).slice(-5);
  const branch = items(await admin('GET', '/branches')).find(b => b.code === 'MDU');
  const vehicle = items(await admin('GET', '/vehicles')).find(v => v.status === 'AVAILABLE');
  assert.ok(vehicle, 'No available demo vehicle');
  const secret = () => `Demo-${crypto.randomBytes(4).toString('hex')}-2026`;
  if (!sameDriver) {
    const driverPhone = `90${crypto.randomInt(10_000_000, 99_999_999)}`;
    const driver = await admin('POST', '/drivers', { branchId: branch.id, code: `HND-${suffix}`, name: 'Handset Test Driver', phone: driverPhone, employmentType: 'EMPLOYEE', licenceNumber: `TN59HND${suffix}`, licenceExpiry: iso(365 * DAY) });
    const driverPassword = secret();
    const driverEmail = `handset-${suffix}@vaigai-demo.test`;
    await admin('POST', `/admin/driver-app/drivers/${driver.id}/activate`, { email: driverEmail, phone: driverPhone, initialPassword: driverPassword });
    Object.assign(state, { driverId: driver.id, driverPhone, driverEmail, driverPassword });
  }

  const customers = [];
  for (const [n, c] of [['A', { name: 'Demo Yarn Mills', goods: 'Yarn cones', packages: 20, weight: 2000, to: 'Peenya Gate 1' }], ['B', { name: 'Demo Pump Works', goods: 'Water pumps', packages: 12, weight: 1500, to: 'Hosur Road Unit 7' }]]) {
    const customer = await admin('POST', '/customers', { branchId: branch.id, code: `HND-${n}-${suffix}`, legalName: `${c.name} ${suffix}`, displayName: c.name, category: 'Manufacturer' });
    const email = `handset-${n.toLowerCase()}-${suffix}@pandian-demo.test`;
    const password = secret();
    await admin('POST', `/admin/customer-portal/customers/${customer.id}/invite-user`, { name: `${c.name} Admin`, email, roleName: 'Customer Administrator', initialPassword: password });
    const api = portal(await portalLogin(email, password));
    const route = { pickupCity: 'Madurai', pickupAddress: 'Kappalur SIDCO Gate 2', deliveryCity: 'Bengaluru', deliveryAddress: c.to };
    const enquiry = await api('POST', '/enquiries', { ...route, expectedPickupDate: iso(DAY), expectedDeliveryDate: iso(2 * DAY), serviceType: 'PTL', loadType: 'PTL', requiredVehicleType: vehicle.vehicleType, items: [{ description: c.goods, packageCount: c.packages, actualWeight: c.weight }] });
    const quotation = await admin('POST', '/quotations', {
      branchId: branch.id, enquiryId: enquiry.id, customerId: customer.id, validUntil: iso(14 * DAY), originAddress: route.pickupAddress, originCity: 'Madurai', destinationAddress: c.to, destinationCity: 'Bengaluru',
      serviceType: 'PTL', loadType: 'PTL', requiredVehicleType: vehicle.vehicleType, baseFreight: 14000, taxRatePct: 12, estimatedTransporterCost: 9000, estimatedDirectExpenses: 500,
      items: [{ description: c.goods, packageCount: c.packages, actualWeight: c.weight, chargeableWeight: c.weight }]
    });
    await admin('PATCH', `/quotations/${quotation.id}/status`, { status: 'SENT' });
    await api('POST', `/quotations/${quotation.id}/respond`, { action: 'ACCEPT', versionNumber: 1, note: 'Handset test' });
    const booking = await api('POST', '/bookings', {
      quotationId: quotation.id, submitImmediately: true, serviceCategory: 'PTL', loadType: 'PTL', ...route,
      consignments: [{ consignorName: c.name, consignorAddress: route.pickupAddress, consigneeName: `${c.name} Bengaluru`, consigneeAddress: c.to, goodsDescription: c.goods, packageCount: c.packages, actualWeight: c.weight, freightPaymentMode: 'TO_BE_BILLED' }]
    });
    await admin('PATCH', `/admin/customer-portal/bookings/${booking.id}/review`, { decision: 'CONFIRM' });
    customers.push({ name: c.name, email, password, packages: c.packages, weight: c.weight, consignmentId: booking.consignments[0].id, address: c.to });
  }
  const trip = await admin('POST', '/trips', {
    branchId: branch.id, tripType: 'PTL', serviceMode: 'OWNED', originCity: 'Madurai', originAddress: 'Kappalur SIDCO Gate 2', destinationCity: 'Bengaluru', destinationAddress: 'Peenya Gate 1',
    plannedDepartureAt: iso(0), plannedArrivalAt: iso(DAY), vehicleId: vehicle.id, driverId: state.driverId, consignments: customers.map(c => ({ consignmentId: c.consignmentId }))
  });
  for (const c of customers) {
    const lr = await admin('POST', '/lorry-receipts', { consignmentId: c.consignmentId });
    await admin('PATCH', `/lorry-receipts/${lr.id}/issue`, { vehicleNumber: vehicle.registrationNumber, driverName: 'Handset Test Driver' });
    c.legId = trip.consignments.find(l => l.consignmentId === c.consignmentId).id;
  }
  Object.assign(state, { tripId: trip.id, tripNumber: trip.tripNumber, customers });
  save();
  console.log(`Created ${trip.tripNumber} for two customers. Driver sign-in details are in ${STATE}`);
}

async function dispatch() {
  await admin('POST', `/trips/${state.tripId}/loading`, { loadingSupervisor: 'Madurai Hub Supervisor', vehicleInspectionPassed: true, items: state.customers.map(c => ({ tripConsignmentId: c.legId, loadedPackages: c.packages, loadedWeightKg: String(c.weight) })) });
  await admin('POST', `/trips/${state.tripId}/checklist`, { items: [{ code: 'DOC', label: 'Documents verified', mandatory: true, checked: true }] });
  const vehicle = (await admin('GET', `/trips/${state.tripId}`)).vehicle;
  await admin('POST', `/trips/${state.tripId}/dispatch`, { dispatchOdometer: Number(vehicle?.odometer || 0) + 10 });
  console.log(`Dispatched ${state.tripNumber}`);
}

async function access() {
  const signIn = (await http(`${ADMIN}/api/driver/auth/login`, { method: 'POST', body: { identifier: state.driverPhone, password: state.driverPassword, deviceId: 'access-check' } }, OK)).json;
  const get = (p, token = signIn.accessToken) => http(`${ADMIN}/api${p}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const others = items(await admin('GET', '/trips')).filter(t => t.driverId && t.driverId !== state.driverId);
  assert.ok(others.length, 'Needs a trip of another driver');
  const checks = [
    [`/driver/trips/${others[0].id}`, [404]], ['/trips', [403]], ['/customers', [403]], ['/ledger/trial-balance', [403]], ['/invoices', [403]], ['/quotations', [403]], ['/drivers', [403]], ['/users', [403]],
    ['/admin/driver-app/overview', [403]], ['/customer-portal/dashboard', [401, 403]], ['/audit', [403, 404]]
  ];
  for (const [p, expected] of checks) {
    const r = await get(p);
    assert.ok(expected.includes(r.status), `${p} answered ${r.status}`);
    console.log(`PASS driver gets ${r.status} from ${p.replace(/[0-9a-f-]{36}/, ':otherTrip')}`);
  }
  for (const [p, body] of [[`/driver/trips/${others[0].id}/events`, { eventType: 'JOURNEY_STARTED', location: 'x' }], [`/driver/trips/${others[0].id}/deliveries`, { tripConsignmentId: state.customers[0].legId, outcome: 'COMPLETE', attemptedPackages: 1, acceptedPackages: 1, deliveredWeightKg: 1, recipientName: 'x' }]]) {
    const r = await http(`${ADMIN}/api${p}`, { method: 'POST', headers: { authorization: `Bearer ${signIn.accessToken}` }, body });
    assert.equal(r.status, 404, `${p} answered ${r.status}`);
  }
  console.log("PASS driver cannot write to another driver's trip");
  const mine = await get(`/driver/trips/${state.tripId}`);
  assert.equal(mine.status, 200);
  const keys = new Set();
  JSON.stringify(mine.json, (k, v) => { keys.add(k); return v; });
  const money = [...keys].filter(k => /freight(?!PaymentMode)|cost|margin|profit|rate|hire|tax|invoiceTotal|passwordHash|tokenHash/i.test(k) && !/separate|iterate/i.test(k));
  assert.deepEqual(money, [], 'The trip sent to the phone names commercial fields');
  console.log('PASS trip on the phone holds no freight, cost, margin or tax fields');
  await http(`${ADMIN}/api/driver/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${signIn.accessToken}` } }, OK);
  assert.equal((await get('/driver/profile')).status, 401);
  console.log('PASS token refused after sign-out');
}

async function status() {
  const trip = await admin('GET', `/trips/${state.tripId}`);
  console.log(JSON.stringify({ trip: trip.tripNumber, status: trip.status, lastReportedAt: trip.lastReportedAt, source: trip.lastLocationSource, legs: trip.consignments.map(l => l.status) }));
  const deliveries = items(await admin('GET', '/deliveries')).filter(d => d.tripId === state.tripId);
  for (const d of deliveries) console.log(JSON.stringify({ delivery: d.deliveryNumber, outcome: d.outcome, accepted: d.acceptedPackages, pod: d.podStatus }));
  for (const [i, c] of state.customers.entries()) {
    const other = state.customers[1 - i];
    const api = portal(await portalLogin(c.email, c.password));
    const text = JSON.stringify(await api('GET', `/shipments/${c.consignmentId}`));
    for (const secret of [other.name, other.address, other.consignmentId]) assert.ok(!text.includes(secret), `${c.name} can see ${secret}`);
    const seen = JSON.parse(text);
    console.log(JSON.stringify({ customer: c.name, status: seen.status, timeline: seen.timeline.length, currentLocationSource: seen.currentLocationSource, deliveries: seen.deliveries.map(d => `${d.status}/${d.podStatus}`), otherCustomerVisible: false }));
  }
}

const commands = {
  create: () => create(), next: () => create(true), dispatch, access, status,
  complete: async () => console.log((await admin('POST', `/trips/${state.tripId}/complete`, {})).status || 'completed'),
  deactivate: async () => console.log(await admin('PATCH', `/admin/driver-app/drivers/${state.driverId}/deactivate`, {})),
  activate: async () => { await admin('POST', `/admin/driver-app/drivers/${state.driverId}/activate`, { phone: state.driverPhone }); console.log('Driver account active'); }
};
const command = commands[process.argv[2]];
if (!command) throw new Error(`Use one of: ${Object.keys(commands).join(', ')}`);
await command();
