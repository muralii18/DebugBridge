import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Pool, PoolClient } from 'pg';
import {
  createPoolConfig,
  getDbPool,
  isDatabaseConfigured,
} from '../config/database';
import { parseDatabaseSsl } from '../config/env';

export const MIN_POSTGRES_VERSION_NUM = 150000;
const MIGRATION_LOCK_KEY = 84729103;

export interface MigrationFile {
  version: string;
  name: string;
  fileName: string;
  filePath: string;
  sql: string;
  checksumSha256: string;
}

export interface AppliedMigrationRecord {
  version: string;
  name: string;
  checksum_sha256: string;
  execution_ms: number;
  applied_at: string;
}

export interface MigrationStatusReport {
  serverVersion: string;
  serverVersionNum: number;
  applied: AppliedMigrationRecord[];
  pending: Array<Pick<MigrationFile, 'version' | 'name' | 'fileName'>>;
}

export interface MigrationRunResult {
  serverVersion: string;
  serverVersionNum: number;
  appliedNow: Array<{ version: string; name: string; executionMs: number }>;
  skippedCount: number;
  connectionSource?: 'MIGRATION_DATABASE_URL' | 'DATABASE_URL' | 'PG_VARS';
}

export interface MigrationConnectionTarget {
  source: 'MIGRATION_DATABASE_URL' | 'DATABASE_URL' | 'PG_VARS';
  connectionString?: string;
}

/**
 * Resolves which PostgreSQL target migration commands should use without logging secrets.
 * Prefers MIGRATION_DATABASE_URL (e.g. Supabase Session Pooler :5432 for session advisory locks)
 * and falls back cleanly to DATABASE_URL or individual PG* settings.
 */
export const resolveMigrationDatabaseTarget = (
  envVars: NodeJS.ProcessEnv = process.env
): MigrationConnectionTarget | null => {
  const migrationUrl = envVars.MIGRATION_DATABASE_URL?.trim();
  if (migrationUrl) {
    return {
      source: 'MIGRATION_DATABASE_URL',
      connectionString: migrationUrl,
    };
  }

  const databaseUrl = envVars.DATABASE_URL?.trim();
  if (databaseUrl) {
    return {
      source: 'DATABASE_URL',
      connectionString: databaseUrl,
    };
  }

  if (envVars.PGHOST?.trim() && envVars.PGDATABASE?.trim() && envVars.PGUSER?.trim()) {
    return {
      source: 'PG_VARS',
    };
  }

  return null;
};

const acquireMigrationPool = (
  envVars: NodeJS.ProcessEnv = process.env
): {
  pool: Pool;
  ownsPool: boolean;
  source: MigrationConnectionTarget['source'];
} => {
  const target = resolveMigrationDatabaseTarget(envVars);
  if (!target) {
    throw new Error(
      'PostgreSQL is not configured. Set MIGRATION_DATABASE_URL, DATABASE_URL, or valid PG* variables.'
    );
  }

  if (target.source === 'MIGRATION_DATABASE_URL' && target.connectionString) {
    const dedicatedPool = new Pool(
      createPoolConfig({
        connectionString: target.connectionString,
        max: 2,
        ssl: parseDatabaseSsl(envVars.PGSSL, target.connectionString),
      })
    );
    return {
      pool: dedicatedPool,
      ownsPool: true,
      source: target.source,
    };
  }

  return {
    pool: requireConfiguredPool(),
    ownsPool: false,
    source: target.source,
  };
};

/**
 * Resolves the database/migrations directory from either tsx (src/) or compiled JS (dist/).
 */
export const resolveMigrationsDir = (): string => {
  const candidates = [
    path.resolve(__dirname, '../../../database/migrations'),
    path.resolve(process.cwd(), '../database/migrations'),
    path.resolve(process.cwd(), 'database/migrations'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  }

  throw new Error(
    `Could not locate database/migrations directory. Checked: ${candidates.join(', ')}`
  );
};

/**
 * Reads and parses ordered *.sql migration files (e.g., 001_initial_schema.sql).
 */
export const loadMigrationFiles = (migrationsDir = resolveMigrationsDir()): MigrationFile[] => {
  const entries = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const seenVersions = new Set<string>();

  return entries.map((fileName) => {
    const match = /^(\d+)_([a-z0-9_]+)\.sql$/i.exec(fileName);
    if (!match) {
      throw new Error(
        `Invalid migration filename "${fileName}". Expected format: NNN_description.sql`
      );
    }

    const version = match[1];
    const name = match[2];

    if (seenVersions.has(version)) {
      throw new Error(`Duplicate migration version prefix detected: "${version}"`);
    }
    seenVersions.add(version);

    const filePath = path.join(migrationsDir, fileName);
    const sql = fs.readFileSync(filePath, 'utf8');
    const checksumSha256 = crypto.createHash('sha256').update(sql, 'utf8').digest('hex');

    return {
      version,
      name,
      fileName,
      filePath,
      sql,
      checksumSha256,
    };
  });
};

/**
 * Verifies PostgreSQL is configured and returns the shared singleton Pool.
 */
export const requireConfiguredPool = (): Pool => {
  if (!isDatabaseConfigured()) {
    throw new Error(
      'PostgreSQL is not configured. Copy backend/.env.example to backend/.env and set valid DB credentials.'
    );
  }

  const pool = getDbPool();
  if (!pool) {
    throw new Error('Failed to obtain PostgreSQL connection pool.');
  }

  return pool;
};

/**
 * Preflight check ensuring the target PostgreSQL server meets the 15+ requirement.
 */
export const verifyPostgresVersion = async (
  pool: Pool
): Promise<{ serverVersionNum: number; serverVersion: string }> => {
  const result = await pool.query<{
    server_version_num: number;
    server_version: string;
  }>(
    `SELECT
       current_setting('server_version_num')::int AS server_version_num,
       current_setting('server_version') AS server_version`
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error('Could not determine PostgreSQL server_version_num.');
  }

  if (row.server_version_num < MIN_POSTGRES_VERSION_NUM) {
    throw new Error(
      `Unsupported PostgreSQL version ${row.server_version} (server_version_num=${row.server_version_num}). ` +
        `DebugBridge requires PostgreSQL 15+ (server_version_num >= ${MIN_POSTGRES_VERSION_NUM}).`
    );
  }

  return {
    serverVersionNum: row.server_version_num,
    serverVersion: row.server_version,
  };
};

const ensureSchemaMigrationsTable = async (client: PoolClient): Promise<void> => {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id              SERIAL PRIMARY KEY,
      version         TEXT NOT NULL UNIQUE,
      name            TEXT NOT NULL,
      checksum_sha256 CHAR(64) NOT NULL,
      execution_ms    INTEGER NOT NULL CHECK (execution_ms >= 0),
      applied_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
};

const fetchAppliedMigrations = async (client: PoolClient): Promise<AppliedMigrationRecord[]> => {
  const res = await client.query<AppliedMigrationRecord>(
    `SELECT version, name, checksum_sha256, execution_ms, applied_at::text
     FROM schema_migrations
     ORDER BY version ASC`
  );
  return res.rows;
};

/**
 * Inspects applied vs pending migrations without applying changes.
 */
export const getMigrationStatus = async (
  envVars: NodeJS.ProcessEnv = process.env
): Promise<MigrationStatusReport> => {
  const { pool, ownsPool } = acquireMigrationPool(envVars);
  try {
    const { serverVersion, serverVersionNum } = await verifyPostgresVersion(pool);
    const files = loadMigrationFiles();

    const client = await pool.connect();
    try {
      const tableCheck = await client.query<{ exists: string | null }>(
        `SELECT to_regclass('public.schema_migrations')::text AS exists`
      );

      const applied = tableCheck.rows[0]?.exists
        ? await fetchAppliedMigrations(client)
        : [];
      const appliedVersions = new Set(applied.map((item) => item.version));

      const pending = files
        .filter((file) => !appliedVersions.has(file.version))
        .map((file) => ({
          version: file.version,
          name: file.name,
          fileName: file.fileName,
        }));

      return {
        serverVersion,
        serverVersionNum,
        applied,
        pending,
      };
    } finally {
      client.release();
    }
  } finally {
    if (ownsPool) {
      await pool.end().catch(() => {});
    }
  }
};

/**
 * Runs all pending SQL migrations safely in individual transactions using session-level
 * PostgreSQL advisory locks (preferring MIGRATION_DATABASE_URL when configured).
 */
export const runMigrations = async (
  envVars: NodeJS.ProcessEnv = process.env
): Promise<MigrationRunResult> => {
  const { pool, ownsPool, source } = acquireMigrationPool(envVars);
  try {
    const { serverVersion, serverVersionNum } = await verifyPostgresVersion(pool);
    const files = loadMigrationFiles();

    const client = await pool.connect();
    let lockAcquired = false;

    try {
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
      lockAcquired = true;

      await ensureSchemaMigrationsTable(client);
      const applied = await fetchAppliedMigrations(client);
      const appliedByVersion = new Map(applied.map((row) => [row.version, row]));

      const appliedNow: Array<{ version: string; name: string; executionMs: number }> = [];
      let skippedCount = 0;

      for (const file of files) {
        const existing = appliedByVersion.get(file.version);
        if (existing) {
          if (existing.checksum_sha256 !== file.checksumSha256) {
            throw new Error(
              `Checksum mismatch for already-applied migration "${file.fileName}". ` +
                `Expected ${existing.checksum_sha256}, found ${file.checksumSha256}.`
            );
          }
          skippedCount += 1;
          continue;
        }

        const startedAt = Date.now();
        await client.query('BEGIN');
        try {
          await client.query(file.sql);
          const executionMs = Date.now() - startedAt;

          await client.query(
            `INSERT INTO schema_migrations (version, name, checksum_sha256, execution_ms)
             VALUES ($1, $2, $3, $4)`,
            [file.version, file.name, file.checksumSha256, executionMs]
          );

          await client.query('COMMIT');
          appliedNow.push({
            version: file.version,
            name: file.name,
            executionMs,
          });
        } catch (error) {
          await client.query('ROLLBACK');
          const detail = error instanceof Error ? error.message : 'Unknown SQL error';
          throw new Error(`Migration ${file.fileName} failed and was rolled back: ${detail}`);
        }
      }

      return {
        serverVersion,
        serverVersionNum,
        appliedNow,
        skippedCount,
        connectionSource: source,
      };
    } finally {
      if (lockAcquired) {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
      }
      client.release();
    }
  } finally {
    if (ownsPool) {
      await pool.end().catch(() => {});
    }
  }
};
