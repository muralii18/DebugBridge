import { getDbPool, isDatabaseConfigured } from '../config/database';
import { env } from '../config/env';

export interface ServerHealthStatus {
  status: 'up';
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface DatabaseHealthStatus {
  status: 'connected' | 'disconnected' | 'unconfigured';
  connected: boolean;
  latencyMs?: number;
  message?: string;
}

export interface HealthReport {
  server: ServerHealthStatus;
  database: DatabaseHealthStatus;
}

/**
 * Probes PostgreSQL connectivity with a lightweight SELECT 1 query.
 */
const checkDatabaseConnectivity = async (): Promise<DatabaseHealthStatus> => {
  if (!isDatabaseConfigured()) {
    return {
      status: 'unconfigured',
      connected: false,
      message: 'PostgreSQL credentials are not configured in environment variables.',
    };
  }

  const pool = getDbPool();
  if (!pool) {
    return {
      status: 'unconfigured',
      connected: false,
      message: 'PostgreSQL connection pool could not be initialized.',
    };
  }

  const startedAt = Date.now();
  try {
    await pool.query('SELECT 1');
    return {
      status: 'connected',
      connected: true,
      latencyMs: Date.now() - startedAt,
      message: 'PostgreSQL connection is active.',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown database error';
    return {
      status: 'disconnected',
      connected: false,
      latencyMs: Date.now() - startedAt,
      message,
    };
  }
};

/**
 * Returns separate server health and database connectivity statuses.
 */
export const getHealthReport = async (): Promise<HealthReport> => {
  const database = await checkDatabaseConnectivity();

  return {
    server: {
      status: 'up',
      environment: env.nodeEnv,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    },
    database,
  };
};
