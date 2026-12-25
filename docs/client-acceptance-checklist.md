# Client User Acceptance Testing (UAT) Checklist

> **Notice**: Internal automated tests are NOT client acceptance. Every row below must be executed and signed off by an authorized client representative in the staging environment before production release.

| ID | Workflow / Scenario | Role | Expected Result | Actual Client Result | Severity (if failed) | Status (Pass/Fail/Blocked) | Reviewer |
|---|---|---|---|---|---|---|---|
| UAT-01 | Company setup, branch creation, role/permission assignment | Owner | Branches created; restricted roles blocked from unauthorized tabs & APIs | _Pending_ | — | _Pending_ | _Blank_ |
| UAT-02 | Selling & purchase rate cards, quotation approval & PDF | Booking Operator / Manager | Margin redaction enforced; PDF matches company letterhead | _Pending_ | — | _Pending_ | _Blank_ |
| UAT-03 | Customer Portal enquiry → office quote → customer acceptance → booking request | Customer Admin / Office | Version-locked acceptance; booking enters `CUSTOMER_SUBMITTED` | _Pending_ | — | _Pending_ | _Blank_ |
| UAT-04 | Booking confirmation → consignment → LR issuance → FTL & consolidated PTL trip | Dispatcher | Capacity & expired licence checks enforced; final LR issued only after vehicle/driver allocation | _Pending_ | — | _Pending_ | _Blank_ |
| UAT-05 | Driver Android app login, Tamil UI, trip ack, live GPS, expense, delivery & POD photo | Driver (Physical Handset) | Real handset camera & GPS work; offline queue syncs without duplicates | _Pending (Hardware)_ | — | _Pending_ | _Blank_ |
| UAT-06 | Customer Portal tracking & PTL privacy + public share link | Customer Viewer | Zero exposure of other customers' PTL stops; share link revokes immediately | _Pending_ | — | _Pending_ | _Blank_ |
| UAT-07 | POD verification → Freight Invoice (GST/SAC) → Customer payment report → Finance verification | Finance Manager / Customer Finance | Payment stays `PENDING_VERIFICATION` until finance posts receipt; statement & trial balance reconcile | _Pending_ | — | _Pending_ | _Blank_ |
| UAT-08 | Driver advance vs expense settlement & transporter vendor bill | Finance Manager | Unspent advance recoverable; no double-counting of expenses | _Pending_ | — | _Pending_ | _Blank_ |
| UAT-09 | Maintenance work order blocking & fleet compliance expiry alerts | Fleet Maintenance | Vehicle under maintenance cannot be allocated to a trip | _Pending_ | — | _Pending_ | _Blank_ |
| UAT-10 | Executive dashboard KPIs, 32 reports & CSV/PDF exports | Owner / Auditor | Totals reconcile to source documents; zero formula injection | _Pending_ | — | _Pending_ | _Blank_ |

## Formal Client Sign-Off (Leave Blank Until Client Approves)
- **Client Organization**: ____________________________________________
- **Authorized Representative Name & Title**: __________________________
- **Chartered Accountant Statutory Tax Sign-Off**: _____________________
- **Decision**: `[ ] Approved for Production`  `[ ] Conditional (See Issues)`  `[ ] Rejected`
- **Signature & Date**: ______________________________________________
