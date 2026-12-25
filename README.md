# Web D3 Solutions · Transport ERP, Driver Mobile App & Customer Portal (Phases 1–8 · All 45 Modules)

Multi-tenant Transportation and Fleet Management ERP + Android Driver Mobile Application + Customer Self-Service Portal PWA for small and medium-sized Indian road transport and logistics companies. Monorepo workspaces: `apps/api` (NestJS 12, Prisma 6, Zod 4, PostgreSQL 17), `apps/web` (React 18.3, TypeScript, Vite 8, Tailwind CSS), `apps/customer` (React 18.3, TypeScript, Vite 8, Tailwind CSS, TanStack Query, React Router 7, PWA), and `apps/driver` (React Native 0.76.9, Expo SDK 52, Expo Router, SQLite, SecureStore).

- **Phases 1–5 (Modules 1–25)**: Foundation (Auth, Tenants, Branches, RBAC, Masters, Customers, Transporters, Vehicles, Drivers), Sales & Bookings (Enquiries, Rate Cards/Contracts, Quotations, Bookings, Consignments & LR/GR/Bilty), Transportation Operations (FTL/PTL Trips, Loading/Challan/Dispatch, Tracking Control Tower, Delivery & POD, Incidents & Returns), Finance & Accounting (Trip Expenses/Fuel, Driver Advances/Settlements, Vehicle Hire/Vendor Bills, Freight Invoicing/Tax, Payments, Balanced Double-Entry Sub-Ledger, PTL Trip Profitability), and Management & Analytics (Maintenance, Fleet Compliance, DMS, Transactional-Outbox Notifications, Integrations/Imports, Executive Dashboard & 32 Reports).
- **Phase 6 (Hardening & Verification)**: Security hardening, 19 → 4 CLI-only dependency remediation (`@webd3/api`/`@webd3/web` 0 runtime advisories), ClamAV TCP `zINSTREAM` fail-closed quarantine & S3 SSE, 12 composite DB indexes, sequence concurrency race fix, paise-exact financial reconciliation, verified AES-256 encrypted backup & disposable DB restore drill, `React.lazy()` bundle optimization (`201 kB` entry JS), 25-user SME load benchmarks (`306 req/s`, `0%` errors), standalone notification worker, and Docker/Nginx staging topology.
- **Phase 7 — Driver Mobile Application (Modules 26–35)**: Android-first Expo SDK 52 driver app (`apps/driver`) connected to the existing NestJS API and PostgreSQL database via Bearer token sessions and least-privilege `Driver` role, featuring Driver Auth & Profile, Dashboard & Assigned Trips, Guided Trip Execution, Authorized Foreground/Background GPS Sharing (`DRIVER_APP_GPS`), Pickup/Loading & Delivery Confirmation with digital signature, Digital POD Upload (ClamAV/quarantine integrated), Fuel & Trip Expenses, Driver Advances & Settlements, Breakdown/Incident Reporting, Notifications, English + Tamil localization, WAL-mode SQLite offline sync engine, Admin Driver App Management workspace, and a locally verified native Android APK (`153.9 MB`, JDK 17 + Gradle 8.10.2).
- **Phase 8 — Customer Portal PWA (Modules 36–45)**: Responsive enterprise PWA (`apps/customer`) backed directly by the shared NestJS API and PostgreSQL database with 5 customer-scoped roles, organization profile & correction requests, Customer Dashboard (finance-role gated), Freight Enquiries & Indicative Selling Estimates, Versioned Quotation Acceptance/PDFs, Guided Booking Requests & Bulk CSV Import, Shipment Tracking with PTL privacy & revocable/expiring Public Share Links (`/track/:token`), Document Centre & POD downloads, Freight Invoices & External Payment Reporting (`PENDING_VERIFICATION` until office finance verifies), Support Tickets (with confidential internal office notes isolated), Customer Reports & Formula-Safe CSV/PDF Exports, English + Tamil localization, and Admin Customer Portal Management workspace in `apps/web`.

## Local Start

1. Install Node 22+ and PostgreSQL 16/17 (plus JDK 17 & Android SDK for mobile APK builds). Copy `apps/api/.env.example` to `apps/api/.env` and set `DATABASE_URL`, a 64-hex `DATA_ENCRYPTION_KEY`, `APP_ORIGIN`, and `UPLOAD_DIR`.
2. `npm install`
3. `npm run db:deploy -w @webd3/api` (applies all 8 migrations covering Phases 1–8)
4. `npm run dev` (API at `http://localhost:3000`, Admin Web at `http://localhost:5173`, Customer Portal at `http://localhost:5174`).
5. Driver Mobile App: copy `apps/driver/.env.example` to `apps/driver/.env`, then run `npm run start -w @webd3/driver` or build a native Android debug APK locally with `.\scripts\build-driver-apk.ps1`.
6. Optional standalone notification worker: `npm run worker:start -w @webd3/api`.

## Verification Commands

- `npm run check` — ESLint, API/Web/Customer/Driver TypeScript builds, Vite production builds, and **70 unit tests** (60 API + 4 Web + 2 Customer + 4 Driver).
- `npm run test:integration -w @webd3/api` — **27 real PostgreSQL integration tests across 9 suites** (Phases 1–8) against isolated `TEST_DATABASE_URL`, including the full cross-application acceptance flow (Customer Portal → Admin ERP → Driver App → Admin ERP → Customer Portal).
- `npm run test:e2e -w @webd3/web` and `npm run test:e2e -w @webd3/customer` — **20 active Playwright browser E2E & acceptance tests** across `desktop`, `tablet`, and `mobile` viewports.
- `.\scripts\build-driver-apk.ps1` — Reproducible local Android APK build pinning JDK 17 and Android SDK 36.

## Documentation

- [Complete User Guide (Web ERP)](docs/user-guide.md) · [Driver Training & Admin Guide (Mobile)](docs/driver-app-guide.md) · [Customer Portal User Guide](docs/customer-portal-guide.md)
- [Phase 1](docs/phase-1.md) · [Phase 2](docs/phase-2.md) · [Phase 3](docs/phase-3.md) · [Phase 4](docs/phase-4.md) · [Phase 5](docs/phase-5.md) · [Phase 6](docs/phase-6.md) · [Phase 7](docs/phase-7.md) · [Phase 8](docs/phase-8.md)
- [Customer Portal Architecture](docs/customer-portal-architecture.md) · [Customer API Reference](docs/customer-api.md) · [Customer Portal Deployment](docs/customer-portal-deployment.md)
- [Driver App Architecture](docs/driver-app-architecture.md) · [Mobile API Reference](docs/mobile-api.md) · [Offline Sync & GPS Policy](docs/mobile-offline-sync.md) · [Android Build Guide](docs/android-build.md)
- [Security Review](docs/security-review.md) · [Deployment Guide](docs/deployment.md) · [Disaster Recovery](docs/disaster-recovery.md) · [Acceptance Testing](docs/acceptance-testing.md) · [Completion & Release Report](docs/completion.md)

## Release Readiness Boundary

Verified and ready for **Controlled Staging & Client UAT** across Web ERP and Android Driver App. Not yet cleared for live production customer cutover until physical Android device testing (camera, background GPS endurance, offline sync), Docker staging bring-up with live ClamAV & private S3/KMS, managed PostgreSQL PITR drills, and Chartered Accountant statutory tax sign-off are completed (see [docs/completion.md](docs/completion.md)).
