// Lets a USB-connected handset reach the local staging API, and simulates the failures a driver meets on the road.
// Usage: node scripts/device-test-proxy.mjs   then: adb reverse tcp:3001 tcp:3001
// Set the failure: curl "http://127.0.0.1:3002/mode?name=drop-response&match=/driver/expenses"
//   ok             forward normally
//   down           close the connection at once (server or network gone)
//   hang           accept the request and never answer
//   drop-response  let the server finish the work, then lose the answer
//   error          answer 503
// Test use only: it listens on this computer alone, accepts only a local target, and never logs headers or bodies.
import http from 'node:http';
import https from 'node:https';

const target = new URL(process.env.DEVICE_TEST_TARGET || 'https://127.0.0.1:8443');
if (!['127.0.0.1', 'localhost'].includes(target.hostname)) throw new Error('The target must be a local staging address');
const MODES = ['ok', 'down', 'hang', 'drop-response', 'error'];
let mode = { name: 'ok', match: '' };

http.createServer((req, res) => {
  const started = Date.now();
  const active = req.url.includes(mode.match) ? mode.name : 'ok';
  const log = (status, bytes = 0) => console.log(`${new Date().toISOString()} ${active} ${req.method} ${req.url.split('?')[0]} ${status} ${Date.now() - started}ms in=${req.headers['content-length'] || 0} out=${bytes}`);
  if (active === 'down') { log('closed'); return req.socket.destroy(); }
  if (active === 'hang') { log('hanging'); return req.resume(); }
  if (active === 'error') { req.resume(); log(503); return res.writeHead(503, { 'Content-Type': 'application/json' }).end('{"message":"Service unavailable (simulated)"}'); }
  const client = target.protocol === 'https:' ? https : http;
  const upstream = client.request(new URL(req.url, target), { method: req.method, headers: { ...req.headers, host: target.host }, rejectUnauthorized: false }, up => {
    let bytes = 0;
    up.on('data', c => { bytes += c.length; });
    up.on('end', () => log(up.statusCode, bytes));
    if (active === 'drop-response') { up.resume(); return up.on('end', () => req.socket.destroy()); }
    res.writeHead(up.statusCode, up.headers);
    up.pipe(res);
  });
  upstream.on('error', err => { log(`upstream ${err.code}`); res.destroy(); });
  req.pipe(upstream);
}).listen(Number(process.env.DEVICE_TEST_PORT || 3001), '127.0.0.1', () => console.log(`Forwarding 127.0.0.1:3001 to ${target.origin}`));

http.createServer((req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  if (q.get('name')) {
    if (!MODES.includes(q.get('name'))) return res.writeHead(400).end(`Unknown mode. Use: ${MODES.join(', ')}\n`);
    mode = { name: q.get('name'), match: q.get('match') || '' };
    console.log(`${new Date().toISOString()} MODE ${mode.name} ${mode.match}`);
  }
  res.end(`${JSON.stringify(mode)}\n`);
}).listen(3002, '127.0.0.1');
