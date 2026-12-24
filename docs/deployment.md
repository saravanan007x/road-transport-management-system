# Web D3 Solutions Transport ERP — Deployment, Architecture & Observability Guide

## 1. System Architecture

```mermaid
flowchart LR
  User["Transport Office Users\n(Browser / Mobile)"] -->|HTTPS 443| Proxy["Nginx Reverse Proxy\n(TLS 1.2/1.3, HSTS, Headers)"]
  Proxy -->|"/"| Web["React SPA Container\n(nginx-unprivileged:8080\nCode-Split Assets)"]
  Proxy -->|"/api/*"| API["NestJS API Container\n(Non-Root node:3000)"]
  API -->|SQL / TLS| PG["PostgreSQL 17\n(Internal Network Only)"]
  API -->|"zINSTREAM TCP 3310"| Clam["ClamAV Daemon\n(Internal Network Only)"]
  API -->|S3 API SSE-AES256/KMS| S3["Private S3 / MinIO\n(No Public Access)"]
  Worker["Background Notification Worker\n(Non-Root node, No HTTP Port)"] -->|Outbox & Reminders| PG
  Worker -->|SMTP / HTTPS| Ext["Configured Email / SMS / WhatsApp\n(External Providers)"]
```

### Runtime Service Identities & Network Isolation
- **Edge Network (`edge`)**: `proxy` (exposes `80`/`443` only), `web` (unprivileged Nginx UID 101, port `8080`, read-only rootfs), `api` (non-root `node`, port `3000`, read-only rootfs).
- **Internal Network (`internal`, `internal: true`)**: `db` (PostgreSQL 17), `clamav` (ClamAV 1.4), `minio` (S3-compatible staging object storage), `api`, and `worker`. Neither PostgreSQL, ClamAV, nor MinIO exposes host ports in `docker-compose.staging.yml`.
- **Docker Verification Note**: Dockerfiles (`apps/api/Dockerfile`, `apps/web/Dockerfile`), Nginx configs (`deploy/nginx/nginx.conf`, `deploy/nginx/web-spa.conf`), and Compose manifests (`docker-compose.yml`, `docker-compose.staging.yml`) are complete and statically verified, and the compiled API, standalone worker (`dist/worker.js`), and `scripts/deploy-smoke.ps1` were verified live on the Windows test host. Live `docker compose up` container build/runtime execution requires a Docker-enabled Linux/staging host and has not yet been executed because Docker Engine is not installed on the local development workstation.

---

## 2. System Prerequisites

| Environment | Minimum Requirements |
|---|---|
| **Local Development** | Node.js 22+, npm 10+, PostgreSQL 16/17, OpenSSL 3.x (for backup testing) |
| **Staging / Small SME (up to ~25 concurrent users)** | 2 vCPU, 4–6 GB RAM (2 GB reserved for ClamAV signatures, 1 GB API, 1 GB PostgreSQL, 512 MB Worker, 512 MB Web/Proxy/MinIO), 50 GB SSD + off-host encrypted backup storage, valid TLS certificate |
| **Production** | Managed PostgreSQL 16/17 with automated encrypted backups & PITR, managed private S3/GCS/Azure Blob bucket with KMS encryption and public access blocked, dedicated ClamAV service, TLS load balancer / WAF, external secrets manager, centralized log/metric collector |

---

## 3. Environment Setup

1. Copy the appropriate sanitized template:
   - Local development: `apps/api/.env.example` → `apps/api/.env`
   - Staging: `apps/api/.env.staging.example`
   - Production: `apps/api/.env.production.example`
2. Generate a cryptographically random 32-byte hex encryption key:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
3. Never commit `.env`, TLS private keys, or backup passphrases to Git.

---

## 4. Controlled Deployment & Migration Procedure

### Staging / Containerized Rollout
1. **Take a verified pre-release backup** before applying any migration (`scripts/backup-db.sh` or `scripts/backup-db.ps1`).
2. **Build application images**:
   ```bash
   docker compose -f docker-compose.staging.yml build
   ```
3. **Run Prisma migrations explicitly in a single one-off container** (never rely on parallel API replicas racing to migrate):
   ```bash
   docker compose -f docker-compose.staging.yml run --rm api npx prisma migrate deploy
   ```
4. **Start / roll out services**:
   ```bash
   docker compose -f docker-compose.staging.yml up -d
   ```
5. **Run post-deploy smoke test**:
   - Linux/macOS: `./scripts/deploy-smoke.sh https://staging.example.com`
   - Windows: `.\scripts\deploy-smoke.ps1 -BaseUrl https://staging.example.com`
6. **Provision initial Platform Super Admin** (only once on a clean installation):
   ```bash
   docker compose -f docker-compose.staging.yml run --rm api npm run admin:create
   ```
7. **Onboard Tenant Companies**: Company owners register via the UI onboarding screen (`Create company`), configure branches, tax profiles, document series, compliance rules, and assign RBAC roles to staff.

### Local Non-Docker Operation
```bash
npm install
npm run db:deploy -w @webd3/api
npm run build -w @webd3/api
npm run build -w @webd3/web
# Terminal 1: API
npm run start -w @webd3/api
# Terminal 2: Background Notification & Reminder Worker
npm run worker:start -w @webd3/api
```

---

## 5. Observability, Health Probes & Alerting Thresholds

### Health Endpoints (Public, Minimal, Non-Disclosing)
- `GET /api/health` — Liveness + lightweight `SELECT 1` DB check (`{ "status": "ok", "db": "ok", "timestamp": "..." }`). Exposes **zero** configuration, versions, credentials, or internal hostnames.
- `GET /api/health/ready` — Readiness probe returning `200 { "ready": true }` only when PostgreSQL responds; returns `500` when the DB is unreachable so load balancers drain traffic automatically.

### Operational Diagnostics Endpoint (Authenticated: `audit.read` or `platformAdmin`)
- `GET /api/ops/diagnostics` returns:
  - Request counters: `totalRequests`, `serverErrors5xx`, `clientErrors4xx`, `errorRate5xxPct`, `authFailures`, `authLockouts`, `quarantinedUploads`, `uptimeSeconds`
  - Runtime telemetry: `memoryRssMb`, `heapUsedMb`, `dbPingMs`
  - Queue health: `queuedOutbox`, `failedOutbox`, `deadLetterOutbox`
  - Security status: `quarantinedDocuments`, `storageProvider`, `malwareScannerConfigured`
  - Active alert flags (`activeAlerts[]`) and configured thresholds

### Structured Logging & Correlation IDs
- Every HTTP request gets an `X-Request-Id` header (propagated from reverse proxy or generated as UUID) echoed in responses and logged in JSON (`ts`, `level`, `correlationId`, `method`, `path`, `status`, `durationMs`).
- `redactSensitive()` strips `password`, `token`, `secret`, `authorization`, `cookie`, `apiKey`, `accountNumber`, `gstin`, and `pan` before writing logs.
- `worker.ts` emits structured JSON events (`worker_started`, `tick_complete`, `tenant_tick_failed`, `shutdown_initiated`) with graceful `SIGTERM`/`SIGINT` handling.

### Recommended Operational Alerting Thresholds

| Signal | Threshold | Severity | Recommended Action |
|---|---|---|---|
| `/api/health/ready` non-200 | > 2 consecutive probes (60s) | Critical | Page on-call; check PostgreSQL & API container logs |
| 5xx Error Rate (`errorRate5xxPct`) | > 1.0% over ≥ 20 requests | Critical | Inspect JSON logs by `correlationId`; prepare rollback |
| Notification Dead-Letter Queue (`deadLetterOutbox`) | > 5 messages | Warning | Check SMTP/SMS/WhatsApp provider status; replay via `/api/notifications/outbox/:id/retry` |
| Auth Brute-Force Lockouts (`authLockouts`) | > 10 / hour | Warning | Inspect source IPs & `AuditEvent` for credential stuffing |
| Quarantined Uploads (`quarantinedDocuments`) | Any spike or `SCAN_FAILED` | Warning | Verify ClamAV container health (`clamdcheck.sh`) and memory |
| Automated Daily Backup | Missing or SHA-256 verification failure | Critical | Re-run backup manually; check disk/object-storage permissions |

---

## 6. Safe Application & Migration Rollback Strategy

1. **Application-Only Rollback** (when migration is additive/backward-compatible, e.g., new indexes or nullable columns):
   - Re-tag and deploy the previous container image (`docker compose -f docker-compose.staging.yml up -d`), then re-run `deploy-smoke.sh`.
2. **Schema-Breaking Migration Rollback**:
   - **Never** run destructive `DROP TABLE` / `DROP COLUMN` reverse scripts against production data without a verified snapshot.
   - Put the proxy in maintenance mode → restore the pre-release encrypted backup into a fresh database (see [Disaster Recovery Guide](disaster-recovery.md)) → swap `DATABASE_URL` → start previous application image → run `deploy-smoke.sh`.
3. **Troubleshooting Quick Checks**:
   - `403 Invalid request origin`: verify `APP_ORIGIN` exactly matches the browser scheme+host+port (comma-separated list supported).
   - `503` / startup crash in production: inspect startup stderr for `validateEnvironment()` messages (missing `DATA_ENCRYPTION_KEY`, `STORAGE_PROVIDER=LOCAL`, non-HTTPS `APP_ORIGIN`, etc.).
   - Uploaded documents stuck in `QUARANTINED`: check `GET /api/ops/diagnostics` (`malwareScannerConfigured`), inspect ClamAV connectivity, then trigger `POST /api/documents/:id/rescan`.
