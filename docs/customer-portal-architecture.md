# Customer Portal Architecture

## Monorepo Topology
- `apps/customer` (`@webd3/customer`): React 18.3.1, TypeScript 5.7, Vite 8.4.6, Tailwind CSS 3.4, React Router 7.18.8, TanStack Query 5, Lucide React, Vitest 5, Playwright. Runs on port `5174` in development and serves immutable static assets from unprivileged Nginx (`8080`) in Docker.
- `apps/api` (`@webd3/api`): Shared NestJS backend (`apps/api/src/customer-portal.ts`) exposing `/api/customer-portal/*`, `/api/public/track/:token`, and `/api/admin/customer-portal/*`.
- `apps/web` (`@webd3/web`): Shared Admin ERP dashboard with `CustomerPortalManagementPage` for transporter-side management.

## Security & Multi-Tenant Isolation
- Every customer portal user is bound to both `companyId` (transporter tenant) and `customerId` (customer organization).
- `actorFromRequest` enforces `user.active && company.active && customer.active && customer.portalEnabled` on every request; disabling a user or customer portal immediately revokes active sessions.
- Customer system roles hold only `customer_portal.*` permissions and receive `403 Forbidden` on all internal `/api/*` and `/api/driver/*` endpoints.
- All tracking DTOs strip other customers' PTL consignments, stops, addresses, and internal pricing/cost fields.
- Service worker (`apps/customer/public/sw.js`) caches only static build assets and shell icons, explicitly bypasses all `/api/*` requests, and clears caches on logout or session expiry.
