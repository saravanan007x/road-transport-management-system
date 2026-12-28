import { lockoutSettings } from './login-throttle';

export interface ValidatedEnv {
  nodeEnv: string;
  isProduction: boolean;
  isStaging: boolean;
  port: number;
  appOrigins: string[];
  jsonBodyLimit: string;
  cookieSecure: boolean;
  trustProxy: boolean | number;
  sessionTtlDays: number;
  storageProvider: 'LOCAL' | 'S3';
}

const WEAK_KEY_PATTERNS = [
  /^([0-9a-f])\1{63}$/i, // 64 identical hex characters e.g. 0000... or aaaa...
  /^(0123456789abcdef){4}$/i,
  /^(abcdef0123456789){4}$/i
];

export function validateEnvironment(env: NodeJS.ProcessEnv = process.env): ValidatedEnv {
  const nodeEnv = (env.NODE_ENV || 'development').trim().toLowerCase();
  const isProduction = nodeEnv === 'production';
  const isStaging = nodeEnv === 'staging';
  const errors: string[] = [];

  if (!env.DATABASE_URL || !/^postgres(ql)?:\/\//i.test(env.DATABASE_URL)) {
    errors.push('DATABASE_URL must be a valid PostgreSQL connection string');
  }

  const encKey = env.DATA_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(encKey)) {
    errors.push('DATA_ENCRYPTION_KEY must be a 64-character hex string (32 random bytes)');
  } else if ((isProduction || isStaging) && WEAK_KEY_PATTERNS.some(rx => rx.test(encKey))) {
    errors.push('DATA_ENCRYPTION_KEY is a weak placeholder key; provision a cryptographically random 32-byte key');
  }

  if (isProduction && env.ALLOW_DEMO_SEED === 'true') {
    errors.push('ALLOW_DEMO_SEED must NEVER be enabled when NODE_ENV=production');
  }

  const rawOrigins = (env.APP_ORIGIN || (isProduction ? '' : 'http://localhost:5173'))
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  if (rawOrigins.length === 0) {
    errors.push('APP_ORIGIN is required');
  }
  for (const origin of rawOrigins) {
    if (origin === '*') {
      errors.push('APP_ORIGIN must not use wildcard "*" when credentials are enabled');
    } else if (isProduction && !origin.startsWith('https://')) {
      errors.push(`APP_ORIGIN "${origin}" must use https:// in production`);
    } else if (isProduction && /localhost|127\.0\.0\.1/i.test(origin)) {
      errors.push(`APP_ORIGIN "${origin}" must not point to localhost in production`);
    }
  }

  if (isProduction) {
    if (!env.SMTP_HOST || !env.SMTP_FROM) {
      errors.push('SMTP_HOST and SMTP_FROM are required in production');
    }
    if (env.DATABASE_URL && /change-me|postgres:postgres|webd3:webd3/i.test(env.DATABASE_URL)) {
      errors.push('DATABASE_URL contains default or placeholder credentials');
    }
    const storage = (env.STORAGE_PROVIDER || 'LOCAL').toUpperCase();
    if (storage !== 'S3' && env.ALLOW_LOCAL_STORAGE_IN_PROD !== 'true') {
      errors.push('STORAGE_PROVIDER=S3 with S3_BUCKET and S3_REGION is required in production (or explicitly acknowledge ALLOW_LOCAL_STORAGE_IN_PROD=true)');
    }
    if (storage === 'S3' && (!env.S3_BUCKET || !env.S3_REGION)) {
      errors.push('S3_BUCKET and S3_REGION are required when STORAGE_PROVIDER=S3');
    }
    if (!env.MALWARE_SCANNER_URL && !env.CLAMAV_HOST && env.ALLOW_UNSCANNED_UPLOADS_IN_PROD !== 'true') {
      errors.push('CLAMAV_HOST or MALWARE_SCANNER_URL is required in production (or explicitly acknowledge ALLOW_UNSCANNED_UPLOADS_IN_PROD=true)');
    }
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push('PORT must be a valid TCP port number (1-65535)');
  }

  const sessionTtlDays = Number(env.SESSION_TTL_DAYS || 7);
  if (!Number.isFinite(sessionTtlDays) || sessionTtlDays < 1 || sessionTtlDays > 30) {
    errors.push('SESSION_TTL_DAYS must be between 1 and 30');
  }

  try { lockoutSettings('staff', env); } catch (e) { errors.push((e as Error).message); }

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n - ${errors.join('\n - ')}`);
  }

  const storageProvider = (env.STORAGE_PROVIDER || 'LOCAL').toUpperCase() === 'S3' ? 'S3' : 'LOCAL';
  const cookieSecure = env.COOKIE_SECURE !== undefined
    ? env.COOKIE_SECURE === 'true'
    : (isProduction || isStaging);
  const trustProxy = env.TRUST_PROXY === 'true'
    ? 1
    : (env.TRUST_PROXY && !Number.isNaN(Number(env.TRUST_PROXY)) ? Number(env.TRUST_PROXY) : (isProduction || isStaging ? 1 : false));

  return {
    nodeEnv,
    isProduction,
    isStaging,
    port,
    appOrigins: rawOrigins,
    jsonBodyLimit: env.JSON_BODY_LIMIT || '1mb',
    cookieSecure,
    trustProxy,
    sessionTtlDays,
    storageProvider
  };
}
