FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm install
COPY apps/api apps/api
RUN npm run db:generate -w @webd3/api && npm run build -w @webd3/api
WORKDIR /app/apps/api
CMD ["sh","-c","npx prisma migrate deploy && node dist/main.js"]
