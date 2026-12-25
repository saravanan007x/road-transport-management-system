# Client Demonstration & Role Training Guide (Madurai Regional Demo)

## 1. Isolated Madurai Demonstration Company
Seeded strictly in non-production environments via:
```powershell
$env:ALLOW_DEMO_SEED = 'true'
$env:DEMO_PASSWORD = '<choose-strong-12+-char-password>'
npm run seed:madurai -w @webd3/api -- --reset
```
- **Fictional Company**: **Vaigai Roadlines Pvt Ltd (Demo)** — Mattuthavani Integrated Truck Terminal, Madurai (`33AAACV9901K1Z8`).
- **Regional Branches (6)**: Madurai HQ (`MDU`), Chennai (`CHN`), Coimbatore (`CBE`), Tiruchirappalli (`TRY`), Salem (`SLM`), Bengaluru (`BLR`).
- **Fictional Customers**: Pandian Textiles Pvt Ltd (Portal Enabled), Kongu Precision Engineering Ltd (Portal Enabled), Kaveri Agro Foods.
- **Demo Accounts** (all use the `DEMO_PASSWORD` supplied at seed time; never hard-coded production passwords):
  - **Admin Dashboard (`http://localhost:5173`)**: `owner@vaigai-demo.test` (Owner), `branch.mdu@vaigai-demo.test` (Branch Manager), `booking@vaigai-demo.test` (Booking Operator), `transport@vaigai-demo.test` (Transport Manager), `dispatch@vaigai-demo.test` (Dispatcher), `finance@vaigai-demo.test` (Finance Manager), `maintenance@vaigai-demo.test` (Fleet Maintenance).
  - **Driver Mobile App**: `driver.muthu@vaigai-demo.test` (Driver `DRV-MDU-01`, Tamil UI, assigned to active PTL trip `TRP/MDU/2026-27/0002`).
  - **Customer Portal (`http://localhost:5174`)**: `cust.admin@pandian-demo.test` (Customer Administrator), `cust.booking@pandian-demo.test` (Booking Operator), `cust.viewer@pandian-demo.test` (Shipment Viewer — no Finance access), `cust.finance@pandian-demo.test` (Finance User).

## 2. Live Screenshots (Captured from Isolated Madurai Demo Environment)
- Admin Executive Dashboard: `docs/screenshots/admin-executive-dashboard.png`
- Admin Customer Portal Management: `docs/screenshots/admin-customer-portal-mgmt.png`
- Customer Portal Dashboard: `docs/screenshots/customer-portal-dashboard.png`
- Customer Portal Live PTL Tracking: `docs/screenshots/customer-portal-tracking.png`
- Customer Portal Invoices & Payment Reporting: `docs/screenshots/customer-portal-finance.png`

## 3. Recommended 25-Minute Commercial Demo Script
1. **Executive Overview (3 min)**: Sign in as `owner@vaigai-demo.test`. Highlight live KPIs across 6 Tamil Nadu/Karnataka branches, active PTL trip `TRP/MDU/2026-27/0002`, and vehicle `TN58VA1009` blocked under maintenance.
2. **Customer Self-Service Enquiry & Quote (5 min)**: Open `http://localhost:5174` as `cust.admin@pandian-demo.test`. Show open quotation `QTN/MDU/2026-27/0001` (margin/cost hidden), download branded PDF, accept quotation, and submit a booking request.
3. **Office Confirmation, LR & Consolidated PTL Dispatch (5 min)**: Return to Admin Dashboard → **Sales & Bookings → Customer Portal** to confirm the booking request, show how Pandian Textiles and Kongu Engineering share one PTL truck (`TRP/MDU/2026-27/0002`), and show Control Tower GPS badge (`DRIVER_APP_GPS` at Krishnagiri NH-44).
4. **PTL Privacy & Public Share Link (4 min)**: Return to Customer Portal → **Shipments → `CN/MDU/2026-27/0002`**. Show live GPS timeline with zero exposure of Kongu Engineering's cargo/stops, generate a 72h public tracking link, and open it in a private tab.
5. **Invoices, Payment Verification & Support Isolation (5 min)**: Show `INV/MDU/2026-27/0001` (`INR 38,080`, `INR 18,080` balance) and pending payment report `SBINR20261225000881`. Verify it in Admin Dashboard to post a real receipt & balanced journal. Show support ticket `TKT/MDU/2026-27/0001` where the confidential internal office note is invisible to the customer.
6. **Role Gating & Tamil Localization (3 min)**: Switch Customer Portal language to **தமிழ்**, then sign in as `cust.viewer@pandian-demo.test` to demonstrate that Finance navigation and APIs are blocked.

## 4. Daily Operational Training Quick-Reference (English & தமிழ்)
- **Dispatchers / அனுப்புநர்கள்**: Confirm bookings → Assign eligible vehicle & driver (expired licences/maintenance vehicles are blocked) → Complete loading & checklist → Issue final LR → Dispatch trip. *(முன்பதிவை உறுதிப்படுத்தி, தகுதியான வாகனம்/ஓட்டுநரை ஒதுக்கி, LR வழங்கி பயணத்தைத் தொடங்குங்கள்.)*
- **Drivers / ஓட்டுநர்கள்**: Acknowledge trip while safely parked → Share authorized trip GPS → Upload fuel/toll receipts → Capture consignee signature & POD photo on delivery. *(வாகனத்தை பாதுகாப்பாக நிறுத்திய பின்னரே செயலியைப் பயன்படுத்தவும்; பயண நிலை, எரிபொருள் ரசீது மற்றும் POD புகைப்படத்தைப் பதிவேற்றவும்.)*
- **Finance / கணக்குப் பிரிவு**: Verify customer payment reports against bank statements before posting receipts → Settle driver advances against approved expenses → Finalize GST invoices & export Trial Balance.
- **Customer Portal Users / வாடிக்கையாளர்கள்**: Submit enquiries, accept quotations, track shipments, download LRs/PODs/invoices, and report NEFT/UPI payment references.
