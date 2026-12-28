import { defineConfig } from '@playwright/test';

export default defineConfig({
  forbidOnly: Boolean(process.env.CI),
  testDir: './e2e',
  timeout: 60000,
  use: {
    baseURL: 'http://127.0.0.1:5174',
    headless: true
  },
  webServer: [
    {
      command: process.env.CI ? 'npm run dev -w @webd3/api' : 'powershell -NoProfile -ExecutionPolicy Bypass -File ../../scripts/start-api-test.ps1',
      port: 3000,
      reuseExistingServer: true,
      timeout: 30000
    },
    {
      command: 'npm run dev -- --port 5174 --host 127.0.0.1',
      port: 5174,
      reuseExistingServer: true,
      timeout: 30000
    }
  ]
});
