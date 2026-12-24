# Phase 1 implementation specification

## Scope and sequence

1. **Identity/company**: owner onboarding, login/logout, reset tokens, sessions, platform administration, users, roles, permission checks and audit.
2. **Branches**: company-scoped codes, staff assignments and branch access.
3. **Master data**: typed reference records, statuses, search and duplicate prevention.
4. **Customers**: contacts, addresses, credit and payment terms.
5. **Transporters**: vendors, coverage, categories and confidential payment information.
6. **Vehicles**: ownership, branch/vendor/driver links, status and expiry documents.
7. **Drivers**: employment, licence, assignments and expiry documents.

No bookings, dispatch, billing, GPS or fabricated balances are in scope.

## Conceptual data design

`Company` owns `Branch`, `User`, `Role`, `MasterRecord`, `Customer`, `Transporter`, `Vehicle`, `Driver`, `Document`, `AuditEvent` and sessions. Every business row carries `companyId`. `UserBranch` grants branch access. `Customer` has child `CustomerContact` and `CustomerAddress` rows. `Vehicle` and `Driver` may reference `Transporter`; assignment history is captured in `VehicleDriverAssignment`. `Document` belongs to one vehicle, driver or transporter and stores a private file path plus optional expiry. Unique company-scoped codes and registration/licence identifiers are database constrained. Deactivation preserves references.

All query services derive company scope from authenticated session context, never from a caller-supplied company ID. A branch-limited user can read and mutate only assigned branch records. Owner and Administrator have company-wide access. Role permissions are checked on the API and reflected in the UI. Platform administration uses a separate guard and endpoints.

## API contract

JSON endpoints under `/api`. `POST /auth/onboard`, `/auth/login`, `/auth/logout`, `/auth/forgot-password`, `/auth/reset-password`; `GET /auth/me`. Cookie-based session authentication. `GET/PATCH /company`; `GET/POST /users`, `GET/PATCH /users/:id`; `GET/POST /roles`, `GET/PATCH /roles/:id`. The seven foundation resources expose `GET /resource` (query `q`, `page`, `limit`, `active`, `branchId` where applicable), `POST /resource`, `GET /resource/:id`, `PATCH /resource/:id`; `PATCH /resource/:id/status` controls activation. `POST /documents` accepts multipart upload; `GET /documents/expiring` accepts `withinDays`. `GET /audit` is permission protected. `GET /platform/companies` and `PATCH /platform/companies/:id` require Super Admin.

Validation failures return 400; unauthenticated 401; forbidden 403; missing or other-tenant record 404; duplicate 409. Lists return `{items,page,limit,total}`. IDs are opaque UUIDs. Dates are ISO 8601. Monetary amounts are decimal strings, INR by default. All mutations create audit events.

## Permission matrix

| Role | Company/users | Branch/master | Customer/vendor | Fleet/driver | Sensitive payment/audit |
|---|---|---|---|---|---|
| Owner | Full | Full | Full | Full | Full |
| Administrator | Manage users | Full | Full | Full | Full |
| Branch Manager | Read | Assigned branches | Assigned branches | Assigned branches | No payment; read audit |
| Dispatcher | Read | Read | Read/write | Read/write | No |
| Accountant | Read | Read | Read/write | Read | Payment read/write |
| Booking Operator | Read | Read | Read/write | Read | No |
| Viewer | Read own | Read | Read | Read | No |
| Super Admin | Platform account state only | None | None | None | Platform audit only |

Custom roles are sets of explicit permission strings. Branch scope still applies regardless of role permission. API access is denied if no explicit permission is present.

## Acceptance criteria

- Company A cannot read, change or attach files to Company B records by guessing IDs.
- Company staff only see authorized branches; owner sees all.
- Duplicate company codes and registration numbers fail clearly.
- Form errors identify invalid fields; lists support search/filter/pagination and empty/error states.
- Deactivation retains references and audit history.
- Document type, size and expiry rules are validated; expiring documents are calculated from current date.
- Auth requests are rate limited; passwords are hashed; reset tokens are single use and expire.
- No real-world rates, taxes, balances or GPS data are invented.

## Pending business decisions

GST/tax profiles, document numbering formats, fiscal year, credit policies, renewal reminder days, approved file types, and external storage/email providers are tenant settings or deployment configuration. The application must not assume a statutory value.
