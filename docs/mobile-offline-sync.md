# Web D3 Driver Mobile App — Offline Synchronization & GPS Policy

## 1. Local SQLite Storage (`apps/driver/src/offline/database.ts`)

The mobile app maintains a WAL-mode SQLite database (`webd3_driver_offline.db`) containing strictly non-secret operational data:

| Table | Purpose | Retention & Cleanup |
|---|---|---|
| `cached_responses` | Last server answer per screen (trip, dashboard, expenses, profile) for offline reading, shown as a saved copy | Wiped on logout, session revocation, or user switch |
| `upload_queue` | Photos waiting for upload, linked to a server record or to a waiting operation; files are in the app's own storage | Deleted after the server stored the photo; wiped on logout/account switch after confirmation |
| `sync_queue` | Durable outbound queue with client-generated UUID (`client_operation_id`), `operation_type`, `trip_id`, `payload_json`, `status`, `retry_count`, `next_retry_at`, `last_error`, `device_timestamp` | Preserved across app restarts and session expiry (for the same driver); wiped on logout/account switch |
| `gps_buffer` | Local queue of authorized active-trip GPS points (`client_event_id`, lat/lng, accuracy, speed, heading, `recorded_at`, `is_offline_buffered`) | Deleted only when the server has stored, already had, or explicitly rejected the point; unsent points survive session expiry for the same driver; wiped on logout/account switch |
| `app_state` | Owner driver ID and the trip currently being tracked, so tracking survives Android recreating the app process | Tracked trip cleared when tracking stops; wiped on logout/account switch |

Authentication tokens are **never** stored in SQLite; they live exclusively in Android Keystore via `expo-secure-store`.

---

## 2. Ordered Dependency Synchronization (`apps/driver/src/offline/syncEngine.ts`)

When connectivity returns or the driver taps **Sync Pending Queue Now** in the Sync Center:

1. **GPS Batch Flush**: Unsynced `gps_buffer` rows are grouped per `tripId` and posted to `POST /api/driver/trips/:id/locations/batch`.
   - Duplicate `clientEventId` values are safely deduplicated by PostgreSQL unique constraint `(companyId, driverId, clientEventId)`.
   - The server answers each point: stored, duplicate, or rejected with a reason. Only answered points are deleted from the phone.
   - Any failed request, including `400` and `404`, keeps the points for a later attempt.
   - `trackingAllowed: false` in the answer stops tracking (trip ended or reassigned).
2. **Operational Queue Flush**: Eligible `PENDING` / `FAILED` items in `sync_queue` are sorted by strict dependency priority (`orderSyncOperations`):
   `TRIP_ACKNOWLEDGE` → `LOADING_ACK` → `TRIP_EVENT` → `LOCATION_BATCH` → `DELIVERY_SUBMIT` → `EXPENSE_SUBMIT` → `ADVANCE_REQUEST` → `INCIDENT_REPORT`
   and posted to `POST /api/driver/sync/batch`.
3. **Bounded Exponential Backoff**: Transient network failures increment `retry_count` and schedule `next_retry_at` at `15s → 30s → 60s → 120s → 240s → 480s` (capped at 8 minutes).
4. **Server-Authoritative Conflict Resolution**:
   - `APPLIED`: Server committed the operation and recorded a `MobileSyncReceipt`.
   - `DUPLICATE`: Client retried after an interrupted response; server returned the original `MobileSyncReceipt` without creating duplicate deliveries, expenses, advances, or incidents.
   - `CONFLICT` / `REJECTED`: Backend rejected an outdated or invalid operation (e.g., trip already completed/reassigned, or over-delivery quantity). The item is **never silently deleted** — it is marked `CONFLICT` with the exact backend explanation inside the Sync Center so the driver can coordinate with the transport office.

---

## 3. Authorized GPS Collection & Privacy Policy

- **Explicit Consent & Active-Trip Scope**: GPS collection starts **only** when the driver taps **Start Trip GPS Sharing** on an authorized active dispatched trip (`DISPATCHED`, `IN_TRANSIT`, `AT_STOP`, `OUT_FOR_DELIVERY`, `ON_HOLD`) and grants at least foreground location permission. Without background permission the app says that sharing is foreground only.
- **Visible Foreground Service**: Background tracking runs with a persistent Android foreground notification (`Web D3 Trip Tracking Active`) and an in-app status taken from real evidence: permission, service, last position and last upload ([states](phase-9-2.md#location-tracking-states)).
- **Accuracy & Stale Safeguards**:
  - Points worse than `100m` accuracy are filtered before buffering.
  - Driver-device coordinates are stored with `source: 'DRIVER_APP_GPS'` (explicitly distinct from `GPS_WEBHOOK` third-party vehicle trackers and `MANUAL_CALL` updates).
  - The Admin Control Tower flags any driver GPS observation older than **15 minutes** with a visible **`STALE`** badge and flags offline-uploaded points as **`Buffered`**.
- **Automatic Stop Triggers**: Tracking stops when the driver taps Stop or signs out, when permission is withdrawn, and when the server reports that the trip ended or was reassigned. An offline phone learns this when it reconnects; the server refuses points recorded after the trip ended.
- **Known Android OS Limitations**: Aggressive OEM battery savers (Xiaomi MIUI, Oppo ColorOS, Vivo Funtouch, Realme, Samsung Sleeping Apps) may pause background location services if the user force-stops the app or leaves battery optimization enabled. Drivers should exempt `Web D3 Driver` from OEM battery restrictions during active trips. **Real-device foreground and background endurance testing on physical Android hardware is required before guaranteeing continuous tracking in production.**
