# Production Release Checklist & Approval Gates

All mandatory gates below must be verified and signed off before live production cutover.

## Mandatory Pre-Production Gates
- [x] **Code & Automated Regression**: `npm run check` (70 unit tests, 0 lint errors), 28/28 PostgreSQL integration tests (Phases 1–9), 20/20 Playwright E2E tests.
- [x] **Multi-Tenant & RBAC Security Audit**: Cross-tenant IDOR, cross-customer PTL privacy, internal note isolation, finance role gating, and session revocation verified.
- [x] **Encrypted DB Backup & Disposable Restore Drill**: Verified AES-256-CBC backup & exact row-count restoration across all 8 migrations.
- [x] **Runtime Dependency Security**: 0 runtime advisories in `@webd3/api`, `@webd3/web`, and `@webd3/customer`.
- [ ] **BLOCKER (Critical) — Docker Staging Bring-Up**: Execute `docker-compose.staging.yml` on a Docker-enabled Linux host with valid TLS certs, live ClamAV (`clamd`), private S3/KMS object storage, and non-root containers.
- [ ] **BLOCKER (Critical) — Physical Android Device Acceptance**: Complete `docs/driver-device-testing.md` on real Android hardware and build signed release AAB/APK with private keystore.
- [ ] **BLOCKER (High) — Chartered Accountant Tax Sign-Off**: Obtain written CA confirmation on GTA GST treatment, SAC codes, TDS, and invoice format (`docs/client-requirements-validation.md`).
- [ ] **BLOCKER (High) — Client UAT Sign-Off**: Obtain signed `docs/client-acceptance-checklist.md`.
- [ ] **BLOCKER (High) — Managed Backups & Secrets Manager**: Provision managed PostgreSQL PITR, private S3 versioning/encryption, and production secret vault (never `.env` files in Git).
- [ ] **BLOCKER (Critical) — Explicit Production Cutover Authorization**: Written approval from client sponsor and release manager.

## Rollback Strategy
1. Take an encrypted pre-migration PostgreSQL snapshot before running `npx prisma migrate deploy`.
2. Deploy versioned immutable container image tags (never `:latest`).
3. If post-deployment smoke tests fail: redeploy previous container tag; if a schema migration must be undone, restore from the pre-migration encrypted snapshot rather than running destructive `DROP` statements against live customer data.
