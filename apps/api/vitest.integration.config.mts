import { defineConfig } from 'vitest/config';

// Suites share one PostgreSQL database, so the setup file refuses to run (rather than skip) without the isolated one.
export default defineConfig({
  test: {
    include: ['src/**/*.integration.test.ts'],
    exclude: ['dist/**', 'node_modules/**'],
    setupFiles: ['src/testSetup.integration.ts'],
    hookTimeout: 60000,
    testTimeout: 60000
  }
});
