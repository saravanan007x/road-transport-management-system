# Web D3 Driver Mobile Application — Architecture Specification (Phase 7)

## 1. Technology Stack & Compatibility Matrix

| Layer | Selected Version | Rationale |
|---|---|---|
| **Workspace** | `apps/driver` (`@webd3/driver`) | Part of root npm workspaces (`apps/*`) |
| **Framework** | Expo SDK `52.0.37` + React Native `0.76.7` | Matches `@webd3/web`'s React `18.3.1` with **zero duplicate React major versions** |
| **Language** | TypeScript `5.7.3` (`strict: true`) | Shared type safety across API, Web, and Mobile |
| **Navigation** | Expo Router `4.0.19` | File-based auth group, 5-tab main shell, and contextual workflow stacks |
| **Server State** | TanStack Query `5.66.0` | Caching, pull-to-refresh, background refetching |
| **Client State** | Zustand `5.0.3` | Lightweight auth/language/GPS-status/sync-badge state |
| **Secure Storage** | `expo-secure-store` `14.0.1` | Android Keystore-backed encrypted storage for bearer tokens (never in SQLite) |
| **Offline Database** | `expo-sqlite` `15.1.4` | WAL-mode local SQLite for authorized trip caches, sync queue, and GPS buffer |
| **Location & Background** | `expo-location` `18.0.10` + `expo-task-manager` `12.0.5` | Foreground + background authorized active-trip GPS with visible Android foreground service notification |
| **Camera & Media** | `expo-camera` `16.0.18` + `expo-image-picker` `16.0.6` + `react-native-svg` `15.8.0` | POD photography, receipt attachments, and recipient signature capture |
| **Android Native Toolchain** | JDK `17.0.12 LTS`, Gradle `8.10.2`, `compileSdk 36`, `targetSdk 35`, `minSdk 24`, `buildTools 36.0.0` | Verified locally on Windows workstation without modifying system-wide Java |

---

## 2. System Topology

```mermaid
flowchart LR
  Driver["Android Driver App\n(@webd3/driver · Expo SDK 52)"]
  SQLite[("Local SQLite\ncached_trips · sync_queue · gps_buffer")]
  Keystore[("Android Keystore\nexpo-secure-store\nBearer Token")]
  API["NestJS Backend\n/api/driver/* & /api/admin/driver-app/*"]
  PG[("PostgreSQL 17\nSingle Source of Truth")]
  Clam["ClamAV / Storage\n(Private S3 / Local)"]
  Admin["Admin Web Dashboard\nDriver Management & Control Tower"]

  Driver <--> SQLite
  Driver <--> Keystore
  Driver -->|"HTTPS + Bearer Token\n(Dev: 10.0.2.2 / adb reverse)"| API
  API --> PG
  API --> Clam
  Admin -->|"HttpOnly Cookie"| API
```

---

## 3. Data Authority & Security Boundaries

1. **No Independent Production Database**: PostgreSQL remains the sole system of record. Mobile SQLite stores only authorized cached trip summaries, pending outbound operations (`sync_queue`), and temporary GPS observations (`gps_buffer`).
2. **Strict Separation of Secrets**: Opaque Bearer session tokens are stored strictly in `expo-secure-store` (Android Keystore). Zero database passwords, encryption master keys, S3 keys, or JWT signing secrets exist in the mobile bundle.
3. **Least-Privilege `Driver` Role**: Mobile driver users are assigned the system `Driver` role holding ONLY `driver_app.access`. Every administrative, customer, rate-card, vendor-bill, invoice, ledger, and executive analytics endpoint returns `403 Forbidden`.
4. **Data Minimization**: Driver trip responses (`sanitizeDriverTripSummary` & `getTripDetail`) strip customer freight pricing, selling/purchase rate cards, hired-vehicle costs, and company profit margins.
5. **Multi-Driver Shared-Device Isolation**: Logging out, session expiration, or remote deactivation calls `clearSession()`, stopping GPS tracking immediately, clearing `SecureStore`, and wiping all SQLite tables (`cached_trips`, `sync_queue`, `gps_buffer`) so Driver A's records can never leak to Driver B.

---

## 4. Navigation & Screen Map (Modules 26–35)

- **Auth Stack (`app/(auth)/`)**: `login.tsx` (EN/TA language toggle, mobile/email login), `activate.tsx` (one-time token activation), `forgot.tsx` (password recovery).
- **Bottom Tabs (`app/(tabs)/`)**:
  - `index.tsx` — Home Dashboard (Active Trip, Next Trip, Pending Actions, GPS Active Banner, Sync Status, Honest Empty State)
  - `trips.tsx` — My Trips (All / Active / Upcoming / Completed / Cancelled + Offline SQLite fallback)
  - `expenses.tsx` — Expenses & Fuel + Advances & Settlements (Driver-only financial balances)
  - `notifications.tsx` — Driver Alert Inbox (unread count, mark read / read all)
  - `profile.tsx` — Driver Profile, Licence, Compliance Docs, EN/TA Switcher, Biometric Lock Toggle, Profile Correction Request, Emergency Contacts (with 112 disclaimer), Sign Out
- **Contextual Workflow Stack**:
  - `app/trip/[id].tsx` — Trip Detail, Route & Stops, Accept/Acknowledge/Reject, Open Maps, Start/Stop Authorized GPS, Guided Execution
  - `app/trip/loading.tsx` — Pickup & Loading Confirmation (observed/damaged/shortage packages, seal number)
  - `app/trip/delivery.tsx` — Delivery Confirmation (6 outcomes, quantity reconciliation, `SignaturePad`)
  - `app/trip/pod.tsx` — Digital POD Capture (Camera/Gallery, preview, upload, quarantine/verification status)
  - `app/expense/new.tsx` — New Trip Expense & Fuel Entry (litres, price/L, odometer, station, receipt ref, draft/submit)
  - `app/expense/advance.tsx` — Request Additional Trip Advance
  - `app/incident/new.tsx` — Breakdown & Incident Reporting + History
  - `app/sync.tsx` — Offline Synchronization Center (queue status, conflicts, retry counts, manual Sync Now)
