import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { AppModule } from './module';
import { structuredLogMiddleware } from './logger';

async function main() {
  if (!process.env.DATABASE_URL || !/^[a-f0-9]{64}$/i.test(process.env.DATA_ENCRYPTION_KEY || '')) throw new Error('DATABASE_URL and 64-character hex DATA_ENCRYPTION_KEY are required');
  if (process.env.NODE_ENV === 'production' && (!process.env.SMTP_HOST || !process.env.SMTP_FROM)) throw new Error('SMTP_HOST and SMTP_FROM are required in production');
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.use(helmet());
  app.use(cookieParser());
  app.use(structuredLogMiddleware);
  app.use((req: { method: string; headers: Record<string, string | string[] | undefined> }, res: { status: (code: number) => { json: (body: object) => void } }, next: () => void) => {
    if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && origin !== (process.env.APP_ORIGIN || 'http://localhost:5173')) return res.status(403).json({ message: 'Invalid request origin' });
    }
    next();
  });
  app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: process.env.NODE_ENV === 'test' ? 300 : 30, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.enableCors({ origin: process.env.APP_ORIGIN || 'http://localhost:5173', credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(Number(process.env.PORT || 3000));
}
main();
