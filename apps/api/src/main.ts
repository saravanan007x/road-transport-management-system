import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { AppModule } from './module';
import { validateEnvironment } from './config';
import { SafeExceptionFilter, structuredLogMiddleware } from './logger';

async function main() {
  const cfg = validateEnvironment();
  const app = await NestFactory.create(AppModule, { rawBody: true });
  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.disable('x-powered-by');
  if (cfg.trustProxy !== false) {
    expressApp.set('trust proxy', cfg.trustProxy);
  }

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", ...cfg.appOrigins]
      }
    },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: cfg.isProduction ? { maxAge: 31536000, includeSubDomains: true } : false
  }));

  app.use(express.json({ limit: cfg.jsonBodyLimit }));
  app.use(express.urlencoded({ limit: cfg.jsonBodyLimit, extended: true }));
  app.use(cookieParser());
  app.use(structuredLogMiddleware);

  // Strict Origin / Referer CSRF check for browser-originated mutating requests (excluding authenticated server-to-server webhooks)
  app.use((req: { method: string; path: string; headers: Record<string, string | string[] | undefined> }, res: { status: (code: number) => { json: (body: object) => void } }, next: () => void) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.path.includes('/webhooks/')) {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      if (origin && !cfg.appOrigins.includes(origin)) {
        return res.status(403).json({ message: 'Invalid request origin' });
      }
      if (!origin && typeof req.headers.referer === 'string' && req.headers.cookie) {
        try {
          const refOrigin = new URL(req.headers.referer).origin;
          if (!cfg.appOrigins.includes(refOrigin)) {
            return res.status(403).json({ message: 'Invalid request referer' });
          }
        } catch {
          return res.status(403).json({ message: 'Invalid request referer' });
        }
      }
    }
    next();
  });

  app.use('/api/auth', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: cfg.nodeEnv === 'test' ? 500 : 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false
  }));
  app.use('/api', rateLimit({
    windowMs: 60 * 1000,
    limit: cfg.nodeEnv === 'test' ? 5000 : 600,
    standardHeaders: 'draft-7',
    legacyHeaders: false
  }));

  app.enableCors({
    origin: (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => {
      if (!origin || cfg.appOrigins.includes(origin)) return cb(null, true);
      return cb(new Error('Origin not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS']
  });

  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new SafeExceptionFilter());
  app.enableShutdownHooks();

  await app.listen(cfg.port);
}
main();
