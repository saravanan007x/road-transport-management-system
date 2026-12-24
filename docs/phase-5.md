# Phase 5 — Management, Compliance and Business Analytics (Modules 23–25)

Phase 5 completes the 25-module Web D3 Solutions Transportation Management System by adding preventive & corrective fleet maintenance, configurable fleet compliance management, a centralized Document Management System (DMS), a durable transactional-outbox Notification Engine, an encrypted Integration Hub with replay-protected webhooks and formula-safe CSV/XLSX imports/exports, an Executive & Role-Tailored Owner Dashboard, and a 32-report Business Analytics Center.

---

## 1. Module 23 — Vehicle Maintenance and Fleet Compliance

### Maintenance Workflows
- **Workshops** (`/api/maintenance/workshops`): Manage internal garages, authorized OEM service centers, local workshops, tyre shops, and battery dealers.
- **Preventive Maintenance Schedules** (`/api/maintenance/schedules`, `/api/maintenance/calendar`): Define schedules by elapsed calendar days (`intervalDays`), odometer distance (`intervalKm`), operating hours (`intervalHours`), or explicit due dates/odometers, with configurable lead thresholds (`warningDays`, `warningKm`). Live status (`OK`, `UPCOMING`, `DUE`, `OVERDUE`) is evaluated deterministically by `evaluateScheduleStatus()` against actual vehicle odometer/hours and current date.
- **Work Order Lifecycle** (`/api/maintenance/work-orders`):
  ```mermaid
  stateDiagram-v2
      [*] --> REQUESTED
      REQUESTED --> INSPECTED : Inspection report & estimate
      REQUESTED --> APPROVED : Approve (maker-checker enforced if enabled)
      INSPECTED --> APPROVED : Approve
      APPROVED --> IN_PROGRESS : Start repair
      APPROVED --> COMPLETED : Complete (parts, tyres, batteries, downtime)
      IN_PROGRESS --> COMPLETED : Complete (auto-rolls forward linked schedule)
      COMPLETED --> RELEASED : Verify roadworthy & unblock vehicle
  ```
- **Vehicle Allocation Integration (`apps/api/src/trips.ts`)**: Work orders with `blocksAllocation = true` mark `Vehicle.status = 'UNDER_MAINTENANCE'` and `Vehicle.maintenanceBlocked = true`. `TripsService.validateVehicleAndDriverLocked` and `dispatch` block trip creation, allocation, and dispatch whenever a vehicle has `maintenanceBlocked = true` or any open blocking work order. Releasing the work order restores `Vehicle.status = 'AVAILABLE'` only when no other blocking work orders remain.
- **Accounting Integration (Zero Double-Counting)**: `POST /api/maintenance/work-orders/:id/post-expense` posts completed maintenance costs atomically into the Phase 4 double-entry sub-ledger (`Dr 5300 Vehicle Maintenance & Repairs Expense`, optional `Dr 1400 Input Tax`, `Cr 1100/1110/2100`) using unique source reference `(sourceType='MAINTENANCE_ORDER', sourceId=wo.id, postingKey='MAINT_POST')` and sets `expensePosted = true` (subsequent attempts return `409 Conflict`).

### Fleet Compliance Rules & Verification
- **Configurable Applicability Rules** (`/api/compliance/rules`): Rules specify `documentType`, `entityScope` (`VEHICLE` / `DRIVER`), `ownershipTypes` (`OWNED`, `ATTACHED`, `HIRED`, `LEASED`, `TRANSPORTER`), `vehicleCategories`, `jurisdiction`, `mandatory`, `reminderDays`, and explicit blocking flags (`blockOnMissing`, `blockOnExpired`, `blockOnUnverified`). No statutory validity periods are hard-coded, and not every document is assumed mandatory for every ownership type or vehicle class.
- **Verification & Renewal History**: Uploading a renewed compliance copy via `POST /api/documents/:id/versions` preserves previous versions (`versionNumber` increments, prior version marked `isLatestVersion = false`) and verification audit trails. Verification explicitly distinguishes `INTERNALLY_VERIFIED` from `EXTERNALLY_VERIFIED` (manual operator-recorded reference) and `REJECTED` — never fabricating government Vahan/Sarathi verification.
- **Allocation & Dispatch Blocking**: `evaluateEntityCompliance()` executes inside `TripsService.validateVehicleAndDriverLocked` and `dispatch` for both vehicle and driver (including expired driver licences).
- **Compliance Dashboard** (`GET /api/compliance/dashboard`): Reports genuine database counts and lists of expiring documents, overdue renewals, blocked vehicles, expired driver licences, pending document verifications, and upcoming/overdue maintenance schedules.

---

## 2. Module 24 — Documents, Notifications, Integrations & Imports

### Centralized Document Vault (DMS)
- **Supported Entities**: Associates documents with `vehicle`, `driver`, `transporter`, `customer`, `trip`, `booking`, `quotation`, `consignment`, `lorryReceipt`, `delivery`, `incident`, `expense`, `vendorBill`, `invoice`, and `maintenanceWorkOrder`.
- **Search & Metadata** (`GET /api/documents/search`, `PATCH /api/documents/:id/metadata`): Filter by keyword, document type, category, reference number, linked entity IDs, branch, financial year, verification status, scan status, quarantined state, and date range.
- **Storage & Security Abstractions (`apps/api/src/storage.ts`)**:
  - `FileStorageProvider` supports `LocalFileStorage` (dev default) and `S3FileStorage` (`@aws-sdk/client-s3` when `STORAGE_PROVIDER=S3` and `S3_BUCKET` are configured).
  - Enforces 10 MB size limit, magic-byte signature validation (`PDF`, `PNG`, `JPEG`), filename traversal sanitization (`sanitizeFilename`), SHA-256 content hashing, short-lived HMAC-SHA256 signed download tokens (`POST /api/documents/:id/signed-url`, 5-minute expiry), and immutable `DocumentAccessLog` entries.
  - **Malware Scanning & Quarantine**: `scanUploadedBuffer()` integrates with an external scanner via `MALWARE_SCANNER_URL` (or test hook) and honestly records `scanStatus = NOT_SCANNED` when unconfigured. Files flagged `INFECTED` or pending mandatory scan (`company.preferences.requireMalwareScanForRelease`) are quarantined (`quarantined = true`), blocked from non-admin download (`403`), and blocked from compliance verification (`400`).
- **Retention & Archive Guards (`PATCH /api/documents/:id/archive`)**: Refuses archiving (`409 Conflict`) if `retentionUntil > now` or the document is linked to an active trip, unresolved incident, open customer invoice, or open/disputed vendor bill. Documents are archived, never destructively deleted.

### Centralized Notification Engine & Transactional Outbox
- **Event Coverage** (`apps/api/src/notifications.ts`): Operational events (`BOOKING_CREATED`, `QUOTATION_APPROVAL_PENDING`, `VEHICLE_ALLOCATED`, `TRIP_DISPATCHED`, `TRIP_DELAYED`, `DELIVERY_ATTEMPTED`, `DELIVERY_COMPLETED`, `POD_PENDING_VERIFICATION`, `TRIP_INCIDENT`, `MAINTENANCE_DUE`, `COMPLIANCE_EXPIRY`) and financial events (`EXPENSE_APPROVED`, `DRIVER_ADVANCE_OUTSTANDING`, `INVOICE_OVERDUE`, `VENDOR_SETTLEMENT_PENDING`, `PAYMENT_APPROVAL_PENDING`, `RECONCILIATION_UNRESOLVED`).
- **Preferences, Consent & Deduplication**: Respects user channel opt-ins, explicit consent flags (`consentEmail`, `consentSms`, `consentWhatsapp`), muted events, branch scope, and database unique constraints on `(companyId, userId, dedupKey)` and `(companyId, channel, dedupKey)`.
- **Durable Outbox Processing**: `NotificationOutbox` tracks `QUEUED`, `SUBMITTED`, `DELIVERED`, `FAILED`, `DEAD_LETTER`, and `MANUALLY_RECORDED` states with exponential backoff retries (`1m`, `4m`, `16m`). External deliveries succeed **only** when a real SMTP or provider HTTP endpoint confirms acceptance; unconfigured providers fail honestly and move to `DEAD_LETTER` after `maxAttempts`.

### Integration Hub & CSV/Spreadsheet Imports
- **Integration Configs (`/api/integrations`)**: Covers `GPS`, `MAPPING`, `EMAIL`, `SMS`, `WHATSAPP`, `ACCOUNTING`, `OBJECT_STORAGE`, `BANK_PAYMENT`, `E_INVOICE`, `E_WAY_BILL`, and `MALWARE_SCANNER`. Credentials are encrypted at rest with AES-256-GCM (`crypto.ts`) and never returned in API responses or logs. `POST /api/integrations/:id/test` executes genuine connectivity tests (SMTP `verify()`, S3 `HeadBucketCommand`, or HTTP `HEAD`) and reports `UNCONFIGURED`, `HEALTHY`, or `FAILED` honestly.
- **Inbound Webhooks (`/api/integrations/webhooks/:provider`)**: Enforces SHA-256 `x-webhook-secret`, ±5 minute `x-webhook-timestamp` replay window, per-provider sliding-window rate limiting (`429`), and DB-enforced unique `(companyId, provider, externalEventId)` replay rejection (`409`).
- **Safe CSV/XLSX Import & Export (`apps/api/src/spreadsheet.ts`, `/api/imports`)**:
  - Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) across all CSV and native OOXML `.xlsx` exports.
  - Supports template downloads, dry-run validation preview, row-level errors, duplicate detection, and transactional application for `CUSTOMERS`, `TRANSPORTERS`, `VEHICLES`, `DRIVERS`, `MASTERS`, `RATE_CARDS`, and approval-gated balanced `OPENING_BALANCES` journals.

---

## 3. Module 25 — Owner Dashboard, KPI Formulas & 32-Report Engine

### Documented KPI Calculation Formulas (`GET /api/analytics/dashboard`)

| KPI | Formula & Source Records | Date Basis & Exclusions |
|---|---|---|
| **Enquiry Conversion Rate** | `convertedEnquiries / eligibleEnquiries * 100` (`Enquiry`) | `enquiryDate` in window; excludes `CANCELLED` enquiries; `null` when eligible = 0 |
| **Fleet Utilization %** | `utilizedVehicleDays / availableVehicleDays * 100` where `availableVehicleDays = max(0, activeVehicles * periodDays - maintenanceDowntimeDays)` (`Vehicle`, `Trip`, `MaintenanceWorkOrder`) | Overlapping non-cancelled trip durations within period, capped per vehicle at `periodDays`; `null` when `availableVehicleDays = 0` |
| **On-Time Delivery %** | `onTimeCount / evaluatedCount * 100` where `actualDeliveredAt <= plannedDeliveryAt` (`DeliveryRecord`, `Booking.expectedDeliveryDate` / `Trip.plannedArrivalAt`) | Complete/Partial deliveries with BOTH timestamps present; records missing either timestamp are excluded and explicitly disclosed (`excludedMissingTimestampCount`) |
| **Invoiced Revenue (Pre-Tax)** | Sum of finalized `TAX_INVOICE` + `DEBIT_NOTE` minus `CREDIT_NOTE` `taxableAmount` (`FreightInvoice`) | `invoiceDate` in window; excludes `DRAFT`, `CANCELLED`, `PRO_FORMA`, and pass-through GST; strictly separate from `cashCollected` |
| **Cash Collected** | Sum of non-bounced `RECEIPT` `PaymentTransaction.amount` | `paymentDate` in window; strictly separate from invoiced revenue |
| **Trip Contribution** | `invoicedPreTaxRevenue - approvedDirectExpenses (pre-tax) - approvedHireCosts` | Explicitly excludes corporate overheads and unallocated fleet maintenance; never presented as company net profit |

- **Role Views & Redaction**: Supports `OWNER`, `BRANCH`, `TRANSPORT`, `MAINTENANCE`, `FINANCE`, and `AUDITOR` views. Financial KPIs, revenue/cost charts, receivables aging, and financial reports are redacted (`canViewFinancial: false`, `kpis.financial: null`, HTTP `403` on financial reports) unless the actor holds `analytics.financial` or `finance.reports`.
- **Honest Empty State**: Newly onboarded companies receive `isEmptyWorkspace: true` and `null` ratios rather than synthetic trends or demo numbers.

### 32-Report Catalog (`GET /api/reports/:reportKey`, `/export?format=csv|xlsx|pdf`)
1. **Sales & Bookings (6)**: `sales_enquiries`, `quotation_conversion`, `booking_register`, `customer_freight`, `consignment_register`, `lorry_receipt_register`.
2. **Transportation Operations (9)**: `route_performance`, `trip_register`, `vehicle_allocation`, `driver_performance`, `dispatch_report`, `shipment_tracking`, `delivery_performance`, `pending_pod`, `incident_return`.
3. **Fleet & Compliance (4)**: `trip_expenses`, `fuel_efficiency`, `vehicle_maintenance`, `fleet_compliance`.
4. **Finance & Ledger (8)**: `customer_invoices`, `vendor_bills`, `receivables_aging`, `payables_aging`, `driver_advances`, `driver_settlements`, `cash_bank_register`, `trial_balance`.
5. **Profitability & Branch (5)**: `trip_profitability`, `customer_contribution` (reusing Phase 4 penny-exact `allocatePtlCosts` with unallocated-cost & unclosed-trip disclosures), `route_contribution`, `vehicle_operating_cost`, `branch_performance`.

---

## 4. Schema Migration, Monitoring & Permissions

- **Non-Destructive Migration**: `apps/api/prisma/migrations/20261224290000_phase5_management_compliance_analytics/migration.sql` adds 14 models (`Workshop`, `MaintenanceSchedule`, `MaintenanceWorkOrder`, `MaintenancePartItem`, `ComplianceRule`, `DocumentAccessLog`, `NotificationTemplate`, `NotificationRule`, `NotificationPreference`, `InAppNotification`, `NotificationOutbox`, `IntegrationConfig`, `IntegrationEventLog`, `ImportJob`) plus non-destructive fields on `Vehicle` and `Document`.
- **Structured Logging & Health**: `apps/api/src/logger.ts` adds JSON request logging with automatic secret/PII redaction (`redactSensitive`) and `GET /api/health`.
- **New Permissions & Role**: Added `maintenance.*`, `compliance.*`, `documents.manage/archive/quarantine`, `notifications.*`, `integrations.*`, `imports.*`, `analytics.read/financial`, `reports.read/export`, and the **Fleet Maintenance** system role.

---

## 5. Verification Commands

```powershell
# Lint, API/Web TS builds, Vite production build, and 54 unit tests (Phases 1–5)
npm run check

# Real PostgreSQL integration tests (19 tests across Phases 1–5) against isolated TEST_DATABASE_URL
npm run test:integration -w @webd3/api

# Playwright browser E2E tests (15 active tests across desktop, tablet, mobile for Phases 1–5)
npm run test:e2e -w @webd3/web
```
