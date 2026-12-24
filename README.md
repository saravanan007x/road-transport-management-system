# Web D3 Solutions · Transport ERP (Phases 1–6 · All 25 Modules Hardened & Verified)

Multi-tenant Transportation and Fleet Management ERP for small and medium-sized Indian road transport and logistics companies. Modular monolith workspace: `apps/api` (NestJS 12, Prisma 6, Zod 4, PostgreSQL 17) and `apps/web` (React 19, TypeScript, Vite 8, Tailwind CSS).

- **Phase 1 — Foundation (Modules 1–7)**: Identity, multi-tenant company & branch management, RBAC, master data, customers, transporters (AES-256-GCM encrypted payment details), vehicles, drivers, and compliance documents.
- **Phase 2 — Sales & Bookings (Modules 8–12)**: Enquiry Management, Freight Rate & Versioned Contract Engine (8 pricing methods, exact `BigInt` decimal arithmetic, selling vs confidential purchase rates), Quotation Management (revisions, approval rules, PDF, share logs), Booking & Order Management (live receivables credit-limit checks, ready-for-dispatch queue), and Consignment & Lorry Receipt Management (LR/GR/Bilty terminology, atomic concurrent numbering, draft/awaiting-allocation protection, multi-copy PDFs).
- **Phase 3 — Transportation Operations (Modules 13–17)**: Trip Planning & Vehicle Allocation (FTL & consolidated PTL, row-locked concurrency, capacity/maintenance/compliance blocking), Loading, Challan & Dispatch Management (actual vs planned loading, pre-dispatch checklist, draft-to-final LR issuance, printable Challan/Trip Sheet/Manifest PDFs, idempotent dispatch), Shipment Tracking Control Tower (manual updates clearly separated from authenticated GPS webhooks), Delivery & POD Management (multi-attempt quantity reconciliation, private POD storage & verification, Delivery Acknowledgement PDFs, operational completion guard), and Incident, Cancellation & Return Management (breakdowns, vehicle replacement, transshipment transfers, cancellations, return movements).
- **Phase 4 — Finance & Accounting (Modules 18–22)**: Trip Expense & Fuel Management (estimates vs actuals, odometer-based fuel efficiency, maker-checker approvals & mirror reversals), Driver Advance & Settlement Management (asset-tracked advances never double-counted as expenses), Vehicle Hire & Vendor Settlement Management (immutable hire agreements, multi-trip vendor bills with TDS, duplicate checks), Freight Invoicing & Tax Management (Tax/Pro Forma Invoices, Credit/Debit Notes, configurable billing policy, explicit Forward Charge/RCM/Exempt tax treatments without hard-coded GST rates, branded PDFs), Payments/Receivables/Payables (row-locked concurrent allocations, overpayments, refunds, Cash/Bank registers), Double-Entry Sub-Ledger (balanced journals, locked financial periods, Trial Balance, Tally mapping codes), and Trip Financial Summary with exact penny-rounded PTL Cost Allocation & Financial Closure.
- **Phase 5 — Management, Compliance & Business Analytics (Modules 23–25)**: Vehicle Maintenance & Fleet Compliance (preventive date/km/hours schedules, repair work orders with allocation blocking & sub-ledger posting, spare parts/tyres/batteries, configurable ownership-scoped compliance rules, versioned renewals), Centralized Document Vault, Notifications & Integrations (private S3/Local storage, ClamAV malware-scanner/quarantine workflow, retention guards, 5-minute signed URLs, transactional-outbox notifications with retries/dead-letter, encrypted integration hub with real connection tests & replay-protected webhooks, formula-safe CSV/XLSX import/export), and Executive Owner Dashboard & 32-Report Analytics Center (role-tailored views, documented KPI formulas, PTL-reconciled contribution reports, CSV/XLSX/PDF exports).
- **Phase 6 — Security, Production Hardening, Performance & Complete Verification**: Staged major dependency security upgrades (`@nestjs@12.7.6`, `multer@2.5.0`, `zod@4.6.7`, `vitest@5.1.2`, `vite@8.4.6` — advisories reduced from **19 → 4 Prisma CLI-only**, **0 critical / 0 runtime**), auth hardening (constant-time login, brute-force `429` lockout, session rotation, privilege-change revocation, role-escalation block), CSP/HSTS/CORS/Origin-CSRF & `SafeExceptionFilter`, ClamAV TCP `zINSTREAM` fail-closed quarantine & S3 SSE-AES256/KMS enforcement, 12 composite PostgreSQL performance indexes, concurrency race fix (`INSERT ... ON CONFLICT DO NOTHING` in sequence/account init), paise-exact independent financial reconciliation, verified AES-256 encrypted backup & disposable DB restore drill, `React.lazy()` code splitting (initial JS bundle reduced by **62.2%**, `532.04 kB → 200.91 kB`), reproducible SME load benchmarks (**306 req/s, 0% error** at 25 concurrent users), standalone notification worker (`dist/worker.js`), hardened non-root Docker/Nginx staging stack, and expanded multi-archetype Playwright business acceptance tests.

## Local Start

1. Install Node 22+ and PostgreSQL 16/17 (or Docker). Copy `apps/api/.env.example` to `apps/api/.env` and set a unique `DATABASE_URL`, a random 64-hex-char `DATA_ENCRYPTION_KEY`, `APP_ORIGIN`, and `UPLOAD_DIR`.
2. `npm install`
3. `npm run db:deploy -w @webd3/api` (applies all 6 migrations covering Phases 1–6)
4. `npm run dev` (API at `http://localhost:3000`, web at `http://localhost:5173`, health at `http://localhost:3000/api/health`, readiness at `http://localhost:3000/api/health/ready`).
5. Optional standalone background notification & reminder worker: `npm run worker:start -w @webd3/api` (supports `--once`).

`docker compose up --build` starts PostgreSQL, API, Worker, and Web for local development. For staging with Nginx HTTPS reverse proxy, ClamAV, MinIO private S3 storage, and internal network isolation, use `docker-compose.staging.yml` (see [docs/deployment.md](docs/deployment.md)). On an empty installation, use the onboarding form to create the first company and owner. Provision a platform Super Admin separately with `npm run admin:create -w @webd3/api`.

For an optional realistic Indian transport demonstration workspace in a **non-production** database only, set `ALLOW_DEMO_SEED=true` and `DEMO_OWNER_PASSWORD=<12+ chars>` and run `npm run seed:demo -w @webd3/api`. Both `seed-demo.ts` and API startup (`validateEnvironment()`) strictly abort if `ALLOW_DEMO_SEED=true` in `NODE_ENV=production`.

## Verification Commands

- `npm run check` — ESLint, API & Web TypeScript builds, code-split Vite production build (`200.91 kB` entry JS / `62.18 kB` gzip), and **57 unit tests** (53 API + 4 Web).
- `npm run test:integration -w @webd3/api` — **24 real PostgreSQL integration tests across 7 suites** (Phases 1–6) against an isolated disposable database (`TEST_DATABASE_URL`). Never point tests at live business data.
- `npm run test:e2e -w @webd3/web` — **19 active Playwright browser E2E & acceptance tests** across `desktop`, `tablet`, and `mobile` viewports covering `phase1.spec.ts` through `phase6.acceptance.spec.ts`.
- `BENCH_API_URL=http://127.0.0.1:3099 CONCURRENCY=15 ITERATIONS=20 npx tsx scripts/load-benchmark.ts` — Reproducible SME concurrent load benchmark against an isolated loopback API.
- `scripts/backup-db.ps1` / `scripts/backup-db.sh` & `scripts/restore-db.ps1` / `scripts/restore-db.sh` — AES-256 encrypted PostgreSQL backups with SHA-256 checksum verification and disposable restore safety guards.
- `scripts/deploy-smoke.ps1` / `scripts/deploy-smoke.sh` — Post-deployment health, readiness, security header, and auth guard smoke verification.

## Documentation

- [Complete User Guide](docs/user-guide.md)
- [Phase 1](docs/phase-1.md) · [Phase 2](docs/phase-2.md) · [Phase 3](docs/phase-3.md) · [Phase 4](docs/phase-4.md) · [Phase 5](docs/phase-5.md) · [Phase 6](docs/phase-6.md)
- [Security Review & Hardening Report](docs/security-review.md)
- [Deployment, Architecture & Observability Guide](docs/deployment.md)
- [Backup & Disaster Recovery Plan](docs/disaster-recovery.md)
- [Acceptance Testing & Traceability Matrix](docs/acceptance-testing.md)
- [Final Implementation & Release Readiness Report](docs/completion.md)

## Scope & Production-Readiness Boundaries

No statutory GST/TDS rates, freight prices, e-invoice IRNs/QR codes, live GPS coordinates, government compliance verifications, or external payment/message delivery confirmations are fabricated or hard-coded. **Current Release Status**: Verified and ready for **Controlled Staging Deployment & Client User Acceptance Testing (UAT)** — see [docs/completion.md](docs/completion.md) for the exact external infrastructure, live container/ClamAV/S3 verification, and Chartered Accountant statutory sign-off prerequisites required prior to live production customer cutover.
