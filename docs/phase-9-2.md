# Phase 9.2 — Critical Defects, Driver Recovery, Financial Integrity and Release Checks

Date: 28 December 2026. Branch `phase-9.2`, not pushed. Decision: **not ready for production** (see [release-readiness.md](release-readiness.md)).

## Defects found and fixed

| # | Defect | Effect | Fix |
|---|---|---|---|
| 1 | Driver app missing `query-string` and `expo-font` | The Android bundle could not be built | Declared Expo SDK 52 compatible versions; standard Metro config |
| 2 | Payments and settlements were not safe under concurrency | 11 of 14 new race tests failed: duplicate settlements and bills, lost cash updates, HTTP 500 on duplicates. A payment could also name another company's customer | Idempotency key claimed in the same transaction as the work, row locks, atomic balance changes, company checks |
| 3 | Offline driver expense/advance retries could post twice, and a rejected record was reported as "already applied" | Duplicate or silently lost claims | Idempotent by client operation id; rejected records stay visible as rejected |
| 4 | Login lockout kept in process memory | Cleared by a restart and not shared between instances. Customer lockout was per email only, so anyone could lock a customer out | One PostgreSQL counter table used by all three sign-ins |
| 5 | Forgot-password returned 500 for real accounts when mail was down, 200 for unknown ones | Revealed which accounts exist | Mail is sent without affecting the response |
| 6 | Tracking shown as active without background permission; no location service was started | Drivers and office believed a trip was tracked | State is derived from evidence (below) |
| 7 | Any HTTP 400/404 deleted buffered GPS points; one invalid point rejected its whole batch; points recorded in a trip but uploaded after completion were refused | Lost trip history | The server answers per point; the device deletes only answered points |
| 8 | Tracking continued after trip completion or reassignment | Private movement could be recorded | Tracking stops; the server refuses points outside the driver's part of the trip |
| 9 | Only the newest 100 queue records were considered for sync | Older unsent records could be stranded | All unsent records are read, oldest first |
| 10 | Release APK bundling failed on Windows | Only debug builds, which need a development server, could be produced | `EXPO_NO_METRO_WORKSPACE_ROOT` in the build script |
| 11 | The staging proxy kept old container addresses | HTTP 502 after an API or web rollout | nginx re-resolves service names through Docker DNS |
| 12 | Release builds ignored the configured API address and used the emulator address | An installed release app could not reach any server | Settings are read so that Expo inlines them; the build script and CI fail if the address is missing |
| 13 | On a shared truck, a customer could see another customer's stop as the current location | Disclosure of another customer's address | Events are limited to the customer's own consignment and the trip as a whole. The old test passed only when two timestamps differed; it now always checks this case |
| 14 | Unit test exclude patterns were expanded by Linux shells | API and web checks would have failed on GitHub | Patterns quoted |

## Payments

- The web app sends one key per submission and reuses it for a double click or a retry until the server confirms. The same key with a different payload or user gets 409. A failed request leaves no key, so it can be retried.
- Two separate payments of the same amount are both posted: only the key identifies a repeat, never the amount.
- No historical transaction was changed. Corrections still go through refunds and reversals.
- Lock order is source record, cash account, invoices or bills, then journal.

Left for the accountant, unchanged: payments to a DRIVER party post to account 2100, the same as transporters; a bounced cheque changes the clearance status but posts no ledger entry.

## Sign-in lockout

| Setting | Default | Meaning |
|---|---|---|
| `LOGIN_LOCKOUT_THRESHOLD` | 10 (customer portal 5) | Failures per account **and** address |
| `LOGIN_LOCKOUT_IP_THRESHOLD` | 100 | Attempts from one address over all accounts |
| `LOGIN_LOCKOUT_WINDOW_MINUTES` | 15 | Lock length; it is not extended by further attempts |

Each attempt is counted before the password is checked, so parallel guesses cannot exceed the limit. Table keys are HMACs, not emails or addresses, and expired rows are removed. Unknown accounts are counted and answered exactly like real ones.

**Trade-off:** there is no account-wide lock, because that would let anyone lock a user out. Guessing one account from many addresses is therefore limited per address only. Staff behind one office address share the address limit. `TRUST_PROXY` must match the proxy chain, or all users share one address.

The general request limiters (`express-rate-limit`, public tracking, webhooks) are still per instance.

## Location tracking states

| State | Shown when |
|---|---|
| Permission not granted | No location permission |
| Waiting for location | Service registered but no recent position (more than 5 minutes, or 3 intervals). Normal while parked |
| Sharing, foreground only | Recent position, no background permission |
| Sharing, including background | Recent position and background permission |
| Recording offline | Recent position, uploads failing, points waiting |
| Interrupted | Location switched off, or the service is no longer registered |
| Stopped | Not tracking, with the reason: driver, trip ended, reassigned, permission removed, signed out |

Without background permission the app still starts Android's visible foreground service, which Android allows, and says that sharing may stop when the app closes.

**Retention.** A point is deleted from the phone only when the server has stored it, already had it, or explicitly rejected it. Otherwise it stays until the same driver signs out (after a warning) or another driver signs in.

**Limits.** While offline, the phone cannot learn that a trip was completed; it keeps recording until it reconnects, then the server refuses the later points and the phone deletes them. A parked phone with the app closed learns of completion at its next movement. The server allows 30 minutes before dispatch for slow device clocks. Tamil texts need review by a native speaker.

Device GPS, manual updates, stale positions and third-party GPS keep their separate labels.

## Migrations

Two additive migrations, 10 in total: `20261228120000_phase9_2_payment_idempotency` (nullable column and unique index) and `20261228130000_phase9_2_login_throttle` (new table).

## Continuous integration

`.github/workflows/ci.yml` runs on pull requests and on pushes to `main` and `phase-*`: lint, Prisma validation, builds, unit tests, migrations and drift check, PostgreSQL integration tests, driver bundle, both browser suites. Permissions are read-only, actions are pinned by commit, databases are throwaway, no secrets are used and nothing is deployed. The `CI passed` job fails if any job was skipped; make it the required check on `main`.

`.github/workflows/android.yml` is slow and runs by hand, before every release and after native dependency changes. Its APK is signed with the public debug key and is for testing only.

The workflows have **not run on GitHub**, because nothing was pushed. The commands of the `checks` and `integration` jobs were run in clean `node:22` and `postgres:17` Linux containers and passed. The browser suites were run on Windows only.

## Results on 28 December 2026

| Check | Command | Result |
|---|---|---|
| Lint, builds, unit tests | `npm run check` | Pass. 105 unit tests: API 60, web 5, customer 2, driver 38 |
| PostgreSQL integration | `npm run test:integration -w @webd3/api` | 59 passed in 13 files (31 new); same in Linux |
| Admin browser suite | `npm run test:e2e -w @webd3/web` | 19 passed, 20 skipped. Each test runs at one screen size and is skipped at the others by design |
| Customer browser suite | `npm run test:e2e -w @webd3/customer` | 1 passed; repeated 4 times after fixing an ambiguous selector |
| Expo | `npx expo-doctor` in `apps/driver` | 18 of 18 |
| Staging | `scripts/verify-staging.mjs` | Pass twice in a row. It now also completes its trip and checks that later GPS points are refused |
| Staging, new | `scripts/verify-staging-phase9-2.mjs` | Concurrent payments, exact lockout, lockout after an API restart: pass |

**Failures on the way.** The first full run failed on defect 13. One customer browser run failed because its selector matched both a table cell and a heading; the test was corrected, not the app. One staging run failed because the previous run had left its trip open; the script now completes it.

**Staging.** A database backup was taken before migrating. The two migrations left the existing company, trip, payment, journal and user counts unchanged. The checks then added fictional trips, invoices and payments. All 8 containers are healthy.

### Android build

| Item | Value |
|---|---|
| Command | `scripts/build-driver-apk.ps1 -Profile physical_device -GradleTask assembleRelease` |
| File | `apps/driver/android/app/build/outputs/apk/release/app-release.apk` (not in Git) |
| Size | 98,306,139 bytes (93.75 MB) |
| SHA-256 | `a4b4072ee2960907f0a7f35cd823ae5ffa9c21b805f347a75a943f421b5af2cc` |
| Package | `com.webd3solutions.transport.driver.dev` 1.0.0 (1), min SDK 24, target SDK 35, 4 ABIs |
| Tools | JDK 17.0.12, Android SDK 36 |
| API address | `http://127.0.0.1:3001/api`, over USB with `adb reverse` |
| Signing | Public debug key. **Testing only, not for distribution** |

The 161 MB debug APK of 25 December predates these fixes; do not use it. The manifest still asks for microphone, overlay and storage permissions that Expo modules add; review them before a store release.

### Physical handset

**Blocked.** `adb devices -l` listed no device. Nothing was installed, and launch, login, camera, POD, GPS, offline sync, permission withdrawal, logout and endurance are untested on a real phone. Steps: [driver-device-testing.md](driver-device-testing.md).

## Still blocking production

1. Handset testing.
2. A release build signed with a private key.
3. Client acceptance.
4. Chartered Accountant approval of the tax settings.
5. Production infrastructure.
6. A first passing CI run on GitHub, and the required check on `main`.

## How to repeat the staging checks

```powershell
$env:DEMO_PASSWORD = (Get-Content "$env:LOCALAPPDATA\WebD3Staging\demo-password.txt" -Raw).Trim()
```
```powershell
$env:NODE_TLS_REJECT_UNAUTHORIZED = '0'  # self-signed local certificate only
```
```powershell
node scripts/verify-staging.mjs
```
```powershell
node scripts/verify-staging-phase9-2.mjs before "$env:TEMP\lock.json"
```
```powershell
docker restart webd3-staging-api-1
```
```powershell
node scripts/verify-staging-phase9-2.mjs after "$env:TEMP\lock.json"
```

If Windows has reserved port 55432, start the test database on another port and set `WEBD3_TEST_DB_PORT` before the browser tests.
