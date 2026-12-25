# Stage 1: Build NestJS API and Prisma Client (Alpine linux-musl-openssl-3.0.x)
FROM node:22-alpine AS builder
WORKDIR /app

RUN apk add --no-cache openssl

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/customer/package.json apps/customer/package.json
COPY apps/driver/package.json apps/driver/package.json
RUN npm ci --workspace=@webd3/api --include-workspace-root

COPY apps/api apps/api
RUN npm run db:generate -w @webd3/api && npm run build -w @webd3/api

# Stage 2: Minimal non-root production runtime
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache openssl curl

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/customer/package.json apps/customer/package.json
COPY apps/driver/package.json apps/driver/package.json
RUN npm ci --omit=dev --workspace=@webd3/api --include-workspace-root --ignore-scripts && npm cache clean --force

COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/prisma ./node_modules/prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder /app/node_modules/.bin/prisma ./node_modules/.bin/prisma
COPY --from=builder /app/apps/api/prisma ./apps/api/prisma
COPY --from=builder /app/apps/api/dist ./apps/api/dist

RUN mkdir -p /app/uploads && chown -R node:node /app/uploads /app/apps/api && chmod 750 /app/uploads

USER node
WORKDIR /app/apps/api
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "dist/main.js"]
