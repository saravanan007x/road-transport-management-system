# Web D3 Solutions · Transport ERP (Phases 1–5 · All 25 Modules)

Multi-tenant Transportation and Fleet Management ERP for small and medium-sized Indian road transport and logistics companies. Modular monolith workspace: `apps/api` (NestJS, Prisma, PostgreSQL) and `apps/web` (React, TypeScript, Vite, Tailwind).

- **Phase 1 — Foundation (Modules 1–7)**: Identity, multi-tenant company & branch management, RBAC, master data, customers, transporters (encrypted payment details), vehicles, drivers, and compliance documents.
- **Phase 2 — Sales & Bookings (Modules 8–12)**: Enquiry Management, Freight Rate & Versioned Contract Engine (8 pricing methods, exact `BigInt` decimal arithmetic, selling vs confidential purchase rates), Quotation Management (revisions, approval rules, PDF, share logs), Booking & Order Management (live receivables credit-limit checks, ready-for-dispatch queue), and Consignment & Lorry Receipt Management (LR/GR/Bilty terminology, atomic concurrent numbering, draft/awaiting-allocation protection, multi-copy PDFs).
- **Phase 3 — Transportation Operations (Modules 13–17)**: Trip Planning & Vehicle Allocation (FTL & consolidated PTL, row-locked concurrency, capacity/maintenance/compliance blocking), Loading, Challan & Dispatch Management (actual vs planned loading, pre-dispatch checklist, draft-to-final LR issuance, printable Challan/Trip Sheet/Manifest PDFs, idempotent dispatch), Shipment Tracking Control Tower (manual updates clearly separated from authenticated GPS webhooks), Delivery & POD Management (multi-attempt quantity reconciliation, private POD storage & verification, Delivery Acknowledgement PDFs, operational completion guard), and Incident, Cancellation & Return Management (breakdowns, vehicle replacement, transshipment transfers, cancellations, return movements).
- **Phase 4 — Finance & Accounting (Modules 18–22)**: Trip Expense & Fuel Management (estimates vs actuals, odometer-based fuel efficiency, maker-checker approvals & mirror reversals), Driver Advance & Settlement Management (asset-tracked advances never double-counted as expenses), Vehicle Hire & Vendor Settlement Management (immutable hire agreements, multi-trip vendor bills with TDS, duplicate checks), Freight Invoicing & Tax Management (Tax/Pro Forma Invoices, Credit/Debit Notes, configurable billing policy, explicit Forward Charge/RCM/Exempt tax treatments without hard-coded GST rates, branded PDFs), Payments/Receivables/Payables (row-locked concurrent allocations, overpayments, refunds, Cash/Bank registers), Double-Entry Sub-Ledger (balanced journals, locked financial periods, Trial Balance, Tally mapping codes), and Trip Financial Summary with exact penny-rounded PTL Cost Allocation & Financial Closure.
- **Phase 5 — Management, Compliance & Business Analytics (Modules 23–25)**: Vehicle Maintenance & Fleet Compliance (preventive date/km/hours schedules, repair work orders with allocation blocking & sub-ledger posting, spare parts/tyres/batteries, configurable ownership-scoped compliance rules, versioned renewals), Centralized Document Vault, Notifications & Integrations (storage & malware-scanner/quarantine abstractions, retention guards, 5-minute signed URLs, transactional-outbox notifications with retries/dead-letter, encrypted integration hub with real connection tests & replay-protected webhooks, formula-safe CSV/XLSX import/export), and Executive Owner Dashboard & 32-Report Analytics Center (role-tailored views, documented KPI formulas, PTL-reconciled contribution reports, CSV/XLSX/PDF exports).

## Start

1. Install Node 22+ and PostgreSQL 16+ (or Docker). Copy `apps/api/.env.example` to `apps/api/.env` and set a unique `DATABASE_URL`, a random 32-byte hex `DATA_ENCRYPTION_KEY`, `APP_ORIGIN`, and `UPLOAD_DIR`.
2. `npm install`
3. `npm run db:deploy -w @webd3/api` (applies all 5 migrations covering Phases 1–5)
4. `npm run dev` (API at `http://localhost:3000`, web at `http://localhost:5173`, health at `http://localhost:3000/api/health`).

`docker compose up --build` starts PostgreSQL, API, and web for local development. It does not seed business records. On an empty installation, use the onboarding form to create the first company and owner. Provision a platform Super Admin separately with `npm run admin:create -w @webd3/api`.

For an optional realistic Indian transport demonstration workspace (spanning Phases 1–5) in a **non-production** database only, set `ALLOW_DEMO_SEED=true` and `DEMO_OWNER_PASSWORD=<12+ chars>` and run `npm run seed:demo -w @webd3/api`. The seed script strictly aborts if `NODE_ENV=production`.

## Verification

- `npm run check` — ESLint, API & Web TypeScript builds, Vite production build, and 54 unit tests across Phases 1–5.
- `npm run test:integration -w @webd3/api` — 19 real PostgreSQL integration test suites across Phases 1–5 against an isolated disposable database (`TEST_DATABASE_URL`). Never point tests at live business data.
- `npm run test:e2e -w @webd3/web` — Playwright browser end-to-end tests across `desktop`, `tablet`, and `mobile` viewports for Phases 1–5.

## Documentation

- [Complete User Guide](docs/user-guide.md)
- [Phase 1 — Foundation](docs/phase-1.md) · [Phase 2 — Sales & Bookings](docs/phase-2.md) · [Phase 3 — Transportation Operations](docs/phase-3.md) · [Phase 4 — Finance & Accounting](docs/phase-4.md) · [Phase 5 — Management, Compliance & Analytics](docs/phase-5.md)
- [Final Implementation, Verification & Security Review Report](docs/completion.md)

## Scope & Production-Readiness Boundaries

No statutory GST/TDS rates, freight prices, e-invoice IRNs/QR codes, live GPS coordinates, government compliance verifications, or external payment/message delivery confirmations are fabricated or hard-coded. Automated tests verify development functionality only — see [docs/completion.md](docs/completion.md) for the unresolved dependency advisories, malware scanning, private object storage, Chartered Accountant tax review, and production infrastructure blockers required prior to live customer deployment.
