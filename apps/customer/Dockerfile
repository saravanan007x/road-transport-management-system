# Stage 1: Build code-split Customer Portal PWA bundle
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/customer/package.json apps/customer/package.json
COPY apps/driver/package.json apps/driver/package.json
RUN npm ci --workspace=@webd3/customer --include-workspace-root --ignore-scripts

COPY apps/customer apps/customer
RUN npm run build -w @webd3/customer

# Stage 2: Unprivileged Nginx serving immutable static assets + PWA manifest (no Node.js in runtime)
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runner

COPY deploy/nginx/customer-spa.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/customer/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
