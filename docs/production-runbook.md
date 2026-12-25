# Production & Staging Operations Runbook

## 1. Staging / Production Deployment (Docker-Enabled Linux Host)
1. Provision required secrets in the host secret manager or protected `0600` env file (never committed to Git): `POSTGRES_PASSWORD`, 64-hex `DATA_ENCRYPTION_KEY`, `APP_ORIGIN` (comma-separated HTTPS admin + customer portal origins), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `SMTP_*`.
2. Place valid TLS certificates (`fullchain.pem`, `privkey.pem`) in `./deploy/certs` (read-only mount to Nginx).
3. Run database migrations explicitly before starting new containers:
   ```bash
   docker compose -f docker-compose.staging.yml run --rm api npx prisma migrate deploy
   ```
4. Bring up the full stack (`db`, `clamav`, `minio`, `api`, `worker`, `web`, `customer`, `proxy`):
   ```bash
   docker compose -f docker-compose.staging.yml up -d --build
   ```

## 2. Post-Deployment Smoke Tests
- `curl -fsS https://<admin-domain>/api/health` → expect `{"status":"ok","db":"ok",...}`.
- `curl -fsS https://<admin-domain>/` and `https://portal.<domain>/` → expect HTTP 200 with HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`.
- Verify `https://portal.<domain>/sw.js` returns `Cache-Control: no-store, no-cache, must-revalidate`.
- Upload a test PDF and verify ClamAV scan transitions status to `CLEAN` (and fails closed to quarantine if ClamAV is stopped).
- Confirm `/api/auth/forgot-password` does NOT return `developmentResetToken` (`ALLOW_DEV_RESET_TOKEN=false`).

## 3. Disaster Recovery & Backup Restoration
- **RPO / RTO Targets**: Logical encrypted daily/hourly `pg_dump` (RPO ≤ 24h / 1h); for RPO < 5 min, enable managed PostgreSQL continuous WAL archiving (PITR) on the cloud host.
- **Restore Verification Command (Disposable DB Only — Never Overwrite Production!)**:
  ```bash
  createdb -h <host> -U <user> webd3_dr_verify
  pg_restore -h <host> -U <user> -d webd3_dr_verify --no-owner --no-privileges decrypted.dump
  ```
- **Critical Note**: A database backup alone is incomplete without private S3 object storage backups and secure off-site recovery copies of `DATA_ENCRYPTION_KEY`.

## 4. Monitoring & Incident Escalation
- Monitor `/api/health`, `/api/ops/diagnostics` (admin-only metrics: 5xx rate, auth lockouts, quarantined uploads), PostgreSQL connection pool, disk space, and `worker` outbox dead-letter counts.
- Escalation order: L1 Transport Ops Helpdesk → L2 Application / DevOps Engineer → L3 Database / Security Lead.
