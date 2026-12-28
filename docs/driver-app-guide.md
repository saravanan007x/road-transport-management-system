# Web D3 Driver Mobile App — Driver Training & Transport Office Admin Guide

## Part A — Driver Field Guide (English / தமிழ்)

> **Safety First / பாதுகாப்பு முதன்மை**: Always park your vehicle safely before opening the app, capturing photos, or submitting updates. Never type while driving.

### 1. First-Time Account Activation & Sign In
1. Receive your **Activation Token** (or initial password) and registered mobile number/email from your transport office.
2. Open **Web D3 Driver** and select your preferred language (**English** or **தமிழ்**).
3. Tap **Activate New Driver Account** → enter the activation token and create a 12+ character password → tap **Activate Account**.
4. Return to **Sign In**, enter your registered mobile number (or email) and password, and tap **Sign In**.

### 2. Daily Trip Workflow
1. **Home / Trips**: Review your assigned vehicle and upcoming or active trip. If no trip is assigned, the dashboard clearly shows *No Trips Assigned Yet*.
2. **Accept / Acknowledge**: Open the trip and tap **Accept Assignment** (or **Reject with Reason** if you cannot take the trip — your dispatcher is notified immediately).
3. **Pickup & Loading**: Tap **Arrived at Pickup**, then open **Loading Confirmation** to enter observed packages, damaged/shortage counts, and seal number. Wait for your transport office to complete final loading verification and dispatch release.
4. **Journey & GPS Sharing**: Once dispatched, tap **Start Journey** and **Start Trip GPS Sharing** (the trip screen shows whether your location is really being shared, and what to do if it is not; you can stop it anytime, and it stops when the trip ends or you sign out). Use **Open in Maps** to navigate to the destination address.
5. **Delivery & Proof of Delivery (POD)**:
   - At the destination, tap **Arrived at Delivery** → **Confirm Delivery**.
   - Select the consignment, choose outcome (`COMPLETE`, `PARTIAL`, `FAILED`, `DAMAGED`, `REFUSED`, or `PENDING_POD`), enter recipient name and actual delivered quantities, capture the recipient's signature on the screen, and submit.
   - Tap **Capture Proof of Delivery** → photograph the signed Lorry Receipt (LR/GR/Bilty) → tap **Upload POD Evidence**. Uploaded PODs remain *Pending Office Verification* until approved by the office.
6. **Fuel & Trip Expenses**: From **Expenses** (or Home quick action), tap **Fuel Entry** (enter litres, price/L, odometer, fuel station, receipt ref) or **Add Expense** (toll, parking, loading, repair, etc.) and submit for office approval.
7. **Advances & Settlements**: Under **Expenses → Advances & Settlements**, view disbursed advances, approved expenses, and recoverable/reimbursable balances, tap **Request Trip Advance** when needed, or acknowledge / request clarification on settlement statements.
8. **Breakdowns & Incidents**: Tap **Report Breakdown / Incident**, select category & severity, verify your location, describe the issue, and submit. Company support numbers are available under **Profile → Emergency Contacts** (*dial 112 for police/ambulance*).
9. **Offline Mode & Sync Center**: If mobile internet drops on the highway, your updates are saved automatically to the device queue. Open **Sync Center** anytime to view pending items, conflicts, and tap **Sync Pending Queue Now**.

---

## Part B — Transport Office Admin Guide

### 1. Activating & Managing Driver Mobile Accounts
1. Open the Web D3 Admin Dashboard and navigate to **Transportation Operations → Driver Mobile App**.
2. Locate a registered driver (created under **Foundation → Drivers**) and click **Activate**.
3. Confirm their mobile number, optional email, preferred language (`English` or `தமிழ்`), and either set an initial 12+ character password or leave it blank to generate a one-time activation token.
4. Monitor **Last Sync (Honest)** and **Device Sessions** — the dashboard shows the exact last API/sync timestamps rather than guessing real-time online status.
5. If a driver leaves the company or loses their phone, click **Deactivate** (or **Revoke Session** on the specific device) to immediately invalidate their mobile access token (`401`).

### 2. Reviewing Driver Actions Across Existing ERP Modules
- **Trip Planning & Acknowledgements**: View driver acceptances and rejection reasons in **Driver Mobile App → Trip Acknowledgements** and on the trip's activity timeline.
- **Control Tower GPS Tracking**: Open **Transportation Operations → Shipment Tracking** to see driver-submitted GPS coordinates labeled **`DRIVER APP GPS`** with accuracy (`±Xm`), timestamp, and **`STALE`** (> 15 min) or **`Buffered`** badges.
- **POD Verification**: Open **Proof of Delivery** to inspect uploaded driver POD photos/scans, verify or reject with comments (drivers receive rejection notes and can resubmit cleanly).
- **Expense Approval & Settlement**: Review driver-submitted fuel and route claims under **Finance → Trip Expenses**, approve/reject via maker-checker rules, handle **Driver Advances** requests, and finalize **Driver Settlements** without double-counting.
- **Profile Corrections**: Review driver master-data change requests under **Driver Mobile App → Profile Corrections** — driver records update only when an authorized office employee clicks **Approve**.
