# Multi-Tenant Company Onboarding & SaaS Operations Guide

## 1. Onboarding a New Transport Company Tenant
Every company starts with a completely clean, isolated workspace — zero demo data, zero cross-tenant leakage.
1. **Tenant Provisioning**: Create company via `/api/auth/onboard` (or Admin onboarding UI) with legal name, registered address, GSTIN, financial year start month (`4` for India April–March), and initial Owner credentials (12+ chars).
2. **Branch & Sequence Setup**: Create operational branches (HQ + regional hubs) and configure document sequences (`ENQ`, `QTN`, `BKG`, `CN`, `LR`/`GR`/`BILTY`, `TRP`, `INV`, `TKT`) scoped by company, branch, and financial year.
3. **RBAC & Team Activation**: Invite staff and assign least-privilege system roles (`Branch Manager`, `Booking Operator`, `Transport Manager`, `Dispatcher`, `Loading Supervisor`, `Tracking Operator`, `Delivery Verifier`, `Finance Manager`, `Accountant`, `Cashier`, `Fleet Maintenance`, `Auditor`).
4. **Master Data & Opening Imports**: Use **Platform & Tools → Data Import** (dry-run preview + duplicate detection + transactional apply) to import Customers, Transporters, Vehicles, Drivers, Routes, and Freight Rate Cards. Opening financial balances require Finance Manager approval and post balanced double-entry journal entries.
5. **Driver App & Customer Portal Enablement**: Activate individual drivers under **Driver Mobile App** and enable selected customer organizations under **Customer Portal** with per-customer visibility policies.

## 2. Tenant Lifecycle: Disable, Export, Retention & Recovery
- **Immediate Suspension**: Platform Administrator deactivates a company (`PATCH /api/platform/companies/:id { active: false }`); `actorFromRequest` immediately rejects all staff, driver, and customer portal sessions for that tenant (`401`).
- **Authorized Data Export**: Before archival, export registers (Shipments, LRs, Invoices, Payments, Trial Balance, Journal Entries) via CSV/XLSX/PDF endpoints and export tenant-scoped private storage objects (`<companyId>/*`).
- **Retention & Recovery**: Transactional accounting records and retention-locked documents are never hard-deleted. Re-enabling a suspended tenant restores full historical access after re-authentication.
