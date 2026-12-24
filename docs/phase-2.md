# Phase 2 Implementation Specification — Sales, Pricing, Bookings & Consignments

## Scope Delivered

Phase 2 extends the Phase 1 foundation with five connected operational modules for Indian road transport workflows while preserving all Phase 1 tables, APIs, security controls and UI screens:

1. **Module 8 — Enquiry Management**: Multi-channel transport enquiries (`TELEPHONE`, `EMAIL`, `WHATSAPP`, `DIRECT_VISIT`, `EXISTING_CUSTOMER`, `OTHER`), company-scoped auto-numbering, multi-item cargo entry, pickup/delivery time windows, follow-up reminders, validated status transitions (`NEW` → `UNDER_REVIEW` → `QUOTATION_PENDING` → `QUOTED` → `CONVERTED` / `REJECTED` / `CANCELLED`), activity timeline, and one-click conversion into Quotations.
2. **Module 9 — Freight Rate and Contract Management**: Separate customer selling (`SELLING`) and third-party transporter purchase (`PURCHASE`) rate cards and versioned contracts. Supports eight pricing methods (`FIXED_TRIP`, `PER_KM`, `PER_KG`, `PER_TONNE`, `PER_PACKAGE`, `VEHICLE_BASED`, `DISTANCE_SLAB`, `WEIGHT_SLAB`), minimum freight, minimum chargeable weight, additional stops, loading/unloading, detention, fuel surcharge %, toll, handling, discounts, other charges and configurable tax rates. All financial math uses exact fixed-point `BigInt` decimal arithmetic (zero floating-point drift, zero hard-coded freight or statutory tax rates). Prevents overlapping active rate cards for the same scope, route, vehicle category, service type and date range.
3. **Module 10 — Quotation Management**: Create directly for registered customers or convert from enquiries. Auto-populates customer, route, cargo and rate details; preserves immutable `customerSnapshot` and `rateSnapshot` so subsequent rate-card edits never modify historical quotations or bookings. Supports revisions with preserved `QuotationVersion` history, approval rules for manual pricing overrides or margins below configured `company.preferences.minQuotationMarginPct`, confidential margin/profit visibility gated by `quotations.margin`, company-branded downloadable/printable PDF generation, manual external share logging (`RECORDED_EXTERNALLY` — never claims automated email/WhatsApp delivery without a configured provider), and atomic conversion into Bookings with database-level duplicate-conversion prevention (`Booking.quotationId @unique`).
4. **Module 11 — Booking and Order Management**: Bookings created from accepted quotations or directly against customer contracts/rates. Keeps bookings, consignments and future trips logically separate. Supports `DRAFT`, `PENDING_CONFIRMATION`, `CONFIRMED`, `AWAITING_VEHICLE_ALLOCATION`, `ON_HOLD` and `CANCELLED` statuses, amendments, hold/cancellation reasons, activity history, and configurable customer credit-limit warnings (`WARNING` / `APPROVAL_REQUIRED`) without inventing outstanding ledger balances before the Finance module exists. Confirmed bookings set `readyForDispatch = true` as the Phase 3 dispatch planning extension point.
5. **Module 12 — Consignment and Lorry Receipt Management**: Multiple consignments per booking and multiple goods items per consignment. Supports `PAID`, `TO_PAY` and `TO_BE_BILLED` freight payment modes, customer invoice and e-way bill references, and a filterable Consignment Register. Lorry Receipts support company-configured `LR`, `GR` or `BILTY` terminology, company/branch/financial-year atomic document sequences (`DocumentSequence`) safe under concurrent requests, multi-copy branded PDFs (`CONSIGNOR`, `CONSIGNEE`, `TRANSPORTER`, `DRIVER`), versioned amendments and cancellations with mandatory reasons (never reusing cancelled numbers). Incomplete documents remain clearly marked `DRAFT` or `AWAITING_VEHICLE_ALLOCATION` with a prominent draft banner; issuing a final LR rejects missing vehicle/driver dispatch details instead of fabricating them.

## Database Changes

Migration: `apps/api/prisma/migrations/20261224120000_phase2_sales_booking/migration.sql`

New normalized, company-scoped tables:
- `DocumentSequence`
- `Enquiry`, `EnquiryItem`
- `FreightRateCard`, `FreightRateRule`, `FreightContract`, `FreightContractVersion`
- `Quotation`, `QuotationItem`, `QuotationVersion`, `QuotationShareLog`
- `Booking`, `BookingCharge`
- `Consignment`, `ConsignmentItem`, `LorryReceipt`, `LorryReceiptVersion`
- `RecordActivity`

## API Endpoints

- **Enquiries**: `GET/POST /api/enquiries`, `GET/PATCH /api/enquiries/:id`, `PATCH /api/enquiries/:id/status`, `POST /api/enquiries/:id/convert-to-quotation`
- **Rate Cards & Contracts**: `GET/POST /api/rate-cards`, `POST /api/rate-cards/calculate`, `GET/PATCH /api/rate-cards/:id`, `PATCH /api/rate-cards/:id/approve`, `PATCH /api/rate-cards/:id/status`, `GET/POST /api/contracts`, `GET /api/contracts/:id`, `POST /api/contracts/:id/versions`, `PATCH /api/contracts/:id/approve`
- **Quotations**: `GET/POST /api/quotations`, `GET/PATCH /api/quotations/:id`, `PATCH /api/quotations/:id/status`, `POST /api/quotations/:id/share`, `GET /api/quotations/:id/pdf`, `POST /api/quotations/:id/convert-to-booking`
- **Bookings**: `GET/POST /api/bookings`, `GET/PATCH /api/bookings/:id`, `PATCH /api/bookings/:id/status`
- **Consignments, LRs & Sequences**: `GET/POST /api/consignments`, `GET/PATCH /api/consignments/:id`, `GET/POST /api/lorry-receipts`, `GET /api/lorry-receipts/:id`, `PATCH /api/lorry-receipts/:id/issue`, `PATCH /api/lorry-receipts/:id/amend`, `PATCH /api/lorry-receipts/:id/cancel`, `GET /api/lorry-receipts/:id/pdf`, `GET/POST /api/document-sequences`

## Security & Authorization

Extended `PERMISSIONS` in `apps/api/src/security.ts` with `enquiries.*`, `rates.read/write/cost`, `contracts.read/write/approve`, `quotations.read/write/approve/margin`, `bookings.read/write/confirm/cancel`, `consignments.*`, `lorry_receipts.read/write/issue/cancel`, and `sequences.*`.
- Booking Operators can create/manage enquiries, quotations, bookings, consignments and draft LRs without viewing confidential transporter purchase rates (`rates.cost`) or gross profit/margin (`quotations.margin`).
- Every endpoint derives `companyId` from the authenticated session cookie and enforces branch access and tenant isolation on the backend.

## Phase 3 Extension Points

- `Booking.readyForDispatch` marks confirmed bookings ready for the Phase 3 dispatch planning queue.
- `Consignment.tripId` is a nullable extension field ready to link consignments to multi-customer vehicle trips in Phase 3.
- `LorryReceipt` retains `DRAFT` / `AWAITING_VEHICLE_ALLOCATION` status until Phase 3 allocates real vehicles and drivers.
