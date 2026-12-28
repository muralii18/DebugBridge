import { Pool, PoolConfig } from 'pg';
import {
  env,
  parseDatabaseSsl,
  parseDbConnectTimeoutMs,
  parseDbPoolMax,
} from './env';

let pool: Pool | null = null;
let poolMaxOverride: number | null = null;
let poolConnectTimeoutOverrideMs: number | null = null;

/**
 * Allows an independent process entry point (such as the analytics worker) to
 * specify a smaller pool size before the singleton Pool is lazily created.
 */
export const configureDbPoolDefaults = (options: {
  max?: number;
  connectionTimeoutMs?: number;
}): void => {
  if (options.max !== undefined) {
    poolMaxOverride = parseDbPoolMax(String(options.max), env.db.poolMax);
  }
  if (options.connectionTimeoutMs !== undefined) {
    poolConnectTimeoutOverrideMs = parseDbConnectTimeoutMs(
      String(options.connectionTimeoutMs),
      env.db.connectionTimeoutMs
    );
  }
};

/**
 * Checks whether enough PostgreSQL environment variables are defined
 * to attempt a database connection without hardcoded defaults.
 */
export const isDatabaseConfigured = (): boolean => {
  if (env.db.connectionString) {
    return true;
  }
  return Boolean(env.db.host && env.db.database && env.db.user);
};

/**
 * Builds the node-postgres Pool configuration from validated environment settings.
 */
export const createPoolConfig = (override?: {
  connectionString?: string;
  max?: number;
  connectionTimeoutMs?: number;
  ssl?: boolean;
}): PoolConfig => {
  const effectiveConnectionString =
    override?.connectionString ?? env.db.connectionString;
  const effectiveSsl =
    override?.ssl ??
    (override?.connectionString
      ? parseDatabaseSsl(process.env.PGSSL, override.connectionString)
      : env.db.ssl);
  const sslConfig = effectiveSsl ? { rejectUnauthorized: false } : false;
  const max = override?.max ?? poolMaxOverride ?? env.db.poolMax;
  const connectionTimeoutMillis =
    override?.connectionTimeoutMs ??
    poolConnectTimeoutOverrideMs ??
    env.db.connectionTimeoutMs;

  if (effectiveConnectionString) {
    return {
      connectionString: effectiveConnectionString,
      ssl: sslConfig,
      max,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis,
    };
  }

  return {
    host: env.db.host,
    port: env.db.port ?? 5432,
    database: env.db.database,
    user: env.db.user,
    password: env.db.password,
    ssl: sslConfig,
    max,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis,
  };
};

/**
 * Returns the current resolved pool options for diagnostics/testing without exposing credentials.
 */
export const getActivePoolSettings = (): {
  max: number;
  connectionTimeoutMillis: number;
  sslEnabled: boolean;
} => {
  const cfg = createPoolConfig();
  return {
    max: cfg.max ?? env.db.poolMax,
    connectionTimeoutMillis: cfg.connectionTimeoutMillis ?? env.db.connectionTimeoutMs,
    sslEnabled: Boolean(cfg.ssl),
  };
};

/**
 * Returns a singleton PostgreSQL Pool instance if database credentials are configured.
 */
export const getDbPool = (): Pool | null => {
  if (!isDatabaseConfigured()) {
    return null;
  }

  if (!pool) {
    pool = new Pool(createPoolConfig());
    pool.on('error', (err) => {
      console.error('Unexpected PostgreSQL idle client error:', err.message);
    });
  }

  return pool;
};

/**
 * Gracefully closes the PostgreSQL connection pool if it was initialized.
 */
export const closeDbPool = async (): Promise<void> => {
  if (pool) {
    await pool.end();
    pool = null;
  }
};
