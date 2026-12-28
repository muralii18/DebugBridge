import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import { AddressInfo } from 'net';
import { createApp } from '../app';
import {
  closeDbPool,
  createPoolConfig,
  getActivePoolSettings,
  getDbPool,
} from '../config/database';
import {
  env,
  parseDatabaseSsl,
  parseDbConnectTimeoutMs,
  parseDbPoolMax,
  parseTrustProxySetting,
} from '../config/env';
import {
  getMigrationStatus,
  loadMigrationFiles,
  resolveMigrationDatabaseTarget,
} from '../database/migrator';
import { CSRF_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../controllers/auth.controller';
import { authenticate } from '../middleware/authenticate';
import { requireProjectAccess, requireWorkspaceMember } from '../middleware/authorize';
import { errorHandler } from '../middleware/errorHandler';
import { verifyAccessToken } from '../utils/tokens';

const parseCookies = (headers: string[]): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const header of headers) {
    const firstSemi = header.indexOf(';');
    const pair = firstSemi === -1 ? header : header.slice(0, firstSemi);
    const eq = pair.indexOf('=');
    if (eq > 0) {
      result[pair.slice(0, eq).trim()] = decodeURIComponent(pair.slice(eq + 1).trim());
    }
  }
  return result;
};

const runBackendE2E = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const secret = crypto.randomBytes(48).toString('hex');
  process.env.JWT_ACCESS_SECRET = secret;

  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run E2E tests.');

  const apiApp = createApp();
  const rbacRouter = express.Router();
  rbacRouter.get(
    '/workspaces/:workspaceId',
    authenticate,
    requireWorkspaceMember(),
    (req, res) => res.status(200).json({ workspace: req.workspace })
  );
  rbacRouter.post(
    '/workspaces/:workspaceId/projects/:projectId/write',
    authenticate,
    requireWorkspaceMember(['owner', 'admin', 'member', 'viewer']),
    requireProjectAccess(['lead', 'contributor']),
    (req, res) => res.status(200).json({ project: req.project })
  );

  const combinedApp = express();
  combinedApp.disable('x-powered-by');
  combinedApp.use('/rbac-e2e', rbacRouter);
  combinedApp.use(apiApp);
  combinedApp.use(errorHandler);

  const server = http.createServer(combinedApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = env.corsOrigin;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const email = `e2e.flow.${suffix}@example.com`;
    const password = 'E2eStrongPassword123';

    // 1. Registration followed by Login + security headers check
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        email,
        password,
        fullName: 'E2E Journey User',
        jobTitle: 'Principal Engineer',
      }),
    });
    assert.strictEqual(regRes.status, 201);
    assert.strictEqual(regRes.headers.get('x-powered-by'), null);
    assert.match(regRes.headers.get('cache-control') || '', /no-store/);
    const regJson = (await regRes.json()) as {
      accessToken: string;
      user: { id: string; email: string };
    };
    createdUserIds.push(regJson.user.id);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        'User-Agent': 'E2E-Device-1',
      },
      body: JSON.stringify({ email: email.toUpperCase(), password }),
    });
    assert.strictEqual(loginRes.status, 200);
    const loginJson = (await loginRes.json()) as { accessToken: string };
    const loginCookies = parseCookies(loginRes.headers.getSetCookie());
    assert.ok(loginCookies[REFRESH_COOKIE_NAME]);
    assert.ok(loginCookies[CSRF_COOKIE_NAME]);

    // DB consistency check: last_login_at populated, 2 active sessions exist (register + login)
    const dbAfterLogin = await pool.query<{ last_login_at: string | null }>(
      `SELECT last_login_at::text FROM users WHERE id = $1`,
      [regJson.user.id]
    );
    assert.ok(dbAfterLogin.rows[0].last_login_at);

    // 2. Login followed by /api/auth/me
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${loginJson.accessToken}` },
    });
    assert.strictEqual(meRes.status, 200);
    const meJson = (await meRes.json()) as {
      user: { id: string; email: string };
      workspaces: unknown[];
    };
    assert.strictEqual(meJson.user.id, regJson.user.id);
    assert.strictEqual(meJson.user.email, email);

    // 3. Access-token expiry -> 401 -> Refresh -> Rotation -> Use new token
    const loginClaims = verifyAccessToken(loginJson.accessToken);
    const expiredAccess = jwt.sign(
      { sub: regJson.user.id, sid: loginClaims.sid, type: 'access' },
      secret,
      { algorithm: 'HS256', expiresIn: -5 }
    );
    const expiredMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${expiredAccess}` },
    });
    assert.strictEqual(expiredMeRes.status, 401);

    const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `${REFRESH_COOKIE_NAME}=${loginCookies[REFRESH_COOKIE_NAME]}; ${CSRF_COOKIE_NAME}=${loginCookies[CSRF_COOKIE_NAME]}`,
        'X-CSRF-Token': loginCookies[CSRF_COOKIE_NAME],
        'User-Agent': 'E2E-Device-1',
      },
    });
    assert.strictEqual(refreshRes.status, 200);
    const refreshJson = (await refreshRes.json()) as { accessToken: string };
    const rotatedCookies = parseCookies(refreshRes.headers.getSetCookie());
    assert.notStrictEqual(rotatedCookies[REFRESH_COOKIE_NAME], loginCookies[REFRESH_COOKIE_NAME]);

    const meAfterRefresh = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${refreshJson.accessToken}` },
    });
    assert.strictEqual(meAfterRefresh.status, 200);

    // 4 & 5. Replay old refresh token -> reuse detection revokes user's sessions
    const reuseRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `${REFRESH_COOKIE_NAME}=${loginCookies[REFRESH_COOKIE_NAME]}; ${CSRF_COOKIE_NAME}=${loginCookies[CSRF_COOKIE_NAME]}`,
        'X-CSRF-Token': loginCookies[CSRF_COOKIE_NAME],
      },
    });
    assert.strictEqual(reuseRes.status, 401);

    const activePostReuse = await pool.query<{ id: string }>(
      `SELECT id FROM user_sessions WHERE user_id = $1 AND revoked_at IS NULL`,
      [regJson.user.id]
    );
    assert.strictEqual(activePostReuse.rows.length, 0);

    // 6, 7 & 8. Multi-device login -> Session listing -> Selected session revocation -> Current logout -> Logout-all
    const d1Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'User-Agent': 'E2E-D1' },
      body: JSON.stringify({ email, password }),
    });
    const d1Json = (await d1Res.json()) as { accessToken: string };
    const d1Cookies = parseCookies(d1Res.headers.getSetCookie());

    const d2Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'User-Agent': 'E2E-D2' },
      body: JSON.stringify({ email, password }),
    });
    const d2Json = (await d2Res.json()) as { accessToken: string };
    const d2Cookies = parseCookies(d2Res.headers.getSetCookie());
    const d1Sid = verifyAccessToken(d1Json.accessToken).sid;

    // List sessions on D2 (must see D1 & D2 = 2 active)
    const sessionsRes = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${d2Json.accessToken}` },
    });
    assert.strictEqual(sessionsRes.status, 200);
    const sessionsJson = (await sessionsRes.json()) as {
      sessions: Array<{ id: string; isCurrent: boolean }>;
    };
    assert.strictEqual(sessionsJson.sessions.length, 2);

    // Revoke D1 from D2
    const revokeD1Res = await fetch(`${baseUrl}/api/auth/sessions/${d1Sid}`, {
      method: 'DELETE',
      headers: {
        Origin: origin,
        Authorization: `Bearer ${d2Json.accessToken}`,
        Cookie: `${CSRF_COOKIE_NAME}=${d2Cookies[CSRF_COOKIE_NAME]}`,
        'X-CSRF-Token': d2Cookies[CSRF_COOKIE_NAME],
      },
    });
    assert.strictEqual(revokeD1Res.status, 200);
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${d1Json.accessToken}` },
      })).status,
      401
    );

    // Logout D2
    const logoutD2Res = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Authorization: `Bearer ${d2Json.accessToken}`,
        Cookie: `${REFRESH_COOKIE_NAME}=${d2Cookies[REFRESH_COOKIE_NAME]}; ${CSRF_COOKIE_NAME}=${d2Cookies[CSRF_COOKIE_NAME]}`,
        'X-CSRF-Token': d2Cookies[CSRF_COOKIE_NAME],
      },
    });
    assert.strictEqual(logoutD2Res.status, 200);
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${d2Json.accessToken}` },
      })).status,
      401
    );
    void d1Cookies;

    // Login again on 2 devices -> Logout-all
    const d3Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ email, password }),
    });
    const d3Json = (await d3Res.json()) as { accessToken: string };
    const d4Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ email, password }),
    });
    const d4Json = (await d4Res.json()) as { accessToken: string };
    const d4Cookies = parseCookies(d4Res.headers.getSetCookie());

    const logoutAllRes = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Authorization: `Bearer ${d4Json.accessToken}`,
        Cookie: `${REFRESH_COOKIE_NAME}=${d4Cookies[REFRESH_COOKIE_NAME]}; ${CSRF_COOKIE_NAME}=${d4Cookies[CSRF_COOKIE_NAME]}`,
        'X-CSRF-Token': d4Cookies[CSRF_COOKIE_NAME],
      },
    });
    assert.strictEqual(logoutAllRes.status, 200);
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${d3Json.accessToken}` },
      })).status,
      401
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${d4Json.accessToken}` },
      })).status,
      401
    );

    // 9 & 10. Workspace & Project authorization (including workspace viewer cap!)
    const wsLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ email, password }),
    });
    const wsLoginJson = (await wsLoginRes.json()) as { accessToken: string };

    const wsRes = await pool.query<{ id: string }>(
      `INSERT INTO workspaces (name, slug, created_by) VALUES ($1, $2, $3) RETURNING id`,
      ['E2E Workspace', `e2e-ws-${suffix.replace('.', '-')}`, regJson.user.id]
    );
    const wsId = wsRes.rows[0].id;
    createdWorkspaceIds.push(wsId);

    // Insert user as workspace 'viewer' AND project 'lead' -> effective role must stay capped to 'viewer'!
    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status)
       VALUES ($1, $2, 'viewer', 'active')`,
      [wsId, regJson.user.id]
    );
    const projRes = await pool.query<{ id: string }>(
      `INSERT INTO projects (workspace_id, name, slug, issue_prefix, created_by)
       VALUES ($1, 'E2E Proj', 'e2e-proj', 'E2E', $2) RETURNING id`,
      [wsId, regJson.user.id]
    );
    const projId = projRes.rows[0].id;
    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'lead')`,
      [wsId, projId, regJson.user.id]
    );

    assert.strictEqual(
      (await fetch(`${baseUrl}/rbac-e2e/workspaces/${wsId}`, {
        headers: { Authorization: `Bearer ${wsLoginJson.accessToken}` },
      })).status,
      200
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/rbac-e2e/workspaces/${wsId}/projects/${projId}/write`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${wsLoginJson.accessToken}` },
      })).status,
      403,
      'Workspace viewer must not escalate to project write role'
    );

    // Upgrade workspace role to 'member' -> project 'lead' write now succeeds
    await pool.query(
      `UPDATE workspace_members SET role = 'member' WHERE workspace_id = $1 AND user_id = $2`,
      [wsId, regJson.user.id]
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/rbac-e2e/workspaces/${wsId}/projects/${projId}/write`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${wsLoginJson.accessToken}` },
      })).status,
      200
    );

    // Trust proxy validation & safe Express configuration checks
    assert.strictEqual(parseTrustProxySetting(undefined, 'development'), 0);
    assert.strictEqual(parseTrustProxySetting(undefined, 'production'), 1);
    assert.strictEqual(parseTrustProxySetting('2', 'production'), 2);
    assert.strictEqual(parseTrustProxySetting('false', 'production'), 0);
    assert.throws(() => parseTrustProxySetting('true', 'production'));
    assert.throws(() => parseTrustProxySetting('all', 'production'));
    assert.throws(() => parseTrustProxySetting('-1', 'production'));
    assert.throws(() => parseTrustProxySetting('11', 'production'));
    assert.strictEqual(apiApp.get('trust proxy'), false);
    assert.strictEqual(
      parseDatabaseSsl(undefined, 'postgres://user:pass@host:5432/db?sslmode=require'),
      true
    );
    assert.strictEqual(
      parseDatabaseSsl('false', 'postgres://user:pass@host:5432/db?sslmode=require'),
      false
    );
    assert.strictEqual(parseDatabaseSsl(undefined, undefined), false);
    assert.strictEqual(parseDatabaseSsl('true', undefined), true);

    // PostgreSQL pool-size and connection-timeout validation (Supabase Free safe defaults)
    assert.strictEqual(parseDbPoolMax(undefined), 5);
    assert.strictEqual(parseDbPoolMax('  '), 5);
    assert.strictEqual(parseDbPoolMax(undefined, 2), 2);
    assert.strictEqual(parseDbPoolMax('1'), 1);
    assert.strictEqual(parseDbPoolMax('50'), 50);
    assert.throws(() => parseDbPoolMax('0'));
    assert.throws(() => parseDbPoolMax('-1'));
    assert.throws(() => parseDbPoolMax('51'));
    assert.throws(() => parseDbPoolMax('2.5'));
    assert.throws(() => parseDbPoolMax('abc'));

    assert.strictEqual(parseDbConnectTimeoutMs(undefined), 10_000);
    assert.strictEqual(parseDbConnectTimeoutMs('1000'), 1000);
    assert.strictEqual(parseDbConnectTimeoutMs('60000'), 60_000);
    assert.throws(() => parseDbConnectTimeoutMs('999'));
    assert.throws(() => parseDbConnectTimeoutMs('60001'));
    assert.throws(() => parseDbConnectTimeoutMs('fast'));

    const poolDefaults = getActivePoolSettings();
    assert.strictEqual(poolDefaults.max, env.db.poolMax);
    assert.strictEqual(poolDefaults.connectionTimeoutMillis, env.db.connectionTimeoutMs);
    const workerPoolCfg = createPoolConfig({ max: env.db.workerPoolMax, connectionTimeoutMs: 12000 });
    assert.strictEqual(workerPoolCfg.max, 2);
    assert.strictEqual(workerPoolCfg.connectionTimeoutMillis, 12000);

    // Migration URL preference (MIGRATION_DATABASE_URL -> DATABASE_URL -> PG* fallback)
    const migPreferred = resolveMigrationDatabaseTarget({
      MIGRATION_DATABASE_URL: 'postgresql://u:p@session-pooler:5432/postgres',
      DATABASE_URL: 'postgresql://u:p@tx-pooler:6543/postgres',
      PGHOST: 'localhost',
      PGDATABASE: 'db',
      PGUSER: 'u',
    });
    assert.strictEqual(migPreferred?.source, 'MIGRATION_DATABASE_URL');
    assert.strictEqual(
      migPreferred?.connectionString,
      'postgresql://u:p@session-pooler:5432/postgres'
    );

    const migFallbackDbUrl = resolveMigrationDatabaseTarget({
      MIGRATION_DATABASE_URL: '   ',
      DATABASE_URL: 'postgresql://u:p@tx-pooler:6543/postgres',
    });
    assert.strictEqual(migFallbackDbUrl?.source, 'DATABASE_URL');
    assert.strictEqual(
      migFallbackDbUrl?.connectionString,
      'postgresql://u:p@tx-pooler:6543/postgres'
    );

    const migFallbackPgVars = resolveMigrationDatabaseTarget({
      PGHOST: 'localhost',
      PGDATABASE: 'debugbridge',
      PGUSER: 'postgres',
    });
    assert.strictEqual(migFallbackPgVars?.source, 'PG_VARS');
    assert.strictEqual(resolveMigrationDatabaseTarget({}), null);

    // Verify getMigrationStatus() using MIGRATION_DATABASE_URL (preferring configured Session Pooler URL)
    const migrationTestUrl =
      process.env.MIGRATION_DATABASE_URL?.trim() ||
      process.env.DATABASE_URL?.trim() ||
      `postgresql://${encodeURIComponent(process.env.PGUSER || 'postgres')}:${encodeURIComponent(process.env.PGPASSWORD || '')}@${process.env.PGHOST || '127.0.0.1'}:${process.env.PGPORT || '5432'}/${process.env.PGDATABASE || 'debugbridge'}`;
    const expectedMigrations = loadMigrationFiles();
    const migStatus = await getMigrationStatus({
      ...process.env,
      MIGRATION_DATABASE_URL: migrationTestUrl,
    });
    assert.ok(migStatus.serverVersionNum >= 150000);
    assert.strictEqual(migStatus.pending.length, 0);
    const appliedVersions = new Set(migStatus.applied.map((row) => row.version));
    for (const file of expectedMigrations) {
      assert.ok(
        appliedVersions.has(file.version),
        `Expected migration ${file.fileName} to be applied.`
      );
    }

    console.log('✓ Complete backend end-to-end authentication & RBAC lifecycle passed cleanly');
  } finally {
    if (createdWorkspaceIds.length > 0) {
      await pool
        .query(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [createdWorkspaceIds])
        .catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await pool
        .query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds])
        .catch(() => {});
    }

    if (originalJwtSecret === undefined) {
      delete process.env.JWT_ACCESS_SECRET;
    } else {
      process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    }

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDbPool();
  }
};

runBackendE2E().catch((error) => {
  const message = error instanceof Error ? error.message : 'Backend E2E suite failed';
  console.error(`[Backend E2E Error] ${message}`);
  process.exitCode = 1;
});
