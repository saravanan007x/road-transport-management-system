# Web D3 Solutions Transport ERP — Complete User Guide

This end-to-end guide walks transport business owners, branch managers, booking operators, dispatchers, fleet maintenance staff, and finance teams through daily workflows across all 25 modules.

---

## 1. Initial Company Setup & Master Data (Phase 1)

1. **Company Onboarding**: On a fresh workspace, click **Create company**, enter your registered business name, address, phone, email, optional GSTIN, owner name/email, and a 12+ character password, then sign in.
2. **Company Preferences (`Settings`)**: Verify financial year start month (default `4` for April–March Indian FY), currency (`INR`), and timezone (`Asia/Kolkata`).
3. **Branches (`Branches`)**: Create your head office and operational hubs (e.g., `PNQ` Pune HQ, `MUM` Mumbai Hub, `BLR` Bengaluru Hub). Document sequences (`ENQ`, `LR`, `TRP`, `INV`, `MWO`) can scope per branch and financial year.
4. **Access Control (`Access control`)**: Create team members under **Settings → Team members** and assign system roles (`Owner`, `Branch Manager`, `Transport Manager`, `Dispatcher`, `Loading Supervisor`, `Tracking Operator`, `Delivery Verifier`, `Booking Operator`, `Finance Manager`, `Accountant`, `Billing Operator`, `Cashier`, `Expense Approver`, `Fleet Maintenance`, `Auditor`) and authorized branches.
5. **Master Data (`Master data`)**: Configure vehicle types, body types, goods categories, packaging types, cities, routes, payment terms, expense categories, and tax profiles — or bulk import them via **Data Import**.
6. **Customers & Transporters (`Customers`, `Transporters`)**: Register shippers with GSTIN, credit limits, credit days, contacts, and addresses; register market fleet owners/transporters (bank payment details are encrypted at rest and visible only to users with `transporters.payment`).
7. **Fleet Vehicles & Drivers (`Vehicles`, `Drivers`)**: Register owned, attached, hired, and leased trucks with load capacity (kg) and current odometer, and register drivers with driving licence numbers and expiry dates. Upload RC, Insurance, Fitness, Permit, PUC, and licence copies from each record's **Documents** drawer.

---

## 2. Enquiry to Lorry Receipt Workflow (Phase 2)

1. **Enquiries (`Enquiries`)**: Record incoming phone, email, WhatsApp, or walk-in freight requests with pickup/delivery addresses, service type, FTL/PTL classification, multi-item cargo weights/packages, and follow-up dates.
2. **Rate Cards & Freight Contracts (`Rate Cards`, `Freight Contracts`)**: Maintain separate **Selling** (customer) and **Purchase** (confidential transporter) rate cards across 8 pricing methods (fixed trip, per-km, per-kg, per-tonne, per-package, vehicle-based, distance/weight slabs) with minimum freight, detention, loading/unloading, fuel surcharge, and versioned contracts.
3. **Quotations (`Quotations`)**: Convert an enquiry (or create directly) into a quotation. The pricing engine calculates customer revenue and—for users with `quotations.margin`—estimated transporter cost and gross profit. Quotations below configured margin thresholds route through **Pending Approval**. Download branded Quotation PDFs, record external share logs, revise versions cleanly, and mark accepted quotations **Convert to Booking**.
4. **Bookings (`Bookings`)**: Confirm bookings (credit-limit checks evaluate live open customer receivables). Confirmed bookings appear automatically in the dispatch planning queue.
5. **Consignments & Lorry Receipts (`Consignments`, `Lorry Receipts`)**: Create one or more consignments per booking with consignor/consignee details, invoice & e-way bill references, and freight payment mode (`PAID`, `TO_PAY`, `TO_BE_BILLED`). Prepare Draft LRs (using configured `LR`, `GR`, or `Bilty` terminology); draft LRs stay clearly marked `DRAFT` / `AWAITING_VEHICLE_ALLOCATION` until a real vehicle and driver are allocated.

---

## 3. Trip Planning, Dispatch, Tracking & Delivery (Phase 3)

1. **Trip Planning & Vehicle Allocation (`Trip Planning`, `Vehicle Allocation`)**: Select one or more unallocated consignments (FTL or multi-customer consolidated PTL), assign an available compliant vehicle and driver (the backend enforces row locks, capacity limits, maintenance blocks, compliance rules, and non-overlapping schedules), and link hired rate references for third-party trucks.
2. **Loading, Checklist & Dispatch (`Loading and Dispatch`)**: Record actual loaded packages/weights, shortages/damages, seal numbers, and vehicle inspection results; complete mandatory pre-dispatch checklist items; click **Issue Final LRs** to bind vehicle/driver details into issued LRs; generate printable **Transport Challan**, **Trip Sheet**, **Loading Manifest**, and **Delivery Manifest** PDFs; then **Dispatch Trip** with actual departure odometer.
3. **Shipment Tracking Control Tower (`Shipment Tracking`)**: Monitor active trips, delayed trips, and exceptions. Record manual driver/telephone check-in updates (explicitly tagged non-GPS) or ingest authenticated GPS provider webhooks.
4. **Delivery & Proof of Delivery (`Delivery Management`, `Proof of Delivery`)**: Confirm complete, partial, failed, damaged, or refused deliveries per consignment leg with backend quantity reconciliation. Upload signed LR / POD scans, review/verify or reject/resubmit PODs, print **Delivery Acknowledgements**, and click **Complete Trip** once all cargo obligations are resolved.
5. **Incidents & Returns (`Incidents and Returns`)**: Log breakdowns, delays, shortages, or consignee refusals; execute controlled vehicle replacement, driver reassignment, transshipment transfer, or approved **Return Movements** without losing original LR or movement history.

---

## 4. Finance, Settlements & Trip Profitability (Phase 4)

1. **Cash & Bank Setup (`Cash and Bank`)**: Create company cash registers and bank accounts, review the double-entry Chart of Accounts (with `externalMappingCode` for Tally mapping), and configure Financial Periods (lock closed periods to prevent backdated postings).
2. **Trip Expenses & Fuel (`Trip Expenses`, `Fuel Management`)**: Record pre-departure estimates and actual diesel, toll, FASTag, loading, repair, and route expenses by payment source (`DRIVER`, `COMPANY_CASH`, `COMPANY_BANK`, `FUEL_CARD`, `VENDOR`). Approve expenses (maker-checker enforced when enabled); reverse mistakes via auditable mirror journals. Fuel efficiency (`km/L`) is reported automatically when verified odometer intervals exist.
3. **Driver Advances & Settlements (`Driver Advances`, `Driver Settlements`)**: Request, approve, and disburse trip advances (tracked as Asset `1300`, never double-counted as trip expense). After the trip, prepare a **Driver Settlement** reconciling disbursed advances against approved driver-paid expenses, and record returned cash or reimbursement payouts with printable vouchers.
4. **Vehicle Hire & Vendor Bills (`Vehicle Hire`, `Vendor Bills`)**: Lock immutable trip hire agreements (preserving original purchase rates and amendment logs), record multi-trip transporter vendor bills with tax and configured Section 194C TDS, prevent duplicate invoices, and view **Payables** aging.
5. **Freight Invoicing & Credit/Debit Notes (`Freight Invoices`, `Credit and Debit Notes`)**: Issue Tax Invoices, Pro Forma Invoices, Credit Notes, or Debit Notes at booking, consignment, trip, or consolidated customer scope with explicit tax treatment (`FORWARD_CHARGE`, `REVERSE_CHARGE`, `EXEMPT`, `NIL_RATED`, `NON_GST` — no hard-coded GST rates). Finalize to post balanced ledger entries and print branded Invoice PDFs.
6. **Customer Receipts & Vendor Payments (`Customer Receipts`, `Vendor Payments`, `Receivables`, `Payables`)**: Record receipts, vendor payments, advances/overpayments, and refunds; allocate across one or many invoices/bills with concurrency row-locks; track clearance statuses and print vouchers.
7. **Trip Profitability & Financial Closure (`Trip Profitability`)**: Inspect trip revenue vs direct expenses, vehicle hire, driver settlements, PTL consignment cost allocations (`WEIGHT`/`PACKAGES`/`REVENUE`), and execute **Close Trip Financially** independently of operational completion.

---

## 5. Fleet Maintenance, Compliance, DMS, Alerts & Analytics (Phase 5)

1. **Vehicle Maintenance (`Vehicle Maintenance`)**: Register workshops and preventive maintenance schedules (by days, km, or operating hours). Open repair/breakdown work orders (blocking unsafe vehicles from trip allocation), inspect, approve, complete with spare parts/tyres/batteries, release the vehicle back to **AVAILABLE**, and post maintenance expense into Account `5300` without double-counting.
2. **Fleet Compliance (`Fleet Compliance`)**: Define company-specific document rules per ownership type and vehicle category (reminder days and missing/expired/unverified allocation blocking), monitor expiring/overdue renewals, and verify uploaded documents.
3. **Document Vault (`Document Vault`)**: Search all operational, fleet, compliance, and financial documents centrally; upload renewed versions preserving prior history; verify, quarantine, or archive (subject to retention and active-transaction guards); generate 5-minute signed download links; and audit access logs.
4. **Notifications, Integrations & Data Import (`Notifications`, `Integrations`, `Data Import`)**: Manage inbox alerts, channel preferences/consent, reminder sweeps, and transactional outbox logs; configure encrypted provider credentials and run honest connectivity tests; bulk-import Customers, Transporters, Vehicles, Drivers, Masters, Rate Cards, or approval-gated balanced Opening Balances via dry-run CSV previews.
5. **Executive Dashboard & Reports Center (`Overview`, `Reports Center`)**: Switch role views (`Owner`, `Branch`, `Transport`, `Maintenance`, `Finance`, `Auditor`), inspect documented KPI formulas (Fleet Utilization, On-Time Delivery, Invoiced Pre-Tax Revenue vs Cash Collected, Trip Contribution), and run/export all **32 management reports** in formula-safe **CSV**, native **XLSX**, or printable **PDF** with drill-down links to source records.
