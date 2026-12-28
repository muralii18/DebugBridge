import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

const MIN_JWT_SECRET_LENGTH = 32;
export const DEFAULT_DB_POOL_MAX = 5;
export const DEFAULT_WORKER_DB_POOL_MAX = 2;
export const DEFAULT_DB_CONNECT_TIMEOUT_MS = 10_000;
const DISALLOWED_SECRET_PATTERNS = [
  'changeme',
  'your_secret',
  'replace_with',
  'default_secret',
  'jwt_secret',
];

export type CookieSameSite = 'lax' | 'strict' | 'none';

export interface AppEnv {
  nodeEnv: string;
  port: number;
  trustProxy: number;
  corsOrigin: string;
  db: {
    connectionString?: string;
    migrationConnectionString?: string;
    host?: string;
    port?: number;
    database?: string;
    user?: string;
    password?: string;
    ssl: boolean;
    poolMax: number;
    workerPoolMax: number;
    connectionTimeoutMs: number;
  };
  auth: {
    jwtAccessSecret?: string;
    jwtAccessExpiresIn: string;
    jwtRefreshExpiresDays: number;
    cookieSecure: boolean;
    cookieSameSite: CookieSameSite;
    jwtIssuer?: string;
    jwtAudience?: string;
  };
  upload: {
    maxBytes: number;
    localDir: string;
  };
  mlService: {
    url: string;
    apiKey?: string;
    timeoutMs: number;
  };
}

const parsePositiveInt = (value: string | undefined, fallback: number): number => {
  if (!value) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

export const parseDatabaseSsl = (
  rawPgSsl: string | undefined,
  connectionString: string | undefined
): boolean => {
  if (rawPgSsl !== undefined && rawPgSsl.trim() !== '') {
    return rawPgSsl.trim().toLowerCase() === 'true';
  }
  if (!connectionString) {
    return false;
  }
  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get('sslmode')?.trim().toLowerCase();
    const sslFlag = parsed.searchParams.get('ssl')?.trim().toLowerCase();
    return (
      sslFlag === 'true' ||
      sslMode === 'require' ||
      sslMode === 'verify-ca' ||
      sslMode === 'verify-full'
    );
  } catch {
    return false;
  }
};
export const parseDbPoolMax = (
  value: string | undefined,
  fallback = DEFAULT_DB_POOL_MAX
): number => {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error('DB_POOL_MAX must be a positive integer between 1 and 50.');
  }
  const parsed = Number(normalized);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
    throw new Error('DB_POOL_MAX must be between 1 and 50.');
  }
  return parsed;
};

export const parseDbConnectTimeoutMs = (
  value: string | undefined,
  fallback = DEFAULT_DB_CONNECT_TIMEOUT_MS
): number => {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) {
    throw new Error(
      'DB_CONNECT_TIMEOUT_MS must be an integer between 1000 and 60000 milliseconds.'
    );
  }
  const parsed = Number(normalized);
  if (!Number.isInteger(parsed) || parsed < 1000 || parsed > 60_000) {
    throw new Error('DB_CONNECT_TIMEOUT_MS must be between 1000 and 60000 milliseconds.');
  }
  return parsed;
};

const parseBoolean = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  return fallback;
};

export const parseCookieSameSite = (
  value: string | undefined,
  cookieSecure: boolean
): CookieSameSite => {
  if (value === undefined || value.trim() === '') {
    return 'lax';
  }
  const normalized = value.trim().toLowerCase();
  if (normalized !== 'lax' && normalized !== 'strict' && normalized !== 'none') {
    throw new Error('COOKIE_SAME_SITE must be one of "lax", "strict", or "none".');
  }
  if (normalized === 'none' && !cookieSecure) {
    throw new Error(
      'COOKIE_SAME_SITE="none" requires COOKIE_SECURE=true (browsers reject insecure SameSite=None cookies).'
    );
  }
  return normalized;
};

/**
 * Validates Express `trust proxy` hop count strictly as a bounded non-negative integer
 * (0..10), rejecting permissive values like `true` or `all` so arbitrary X-Forwarded-For
 * headers cannot spoof client IPs on rate limiters or session audit logs.
 */
export const parseTrustProxySetting = (
  value: string | undefined,
  currentNodeEnv: string,
  isRenderEnv = process.env.RENDER === 'true'
): number => {
  if (value === undefined || value.trim() === '') {
    return currentNodeEnv === 'production' || isRenderEnv ? 1 : 0;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === 'false') {
    return 0;
  }

  if (!/^\d+$/.test(normalized)) {
    throw new Error(
      'TRUST_PROXY must be an integer between 0 and 10 (or "false"). Boolean "true" or "all" is prohibited.'
    );
  }

  const hops = Number(normalized);
  if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
    throw new Error('TRUST_PROXY must be between 0 and 10 hops.');
  }

  return hops;
};

/**
 * Validates that a configured JWT access secret meets minimum length and entropy expectations.
 */
export const assertJwtSecretStrength = (secret: string): void => {
  const trimmed = secret.trim();
  if (trimmed.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_ACCESS_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters long.`
    );
  }

  const lower = trimmed.toLowerCase();
  if (
    lower === 'secret' ||
    DISALLOWED_SECRET_PATTERNS.some((pattern) => lower.includes(pattern))
  ) {
    throw new Error('JWT_ACCESS_SECRET appears to be a weak or placeholder value.');
  }

  if (/^(.)\1+$/.test(trimmed)) {
    throw new Error('JWT_ACCESS_SECRET must not consist of a single repeated character.');
  }
};

const parseMlServiceUrl = (rawUrl: string | undefined, fallback: string): string => {
  const candidate = (rawUrl?.trim() || fallback).replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('ML_SERVICE_URL must be a valid HTTP or HTTPS URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('ML_SERVICE_URL must use http or https.');
  }
  return candidate;
};

const nodeEnv = process.env.NODE_ENV || 'development';
const trustProxy = parseTrustProxySetting(
  process.env.TRUST_PROXY,
  nodeEnv,
  process.env.RENDER === 'true'
);
const cookieSecure = parseBoolean(process.env.COOKIE_SECURE, nodeEnv === 'production');
const cookieSameSite = parseCookieSameSite(process.env.COOKIE_SAME_SITE, cookieSecure);
const corsOrigin = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .trim()
  .replace(/\/+$/, '');

if (corsOrigin === '*') {
  throw new Error(
    'CORS_ORIGIN cannot be "*" when credentialed cookies are enabled. Specify an explicit origin.'
  );
}

const configuredJwtSecret = process.env.JWT_ACCESS_SECRET?.trim() || undefined;
if (configuredJwtSecret) {
  assertJwtSecretStrength(configuredJwtSecret);
}

const configuredDatabaseUrl = process.env.DATABASE_URL?.trim() || undefined;
const configuredMigrationDatabaseUrl =
  process.env.MIGRATION_DATABASE_URL?.trim() || undefined;

export const env: AppEnv = {
  nodeEnv,
  port: parsePositiveInt(process.env.PORT, 5000),
  trustProxy,
  corsOrigin,
  db: {
    connectionString: configuredDatabaseUrl,
    migrationConnectionString: configuredMigrationDatabaseUrl,
    host: process.env.PGHOST?.trim() || undefined,
    port: process.env.PGPORT ? parsePositiveInt(process.env.PGPORT, 5432) : undefined,
    database: process.env.PGDATABASE?.trim() || undefined,
    user: process.env.PGUSER?.trim() || undefined,
    password: process.env.PGPASSWORD || undefined,
    ssl: parseDatabaseSsl(process.env.PGSSL, configuredDatabaseUrl),
    poolMax: parseDbPoolMax(process.env.DB_POOL_MAX, DEFAULT_DB_POOL_MAX),
    workerPoolMax: parseDbPoolMax(
      process.env.ANALYTICS_DB_POOL_MAX ?? process.env.DB_POOL_MAX,
      DEFAULT_WORKER_DB_POOL_MAX
    ),
    connectionTimeoutMs: parseDbConnectTimeoutMs(
      process.env.DB_CONNECT_TIMEOUT_MS,
      DEFAULT_DB_CONNECT_TIMEOUT_MS
    ),
  },
  auth: {
    jwtAccessSecret: configuredJwtSecret,
    jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN?.trim() || '15m',
    jwtRefreshExpiresDays: parsePositiveInt(process.env.JWT_REFRESH_EXPIRES_DAYS, 7),
    cookieSecure,
    cookieSameSite,
    jwtIssuer: process.env.JWT_ISSUER?.trim() || undefined,
    jwtAudience: process.env.JWT_AUDIENCE?.trim() || undefined,
  },
  upload: {
    maxBytes: parsePositiveInt(process.env.UPLOAD_MAX_BYTES, 10 * 1024 * 1024),
    localDir:
      process.env.UPLOAD_LOCAL_DIR?.trim() ||
      path.resolve(process.cwd(), 'uploads'),
  },
  mlService: {
    url: parseMlServiceUrl(process.env.ML_SERVICE_URL, 'http://127.0.0.1:8000'),
    apiKey: process.env.ML_SERVICE_API_KEY?.trim() || undefined,
    timeoutMs: parsePositiveInt(process.env.ML_SERVICE_TIMEOUT_MS, 5000),
  },
};

/**
 * Resolves live ML service connection settings dynamically so runtime configuration
 * and isolated test overrides work without reimporting env.ts.
 */
export const getMlServiceConfig = (): {
  url: string;
  apiKey?: string;
  timeoutMs: number;
} => ({
  url: parseMlServiceUrl(process.env.ML_SERVICE_URL, env.mlService.url),
  apiKey: process.env.ML_SERVICE_API_KEY?.trim() || undefined,
  timeoutMs: parsePositiveInt(
    process.env.ML_SERVICE_TIMEOUT_MS,
    env.mlService.timeoutMs
  ),
});

/**
 * Returns the validated JWT access secret or throws a clear configuration error if missing.
 */
export const getRequiredJwtAccessSecret = (): string => {
  const secret = process.env.JWT_ACCESS_SECRET?.trim() || env.auth.jwtAccessSecret;
  if (!secret) {
    throw new Error(
      'JWT_ACCESS_SECRET is missing. Set a strong secret (>= 32 characters) in backend/.env.'
    );
  }
  assertJwtSecretStrength(secret);
  return secret;
};
