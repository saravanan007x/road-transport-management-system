import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { AppModule } from './module';
import { Db } from './db';

export interface ApiReply { status: number; body: any; headers: Headers }
export interface ApiInstance { app: INestApplication; url: string; db: Db }

/** Starts an independent API instance on its own port, as a second container would run. */
export async function startApiInstance(): Promise<ApiInstance> {
  const app = await NestFactory.create(AppModule, { logger: false });
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  return { app, url: `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`, db: app.get(Db) };
}

export async function call(url: string, method: string, path: string, opts: { cookie?: string; bearer?: string; body?: unknown; key?: string; headers?: Record<string, string> } = {}): Promise<ApiReply> {
  const res = await fetch(url + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
      ...(opts.key ? { 'idempotency-key': opts.key } : {}),
      ...opts.headers
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, headers: res.headers };
}

export const TEST_PASSWORD = 'Test-only-password-123!';

export interface TestTenant { companyId: string; branchId: string; ownerEmail: string; cookie: string; suffix: string }

/** Creates a fictional company with a signed-in owner and one branch. */
export async function createTenant(api: ApiInstance, label: string): Promise<TestTenant> {
  const suffix = randomUUID().slice(0, 8);
  const ownerEmail = `owner-${label}-${suffix}@example.test`;
  const onboard = await call(api.url, 'POST', '/api/auth/onboard', {
    body: { companyName: `${label} ${suffix}`, address: 'Pune', phone: '9876500000', companyEmail: `co-${label}-${suffix}@example.test`, ownerName: 'Owner', ownerEmail, password: TEST_PASSWORD }
  });
  if (onboard.status !== 201) throw new Error(`Onboard failed: ${JSON.stringify(onboard.body)}`);
  const login = await call(api.url, 'POST', '/api/auth/login', { body: { email: ownerEmail, password: TEST_PASSWORD } });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const branch = await call(api.url, 'POST', '/api/branches', { cookie, body: { code: 'PNQ', name: 'Pune', address: 'Chakan', pinCode: '411001' } });
  if (branch.status !== 201) throw new Error(`Branch failed: ${JSON.stringify(branch.body)}`);
  return { companyId: onboard.body.companyId, branchId: branch.body.id, ownerEmail, cookie, suffix };
}
