import { defineConfig } from 'vitest/config';

// It clears the shared lockout table, so it must not run beside suites that test their own lockouts
const LOCKOUT = 'src/phase9-2.lockout.integration.test.ts';

// Suites share one PostgreSQL database, so the setup file refuses to run (rather than skip) without the isolated one.
export default defineConfig({
  test: {
    exclude: ['dist/**', 'node_modules/**'],
    setupFiles: ['src/testSetup.integration.ts'],
    hookTimeout: 60000,
    testTimeout: 60000,
    projects: [
      { extends: true, test: { name: 'suites', include: ['src/**/*.integration.test.ts'], exclude: [LOCKOUT, 'dist/**', 'node_modules/**'], sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: 'lockout', include: [LOCKOUT], sequence: { groupOrder: 1 } } }
    ]
  }
});
