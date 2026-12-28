import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://127.0.0.1:5173', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'tablet', use: { ...devices['iPad (gen 7)'], browserName: 'chromium' } },
    { name: 'mobile', use: { ...devices['Pixel 7'], browserName: 'chromium' } }
  ],
  webServer: [
    { command: 'npm run mail:test -w @webd3/api', url: 'http://127.0.0.1:8025/messages', timeout: 30_000, reuseExistingServer: true },
    { command: process.env.CI ? 'npm run dev -w @webd3/api' : 'powershell -NoProfile -ExecutionPolicy Bypass -File ../../scripts/start-api-test.ps1', url: 'http://127.0.0.1:3000/api/auth/me', timeout: 60_000, reuseExistingServer: false },
    { command: 'npm run dev', url: 'http://127.0.0.1:5173', timeout: 60_000, reuseExistingServer: false }
  ]
});
