# Phase 9.1 — Live Containerized Staging Verification Report

## 1. Host & Runtime Environment
- **Docker Engine**: `29.10.2` (`build 57d3ebd`), **Docker Compose**: `v5.8.1`, Context: `docker-desktop` (`16 CPUs`, `15.58 GiB RAM`).
- **Isolation**: Dedicated Compose project `webd3-staging`, isolated Docker volumes (`pgdata_staging`, `minio_data_staging`), internal air-gapped network (`internal: true`) for `db`, `minio`, `clamav`, and `worker`, and strictly loopback-bound Nginx HTTPS ports (`127.0.0.1:8088`, `127.0.0.1:8443`, `127.0.0.1:8444`) with zero conflicts against host services on `80`/`443`/`3000`/`3001`/`5173`/`5174`.
- **Secrets & TLS**: Cryptographically random secrets (`staging.env`) and self-signed SAN TLS certificates (`fullchain.pem`, `privkey.pem`) generated outside Git in `%LOCALAPPDATA%\WebD3Staging\`.

## 2. Live Staging Application URLs & Madurai Demo Access
- **Admin Web Dashboard (HTTPS)**: `https://127.0.0.1:8443/`
- **Customer Portal PWA (HTTPS)**: `https://127.0.0.1:8444/`
- **HTTP Redirect Check**: `http://127.0.0.1:8088/` → `301 Moved Permanently` to HTTPS.
- **Madurai Regional Demo Tenant (`Vaigai Roadlines Pvt Ltd (Demo)`)**:
  - Owner: `owner@vaigai-demo.test`
  - Customer Admin (Pandian Textiles): `cust.admin@pandian-demo.test`
  - Customer Shipment Viewer: `cust.viewer@pandian-demo.test`
  - Driver Mobile User: `driver.muthu@vaigai-demo.test`
  - Ephemeral staging demo password stored locally outside Git at `%LOCALAPPDATA%\WebD3Staging\demo-password.txt`.

## 3. Running Container Inventory & Resource Usage (`docker stats --no-stream`)

| Container | Image | Status | Exposed Ports | CPU % | Memory Usage / Limit |
|---|---|---|---|---|---|
| `webd3-staging-api-1` | `webd3-staging-api` | `Up (healthy)` | `3000/tcp` (internal/edge) | `5.14%` | `63.3 MiB / 1 GiB` |
| `webd3-staging-worker-1` | `webd3-staging-worker` | `Up (healthy)` | internal only | `0.02%` | `62.96 MiB / 512 MiB` |
| `webd3-staging-web-1` | `webd3-staging-web` | `Up (healthy)` | `8080/tcp` (edge) | `0.00%` | `17.82 MiB / 256 MiB` |
| `webd3-staging-customer-1` | `webd3-staging-customer` | `Up (healthy)` | `8080/tcp` (edge) | `0.00%` | `12.56 MiB / 256 MiB` |
| `webd3-staging-proxy-1` | `nginx:1.27-alpine` | `Up (healthy)` | `127.0.0.1:8088->80, :8443->443, :8444->444` | `0.02%` | `18.02 MiB / 256 MiB` |
| `webd3-staging-db-1` | `postgres:17-alpine` | `Up (healthy)` | `5432/tcp` (internal only) | `0.00%` | `80.52 MiB / 1 GiB` |
| `webd3-staging-minio-1` | `coollabsio/minio:latest` | `Up (healthy)` | `9000-9001/tcp` (internal only) | `0.03%` | `76.38 MiB / 512 MiB` |
| `webd3-staging-clamav-1` | `clamav/clamav:stable` | `Up (healthy)` | `3310/tcp` (internal only) | `3.43%` | `1.036 GiB / 3 GiB` |
| `webd3-staging-minio-init-1` | `webd3-staging-api:latest` | `Exited (0)` | one-shot init | — | Created private bucket `webd3-documents-private` |

## 4. Genuine Staging Defects Found & Resolved During Live Bring-Up
1. **S3 Credential Binding (`apps/api/src/storage.ts`)**: `S3FileStorage` did not pass explicit `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` to `S3Client`. Fixed to accept `S3_*` or `AWS_*` credentials.
2. **MinIO Public Registry & SSE-S3 Encryption (`docker-compose.staging.yml`)**: Docker Hub `minio/minio` returned pull access denied; switched to `coollabsio/minio:latest` with `mc ready local` healthcheck, added `MINIO_KMS_SECRET_KEY` for live `AES256` SSE-S3 encryption, and replaced `minio/mc` init with `@aws-sdk/client-s3` using the built API image.
3. **Air-Gapped ClamAV Signatures (`docker-compose.staging.yml`)**: `clamav/clamav:1.4_base` failed DNS lookup for `database.clamav.net` on the air-gapped `internal: true` network; switched to `clamav/clamav:stable` with `CLAMAV_NO_FRESHCLAM=true` (pre-bundled virus database, 100% air-gapped, `mem_limit: 3g`).
4. **Worker Container Healthcheck (`docker-compose.staging.yml`)**: `worker` inherited the API HTTP healthcheck on port 3000; added explicit process check `pgrep -f 'dist/worker.js'`.
5. **Staging Secure Cookie Flag (`apps/api/src/customer-portal.ts`)**: Updated cookie `secure` flag to honor `COOKIE_SECURE=true` in `NODE_ENV=staging` as well as `production`.
6. **Madurai Demo Sequence Collision (`apps/api/scripts/seed-madurai-demo.ts`)**: Seeding fixed demo document numbers without initializing `DocumentSequence` caused the first newly created quotation to collide with `QTN/MDU/2026-27/0001`. Added `DocumentSequence` seeding (`nextNumber: 10`) for all demo branches and document types.

## 5. Observed Verification Results (`scripts/verify-staging.mjs` & Live Container Drills)
- **Migrations**: `npx prisma migrate deploy` applied all **8** migrations cleanly on `webd3_staging` (`8|8|0` — 8 applied, 0 rolled back).
- **Proxy, Security Headers & Health**: HTTP `301` → HTTPS, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `sw.js` `Cache-Control: no-store`, `/api/health` → `{"status":"ok","db":"ok"}`.
- **Auth & RBAC**: Admin (`HttpOnly; Secure`), Customer Admin, Customer Viewer (`403` on finance, `financial: null`), Driver (`403` on admin/trial balance), Customer blocked (`403`) from admin & driver APIs.
- **Live ClamAV + Private MinIO S3 SSE-S3**:
  - Clean PDF upload: `scanStatus = CLEAN`, `quarantined = false`, `storageProvider = S3`, authenticated download exact SHA-256 match.
  - Runtime-constructed EICAR-in-PDF stream: **LIVE ClamAV detected & quarantined (`HTTP 400`)**.
  - Unauthenticated direct MinIO HTTP GET: **DENIED (`HTTP 403`)**.
- **Full Cross-App Lifecycle on Live Staging**: Customer Enquiry (`ENQ/2026-27/0010`) → Admin Quote (`QTN/MDU/2026-27/0010`, purchase cost redacted for customer) → Customer Accept & Booking (`BKG/2026-27/0010`) → Admin Confirm, Trip (`TRP/MDU/2026-27/0010`), Final LR (`LR/MDU/2026-27/0010`), Loading, Checklist, Dispatch → Driver `DRIVER_APP_GPS` batch, Diesel Expense, Delivery & POD PDF upload via ClamAV+S3 → Customer Tracking & Public Share Link create/view/revoke → Admin POD Verify & Finalized GST Invoice (`INV/MDU/2026-27/0010`, `INR 24,640`) → Customer Payment Report (`PENDING_VERIFICATION`) → Admin Verify Payment → Balanced Trial Balance (`DR 49,280.00 === CR 49,280.00`, `isBalanced: true`).
- **Staging Encrypted DR Drill**: `pg_dump` (`382,867` bytes) → AES-256-CBC encrypted (`382,896` bytes) → SHA-256 verified decrypt → restored into disposable `webd3_staging_dr_verify` → exact count match (`8|1|3|2|3` === `8|1|3|2|3`) → disposable DB dropped.
- **Service Restart Recovery**: `docker compose restart api worker` → both containers recovered to `(healthy)` in 8 seconds.
- **Live HTTPS Staging Screenshots**: Captured in `docs/screenshots/staging-https-admin.png` and `docs/screenshots/staging-https-customer.png`.

## 6. Physical Android Handset Status (Observed Separately)
- Connected device detected via ADB: **Xiaomi `2201116PI` (Android 13, serial `e618f3f47206`)**.
- `adb reverse tcp:3001 tcp:3001` **SUCCEEDED** (`UsbFfs tcp:3001 tcp:3001`).
- `adb install -r apps\driver\android\app\build\outputs\apk\debug\app-debug.apk` returned Xiaomi MIUI's OS security restriction: `Failure [INSTALL_FAILED_USER_RESTRICTED: Install canceled by user]`.
- **Action Required on Phone**: On the Xiaomi handset, enable **Settings → Additional Settings → Developer Options → Install via USB** and tap **Install** on the on-screen confirmation prompt, then re-run `adb install -r`. No Android security protections were bypassed.

## 7. Startup & Shutdown Commands
```powershell
$env:PATH = "C:\Users\PC\AppData\Local\Programs\DockerDesktop\resources\bin;$env:PATH"
$envFile = Join-Path $env:LOCALAPPDATA 'WebD3Staging\staging.env'

# Start staging stack
docker compose -p webd3-staging -f docker-compose.staging.yml --env-file $envFile up -d

# Check health & stats
docker compose -p webd3-staging -f docker-compose.staging.yml --env-file $envFile ps

# Stop staging stack (preserves isolated staging volumes)
docker compose -p webd3-staging -f docker-compose.staging.yml --env-file $envFile down
```
