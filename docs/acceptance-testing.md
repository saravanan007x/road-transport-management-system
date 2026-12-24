# Web D3 Solutions Transport ERP — Acceptance Testing & Traceability Matrix

## 1. Automated Verification Architecture

Every business module (Modules 1–25) and every Phase 6 non-functional requirement (security, multi-tenancy, concurrency, financial reconciliation, backup restoration, performance, and UX) is mapped to automated tests that genuinely execute against a real isolated PostgreSQL 17 database and Chromium headless browser (desktop, tablet, mobile viewports).

### Execution Commands (Isolated Test Database Only)

```bash
# 1. Lint, TypeScript builds, code-split Vite production bundle, and all unit tests
npm run check

# 2. All PostgreSQL API integration test suites (Phases 1–6)
npm run test:integration -w @webd3/api

# 3. Complete Playwright browser E2E & business acceptance suites (Desktop, Tablet, Mobile)
npm run test:e2e -w @webd3/web

# 4. Repeatable SME concurrent load & stress benchmark (loopback test API only)
BENCH_API_URL=http://127.0.0.1:3099 CONCURRENCY=15 ITERATIONS=20 npx tsx scripts/load-benchmark.ts

# 5. Encrypted backup & disposable database restoration verification
./scripts/backup-db.ps1 -DatabaseUrl $env:TEST_DATABASE_URL -OutputDir .\tmp_dr -BackupPassphrase "<16+ chars>"
./scripts/restore-db.ps1 -EncryptedBackupPath .\tmp_dr\<artifact>.dump.enc -TargetDatabaseUrl $env:DISPOSABLE_DB_URL -BackupPassphrase "<16+ chars>"
```

---

## 2. Traceable Requirement-to-Test Coverage Matrix

| Module / Requirement | Automated Unit Tests | Automated PostgreSQL Integration Tests | Automated Playwright Browser E2E Tests | Status |
|---|---|---|---|---|
| **M1–M7: Auth, Tenant, Branch, RBAC, Masters, Customers, Transporters, Vehicles, Drivers** | `auth.test.ts`, `crypto.test.ts`, `resources.test.ts`, `security.test.ts`, `api.test.ts` | `phase1.integration.test.ts`, `phase6.security.integration.test.ts` | `phase1.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M8: Enquiry Management** | `pricing.test.ts`, `phase2.test.ts` | `phase2.integration.test.ts` | `phase2.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M9: Freight Rate Cards & Versioned Contracts** | `pricing.test.ts` (all 8 pricing methods, decimal `BigInt`, slabs, margin) | `phase2.integration.test.ts` | `phase2.spec.ts` | Verified |
| **M10: Quotation Management & PDFs** | `pricing.test.ts` | `phase2.integration.test.ts` (revisions, margin approval, duplicate conversion block, expired quotes) | `phase2.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M11: Booking & Order Management** | `pricing.test.ts` | `phase2.integration.test.ts`, `phase6.reconciliation.integration.test.ts` (10x concurrent numbering) | `phase2.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M12: Consignments & Lorry Receipts (LR/GR/Bilty)** | `pricing.test.ts` | `phase2.integration.test.ts`, `phase3.integration.test.ts` (draft-to-final LR issuance) | `phase2.spec.ts`, `phase3.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M13: Trip Planning & Vehicle Allocation (FTL & PTL)** | `operations.test.ts` | `phase3.integration.test.ts` (capacity, concurrent `FOR UPDATE` double-allocation lock, driver conflict, expired docs), `phase6.reconciliation.integration.test.ts` (10x concurrent trip numbering) | `phase3.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M14: Loading, Challan & Dispatch** | `operations.test.ts` | `phase3.integration.test.ts` (checklist gates, final LR, printable Challan/Trip Sheet/Manifest PDFs, idempotent dispatch) | `phase3.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M15: Shipment Tracking & Control Tower** | `operations.test.ts` | `phase3.integration.test.ts` (manual tracking vs authenticated GPS webhook, duplicate event prevention) | `phase3.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M16: Delivery & POD Verification** | `operations.test.ts` | `phase3.integration.test.ts` (partial/complete/failed deliveries, quantity over-delivery block, POD verification, trip completion guard) | `phase3.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M17: Incidents, Cancellations & Returns** | `operations.test.ts` | `phase3.integration.test.ts` (breakdowns, vehicle replacement, transshipment transfer, cancellation rules, return movements) | `phase3.spec.ts` | Verified |
| **M18: Trip Expense & Fuel Management** | `finance.test.ts` | `phase4.integration.test.ts` (maker-checker, fuel km/L, duplicate receipt reject, reversal), `phase6.reconciliation.integration.test.ts` | `phase4.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M19: Driver Advances & Settlements** | `finance.test.ts` | `phase4.integration.test.ts` (multiple advances, unused recoverable & insufficient reimbursable settlements), `phase6.reconciliation.integration.test.ts` | `phase4.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M20: Vehicle Hire & Vendor Settlements** | `finance.test.ts` | `phase4.integration.test.ts` (hire amendments, multi-trip vendor bill with TDS, duplicate guards), `phase6.reconciliation.integration.test.ts` | `phase4.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M21: Freight Invoicing & Tax** | `finance.test.ts` | `phase4.integration.test.ts` (consolidated invoice, credit/debit notes, duplicate billing block, PDF), `phase6.reconciliation.integration.test.ts` (10x concurrent invoicing) | `phase4.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M22: Payments, Ledger, PTL Allocation & Financial Closure** | `finance.test.ts` | `phase4.integration.test.ts` (concurrent row-locked payments, overpayments, refunds, locked periods, balanced Trial Balance), `phase6.reconciliation.integration.test.ts` (exact paise reconciliation across 11 accounts) | `phase4.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **M23: Vehicle Maintenance & Fleet Compliance** | `phase5.test.ts` | `phase5.integration.test.ts` (date/km schedules, work-order allocation block, Account `5300` posting, compliance rules, versioned renewals, expired licence block), `phase6.reconciliation.integration.test.ts` | `phase5.spec.ts` | Verified |
| **M24: DMS, Notifications, Integrations & Imports** | `phase5.test.ts`, `phase6.security.test.ts` | `phase5.integration.test.ts`, `phase6.security.integration.test.ts` (ClamAV TCP clean/infected/timeout/fail-closed quarantine/rescan, S3 SSE, signed-URL revocation) | `phase5.spec.ts` | Verified |
| **M25: Executive Dashboard & 32 Reports** | `phase5.test.ts` | `phase5.integration.test.ts` (empty tenant, known fixtures, PTL contribution, Trial Balance, formula-safe CSV/XLSX/PDF exports) | `phase5.spec.ts`, `phase6.acceptance.spec.ts` | Verified |
| **Phase 6: Security Hardening, Multi-Tenancy, Session UX & Responsive Acceptance** | `phase6.security.test.ts` (config validation, ClamAV TCP protocol, S3 SSE, log redaction) | `phase6.security.integration.test.ts` (session rotation, brute-force `429`, privilege revocation, role escalation block, mass assignment, cross-tenant & branch-boundary negative checks) | `phase6.acceptance.spec.ts` (empty company, browser reload, session expiry recovery, Booking Operator UI/API gate, full multi-branch owned+hired+PTL lifecycle, CSV download, desktop/tablet/mobile) | Verified |

---

## 3. Business Archetypes Verified in Automated Acceptance Tests

1. **Newly Registered Empty Company**: Verified via UI onboarding form (`phase6.acceptance.spec.ts` & `phase5.spec.ts`) — confirms honest empty states with zero fabricated KPIs or demo records.
2. **Multi-Branch Transport Company (`PNQ` + `MUM`)**: Verified branch switcher, branch-scoped manager isolation (`phase6.security.integration.test.ts`), and multi-branch operations (`phase6.acceptance.spec.ts`).
3. **Owned-Fleet Operator**: Verified owned vehicles, preventive maintenance schedules, odometer-based fuel efficiency, driver advances, and settlements (`phase4`, `phase5`, `phase6.acceptance.spec.ts`).
4. **Hired-Vehicle & Market-Broker Operator**: Verified transporter master, encrypted bank details, hired vehicle trip allocation, immutable `VehicleHireAgreement`, TDS-deducted `VendorBill`, and payable settlement (`phase4`, `phase6.reconciliation`, `phase6.acceptance.spec.ts`).
5. **Consolidated PTL Operator**: Verified combining multiple bookings/consignments onto a single truck, partial + complete multi-attempt delivery, consolidated invoicing, and exact penny-rounded PTL cost allocation (`WEIGHT` / `PACKAGES` / `REVENUE`) (`phase3`, `phase4`, `phase6.acceptance.spec.ts`).

---

## 4. Outstanding Manual Client & Pre-Production Acceptance Tests (UAT Checklist)

Automated tests verify engineering behavior in isolated environments, but the following manual acceptance sign-offs are required with the transport company and their Chartered Accountant before live customer cutover:

- [ ] **Chartered Accountant Statutory Sign-Off**: Review GST tax treatment configuration (GTA Forward Charge 12% vs RCM 5% vs Exempt), CGST/SGST vs IGST display formatting on generated PDF invoices, Section 194C TDS declarations/exemptions on transporter bills, financial year locking workflow, and Tally Prime `externalMappingCode` exports.
- [ ] **Transport Operations Desk UAT**: Have actual booking clerks, dispatchers, loading supervisors, and accountants walk through printed LR/GR/Bilty copies, Challans, Delivery Acknowledgements, and Freight Invoices on actual office printers.
- [ ] **Staging Infrastructure & Container Verification**: Execute `docker compose -f docker-compose.staging.yml up --build` on a Docker-enabled Linux staging host with real TLS certificates, live ClamAV virus definition updates, and private S3/MinIO bucket policies; verify `scripts/deploy-smoke.sh`.
- [ ] **Live External Provider UAT**: Test real SMTP email delivery, real SMS/WhatsApp provider delivery callbacks, real GPS tracker webhook ingestion from the client's telematics vendor, and (when scoped) NIC IRP e-invoice/e-way bill GSP integration.
- [ ] **Managed Cloud Backup & PITR Drill**: Execute a live backup and Point-in-Time Recovery restore drill on the target managed PostgreSQL instance prior to onboarding production customer data.
