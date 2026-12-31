# Phase 9.3 — Handset Testing, Driver App Hardening and Field Readiness

Date: 28 December 2026. Branch `phase-9.3`, from `phase-9.2` at `b90767f`. CI passed on GitHub for `b813dfd` (9 of 9 jobs); the tracking recovery fixes after it are not pushed. Handset tests were completed on 31 December.

**Driver field readiness: ready for a supervised trial, not for unsupervised use.** Passed on the real phone: the cleaner, a restart (about 5 minutes' delay) and battery saver, all with Autostart on and battery "No restrictions". With default settings a Xiaomi phone lost up to 73 minutes of tracking, and the 60-minute and 2-hour runs are not done. **Production: not ready** ([release-readiness.md](release-readiness.md)).

Device results: [android-device-test-report.md](android-device-test-report.md). Release steps: [android-release-checklist.md](android-release-checklist.md).

## Defects fixed

| # | Defect | Found by |
|---|---|---|
| 1 | A lost server answer led to a second expense, advance, delivery or event | Code review |
| 2 | Without a connection the app could not be opened after a restart, nor a trip read | Code review |
| 3 | POD photos were lost without a connection. Expenses and incidents had no photo at all | Code review |
| 4 | Requests could wait for ever; waiting records were not sent by themselves | Code review |
| 5 | Refused records, and another driver's unsent records, were deleted without asking | Code review |
| 6 | The session could not be renewed, so a driver was signed out on day 14, even on a trip | Code review |
| 7 | One driver's screens could briefly show the previous driver's data on a shared phone | Code review |
| 8 | Drivers sharing a phone number could be refused sign-in | Code review |
| 9 | An older offline event moved the live position back | Code review |
| 10 | Emptying a quantity field put the old number back | Code review |
| 11 | Positions were only accurate to 100 m; the first was stored twice | Phone |
| 12 | After an app update, tracking was shown as active in the background although its service was gone | Phone |
| 13 | The tracking notification was never shown on Android 13, and did not return when dismissed | Phone |
| 14 | "Last synced" showed a time while records waited; retries could take 8 minutes after reconnecting | Phone |
| 15 | On Android 16 the camera opened once and then did nothing | Emulator |
| 16 | Changing to precise location during a trip had no effect | Emulator |
| 17 | Waiting records were shown as "Failed" and sent ones as "Duplicate"; much of the Tamil app was in English; large text and the gesture bar covered labels; finished trips offered "Start Journey" | Emulator |
| 18 | Every release build was signed with the public debug key without a warning | Release check |
| 19 | The lockout test suite could make unrelated tests fail at random | Regression |
| 20 | After the phone killed the app during a trip, the tracking service did not come back until the app was opened | Phone |

Also added: show password, pull to refresh on a trip, a warning about battery saver, and `allowBackup` switched off so trip data does not reach cloud backups.

## How records are kept now

- Every submission gets one id, is written to the phone first and is then sent. Retries use the same id on both the direct and the sync route, and the server applies it once.
- Earlier waiting records are sent before a new one.
- A photo is copied into the app's own storage and linked to its record, even if that record is still waiting. It is deleted only after the server stored it.
- A refused record stays in the Sync Center with the reason until the driver removes it.
- Signing out or changing driver with undelivered records needs confirmation.
- Trip, dashboard, expenses and profile are saved for offline reading and marked as saved copies. They are wiped on sign-out.

There is no database migration in this phase; the server still has 10.

## Results

| Check | Result |
|---|---|
| `npm run check` | Pass. 126 unit tests: API 60, web 5, customer 2, driver 59 |
| `npm run test:integration -w @webd3/api` | 63 passed in 14 files, three runs in a row after fixing defect 19 |
| Browser suites | Admin 19 passed, 20 skipped by design; customer 1 passed |
| `npx expo-doctor` | 18 of 18 |
| Staging | 8 containers healthy; trial balance equal (₹1,97,208.00 on both sides) |
| Real phone | See the device report. Walk, cleaner, restart, battery saver and POD passed |
| CI on GitHub for this branch | 9 of 9 jobs passed for `b813dfd` |

| Build | Size | SHA-256 |
|---|---|---|
| Test APK (debug key), release mode | 98,385,027 bytes | `707bdbd9d2fa8c3d8a3bad8c3d9c1ac0ae681c1cdb9eb913f9ee06025bf584eb` |
| Staging bundle (debug key) | 56,278,113 bytes | `41c28dc2d46f6954dc48da8108fa6808dc83a9a4332a4c037e4a73caf58912af` |

A bundle was also signed with a temporary private key, since deleted, to prove that route.

The phone has a later test APK with the recovery fix (98,385,043 bytes, `d99959f8ef403c735f017f9b59771cff05761aec6e3e71d3fd7892c0de52b4e6`).

Xiaomi, Redmi and Poco phones need two settings for the driver app: **Autostart** on, and Battery saver on **No restrictions**.

## Dependencies

Unchanged from Phase 9.2: 35 advisories (1 critical, 13 high, 21 moderate), from the Expo SDK 52 tools, the Prisma CLI and `react-native-svg`. No compatible fixes exist and none was forced. See [security-review.md](security-review.md).

## Repeat the device tests

```powershell
node scripts/device-test-proxy.mjs
```
```powershell
adb reverse tcp:3001 tcp:3001
```
```powershell
$env:DEMO_PASSWORD = (Get-Content "$env:LOCALAPPDATA\WebD3Staging\demo-password.txt" -Raw).Trim()
```
```powershell
$env:NODE_TLS_REJECT_UNAUTHORIZED = '0'  # self-signed local certificate only
```
```powershell
node scripts/device-test-trip.mjs create
```

`device-test-trip.mjs` also has `dispatch`, `access`, `status`, `complete`, `deactivate` and `activate`.
