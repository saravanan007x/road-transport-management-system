// Verifies, through the HTTPS proxy of the running staging stack, that concurrent payments post once and that login
// lockouts survive an API restart. Uses only fictional demo data; the receipts it posts are real staging records.
// Phase "before" leaves an account locked; restart the api container, then run phase "after".
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';

const ORIGIN = process.env.STAGING_ADMIN_ORIGIN || 'https://127.0.0.1:8443';
const password = process.env.DEMO_PASSWORD;
const [phase, stateFile] = process.argv.slice(2);
if (!password || !['before', 'after'].includes(phase) || !stateFile) {
  throw new Error('Usage: DEMO_PASSWORD=... node verify-staging-phase9-2.mjs before|after <state file>');
}

async function req(method, path, { body, headers } = {}) {
  const res = await fetch(ORIGIN + path, { method, headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: body && JSON.stringify(body) });
  return { status: res.status, headers: res.headers, json: await res.json().catch(() => null) };
}
const login = (email, pass) => req('POST', '/api/auth/login', { body: { email, password: pass } });

if (phase === 'after') {
  const { email } = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const locked = await login(email, 'still-wrong');
  assert.equal(locked.status, 429, 'lockout must survive the restart');
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
  assert.equal((await login('owner@vaigai-demo.test', password)).status, 200, 'other accounts stay usable');
  console.log('PASS lockout after restart');
} else {
  const owner = await login('owner@vaigai-demo.test', password);
  assert.equal(owner.status, 200);
  const cookie = owner.headers.get('set-cookie').split(';')[0];
  const get = async path => (await req('GET', path, { headers: { cookie } })).json;
  const list = r => Array.isArray(r) ? r : r.items;

  const branch = list(await get('/api/branches'))[0];
  const customer = list(await get('/api/customers')).find(c => c.code === 'CUST-PANDIAN');
  const account = list(await get('/api/ledger/cash-bank'))[0];
  const balance = async () => Number(list(await get('/api/ledger/cash-bank')).find(a => a.id === account.id).currentBalance);
  const reference = `P92-${crypto.randomUUID().slice(0, 8)}`;
  const pay = (key, amount) => req('POST', '/api/payments', {
    headers: { cookie, 'idempotency-key': key },
    body: { branchId: branch.id, direction: 'RECEIPT', partyType: 'CUSTOMER', customerId: customer.id, cashBankAccountId: account.id, paymentMethod: 'NEFT_RTGS', amount, referenceNumber: reference }
  });

  const start = await balance();
  const key = crypto.randomUUID();
  const same = await Promise.all(Array.from({ length: 8 }, () => pay(key, '11')));
  assert.deepEqual([...new Set(same.map(r => r.status))], [201], JSON.stringify(same.map(r => r.json)));
  assert.equal(new Set(same.map(r => r.json.id)).size, 1, 'one key posts one payment');
  assert.equal((await pay(key, '12')).status, 409, 'a key cannot be reused for another amount');
  const separate = await Promise.all([1, 2, 3].map(() => pay(crypto.randomUUID(), '11')));
  assert.equal(new Set(separate.map(r => r.json.id)).size, 3, 'separate equal payments all post');
  assert.equal(await balance() - start, 44);
  assert.equal((await get('/api/ledger/trial-balance')).isBalanced, true);
  console.log(`PASS concurrent payments (${reference})`);

  const email = `nobody-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const guesses = await Promise.all(Array.from({ length: 14 }, () => login(email, 'wrong')));
  assert.equal(guesses.filter(r => r.status === 401).length, 10);
  assert.equal(guesses.filter(r => r.status === 429).length, 4);
  fs.writeFileSync(stateFile, JSON.stringify({ email }));
  console.log('PASS exact lockout under concurrency');
}
