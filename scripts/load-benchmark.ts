/**
 * Repeatable SME Transportation Office Load & Stress Benchmark
 * Runs ONLY against authorized isolated loopback instances (unless ALLOW_NON_LOOPBACK_BENCH=true).
 *
 * Usage:
 *   BENCH_API_URL=http://127.0.0.1:3099 CONCURRENCY=15 ITERATIONS=20 npx tsx scripts/load-benchmark.ts
 */

const baseUrl = (process.env.BENCH_API_URL || 'http://127.0.0.1:3099').replace(/\/$/, '');
const parsed = new URL(baseUrl);
if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) && process.env.ALLOW_NON_LOOPBACK_BENCH !== 'true') {
  throw new Error(`SAFETY BLOCK: Refusing to benchmark non-loopback target ${baseUrl}. Set ALLOW_NON_LOOPBACK_BENCH=true for authorized staging.`);
}

const CONCURRENCY = Math.max(1, Math.min(50, Number(process.env.CONCURRENCY || 15)));
const ITERATIONS = Math.max(1, Math.min(100, Number(process.env.ITERATIONS || 20)));

interface Sample {
  op: string;
  ms: number;
  ok: boolean;
  status: number;
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(1));
}

async function req(path: string, cookie: string, init: RequestInit = {}) {
  const headers: Record<string, string> = {
    Origin: baseUrl,
    ...(cookie ? { Cookie: cookie } : {}),
    ...(init.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
    ...((init.headers as Record<string, string>) || {})
  };
  const t0 = performance.now();
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
  const ms = performance.now() - t0;
  let body: any = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) body = await res.json().catch(() => null);
  else await res.arrayBuffer().catch(() => null);
  return { res, body, ms };
}

async function main() {
  const suffix = `bench_${Date.now().toString(36)}`;
  const email = `bench-${suffix}@example.test`;
  const password = 'BenchPassword#2026!';

  // 1. Verify target health & provision isolated benchmark tenant
  const health = await req('/api/health', '');
  if (!health.res.ok) throw new Error(`API health failed: ${health.res.status}`);

  const onboard = await req('/api/auth/onboard', '', {
    method: 'POST',
    body: JSON.stringify({
      companyName: `Load Bench Co ${suffix}`,
      address: 'Pune Logistics Park',
      phone: '9876543210',
      companyEmail: email,
      ownerName: 'Bench Owner',
      ownerEmail: email,
      password
    })
  });
  if (onboard.res.status !== 201) throw new Error(`Onboard failed: ${onboard.res.status} ${JSON.stringify(onboard.body)}`);

  const login = await req('/api/auth/login', '', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  if (login.res.status !== 200) throw new Error(`Login failed: ${login.res.status}`);
  const setCookie = login.res.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];

  // Seed baseline SME operational fixtures
  const branchId = (await req('/api/branches', cookie, { method: 'POST', body: JSON.stringify({ code: 'PNQ', name: 'Pune HQ', address: 'Chakan', city: 'Pune', state: 'MH', pinCode: '411001' }) })).body.id;
  const customerId = (await req('/api/customers', cookie, { method: 'POST', body: JSON.stringify({ branchId, code: 'BC1', legalName: 'Bench Motors Pvt Ltd', displayName: 'Bench Motors', category: 'OEM', creditLimit: '500000' }) })).body.id;
  const bankAccId = (await req('/api/ledger/cash-bank', cookie, { method: 'POST', body: JSON.stringify({ branchId, code: 'BANK-B', name: 'Bench Bank', accountType: 'BANK', openingBalance: '500000' }) })).body.id;
  const vehicleId = (await req('/api/vehicles', cookie, { method: 'POST', body: JSON.stringify({ branchId, registrationNumber: `MH12B${suffix.slice(-4).toUpperCase()}`, vehicleType: '32FT', ownershipType: 'OWNED', loadCapacity: '15000' }) })).body.id;
  const driverId = (await req('/api/drivers', cookie, { method: 'POST', body: JSON.stringify({ branchId, code: 'BD1', name: 'Bench Driver', phone: '9822000111', employmentType: 'EMPLOYEE', licenceNumber: `DL${suffix.slice(-6)}`, licenceExpiry: '2029-12-31T00:00:00.000Z' }) })).body.id;

  const bookingId = (await req('/api/bookings', cookie, { method: 'POST', body: JSON.stringify({ branchId, customerId, serviceCategory: 'FTL', loadType: 'FTL', pickupAddress: 'Chakan', pickupCity: 'Pune', deliveryAddress: 'Peenya', deliveryCity: 'Bengaluru', totalPackages: 10, actualWeight: '5000', chargeableWeight: '5000', baseFreight: '45000' }) })).body.id;
  await req(`/api/bookings/${bookingId}/status`, cookie, { method: 'PATCH', body: JSON.stringify({ status: 'CONFIRMED' }) });
  const cnId = (await req('/api/consignments', cookie, { method: 'POST', body: JSON.stringify({ bookingId, consignorName: 'Bench Motors', consignorAddress: 'Chakan', consigneeName: 'Bengaluru Depot', consigneeAddress: 'Peenya', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya', goodsDescription: 'Parts', packageCount: 10, actualWeight: '5000', chargeableWeight: '5000', freightPaymentMode: 'TO_BE_BILLED', freightAmount: '45000' }) })).body.id;

  const dep = new Date(Date.now() + 3600000).toISOString();
  const arr = new Date(Date.now() + 24 * 3600000).toISOString();
  const tripRes = await req('/api/trips', cookie, { method: 'POST', body: JSON.stringify({ branchId, tripType: 'FTL', serviceMode: 'OWNED', originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Bengaluru', destinationAddress: 'Peenya', plannedDepartureAt: dep, plannedArrivalAt: arr, vehicleId, driverId, consignments: [{ consignmentId: cnId }] }) });
  const tripId = tripRes.body.id;
  const tripDetail = (await req(`/api/trips/${tripId}`, cookie)).body;
  const tripConsignmentId = tripDetail.consignments?.[0]?.id;
  // Progress trip to DISPATCHED so concurrent tracking updates exercise the real live tracking path
  const loadRes = await req(`/api/trips/${tripId}/loading`, cookie, { method: 'POST', body: JSON.stringify({ loadingSupervisor: 'Bench Supervisor', vehicleInspectionPassed: true, items: [{ tripConsignmentId, loadedPackages: 10, loadedWeightKg: '5000' }] }) });
  if (!loadRes.res.ok) throw new Error(`Loading setup failed: ${loadRes.res.status} ${JSON.stringify(loadRes.body)}`);
  const chkRes = await req(`/api/trips/${tripId}/checklist`, cookie, { method: 'POST', body: JSON.stringify({ items: [{ code: 'DOC', label: 'Documents checked', mandatory: true, checked: true }] }) });
  if (!chkRes.res.ok) throw new Error(`Checklist setup failed: ${chkRes.res.status} ${JSON.stringify(chkRes.body)}`);
  const dispRes = await req(`/api/trips/${tripId}/dispatch`, cookie, { method: 'POST', body: JSON.stringify({ dispatchOdometer: 12000, dispatchRemarks: 'Bench dispatch' }) });
  if (!dispRes.res.ok) throw new Error(`Dispatch setup failed: ${dispRes.res.status} ${JSON.stringify(dispRes.body)}`);

  const invoiceId = (await req('/api/invoices', cookie, { method: 'POST', body: JSON.stringify({ branchId, customerId, invoiceType: 'TAX_INVOICE', dueDate: new Date(Date.now() + 15 * 86400000).toISOString(), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12', lines: [{ bookingId, consignmentId: cnId, tripId, description: 'Bench Freight', baseFreight: '45000' }] }) })).body.id;
  await req(`/api/invoices/${invoiceId}/finalize`, cookie, { method: 'PATCH' });

  // Pre-benchmark diagnostics snapshot
  const diagBefore = (await req('/api/ops/diagnostics', cookie)).body;

  // 2. Mixed SME concurrent workload (CONCURRENCY workers x ITERATIONS cycles)
  const samples: Sample[] = [];
  const startWall = performance.now();

  async function runWorker(workerIdx: number) {
    for (let iter = 0; iter < ITERATIONS; iter++) {
      const slot = (workerIdx + iter) % 7;
      let op = '';
      let r: { res: Response; ms: number };

      if (slot === 0) {
        op = 'GET /api/trips/planning-queue';
        r = await req('/api/trips/planning-queue', cookie);
      } else if (slot === 1) {
        op = 'POST /api/tracking/trips/:id/events';
        r = await req(`/api/tracking/trips/${tripId}/events`, cookie, {
          method: 'POST',
          body: JSON.stringify({ location: `NH48 KM ${workerIdx * 10 + iter}`, status: 'IN_TRANSIT', source: 'MANUAL_CALL', remarks: 'Driver phone check-in' })
        });
      } else if (slot === 2) {
        op = 'POST /api/invoices (PRO_FORMA)';
        r = await req('/api/invoices', cookie, {
          method: 'POST',
          body: JSON.stringify({ branchId, customerId, invoiceType: 'PRO_FORMA', dueDate: new Date(Date.now() + 15 * 86400000).toISOString(), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12', lines: [{ description: `Quote W${workerIdx}-${iter}`, baseFreight: '12500' }] })
        });
      } else if (slot === 3) {
        op = 'POST /api/payments (RECEIPT)';
        r = await req('/api/payments', cookie, {
          method: 'POST',
          body: JSON.stringify({ branchId, direction: 'RECEIPT', partyType: 'CUSTOMER', customerId, cashBankAccountId: bankAccId, amount: '50', allocations: [{ invoiceId, amount: '50' }] })
        });
      } else if (slot === 4) {
        op = 'GET /api/analytics/dashboard';
        r = await req('/api/analytics/dashboard', cookie);
      } else if (slot === 5) {
        op = 'POST /api/documents (UPLOAD)';
        const fd = new FormData();
        fd.append('kind', 'trip');
        fd.append('recordId', tripId);
        fd.append('type', 'TRIP_SHEET');
        fd.append('file', new Blob([`%PDF-1.4\n%Bench ${workerIdx}-${iter}\n%%EOF`], { type: 'application/pdf' }), `bench-${workerIdx}-${iter}.pdf`);
        r = await req('/api/documents', cookie, { method: 'POST', body: fd });
      } else {
        op = 'GET /api/reports/trip_register/export?format=csv';
        r = await req('/api/reports/trip_register/export?format=csv', cookie);
      }

      samples.push({ op, ms: r.ms, ok: r.res.ok, status: r.res.status });
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => runWorker(i)));
  const totalWallMs = performance.now() - startWall;
  const diagAfter = (await req('/api/ops/diagnostics', cookie)).body;

  // 3. Aggregate metrics
  const allMs = samples.map(s => s.ms).sort((a, b) => a - b);
  const failures = samples.filter(s => !s.ok);
  const byOp = new Map<string, Sample[]>();
  for (const s of samples) {
    const list = byOp.get(s.op) || [];
    list.push(s);
    byOp.set(s.op, list);
  }

  const perEndpoint = [...byOp.entries()].map(([op, list]) => {
    const times = list.map(x => x.ms).sort((a, b) => a - b);
    const errs = list.filter(x => !x.ok).length;
    return {
      op,
      count: list.length,
      errors: errs,
      p50Ms: percentile(times, 50),
      p95Ms: percentile(times, 95),
      p99Ms: percentile(times, 99),
      maxMs: percentile(times, 100)
    };
  });

  const report = {
    workload: { target: baseUrl, concurrency: CONCURRENCY, iterationsPerWorker: ITERATIONS, totalRequests: samples.length },
    overall: {
      durationMs: Number(totalWallMs.toFixed(1)),
      throughputReqPerSec: Number(((samples.length / totalWallMs) * 1000).toFixed(2)),
      errorCount: failures.length,
      errorRatePct: Number(((failures.length / samples.length) * 100).toFixed(2)),
      p50Ms: percentile(allMs, 50),
      p95Ms: percentile(allMs, 95),
      p99Ms: percentile(allMs, 99),
      maxMs: percentile(allMs, 100)
    },
    perEndpoint,
    serverDiagnosticsBefore: diagBefore || null,
    serverDiagnosticsAfter: diagAfter || null,
    failureSample: failures.slice(0, 5)
  };

  console.log(JSON.stringify(report, null, 2));
  if (failures.length > 0) process.exitCode = 1;
}

main().catch(err => {
  console.error('Benchmark error:', err);
  process.exit(1);
});
