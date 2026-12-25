# Final System Audit & 45-Module Traceability Matrix

## Architecture Overview
```mermaid
flowchart LR
  WEB["Admin ERP (apps/web :5173)"] --> API["NestJS API (apps/api :3000/3001)"]
  CUST["Customer Portal PWA (apps/customer :5174)"] --> API
  DRV["Driver Android App (apps/driver Expo 52)"] --> API
  API --> PG["PostgreSQL 17 (Prisma 6, 8 Migrations)"]
  API --> ST["Private Storage (Local / S3 SSE)"]
  API --> CLAM["ClamAV TCP zINSTREAM"]
  WRK["Notification Worker (dist/worker.js)"] --> PG
```

## Complete 45-Module Traceability Matrix

| Phase | Modules | Workspace / UI | Backend Controller(s) | Automated Verification | Status |
|---|---|---|---|---|---|
| **Phase 1** | 1–7: Auth, Tenants, Branches, RBAC, Masters, Customers, Transporters, Vehicles, Drivers | `apps/web` (`main.tsx`, `AccessPanel`, `Extras`) | `auth.ts`, `resources.ts`, `documents.ts` | `phase1.integration`, `phase1.spec.ts` | Verified |
| **Phase 2** | 8–12: Enquiries, Rate Cards/Contracts, Quotations, Bookings, Consignments & LR/GR/Bilty | `apps/web/src/phase2/*` | `enquiries.ts`, `rates.ts`, `quotations.ts`, `bookings.ts`, `consignments.ts` | `phase2.integration`, `pricing.test.ts`, `phase2.spec.ts` | Verified |
| **Phase 3** | 13–17: Trip Planning, Loading/Challan/Dispatch, Shipment Tracking, Delivery & POD, Incidents & Returns | `apps/web/src/phase3/*` | `trips.ts`, `tracking.ts`, `deliveries.ts`, `incidents.ts` | `phase3.integration`, `operations.test.ts`, `phase3.spec.ts` | Verified |
| **Phase 4** | 18–22: Trip Expenses/Fuel, Driver Advances/Settlements, Vehicle Hire/Vendor Bills, Freight Invoicing/Tax, Payments & Double-Entry Ledger | `apps/web/src/phase4/*` | `expenses.ts`, `drivers-finance.ts`, `vendor-finance.ts`, `invoicing.ts`, `payments.ts`, `ledger.ts` | `phase4.integration`, `phase6.reconciliation`, `finance.test.ts`, `phase4.spec.ts` | Verified |
| **Phase 5** | 23–25: Maintenance & Compliance, DMS/Notifications/Integrations, Executive Dashboard & 32 Reports | `apps/web/src/phase5/*` | `maintenance.ts`, `notifications.ts`, `integrations.ts`, `analytics.ts` | `phase5.integration`, `phase5.test.ts`, `phase5.spec.ts` | Verified |
| **Phase 6** | Security Hardening, ClamAV, S3, Concurrency, DR, Performance, Docker/Nginx | Cross-cutting (`storage.ts`, `logger.ts`, `worker.ts`, `deploy/*`) | `HealthController`, `OpsDiagnosticsController` | `phase6.security`, `phase6.reconciliation`, `phase6.acceptance.spec.ts` | Verified (Docker live run pending host) |
| **Phase 7** | 26–35: Driver Mobile App (Auth, Dashboard, Trip Execution, GPS, Pickup/Delivery, POD, Expenses, Advances, Incidents, Offline SQLite Sync) | `apps/driver` + `apps/web/src/phase7/DriverAppManagementPage.tsx` | `driver-app.ts` (`/api/driver/*`, `/api/admin/driver-app/*`) | `phase7.driver.integration`, `driver.test.ts`, local debug APK (`153.9 MB`) | API & APK Verified; Physical handset BLOCKED |
| **Phase 8** | 36–45: Customer Portal PWA (Auth, Dashboard, Enquiries/Quotes, Bookings/CSV, Tracking/Public Links, Docs/POD, Invoices/Payments, Support, Notifications, Reports) | `apps/customer` + `apps/web/src/phase8/CustomerPortalManagementPage.tsx` | `customer-portal.ts` (`/api/customer-portal/*`, `/api/public/track/*`, `/api/admin/customer-portal/*`) | `phase8.customer.integration`, `phase9.acceptance.integration`, `customer-portal.spec.ts` | Verified |

## Phase 9 Audit Findings & Targeted Fixes Applied
1. **Vite API Proxy Flexibility (`apps/web/vite.config.ts`)**: Previously hardcoded `/api` proxy to `http://localhost:3000`. Updated to honor `VITE_API_PROXY_TARGET` so local multi-project port coexistence (e.g., port `3001`) works without code edits.
2. **Physical Android Build Profile (`scripts/build-driver-apk.ps1`)**: Added `-Profile emulator|physical_device|staging|production` and `bundleRelease` support so physical handsets never default to emulator-only `10.0.2.2`.
3. **Production Runtime Dependencies**: Verified 0 runtime advisories in `@webd3/api`, `@webd3/web`, and `@webd3/customer`. Remaining 33 advisories are isolated to Prisma CLI and Expo SDK 52 CLI build-time tooling.
4. **Known Operational Limitations (Intentional Boundaries)**:
   - External SMS, WhatsApp, email SMTP, GPS hardware webhook providers, online payment gateways, and government GST e-Invoice / E-Way Bill portals operate through documented integration boundaries and manual verification workflows until real provider credentials are provisioned.
   - The double-entry sub-ledger is a transportation finance sub-ledger with Tally/accounting export mappings, not a statutory GST return filing replacement.


## Migration Discrepancy Forensic Reconciliation (8 vs 9)
- **Disk Migrations (`apps/api/prisma/migrations/`)**: Exactly **8** migration directories (`20261224000000_initial` through `20261224480000_phase8_customer_portal`).
- **Why `_prisma_migrations` showed 9 rows on `webd3_transport_test`**: Direct SQL inspection (`SELECT migration_name, finished_at IS NOT NULL, rolled_back_at IS NOT NULL FROM _prisma_migrations`) confirmed 8 successfully applied migrations plus 1 historical rolled-back row (`20261224120000_phase2_sales_booking`, `rolled_back_at IS NOT NULL`) from Phase 2 development.
- **Clean-Slate Verification**: Deployed all 8 migrations onto a fresh disposable PostgreSQL database (`webd3_clean_mig_verify`), confirming `total = 8`, `applied = 8`, `rolled_back = 0`, then dropped the disposable database.

## Complete 33-Advisory Dependency Exposure Breakdown
- **`@webd3/api` (NestJS Runtime), `@webd3/web` (Admin ERP), `@webd3/customer` (Customer Portal PWA)**: **0 runtime advisories**.
- **Prisma CLI Dev Tooling (4 HIGH)**: `prisma`, `@prisma/config`, `deepmerge-ts`, `effect` — build/migration CLI only (`npx prisma`), never loaded in NestJS runtime (`@prisma/client`).
- **Expo SDK 52 CLI / Metro Build Chain (25 advisories: 1 CRITICAL `tar`, 5 HIGH `@expo/cli`, `@xmldom/xmldom`, `cacache`, `image-size`, `postcss`, 19 MODERATE)**: developer/CI build host only, not shipped inside the compiled Android APK runtime; remediation requires a major Expo SDK 52 → 58 React Native upgrade scheduled separately.
- **`react-native-svg` Transitive Chain (4 advisories: 2 HIGH `css-select`, `domutils`; 2 MODERATE `css-what`, `react-native-svg`)**: `react-native-svg` is used solely to render the driver's own local signature polyline SVG path (never parses untrusted external CSS/HTML), so selector DoS is not reachable from untrusted input.

## Dockerfile Hardening Fixes Applied
- Updated `apps/api/Dockerfile`, `apps/web/Dockerfile`, and `apps/customer/Dockerfile` to copy all 4 workspace `package.json` manifests (`api`, `web`, `customer`, `driver`) before `npm ci --ignore-scripts` so workspace lockfile resolution succeeds cleanly in Docker.
- Copied `node_modules/prisma`, `node_modules/@prisma`, and `node_modules/.bin/prisma` into `apps/api/Dockerfile` `runner` stage so `npx prisma migrate deploy` runs completely offline inside `read_only: true` staging containers.
