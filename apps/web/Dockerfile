# Stage 1: Build code-split Vite React static bundle
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/customer/package.json apps/customer/package.json
COPY apps/driver/package.json apps/driver/package.json
RUN npm ci --workspace=@webd3/web --include-workspace-root --ignore-scripts

COPY apps/web apps/web
RUN npm run build -w @webd3/web

# Stage 2: Unprivileged Nginx serving immutable static assets (no Node.js in runtime)
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runner

COPY deploy/nginx/web-spa.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
