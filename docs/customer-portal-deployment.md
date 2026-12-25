# Customer Portal Deployment Guide

## Local Development
- Run all web apps and API together without port conflicts: `npm run dev` (`api:3000`, `web:5173`, `customer:5174`).
- Run Customer Portal independently: `npm run dev:customer`.
- Ensure `APP_ORIGIN` in the API environment includes `http://localhost:5174,http://127.0.0.1:5174`.

## Containerized Staging / Production Architecture
- **Dockerfile**: `apps/customer/Dockerfile` builds `@webd3/customer` in `node:22-alpine` and serves static assets via non-root `nginxinc/nginx-unprivileged:1.27-alpine` with `deploy/nginx/customer-spa.conf`.
- **Nginx Reverse Proxy**: `deploy/nginx/nginx.conf` defines upstream `webd3_customer` and an HTTPS `portal.*` virtual host forwarding `/api/` to `webd3_api` and `/` to `webd3_customer` with HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and strict `no-store` caching on `/sw.js`.
- **Docker Compose**: Both `docker-compose.yml` (dev port `8081`) and `docker-compose.staging.yml` (internal edge network behind HTTPS proxy) include the `customer` service.
- **Environment Templates**: `apps/customer/.env.example`, `.env.staging.example`, `.env.production.example` contain only non-secret public configuration.

> **Verification Note**: Docker CLI is not installed on this Windows development workstation; Dockerfiles, Nginx configs, and Compose topologies were authored and statically validated, and live container startup must be executed on a Docker-enabled staging host.
