# Web D3 Solutions Transport ERP — Backup & Disaster Recovery Plan

## 1. Recovery Objectives & Scope Distinction

| Capability | Logical Encrypted Backups (Implemented & Verified) | Managed Point-in-Time Recovery / PITR (Infrastructure Prerequisite) |
|---|---|---|
| **Mechanism** | Automated `pg_dump --format=custom` + OpenSSL AES-256-CBC (PBKDF2 200,000 iterations) + SHA-256 checksum manifest (`scripts/backup-db.sh` / `scripts/backup-db.ps1`) | Continuous PostgreSQL WAL archiving on managed cloud PostgreSQL (RDS / Cloud SQL / Azure Flexible Server) |
| **Target RPO** | Up to 24 hours (daily scheduled dump) or 1–6 hours (hourly cron dump) | ≤ 5 minutes (requires managed WAL archiving — **not yet provisioned**) |
| **Target RTO** | 15–45 minutes depending on database size and network transfer | 15–30 minutes |
| **Verification Status** | **Verified live on 2026-12-24** against isolated PostgreSQL 17 disposable database | **Not configured** — must be enabled and drill-tested on production cloud database before go-live |

> **Honesty Boundary**: This repository implements and verifies encrypted logical backup and restoration scripts. Managed cloud Point-in-Time Recovery (PITR), off-site cross-region S3 replication, and automated cron/scheduler execution in production must be configured and tested on the actual production hosting platform before go-live.

---

## 2. Encrypted Database Backup Procedure

### Features Implemented in `scripts/backup-db.ps1` and `scripts/backup-db.sh`
- Strips Prisma-only `?schema=...` query parameters cleanly before invoking `pg_dump`.
- Produces PostgreSQL custom-format dumps (`--format=custom --no-owner --no-acl`) into a temporary file, encrypts immediately with OpenSSL `aes-256-cbc -salt -pbkdf2 -iter 200000` using a passphrase passed via environment variable (never on the command line or stored on disk), and deletes the temporary plaintext dump in a `finally`/`trap` block.
- Generates a `.sha256` integrity checksum manifest alongside every `.dump.enc` artifact.
- Performs an immediate post-encryption decryption sanity check (streaming to `/dev/null` / `NUL`).
- Enforces configurable retention pruning (`RETENTION_DAYS`, default `30` days).

### Commands
- **Linux / Docker Host**:
  ```bash
  DATABASE_URL="postgresql://..." \
  BACKUP_PASSPHRASE="<32+ char secret from vault>" \
  OUTPUT_DIR="/var/backups/webd3" \
  RETENTION_DAYS=30 \
  ./scripts/backup-db.sh
  ```
- **Windows Server**:
  ```powershell
  .\scripts\backup-db.ps1 `
    -DatabaseUrl $env:DATABASE_URL `
    -OutputDir "D:\Backups\WebD3" `
    -BackupPassphrase $env:BACKUP_PASSPHRASE `
    -RetentionDays 30
  ```

### Document Storage Backup Policy
- **Production (`STORAGE_PROVIDER=S3`)**: Enable S3 bucket versioning, server-side encryption (`AES256` or KMS), Object Lock / deletion protection matching financial retention rules (minimum 8 years recommended for Indian GST/accounting records — confirm with Chartered Accountant), and cross-region replication.
- **Local Staging/Dev (`UPLOAD_DIR`)**: Back up the `uploads` volume alongside database backups with matching encryption and retention.

---

## 3. Verified Restoration Procedure & Safety Guards

`scripts/restore-db.ps1` and `scripts/restore-db.sh` enforce three safeguards:
1. **Disposable Target Guard**: Refuses to restore into any database name not matching `(restore|verify|disposable|staging|test)` unless `--allow-overwrite-existing` / `-AllowOverwriteExisting` is explicitly supplied.
2. **SHA-256 Integrity Check**: Verifies the `.sha256` manifest before decrypting and aborts on any mismatch.
3. **Strict Error Stopping**: Uses `pg_restore --clean --if-exists --no-owner --no-acl --exit-on-error` and deletes the temporary decrypted dump in `finally`/`trap`.

### Restoration Command (Disposable Verification Target)
```bash
# 1. Create a fresh disposable database
psql "$ADMIN_DATABASE_URL" -c "CREATE DATABASE webd3_restore_verify;"

# 2. Verify checksum, decrypt, and restore
TARGET_DATABASE_URL="postgresql://.../webd3_restore_verify" \
BACKUP_PASSPHRASE="<secret from vault>" \
./scripts/restore-db.sh /var/backups/webd3/webd3_prod_20261224T020000Z.dump.enc
```

---

## 4. Actual Verified Restore Drill Evidence (2026-12-24)

An end-to-end encrypted backup and restoration drill was executed on the isolated PostgreSQL 17 test server (`127.0.0.1:55432`):
- **Source Database**: `webd3_transport_test` (never overwritten)
- **Disposable Target Database**: `webd3_transport_restore_verify` (created fresh, verified, then cleanly dropped)
- **Encrypted Artifact**: `webd3_webd3_transport_test_20261224T110519Z.dump.enc` (`811,040 bytes`)
- **SHA-256 Checksum**: `249ae9756c9839ecc6a9b9ddc8c6d0b36da9bdefd1093fc622f211b26d6a7f41` (matched 100% prior to decrypt)
- **Measured Timings**: Backup + Encrypt + Integrity Check = **745 ms**; Checksum + Decrypt + `pg_restore` = **1,304 ms**

### Row-Count & Financial Parity Comparison

| Metric | Source (`webd3_transport_test`) | Restored (`webd3_transport_restore_verify`) | Parity |
|---|---:|---:|---|
| Applied `_prisma_migrations` | 6 | 6 | Exact Match |
| `Company` | 179 | 179 | Exact Match |
| `Branch` | 79 | 79 | Exact Match |
| `Customer` | 72 | 72 | Exact Match |
| `Booking` | 73 | 73 | Exact Match |
| `Consignment` | 72 | 72 | Exact Match |
| `Trip` | 41 | 41 | Exact Match |
| `FreightInvoice` | 29 | 29 | Exact Match |
| `VendorBill` | 2 | 2 | Exact Match |
| `PaymentTransaction` | 18 | 18 | Exact Match |
| `JournalEntry` | 103 | 103 | Exact Match |
| `JournalLine` | 227 | 227 | Exact Match |
| `MaintenanceWorkOrder` | 15 | 15 | Exact Match |
| `Document` | 54 | 54 | Exact Match |
| `SUM(JournalLine.debit)` | `1796500.00` | `1796500.00` | Exact Match |
| `SUM(JournalLine.credit)` | `1796500.00` | `1796500.00` | Exact Match (`Dr == Cr`) |

---

## 5. Recurring Operational Drill Schedule
- **Daily**: Automated encrypted database backup uploaded to off-host private encrypted storage + checksum verification alert.
- **Monthly**: Automated restore drill into a disposable staging database verifying `_prisma_migrations`, table counts, and `SUM(debit) == SUM(credit)`.
- **Pre-Release**: Mandatory backup immediately prior to every production schema migration.
