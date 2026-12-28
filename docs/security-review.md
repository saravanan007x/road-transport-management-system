# Web D3 Solutions Transport ERP — Security Review & Hardening Report (Phase 6)

## 1. Dependency Security Audit & Staged Remediation

All direct, transitive, production, and development dependencies across the monorepo (`apps/api`, `apps/web`, root workspace) were audited using `npm audit`. Every upgrade was executed in controlled, recoverable Git stages with full lint, TypeScript, Prisma, unit, PostgreSQL integration, and browser E2E verification — **without** using `npm audit fix --force`, vulnerability-masking `overrides`, or downgrades.

### Advisory Count Progression

| Stage | Git Commit | Upgrade Performed | Total Advisories | Critical | High | Moderate | Production HTTP/Runtime Advisories |
|---|---|---|---|---|---|---|---|
| **Baseline (Pre-Phase 6)** | `5645ab1` | Phase 1–5 baseline | **19** | 3 | 8 | 8 | 11 (NestJS/Multer/Zod/body-parser/qs) |
| **Stage 2A** | `7ff61a1` | `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `@nestjs/testing` → `12.7.6`; `multer` → `2.5.0` | **11** | 3 | 4 | 4 | 1 (`zod`) |
| **Stage 2B** | `cfbb5d2` | `zod` → `4.6.7` (adapted `z.record(key, val)` and strict parse typings across 7 API modules without weakening validation) | **10** | 3 | 3 | 4 | **0** |
| **Stage 2C** | `e315034` | `vitest` → `5.1.2` (API + Web), `vite` → `8.4.6`, `@vitejs/plugin-react` → `6.4.0` | **4** | **0** | 4 | **0** | **0** |

### Remaining 4 Advisories (Detailed Assessment)

All 4 remaining advisories are **strictly non-runtime dev/CLI dependencies inside `prisma@6.19.3`** (`prisma` CLI → `@prisma/config` → `deepmerge-ts < 8.0.0` and `effect <= 3.22.0`).

- **Production HTTP/Runtime Exposure**: **None.** Neither `prisma` CLI nor `@prisma/config` is imported by the running NestJS server (`dist/main.js`), notification worker (`dist/worker.js`), or compiled React bundle (`apps/web/dist`).
- **Why Not Upgraded Yet**: Independent registry verification confirmed that `@prisma/config@7.10.1` still pins `effect@3.20.0`, while Prisma 8 renamed core ORM packages (`@prisma/client@8.0.1` does not exist on npm). Upgrading prematurely would require a disruptive ORM re-architecture or unsafe overrides.
- **Monitoring Action**: Track Prisma 7.x/8.x releases that drop `effect <= 3.22.0` and `deepmerge-ts < 8.0.0`, and re-audit on each release cycle.

---

## 2. Application Security Controls Verified

| Domain | Implemented Control | Location | Verification |
|---|---|---|---|
| **Password Hashing & Constant-Time Login** | `bcryptjs` hash verification; dummy bcrypt comparison runs for unknown emails to prevent timing-based account enumeration; uniform generic `401` login error | `apps/api/src/auth.ts` | Unit + Integration (`phase6.security.integration.test.ts`) |
| **Brute-Force Protection** | PostgreSQL-backed limits shared by all instances and kept over restarts: per account and address, and per address; attempts are counted atomically before the password check; `429` + `Retry-After`; keys are HMACs ([details](phase-9-2.md#sign-in-lockout)) | `apps/api/src/login-throttle.ts` | Integration (`phase9-2.lockout.integration.test.ts`) and staging containers |
| **Session Lifecycle & Rotation** | Opaque 32-byte random tokens stored as SHA-256 hashes in PostgreSQL `Session`; `HttpOnly`, `SameSite=Lax`, `Secure` (enforced in production via `COOKIE_SECURE`); `POST /api/auth/refresh` atomically rotates token and invalidates prior cookie | `apps/api/src/auth.ts` | Integration (`phase6.security.integration.test.ts`) |
| **Immediate Privilege-Change Revocation** | Changing a user's `roleId`, `branchIds`, setting `active: false`, or modifying custom role permissions immediately deletes active DB sessions for affected users | `apps/api/src/resources.ts` | Integration (`phase6.security.integration.test.ts`) |
| **Role Escalation Prevention** | Non-Owner users with `roles.write` cannot grant permissions they do not themselves hold; `platformAdmin` cannot be assigned through tenant APIs | `apps/api/src/resources.ts` | Integration (`phase6.security.integration.test.ts`) |
| **CSRF & CORS Hardening** | Strict `APP_ORIGIN` allow-list for CORS (`credentials: true`); Origin/Referer verification middleware on all mutating non-webhook HTTP methods (`403 Invalid request origin`) | `apps/api/src/main.ts` | Live smoke + Integration |
| **HTTP Security Headers & Body Limits** | `helmet` with strict CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, production HSTS (1 year, `includeSubDomains`); `x-powered-by` disabled; `1mb` JSON/urlencoded limit (`10mb` Multer limit on document uploads) | `apps/api/src/main.ts`, `deploy/nginx/nginx.conf` | Live `deploy-smoke.ps1` |
| **Mass Assignment & Validation** | Global NestJS `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })` + strict Zod v4 schemas across all 25 modules | `apps/api/src/main.ts`, `apps/api/src/*.ts` | Integration (`phase6.security.integration.test.ts`) |
| **SQL Injection & XSS Protection** | Parameterized Prisma queries everywhere (no unparameterized string SQL concatenation); React auto-escaping; CSV/XLSX formula-injection neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`) | `apps/api/src/*.ts`, `apps/api/src/spreadsheet.ts` | Unit + Integration |
| **Error Sanitization & Log Redaction** | Global `SafeExceptionFilter` hides internal stack traces, Prisma error details, and SQL snippets behind a `correlationId`; `structuredLogMiddleware` redacts tokens, passwords, GSTIN/PAN, bank account numbers, and secrets | `apps/api/src/logger.ts` | Unit (`phase6.security.test.ts`) + Integration |
| **Rate Limiting** | Dedicated `express-rate-limit` on `/api/auth` (30 req / 15 min) and `/api` (600 req / min) with `draft-7` headers | `apps/api/src/main.ts` | Verified in code & benchmark config |

---

## 3. Multi-Tenant & RBAC Audit (All 25 Modules)

Every controller and service across Modules 1–25 was audited for horizontal tenant isolation (`companyId`), vertical RBAC enforcement (`requirePermission`), branch boundaries (`branchWhere` / `requireBranch`), and maker-checker enforcement (`assertMakerChecker`).

### Security Gaps Discovered and Closed During Phase 6 Audit
1. **Customer Statement Branch Scope (`apps/api/src/payments.ts`)**: Added `requireBranch(actor, customer.branchId)` and `branchWhere(actor)` to `customerStatement()` so branch-restricted managers cannot query out-of-branch customer billing history.
2. **Invoice Line Foreign-Key Tenant Ownership (`apps/api/src/invoicing.ts`)**: Added explicit tenant verification on `lines[].bookingId`, `lines[].consignmentId`, and `lines[].tripId` to prevent cross-tenant foreign-key linking via crafted API payloads.
3. **Vendor Bill Line Foreign-Key Tenant Ownership (`apps/api/src/vendor-finance.ts`)**: Added explicit tenant verification on `lines[].tripId` and `lines[].hireAgreementId`.
4. **Maintenance Work Order Foreign-Key Tenant Ownership (`apps/api/src/maintenance.ts`)**: Added explicit tenant verification on `incidentId`, `tripId`, and `cashBankAccountId`.

### Negative Integration Verification
`apps/api/src/phase6.security.integration.test.ts` systematically verifies that:
- Cross-tenant GET/POST/PATCH requests across customers, invoices, vendor bills, maintenance work orders, documents, and signed URLs are rejected (`400`/`403`/`404`) and **never modify target tenant database state**.
- Branch-scoped managers (`Branch A2`) are blocked (`403`) from reading `Branch A1` customer statements and records.
- Non-Owner users cannot escalate custom role permissions or access confidential ledger/profitability APIs.

---

## 4. Document Security Architecture (ClamAV + Private S3)

- **ClamAV TCP `zINSTREAM\0` Scanner (`apps/api/src/storage.ts`, `apps/api/src/documents.ts`)**:
  - Streams uploaded file bytes in 64 KB chunks over TCP to `CLAMAV_HOST:CLAMAV_PORT` (`clamd`) with configurable `CLAMAV_TIMEOUT_MS` (default `15000 ms`).
  - **Fail-Closed Policy**: An unreachable scanner, malformed response, or timeout returns `SCAN_FAILED` and **immediately quarantines** the file (`quarantined: true`). Unavailable scanners are **never** treated as clean.
  - **Quarantine Enforcement**: Quarantined or `INFECTED` / `SCAN_FAILED` files cannot be downloaded (`403`), cannot receive signed URLs (`403`), and cannot be marked `VERIFIED` (`400`).
  - **Controlled Release**: Once the scanner recovers, authorized staff call `POST /api/documents/:id/rescan`; only a `CLEAN` scan clears quarantine.
  - **Verified Live**: Tested against a local loopback `clamd` TCP server in `phase6.security.test.ts` and `phase6.security.integration.test.ts` covering `CLEAN`, `INFECTED`, timeout, unreachable scanner fail-closed quarantine, and rescan release.
- **Private S3 / S3-Compatible Storage (`apps/api/src/storage.ts`)**:
  - `buildS3PutParams()` enforces server-side encryption (`AES256` or `aws:kms` with `S3_KMS_KEY_ID`), sets **no public ACL**, uses opaque tenant-prefixed object keys (`<companyId>/<uuid>.<ext>`), and requires authenticated downloads or 5-minute HMAC signed URLs (`/api/documents/signed/:token`).
  - Signed download tokens re-verify both expiry (`exp`) and that the issuing user is still `active: true` in the database (deactivating a user immediately revokes their previously issued signed URLs!).
- **Upload Hardening**: Magic-byte signature checks (`PDF`, `PNG`, `JPEG`), strict 10 MB size cap, filename sanitization stripping path traversal (`../`) and control characters, and SHA-256 digest logging.

---

## 5. Environment Configuration, Secrets & Key Rotation Strategy

### Startup Validation (`apps/api/src/config.ts`)
`validateEnvironment()` runs before NestJS listens and aborts startup if:
- `DATABASE_URL` is missing.
- `DATA_ENCRYPTION_KEY` is missing, not 64 hex characters, or matches a weak/placeholder value (`0000...`, `changeme`, `test`, etc. in production).
- In `NODE_ENV=production`:
  - `ALLOW_DEMO_SEED=true` or `ALLOW_DEV_RESET_TOKEN=true` (hard abort).
  - `APP_ORIGIN` is missing, wildcard (`*`), `localhost`, or non-`https://`.
  - `COOKIE_SECURE` is explicitly set to `false`.
  - `STORAGE_PROVIDER=LOCAL` (requires `STORAGE_PROVIDER=S3` + `S3_BUCKET` + `S3_REGION` + credentials).
  - Neither `CLAMAV_HOST` nor `MALWARE_SCANNER_URL` is configured (unless `ALLOW_UNSCANNED_UPLOADS_IN_PROD=true` is explicitly acknowledged, which is discouraged).
  - `SMTP_HOST` or `SMTP_FROM` is missing.

### Sanitized Templates
- Development: `apps/api/.env.example`
- Staging: `apps/api/.env.staging.example`
- Production: `apps/api/.env.production.example`

### Provisioning & Key Rotation Procedure (Operational Runbook)
> **Status Note**: External secret-manager infrastructure (AWS Secrets Manager / GCP Secret Manager / Azure Key Vault / HashiCorp Vault) has **not** yet been provisioned. Production deployments must inject all secrets at runtime from a managed secrets store rather than `.env` files on disk.

1. **`DATA_ENCRYPTION_KEY` (AES-256-GCM field encryption & signed URL HMAC)**:
   - Rotate every 180 days or immediately upon suspected exposure.
   - Procedure: Take a verified encrypted DB backup → run a controlled maintenance window re-encryption script reading `Transporter.paymentInfoEncrypted` and `IntegrationConfig.encryptedCredentials` with the old key and re-encrypting with the new 64-hex key → update secret manager → restart API & Worker pods. Active 5-minute signed URLs naturally expire within 5 minutes.
2. **Database, S3, SMTP & Integration Credentials**:
   - Rotate every 90 days using dual-credential rollover (create new DB role/S3 IAM key → update secret manager → rolling restart API + Worker → revoke previous credential).
3. **Webhook Secrets**:
   - Rotate per tenant from the **Integrations** workspace (re-saving generates a fresh one-time SHA-256 hashed secret and invalidates the old secret immediately).

---

## 6. Phase 9.2 Update (28 December 2026)

- **Fixed**: in-memory lockout, customer lockout that anyone could trigger, account disclosure by the reset form, payments naming another company's customer, transporter or driver.
- **Advisories**: 35 packages (1 critical, 13 high, 21 moderate); Phase 9.1 had 33. The two new ones are `query-string` and its `decode-uri-component`, which `expo-router` needs but does not declare. `expo-router` calls only `stringify`; the vulnerable decoding is not reached.

| Chain | Packages | Exposure |
|---|---|---|
| Expo CLI / Metro | `tar`, `@xmldom/xmldom`, `postcss`, `glob`, `minimatch`, `uuid`, `image-size` | Build machines only. Build from trusted sources |
| Prisma CLI | `deepmerge-ts`, `effect` | Migrations only; ships in the API image but is not loaded by the API |
| `react-native-svg` | `css-what`, `domutils` | In the driver app; reached only by parsing SVG/CSS text. The app must not render SVG from users or servers |
| `expo-router` | `semver`, `decode-uri-component` | Not reached with untrusted input in the current code |

`npm audit fix` cannot resolve any of these without `--force`, which would jump to Expo 58 and `react-native-svg` 10. None was forced. **Plan**: a separate Expo SDK upgrade (one SDK at a time, React 19, new handset test), and a Prisma upgrade once a release drops the affected packages. An audit result is not proof of security; no external penetration test has been done.
