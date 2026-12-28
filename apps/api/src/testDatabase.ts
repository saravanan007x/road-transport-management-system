/**
 * Guards destructive integration suites: only a loopback server and the dedicated test database are accepted.
 * The port is not fixed because Windows can reserve arbitrary ranges and CI uses its own service port.
 */
export function assertIsolatedTestDatabase(testUrl = process.env.TEST_DATABASE_URL || ''): void {
  let parsed: URL | null = null;
  try { parsed = new URL(testUrl); } catch { /* handled below */ }
  if (!parsed || parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/webd3_transport_test' || process.env.DATABASE_URL !== testUrl) {
    throw new Error('Integration tests require DATABASE_URL and TEST_DATABASE_URL to be the isolated webd3_transport_test database on 127.0.0.1');
  }
}
