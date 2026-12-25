# Client Requirements Validation & Chartered Accountant Statutory Review Package

## 1. Indian Road Transport Client Discovery Questionnaire
1. **Company & Branches**: Number of booking/delivery branches, inter-branch transfer workflow, financial year start (April 1 default), LR terminology preference (`LR`, `GR`, or `Bilty`).
2. **Fleet & Operations Mix**: Proportion of Owned, Attached, Market-Hired, and Third-Party Transporter trips; FTL vs consolidated PTL volume; transshipment hubs.
3. **Commercial & Pricing**: Standard rate cards vs customer contracts; pricing basis (Fixed Trip, Per-Km, Per-Kg, Per-Tonne, Per-Package, Distance/Weight Slabs); minimum margin approval thresholds.
4. **Dispatch & Compliance**: Mandatory pre-dispatch checklist items; which expired vehicle/driver documents should warn vs hard-block allocation; whether customer invoices/E-Way Bill references are mandatory before LR issuance.
5. **Tracking & Customer Portal**: Desired GPS update interval; whether customers may see driver contact info or exact GPS coordinates; whether public tracking share links are allowed.
6. **Finance & Settlements**: Driver advance policies (UPI/Cash/Fuel Card); maker-checker thresholds for expenses and invoices; billing trigger (on dispatch, on delivery, or only after verified POD); Tally/accounting software export format.

## 2. Requirement Classification Matrix

| Capability Area | Classification | Configurable Without Code? | Notes / Clarifications Needed |
|---|---|---|---|
| Multi-branch FTL & Consolidated PTL trips | Confirmed Configurable | Yes | Supports owned, attached, hired, and transporter modes. |
| LR / GR / Bilty terminology & FY numbering | Confirmed Configurable | Yes | Company preferences + branch/FY atomic document sequences. |
| Freight rate cards, slabs & margin approval | Confirmed Configurable | Yes | Selling and purchase cards separated; margin threshold configurable. |
| Customer Portal visibility policy | Confirmed Configurable | Yes | Per-customer toggle for driver contact, exact GPS, and public tracking links. |
| Offline-first Driver App (English & Tamil) | Confirmed Configurable | Yes | SQLite WAL queue + idempotent sync; requires physical device test. |
| GST GTA Tax Treatment (FCM / RCM / Exempt) | **Requires CA Confirmation** | Yes (per invoice/profile) | System never hard-codes a single GST rate; tax treatment & rate are stored as immutable snapshots per invoice. |
| Direct Government GST E-Invoice (IRN) / NIC E-Way Bill API | Unsupported in Base Release | No (Future Integration) | Reference fields and integration boundaries exist; no live NIC/IRP credentials configured. |
| Direct Online Payment Gateway (Razorpay/Cashfree) | Unsupported in Base Release | No (Future Integration) | External NEFT/RTGS/UPI payment reporting + finance verification is active. |
| Direct Tally Live Sync / Statutory GSTR Filing | Unsupported in Base Release | Export Mapping Only | Provides Chart-of-Accounts external mapping codes and balanced sub-ledger exports. |

## 3. Chartered Accountant (CA) Statutory Accounting Review Package
> **Disclaimer**: No Chartered Accountant approval has been obtained yet. The items below document the system's configurable accounting behavior for professional CA review prior to live billing.

### Configurable Tax Controls Implemented
- **Tax Treatments Supported**: `FORWARD_CHARGE` (adds configured GST % onto taxable amount), `REVERSE_CHARGE` (records 0% output tax on invoice while preserving explicit RCM declaration), `EXEMPT`, `NIL_RATED`, and `NON_GST`.
- **Mandatory Invoice Metadata**: Supplier GSTIN, Recipient GSTIN, Place of Supply, SAC Code (e.g., `996511` / `996512` configurable per profile), LR references, invoice date, due date, and immutable `taxSnapshot`.
- **Correction Workflow**: Finalized invoices cannot be silently edited; corrections use linked `CREDIT_NOTE`, `DEBIT_NOTE`, or documented cancellation with balanced journal reversals.
- **Period Locking**: Financial periods can be locked to prevent unauthorized backdated journal postings.

### Worked Sample Accounting Reconciliation (Decimal Exact to Paise)
- **Scenario**: FTL Freight Madurai → Chennai, Base Freight `INR 34,000.00`, Forward Charge GST `12%` (`INR 4,080.00`), Total Invoice `INR 38,080.00`.
  - **On Invoice Finalization**:
    - `DR Accounts Receivable (1200)` = `38,080.00`
    - `CR Freight Revenue (4000)` = `34,000.00`
    - `CR Output Tax Payable (2200)` = `4,080.00`
  - **On Customer Partial Receipt (`INR 20,000.00` verified against SBI Bank)**:
    - `DR Bank — SBI Current Account (1010)` = `20,000.00`
    - `CR Accounts Receivable (1200)` = `20,000.00`
    - Remaining Customer Receivable Balance = `18,080.00`.
  - **On Driver Advance (`INR 8,000.00`) vs Approved Diesel Expense (`INR 6,142.50`)**:
    - Advance disbursement posts `DR Driver Advances (Asset)` / `CR Bank` — **never** counted as an expense.
    - Approved diesel posts `DR Fuel Expense` / `CR Driver Advances` (`6,142.50`), leaving `1,857.50` recoverable from driver until returned.
- **CA Sign-Off Questions**: Confirm GTA option (5% RCM vs 5% FCM without ITC vs 12% FCM with ITC), TDS u/s 194C applicability on transporter vendor bills, and invoice print wording for Tamil Nadu/inter-state movements.
