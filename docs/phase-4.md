# Phase 4 — Finance and Accounting (Modules 18–22)

Phase 4 extends the Web D3 Solutions Transportation Management System with an auditable, double-entry transportation finance subsystem for Indian road transport businesses operating owned, attached, hired market, and third-party transporter vehicles. All monetary arithmetic uses fixed-point `BigInt` micro-units (`toMicros` / `formatMoney` / `pctOf` in `apps/api/src/pricing.ts`, half-up rounding to 2 decimal places) and atomic PostgreSQL transactions.

---

## 1. Finance Business Workflows (Modules 18–22)

### Module 18 — Trip Expense and Fuel Management
- **Purpose**: Record estimated (pre-departure) and actual (in-transit / post-trip) trip costs across configurable categories (`DIESEL`, `PETROL`, `CNG`, `TOLL`, `FASTAG`, `LOADING_UNLOADING`, `PARKING`, `DRIVER_ALLOWANCE`, `PERMIT`, `VEHICLE_REPAIR`, `ROUTE_EXPENSE`, `WEIGHBRIDGE`, `MISC`).
- **Payment Sources**: Distinguishes `DRIVER`, `COMPANY_CASH`, `COMPANY_BANK`, `FUEL_CARD`, and `VENDOR` so expenses are never double-counted with driver advances or vendor bills.
- **Fuel Efficiency**: Computed in `GET /api/expenses/fuel-report` strictly from consecutive approved fuel entries with valid increasing `odometerReading` deltas and positive `quantity`. Returns `kmPerLitre: null` with `insufficientData: true` when odometer or quantity data is incomplete (never fabricated).
- **Controls**: Company-scoped duplicate receipt check (`receiptRef`), idempotency key support, optional maker-checker approval enforcement (`company.preferences.enforceMakerChecker`), rejection with reason, and auditable reversal (`POST /api/expenses/:id/reverse`) that posts an exact mirror journal entry and restores cash/bank balances.

### Module 19 — Driver Advance and Settlement Management
- **Non-Double-Counting Architecture**: Disbursing a driver advance debits **Driver Advances Receivable (`1300`)** (an Asset), NOT an operating expense. Only approved Module 18 expenses with `paidBy = DRIVER` are recognized as operating expenses (cr. `1300`).
- **Lifecycle**: `REQUESTED` → `APPROVED` (or `REJECTED`) → `DISBURSED` (supports multiple advances per trip and `Idempotency-Key` protection).
- **Settlement Reconciliation**: `POST /api/driver-settlements` aggregates all `DISBURSED` advances for a trip against all `APPROVED` driver-paid Module 18 expenses:
  - `netBalance > 0` → **Recoverable from driver** (settled via `CASH_RETURNED` or `ADJUSTMENT`).
  - `netBalance < 0` → **Reimbursable to driver** (settled via `REIMBURSEMENT_PAID` after approval, supporting partial and multiple payments).
- **Documents**: Printable **Driver Advance Voucher** (`GET /api/driver-advances/:id/pdf`) and **Driver Settlement Statement** (`GET /api/driver-settlements/:id/pdf`).
- Operational trip completion (`trip.status = COMPLETED`) never auto-settles driver balances.

### Module 20 — Vehicle Hire and Vendor Settlement Management
- **Immutable Hire Agreements**: `VehicleHireAgreement` snapshots the agreed purchase rate card/contract (`rateSnapshot` JSON), base hire, additional stop charges, detention, extra charges, discounts, and approved deductions per trip. Master rate-card edits never alter historical agreements; authorized amendments record an append-only history log (`amendmentHistory`).
- **Multi-Trip Vendor Bills**: `VendorBill` + `VendorBillLine` allow one transporter invoice to span multiple trips and hire agreements, with configured tax rate and optional TDS withholding percentage (`tdsRatePct`).
- **Safeguards**: Unique `(companyId, transporterId, vendorInvoiceNumber)` prevents duplicate vendor invoices (`409 Conflict`); active non-cancelled `VendorBillLine` check on `hireAgreementId` prevents billing the same hire agreement twice (`409 Conflict`).
- **Aging & Documents**: `GET /api/vendor-bills/aging` provides payables aging buckets (`Current`, `1–30`, `31–60`, `61–90`, `90+` days) and `GET /api/vendor-bills/:id/pdf` renders printable Transporter Settlement Statements.

### Module 21 — Freight Invoicing and Tax Management
- **Document Types**: `TAX_INVOICE`, `PRO_FORMA`, `CREDIT_NOTE`, `DEBIT_NOTE` with atomic company/branch/financial-year numbering (`DocumentSequence`).
- **Billing Scopes**: `BOOKING`, `CONSIGNMENT`, `TRIP`, and `CONSOLIDATED` periodic customer invoices. Duplicate invoicing of an already-billed `bookingId` or `consignmentId` (outside `PRO_FORMA` or cancelled invoices) is blocked with `409 Conflict`.
- **Configurable Billing Policy**: `company.preferences.invoiceBillingPolicy` enforces whether `TAX_INVOICE` creation is allowed `BEFORE_DISPATCH`, `AFTER_DISPATCH`, `AFTER_DELIVERY`, or `AFTER_POD`.
- **Explicit Tax Configuration (No Hard-Coded GST)**: Every invoice records `taxTreatment` (`FORWARD_CHARGE`, `REVERSE_CHARGE`, `EXEMPT`, `NIL_RATED`, `NON_GST`), `taxRatePct`, `sacCode`, `placeOfSupply`, `supplierGstin`, `customerGstin`, and an immutable `taxSnapshot`. Under `REVERSE_CHARGE`, `EXEMPT`, `NIL_RATED`, and `NON_GST`, supplier-collected tax on the invoice total is strictly `0.00` while RCM basis is recorded explicitly in the snapshot.
- **Freight Modes**: Preserves `PAID`, `TO_PAY`, and `TO_BE_BILLED` labels without equating `PAID` to cash receipt — receivable balances decrease only through Module 22 customer receipts or finalized credit notes.
- **PDF & E-Invoicing Boundary**: `GET /api/invoices/:id/pdf` generates a company-branded Freight Invoice PDF with explicit `E-Invoice: PENDING_INTEGRATION` status. No IRN, NIC acknowledgement number, or QR code is ever fabricated offline.

### Module 22 — Payments, Receivables, Payables, Ledger & Trip Profitability
- **Payments & Allocations**: Manages `RECEIPT` (customer), `PAYMENT` (transporter), and `REFUND` transactions across configured `CashBankAccount`s. Supports full payments, partial payments, multi-invoice/multi-bill allocations, unapplied advances/overpayments, and separate payment clearance states (`RECORDED`, `CLEARED`, `BOUNCED`, `CANCELLED`).
- **Concurrency Safety**: Payment allocation acquires PostgreSQL row-level locks (`SELECT id FROM "FreightInvoice" ... FOR UPDATE` / `"VendorBill" ... FOR UPDATE`) inside an atomic transaction so concurrent allocations against the same balance cannot over-allocate.
- **Real Credit-Limit Enforcement**: Module 11 (`POST /api/bookings`) now queries live open `FreightInvoice.balanceAmount` for the customer against `customer.creditLimit` (replacing the Phase 2 placeholder).
- **Double-Entry Sub-Ledger**: Lightweight balanced sub-ledger (`LedgerAccount`, `FinancialPeriod`, `JournalEntry`, `JournalLine`) with `externalMappingCode` for future Tally/accounting export. Every posting enforces `sum(debit) == sum(credit)`, unique `idempotencyKey`, and unlocked `FinancialPeriod` checks.
- **Trip Financial Summary & PTL Allocation**: `GET /api/finance/trips/:tripId/summary?method=WEIGHT|PACKAGES|REVENUE` separately displays estimated vs invoiced pre-tax revenue, collected receipts, approved direct expenses, hired-vehicle cost, driver advances & settlements, transporter payments, net trip contribution, contribution margin %, and penny-exact PTL cost allocation across consignments (rounding remainder deterministically assigned to the largest share). `POST /api/finance/trips/:tripId/close` executes controlled financial closure independent of operational completion and POD status.

---

## 2. Status Transition Diagrams

### Trip Expense Lifecycle
```mermaid
stateDiagram-v2
    [*] --> SUBMITTED
    SUBMITTED --> APPROVED : Approve (maker-checker enforced if enabled)
    SUBMITTED --> REJECTED : Reject with reason
    APPROVED --> REVERSED : Reverse (posts mirror journal + restores cash)
```

### Driver Advance & Settlement Lifecycle
```mermaid
stateDiagram-v2
    [*] --> REQUESTED
    REQUESTED --> APPROVED : Finance approval
    REQUESTED --> REJECTED : Reject
    APPROVED --> DISBURSED : Disburse (Dr 1300 / Cr Cash-Bank)
```

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> APPROVED : Approve reconciliation
    APPROVED --> PARTIALLY_SETTLED : Partial cash return / reimbursement
    APPROVED --> SETTLED : Full cash return / reimbursement (or zero net)
    PARTIALLY_SETTLED --> SETTLED : Final balance settled
```

### Vendor Bill Lifecycle
```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> APPROVED : Approve (Dr 5200 + Tax / Cr 2100 + TDS 2300)
    DRAFT --> DISPUTED : Flag dispute
    DISPUTED --> APPROVED : Resolve & approve
    APPROVED --> PARTIALLY_PAID : Partial vendor payment
    APPROVED --> PAID : Full vendor payment
    PARTIALLY_PAID --> PAID : Final vendor payment
    DRAFT --> CANCELLED : Cancel
```

### Freight Invoice Lifecycle
```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> FINALIZED : Finalize (Dr 1200 / Cr 4100 + Output Tax 2200)
    FINALIZED --> PARTIALLY_PAID : Partial receipt / Credit Note
    FINALIZED --> PAID : Full receipt / Credit Note
    PARTIALLY_PAID --> PAID : Balance cleared
    DRAFT --> CANCELLED : Cancel
    FINALIZED --> CANCELLED : Cancel (only if paidAmount == 0, posts reversal journal)
```

---

## 3. Double-Entry Chart of Accounts & Posting Rules

Default company accounts (auto-provisioned per tenant in `ensureDefaultAccounts`, customizable via `/api/ledger/accounts` with `externalMappingCode` for Tally/ERP export):

| Code | Account Name | Type | System Role |
|---|---|---|---|
| `1100` | Cash in Hand | `ASSET` | `CASH` |
| `1110` | Bank Accounts | `ASSET` | `BANK` |
| `1200` | Trade Receivables (Customers) | `ASSET` | `RECEIVABLE` |
| `1300` | Driver Advances Receivable | `ASSET` | `DRIVER_ADVANCE` |
| `1400` | Input Tax Credit / GST Input | `ASSET` | `INPUT_TAX` |
| `2100` | Transporter Payables (Vendors) | `LIABILITY` | `PAYABLE` |
| `2200` | Output Tax Payable | `LIABILITY` | `OUTPUT_TAX` |
| `2300` | TDS / Withholding Tax Payable | `LIABILITY` | `TDS_PAYABLE` |
| `4100` | Freight Revenue | `INCOME` | `FREIGHT_REVENUE` |
| `5100` | Trip Operating Expenses (Fuel, Toll, Route) | `EXPENSE` | `TRIP_EXPENSE` |
| `5200` | Vehicle Hire & Transporter Costs | `EXPENSE` | `VEHICLE_HIRE_EXPENSE` |

### Core Posting Matrix (Every Entry Balanced: `Dr == Cr`)

| Financial Event | Debit Account(s) | Credit Account(s) |
|---|---|---|
| **Expense Approved (Company Cash/Bank/Card)** | `5100` Trip Operating Expenses (pre-tax) + `1400` Input Tax (if any) | `1100` Cash or `1110` Bank |
| **Expense Approved (Paid by Driver)** | `5100` Trip Operating Expenses | `1300` Driver Advances Receivable |
| **Expense Approved (Vendor Credit)** | `5100` Trip Operating Expenses | `2100` Transporter Payables |
| **Expense Reversed** | Exact mirror of original journal entry | Exact mirror of original journal entry |
| **Driver Advance Disbursed** | `1300` Driver Advances Receivable | `1100` Cash or `1110` Bank |
| **Driver Cash Returned (Settlement)** | `1100` Cash or `1110` Bank | `1300` Driver Advances Receivable |
| **Driver Reimbursement Paid (Settlement)** | `1300` Driver Advances Receivable | `1100` Cash or `1110` Bank |
| **Vendor Bill Approved** | `5200` Vehicle Hire Expense (subtotal) + `1400` Input Tax (if any) | `2100` Transporter Payables (net payable) + `2300` TDS Payable (if any) |
| **Freight Tax Invoice / Debit Note Finalized** | `1200` Trade Receivables (total) | `4100` Freight Revenue (taxable) + `2200` Output Tax (Forward Charge only) |
| **Credit Note Finalized** | `4100` Freight Revenue + `2200` Output Tax | `1200` Trade Receivables |
| **Customer Receipt Recorded** | `1100` Cash or `1110` Bank | `1200` Trade Receivables |
| **Customer Refund Recorded** | `1200` Trade Receivables | `1100` Cash or `1110` Bank |
| **Vendor Payment Recorded** | `2100` Transporter Payables | `1100` Cash or `1110` Bank |

> **Accounting Scope Boundary**: This ledger is a lightweight **transportation finance sub-ledger** designed for operational reconciliation (receivables, payables, driver advances, trip contribution, and balanced trial balances). It is **not** a complete statutory accounting ERP (no fixed-asset depreciation schedules, payroll, statutory GST return filing GSTR-1/3B, or income-tax computation). Use `LedgerAccount.externalMappingCode` and `GET /api/ledger/journals` / `GET /api/ledger/trial-balance` to map postings into Tally Prime, Zoho Books, or another statutory accounting suite.

---

## 4. Worked Reconciliation Example (Verified by Integration Tests)

Consider a consolidated PTL trip (`trip1`, carrying Booking 1 at 600 kg / INR 30,000 and Booking 2 at 400 kg / INR 20,000):

1. **Driver Advances (Module 19)**: Two advances disbursed (`INR 5,000` + `INR 3,000` = `INR 8,000`): `Dr 1300 8,000 / Cr 1100 8,000`.
2. **Approved Expenses (Module 18)**:
   - Diesel paid by Driver: `60L @ 90 = INR 5,400` → `Dr 5100 5,400 / Cr 1300 5,400`.
   - Diesel paid by Company Cash: `80L @ 90 = INR 7,200` → `Dr 5100 7,200 / Cr 1100 7,200`.
   - Toll (`INR 500`) approved then reversed → net `0.00`.
   - Parking (`INR 100`) paid by Company Cash → `Dr 5100 100 / Cr 1100 100`.
   - **Total Approved Direct Expenses** = `5,400 + 7,200 + 100` = **`INR 12,700.00`** (Driver advances are NOT double-counted!).
3. **Driver Settlement (Module 19)**: `Advances (8,000) - Driver-paid Expenses (5,400)` = **`+INR 2,600.00` recoverable**. Driver returns `INR 2,600` cash (`Dr 1100 2,600 / Cr 1300 2,600`) → `1300` balance = `0.00`, Settlement = `SETTLED`.
4. **Consolidated Invoice + Credit Note (Module 21)**:
   - Tax Invoice (Forward Charge 12%): Taxable `INR 50,000`, Tax `INR 6,000`, Total `INR 56,000`.
   - Credit Note (Rate Rebate): `INR 6,000` (0% tax) → Net Invoice Balance = `INR 50,000`.
5. **Customer Receipt (Module 22)**: `INR 50,000` allocated to invoice → Invoice `PAID`, Balance `0.00`.
6. **Trip Financial Summary & PTL Cost Allocation (`method=WEIGHT`)**:
   - Invoiced Pre-Tax Revenue = `INR 50,000.00` (excludes pass-through tax).
   - Direct Approved Expenses = `INR 12,700.00`.
   - PTL Cost Allocation (600 kg / 400 kg = 60% / 40%):
     - Consignment 1: `INR 7,620.00`
     - Consignment 2: `INR 5,080.00`
     - Sum = `INR 12,700.00` (penny-exact reconciliation).
   - Trial Balance: `sum(debits) === sum(credits)` (`isBalanced: true`).

---

## 5. Prisma Schema Extensions

Non-destructive migration `apps/api/prisma/migrations/20261224230000_phase4_finance_accounting/migration.sql` adds 14 models and extends `Trip` (`financialClosedAt`, `financialClosedById`, `financialClosureNotes`, `ptlAllocationMethod`) and `Document` (`expenseId`, `vendorBillId`):
- `CashBankAccount`, `LedgerAccount`, `FinancialPeriod`, `JournalEntry`, `JournalLine`
- `TripExpense`, `DriverAdvance`, `DriverSettlement`, `DriverSettlementTransaction`
- `VehicleHireAgreement`, `VendorBill`, `VendorBillLine`
- `FreightInvoice`, `FreightInvoiceLine`, `PaymentTransaction`, `PaymentAllocation`

---

## 6. API Endpoints

| Module | Endpoint | Methods | Purpose |
|---|---|---|---|
| **18. Expenses & Fuel** | `/api/expenses`, `/api/expenses/:id` | `GET`, `POST` | List/filter & record estimated/actual trip expenses & fuel fills |
| | `/api/expenses/:id/approve`, `/reject`, `/reverse` | `PATCH`, `POST` | Maker-checker approval, rejection, and mirror-journal reversal |
| | `/api/expenses/fuel-report`, `/trip-summary/:tripId` | `GET` | Fuel efficiency report & estimated vs actual trip expense summary |
| **19. Driver Finance** | `/api/driver-advances`, `/:id/approve`, `/:id/disburse`, `/:id/pdf` | `GET`, `POST`, `PATCH` | Request, approve, idempotently disburse advances & print voucher PDF |
| | `/api/driver-settlements`, `/:id/approve`, `/:id/transactions`, `/:id/pdf` | `GET`, `POST`, `PATCH` | Prepare reconciliation, approve, settle cash/reimbursements & print PDF |
| **20. Vendor Finance** | `/api/vehicle-hire`, `/:id/amend`, `/:id/approve` | `GET`, `POST`, `PATCH` | Immutable trip hire agreements, versioned amendments & approval |
| | `/api/vendor-bills`, `/:id/approve`, `/:id/dispute`, `/aging`, `/:id/pdf` | `GET`, `POST`, `PATCH` | Multi-trip vendor bills, TDS, dispute/approval, payables aging & PDF |
| **21. Invoicing & Tax** | `/api/invoices`, `/:id`, `/:id/finalize`, `/:id/cancel`, `/:id/pdf` | `GET`, `POST`, `PATCH` | Tax/Pro Forma invoices, Credit/Debit notes, finalization, cancel & PDF |
| **22. Payments & Reports** | `/api/payments`, `/:id/allocate`, `/:id/clearance`, `/:id/pdf` | `GET`, `POST`, `PATCH` | Receipts, vendor payments, refunds, row-locked allocations & voucher PDF |
| | `/api/finance/receivables/aging`, `/statements/customer/:id` | `GET` | Receivables aging buckets & customer ledger statements |
| | `/api/finance/trips/:tripId/summary`, `/trips/:tripId/close` | `GET`, `POST` | Trip Financial Summary, PTL cost allocation & Trip Financial Closure |
| **Ledger & Periods** | `/api/ledger/accounts`, `/cash-bank`, `/periods`, `/periods/:id/lock`, `/journals`, `/trial-balance` | `GET`, `POST`, `PATCH` | Chart of Accounts, Cash/Bank registers, period locks, journals & trial balance |

---

## 7. Permission Matrix & Maker-Checker Policy

New system roles seeded alongside existing Phase 1–3 roles:
- **Finance Manager**: Full read/write/approve/finalize/reverse/period-lock/financial-close across Modules 18–22 plus confidential rate/profitability access.
- **Accountant**: Full finance operations, invoicing, payments, ledger, and reports (without system role management).
- **Billing Operator**: Create/edit draft invoices and credit/debit notes (`invoices.read`, `invoices.write`) and read bookings/consignments/customers — **cannot** finalize invoices, view confidential purchase rates, or access bank/ledger controls.
- **Cashier**: Record customer receipts, vendor payments, and disburse approved driver advances (`payments.read`, `payments.write`, `advances.read`, `advances.disburse`, `accounts.read`).
- **Expense Approver**: Inspect and approve/reject trip expenses and fuel entries (`expenses.read`, `expenses.approve`).
- **Auditor**: Strictly read-only access across finance modules, ledger journals, trial balance, and audit logs (all mutations return `403 Forbidden`).

**Maker-Checker**: When `company.preferences.enforceMakerChecker === true`, `assertMakerChecker` blocks the creator (`createdById`) from approving/finalizing their own expense, driver advance, driver settlement, hire agreement, vendor bill, or invoice (`403 Forbidden`).

---

## 8. Statutory Tax & Compliance Disclaimers (Accountant Review Required)

Before deploying to production for Indian road transport (GTA / Non-GTA) operations, a qualified Chartered Accountant (CA) must review and configure:
1. **GTA Tax Regime Election**: Whether the company operates under Forward Charge (e.g., 5% without ITC or 12% with ITC per current CBIC notifications) or Reverse Charge Mechanism (`REVERSE_CHARGE`), and configure per-customer/per-service tax treatments accordingly. The software never hard-codes GST rates.
2. **CGST / SGST vs IGST Split**: Place-of-supply and supplier/recipient state GSTINs are captured on every invoice (`taxSnapshot`); verify statutory CGST/SGST vs IGST presentation rules with your tax advisor.
3. **TDS Under Section 194C**: Vendor bill `tdsRatePct` is explicitly operator-configured (e.g., 1% for individuals/HUFs, 2% for companies, or 0% with valid Form 194C(6) declaration for small transporters owning ≤10 goods carriages). No statutory exemption or penalty is auto-assumed.
4. **E-Invoicing (IRP / IRN) & E-Way Bill**: Only integration hooks and reference fields exist; connect an authorized GSP/NIC API provider before treating invoices as IRN-registered.

---

## 9. Verification Commands

```powershell
# Lint, API/Web TypeScript builds, Vite production build, and unit tests (49 tests)
npm run check

# Real PostgreSQL integration tests (Phases 1–4, 16 suites) against isolated TEST_DATABASE_URL
npm run test:integration -w @webd3/api

# Playwright browser E2E tests (Phases 1–4 across desktop, tablet, mobile)
npm run test:e2e -w @webd3/web

# Optional demo workspace (non-production DB ONLY; refuses if NODE_ENV=production)
$env:ALLOW_DEMO_SEED='true'; $env:DEMO_OWNER_PASSWORD='<12+ chars>'; npm run seed:demo -w @webd3/api
```
