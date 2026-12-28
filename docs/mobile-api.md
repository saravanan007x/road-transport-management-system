# Web D3 Solutions Transport ERP — Mobile & Driver Management API Reference

## 1. Authentication & Session Model

Driver mobile endpoints under `/api/driver/*` authenticate using opaque 32-byte random tokens passed via `Authorization: Bearer <token>`, backed by the same SHA-256 hashed PostgreSQL `Session` table used by the web dashboard, paired 1:1 with `MobileDeviceSession`.

- **Account Deactivation / Revocation**: Deactivating the `User`, deactivating the linked `Driver` master record, or revoking the `Session` / `MobileDeviceSession` immediately returns `401 Unauthorized` on the very next request.
- **Brute-Force Protection**: Per-(identifier, IP) 15-minute sliding window returning `429 Too Many Requests` + `Retry-After`.
- **Constant-Time Login**: Unknown emails/phones execute a dummy bcrypt comparison to prevent timing-based account enumeration.

---

## 2. Driver Mobile Endpoints (`/api/driver/*`)

| Module | Method & Path | Purpose & Backend Safeguards |
|---|---|---|
| **26. Auth & Profile** | `POST /api/driver/auth/login` | Login by registered mobile number or email + password; creates `Session` + `MobileDeviceSession` |
| | `POST /api/driver/auth/activate` | Activates invited driver account with one-time token + 12+ char password |
| | `POST /api/driver/auth/refresh` | Atomically rotates Bearer token and revokes prior token |
| | `POST /api/driver/auth/logout` | Revokes active `Session` and `MobileDeviceSession` and clears push token |
| | `POST /api/driver/devices/register` | Registers device metadata and Expo/FCM push token |
| | `GET /api/driver/profile` | Driver details, assigned vehicle, licence, compliance docs, company emergency contacts, correction requests |
| | `PATCH /api/driver/profile/language` | Persists `en` or `ta` preference |
| | `POST /api/driver/profile/correction-requests` | Submits master-data correction request without directly overwriting `Driver` |
| **27. Dashboard & Trips** | `GET /api/driver/dashboard` | Active trip, next scheduled trip, pending actions, driver advance/expense snapshot, last sync time |
| | `GET /api/driver/trips?bucket=all\|active\|upcoming\|completed\|cancelled` | Strictly scoped to `companyId` AND `driverId = actor.driverId` |
| | `GET /api/driver/trips/:id` | Full authorized trip detail (strips all customer freight prices, rate cards, and vendor hire costs; `404` if unassigned) |
| | `POST /api/driver/trips/:id/acknowledge` | `ACKNOWLEDGED` / `ACCEPTED` / `REJECTED` (reason mandatory for rejection); idempotent; notifies dispatchers; never cancels booking |
| **28. Trip Execution** | `POST /api/driver/trips/:id/events` | Guided operational checkpoints (`ARRIVED_AT_PICKUP`, `JOURNEY_STARTED`, `ARRIVED_AT_STOP`, `ARRIVED_AT_DELIVERY`, `COMPLETION_REQUESTED`, `DELAY_REPORTED`, etc.); enforces office dispatch gate |
| **29. GPS Tracking** | `POST /api/driver/trips/:id/locations/batch` | Batch ingestion (0–100 points). Answers every point (`insertedIds`, `duplicateIds`, `rejected` with a reason) and returns `trackingAllowed`; an empty batch only asks for that. Accepts points recorded during the driver's part of the trip even after completion. Tags `source: 'DRIVER_APP_GPS'` |
| **30. Loading & Delivery** | `POST /api/driver/trips/:id/loading-ack` | Records driver observed/damaged/shortage counts & seal number without bypassing office verification/dispatch |
| | `POST /api/driver/trips/:id/deliveries` | Row-locked (`FOR UPDATE`) delivery submission reusing `reconcileDeliveryQuantities`; prevents over-delivery; sets `podStatus = 'PENDING_UPLOAD'` |
| **31. Digital POD & Docs** | `POST /api/driver/documents` | Multipart upload (PDF/PNG/JPEG, max 10 MB) with magic-byte check, ClamAV `zINSTREAM` scan & fail-closed quarantine, private Local/S3 storage; sets `podStatus = 'SUBMITTED'` or `'RESUBMITTED'` (never auto-`VERIFIED`) |
| | `GET /api/driver/documents/:id` | Protected download scoped strictly to driver's own records; blocks quarantined files (`403`) |
| **32. Expenses & Fuel** | `GET /api/driver/expenses`, `POST /api/driver/expenses` | Driver's expense & fuel claims; exact backend `BigInt` math; forces `DRAFT` or `SUBMITTED` (driver can never approve or post journals) |
| **33. Advances & Settlements** | `GET /api/driver/finance` | Genuine backend driver-only advance, approved expense, and settlement summary |
| | `POST /api/driver/advances/request` | Requests additional trip advance (`status: 'REQUESTED'`, never auto-disburses) |
| | `POST /api/driver/settlements/:id/respond` | `ACKNOWLEDGE` or `CLARIFICATION_REQUESTED` without altering financial amounts |
| | `GET /api/driver/settlements/:id/pdf` | Protected printable Driver Settlement Statement PDF |
| **34. Incidents** | `GET /api/driver/incidents`, `POST /api/driver/incidents`, `POST /api/driver/incidents/:id/follow-up` | Report breakdowns/delays/cargo damage into `OperationalIncident` register, notify dispatchers, append follow-ups |
| **35. Alerts & Offline Sync** | `GET /api/driver/notifications`, `PATCH /api/driver/notifications/:id/read`, `POST /api/driver/notifications/read-all` | Driver notification inbox |
| | `POST /api/driver/sync/batch` | Ordered batch replay (up to 50 queued operations) with `MobileSyncReceipt` deduplication returning per-item `APPLIED` / `DUPLICATE` / `CONFLICT` / `REJECTED` |

---

## 3. Admin Driver Management Endpoints (`/api/admin/driver-app/*`, requires `driver_app.manage`)

- `GET /api/admin/driver-app/overview` — Driver mobile accounts, honest `lastSyncAt` / `lastSeenAt`, active device sessions, recent acknowledgements/rejections, and pending profile correction requests.
- `POST /api/admin/driver-app/drivers/:driverId/activate` — Creates/activates 1:1 mobile `User` linked to `Driver` with system `Driver` role and generates 72-hour activation token (or sets admin-specified 12+ char initial password).
- `PATCH /api/admin/driver-app/drivers/:driverId/deactivate` — Deactivates mobile `User` and immediately revokes all `Session` and `MobileDeviceSession` records.
- `POST /api/admin/driver-app/sessions/:sessionId/revoke` — Remotely revokes a single device session.
- `PATCH /api/admin/driver-app/correction-requests/:id` — Approves (applying the approved field change to `Driver`) or rejects a driver's profile correction request.
