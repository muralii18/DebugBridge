import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { Pool } from 'pg';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { env } from '../config/env';
import { CSRF_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../controllers/auth.controller';
import {
  loginUser,
  logoutAllUserSessions,
  refreshUserSession,
  registerUser,
  revokeUserSessionById,
} from '../services/auth.service';
import { hashRefreshToken, verifyAccessToken } from '../utils/tokens';

const parseSetCookies = (headers: string[]): Record<string, { value: string; attrs: string }> => {
  const map: Record<string, { value: string; attrs: string }> = {};
  for (const raw of headers) {
    const firstSemi = raw.indexOf(';');
    const nameVal = firstSemi === -1 ? raw : raw.slice(0, firstSemi);
    const attrs = firstSemi === -1 ? '' : raw.slice(firstSemi + 1);
    const eqIdx = nameVal.indexOf('=');
    if (eqIdx > 0) {
      const name = nameVal.slice(0, eqIdx).trim();
      const value = decodeURIComponent(nameVal.slice(eqIdx + 1).trim());
      map[name] = { value, attrs };
    }
  }
  return map;
};

const assertCookiesCleared = (headers: string[]): void => {
  const cookies = parseSetCookies(headers);
  const refresh = cookies[REFRESH_COOKIE_NAME];
  const csrf = cookies[CSRF_COOKIE_NAME];
  assert.ok(refresh, 'Expected cleared refresh cookie header');
  assert.ok(csrf, 'Expected cleared CSRF cookie header');
  assert.strictEqual(refresh.value, '');
  assert.strictEqual(csrf.value, '');
  assert.match(refresh.attrs, /Path=\/api\/auth/i);
  assert.match(refresh.attrs, /Expires=Thu, 01 Jan 1970/i);
  assert.match(csrf.attrs, /Path=\//i);
  assert.match(csrf.attrs, /Expires=Thu, 01 Jan 1970/i);
};

const runTests = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');

  const createdUserIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run session tests.');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const validOrigin = env.corsOrigin;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const emailA = `sessions.a.${suffix}@example.com`;
    const emailB = `sessions.b.${suffix}@example.com`;
    const password = 'SessionStrong123';

    // Seed User A (Device 1) and User B
    const regA = await registerUser(
      { email: emailA, password, fullName: 'Session User A' },
      { userAgent: 'Device-1-Chrome/120', ipAddress: '127.0.0.1' },
      pool
    );
    createdUserIds.push(regA.user.id);

    const regB = await registerUser(
      { email: emailB, password, fullName: 'Session User B' },
      { userAgent: 'UserB-Firefox/121', ipAddress: '127.0.0.1' },
      pool
    );
    createdUserIds.push(regB.user.id);

    // Rotate Device 1 twice to generate historical rotated rows in user_sessions
    const rot1 = await refreshUserSession(
      regA.refreshToken,
      { userAgent: 'Device-1-Chrome/120', ipAddress: '127.0.0.1' },
      pool
    );
    const device1Rotated = await refreshUserSession(
      rot1.refreshToken,
      { userAgent: 'Device-1-Chrome/120', ipAddress: '127.0.0.1' },
      pool
    );

    // Login User A on Device 2
    const device2 = await loginUser(
      { email: emailA, password },
      { userAgent: 'Device-2-Safari/17', ipAddress: '127.0.0.1' },
      pool
    );
    const device1Claims = verifyAccessToken(device1Rotated.accessToken);
    const device2Claims = verifyAccessToken(device2.accessToken);

    // 1. GET /api/auth/sessions collapses historical rotated rows & excludes sensitive hashes
    const listRes = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${device2.accessToken}` },
    });
    assert.strictEqual(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      status: string;
      sessions: Array<Record<string, unknown>>;
    };
    assert.strictEqual(listJson.status, 'success');
    assert.strictEqual(
      listJson.sessions.length,
      2,
      'Rotated token generations must not appear as separate sessions'
    );

    const currentEntry = listJson.sessions.find((s) => s.id === device2Claims.sid);
    const otherEntry = listJson.sessions.find((s) => s.id === device1Claims.sid);
    assert.ok(currentEntry && otherEntry);
    assert.strictEqual(currentEntry.isCurrent, true);
    assert.strictEqual(otherEntry.isCurrent, false);
    assert.strictEqual(currentEntry.userAgent, 'Device-2-Safari/17');
    assert.strictEqual(currentEntry.ipAddress, '127.0.0.1');
    assert.ok(typeof currentEntry.createdAt === 'string');
    assert.ok(typeof currentEntry.expiresAt === 'string');

    for (const item of listJson.sessions) {
      assert.strictEqual('refresh_token_hash' in item, false);
      assert.strictEqual('refreshTokenHash' in item, false);
      assert.strictEqual('refreshToken' in item, false);
    }
    console.log('✓ GET /api/auth/sessions groups active sessions safely without sensitive data');

    // 2. CSRF & Origin validation on logout, logout-all, and DELETE /sessions/:sessionId
    for (const testCase of [
      { method: 'POST', url: `${baseUrl}/api/auth/logout` },
      { method: 'POST', url: `${baseUrl}/api/auth/logout-all` },
      { method: 'DELETE', url: `${baseUrl}/api/auth/sessions/${device1Claims.sid}` },
    ]) {
      const badOriginRes = await fetch(testCase.url, {
        method: testCase.method,
        headers: {
          Origin: 'https://evil.example',
          Authorization: `Bearer ${device2.accessToken}`,
          Cookie: `${REFRESH_COOKIE_NAME}=${device2.refreshToken}; ${CSRF_COOKIE_NAME}=${device2.csrfToken}`,
          'X-CSRF-Token': device2.csrfToken,
        },
      });
      assert.strictEqual(badOriginRes.status, 403, `Expected 403 for evil Origin on ${testCase.url}`);

      const badCsrfRes = await fetch(testCase.url, {
        method: testCase.method,
        headers: {
          Origin: validOrigin,
          Authorization: `Bearer ${device2.accessToken}`,
          Cookie: `${REFRESH_COOKIE_NAME}=${device2.refreshToken}; ${CSRF_COOKIE_NAME}=${device2.csrfToken}`,
          'X-CSRF-Token': crypto.randomBytes(32).toString('hex'),
        },
      });
      assert.strictEqual(badCsrfRes.status, 403, `Expected 403 for bad CSRF on ${testCase.url}`);
    }
    console.log('✓ Invalid Origin and missing/mismatched CSRF rejected with HTTP 403 across all mutation endpoints');

    // 3. Another user's session cannot be revoked via DELETE /api/auth/sessions/:sessionId
    const userBClaims = verifyAccessToken(regB.accessToken);
    const crossUserRevokeRes = await fetch(
      `${baseUrl}/api/auth/sessions/${userBClaims.sid}`,
      {
        method: 'DELETE',
        headers: {
          Origin: validOrigin,
          Authorization: `Bearer ${device2.accessToken}`,
          Cookie: `${CSRF_COOKIE_NAME}=${device2.csrfToken}`,
          'X-CSRF-Token': device2.csrfToken,
        },
      }
    );
    assert.strictEqual(crossUserRevokeRes.status, 404);

    // Invalid UUID returns 400
    const badParamRes = await fetch(`${baseUrl}/api/auth/sessions/not-a-uuid`, {
      method: 'DELETE',
      headers: {
        Origin: validOrigin,
        Authorization: `Bearer ${device2.accessToken}`,
        Cookie: `${CSRF_COOKIE_NAME}=${device2.csrfToken}`,
        'X-CSRF-Token': device2.csrfToken,
      },
    });
    assert.strictEqual(badParamRes.status, 400);

    // User B's session remains active
    const userBCheck = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${regB.accessToken}` },
    });
    assert.strictEqual(userBCheck.status, 200);
    console.log('✓ Cross-user session revocation blocked (404) and User B session untouched');

    // 4. Revoke selected own session (Device 1) while keeping Device 2 active
    const revokeD1Res = await fetch(`${baseUrl}/api/auth/sessions/${device1Claims.sid}`, {
      method: 'DELETE',
      headers: {
        Origin: validOrigin,
        Authorization: `Bearer ${device2.accessToken}`,
        Cookie: `${CSRF_COOKIE_NAME}=${device2.csrfToken}`,
        'X-CSRF-Token': device2.csrfToken,
      },
    });
    assert.strictEqual(revokeD1Res.status, 200);

    // Revoked Device 1 access JWT is immediately rejected by authenticate middleware
    const revokedAccessCheck = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${device1Rotated.accessToken}` },
    });
    assert.strictEqual(revokedAccessCheck.status, 401);
    console.log('✓ Selected own session revoked and access JWT immediately invalidated (401)');

    // 5. Successful logout of Device 2 + cookie clearing + repeated logout safety
    const device3 = await loginUser(
      { email: emailA, password },
      { userAgent: 'Device-3-Edge/120', ipAddress: '127.0.0.1' },
      pool
    );

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Authorization: `Bearer ${device2.accessToken}`,
        Cookie: `${REFRESH_COOKIE_NAME}=${device2.refreshToken}; ${CSRF_COOKIE_NAME}=${device2.csrfToken}`,
        'X-CSRF-Token': device2.csrfToken,
      },
    });
    assert.strictEqual(logoutRes.status, 200);
    assertCookiesCleared(logoutRes.headers.getSetCookie());

    // Device 2 DB row is revoked, access JWT immediately rejected, refresh rejected
    const d2Db = await pool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text FROM user_sessions WHERE refresh_token_hash = $1`,
      [hashRefreshToken(device2.refreshToken)]
    );
    assert.ok(d2Db.rows[0].revoked_at);

    const d2JwtAfterLogout = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${device2.accessToken}` },
    });
    assert.strictEqual(d2JwtAfterLogout.status, 401);

    // Repeated logout with the same cookie is idempotent (200) and leaves Device 3 active
    const repeatLogoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${REFRESH_COOKIE_NAME}=${device2.refreshToken}; ${CSRF_COOKIE_NAME}=${device2.csrfToken}`,
        'X-CSRF-Token': device2.csrfToken,
      },
    });
    assert.strictEqual(repeatLogoutRes.status, 200);
    assertCookiesCleared(repeatLogoutRes.headers.getSetCookie());

    const d3Check = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${device3.accessToken}` },
    });
    assert.strictEqual(d3Check.status, 200, 'Repeated logout must not revoke Device 3');
    console.log('✓ Successful logout, cookie clearing, JWT invalidation, and repeated logout safety verified');

    // 6. Logout-all revokes all active sessions for User A and leaves User B untouched
    const device4 = await loginUser(
      { email: emailA, password },
      { userAgent: 'Device-4-Mobile/1.0', ipAddress: '127.0.0.1' },
      pool
    );

    const logoutAllRes = await fetch(`${baseUrl}/api/auth/logout-all`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Authorization: `Bearer ${device4.accessToken}`,
        Cookie: `${REFRESH_COOKIE_NAME}=${device4.refreshToken}; ${CSRF_COOKIE_NAME}=${device4.csrfToken}`,
        'X-CSRF-Token': device4.csrfToken,
      },
    });
    assert.strictEqual(logoutAllRes.status, 200);
    assertCookiesCleared(logoutAllRes.headers.getSetCookie());
    const logoutAllJson = (await logoutAllRes.json()) as { revokedCount: number };
    assert.strictEqual(logoutAllJson.revokedCount, 2);

    // Both Device 3 and Device 4 access JWTs immediately fail
    const d3PostAll = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${device3.accessToken}` },
    });
    const d4PostAll = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${device4.accessToken}` },
    });
    assert.strictEqual(d3PostAll.status, 401);
    assert.strictEqual(d4PostAll.status, 401);

    // User B still active
    const userBPostAll = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Authorization: `Bearer ${regB.accessToken}` },
    });
    assert.strictEqual(userBPostAll.status, 200);
    console.log('✓ POST /api/auth/logout-all revokes all active sessions for User A only');

    // 7. Database transaction rollback check on failure
    const device5 = await loginUser({ email: emailA, password }, {}, pool);
    const d5Hash = hashRefreshToken(device5.refreshToken);
    const d5Claims = verifyAccessToken(device5.accessToken);

    const failingPool = {
      connect: async () => {
        const realClient = await pool.connect();
        return {
          query: async (sql: string, params?: unknown[]) => {
            if (typeof sql === 'string' && sql.trim().toUpperCase() === 'COMMIT') {
              throw new Error('Simulated commit failure');
            }
            return realClient.query(sql, params);
          },
          release: () => realClient.release(),
        };
      },
    } as unknown as Pool;

    await assert.rejects(() => logoutAllUserSessions(regA.user.id, failingPool), /Simulated commit failure/);
    await assert.rejects(
      () => revokeUserSessionById(regA.user.id, d5Claims.sid, failingPool),
      /Simulated commit failure/
    );

    const d5AfterRollback = await pool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text FROM user_sessions WHERE refresh_token_hash = $1`,
      [d5Hash]
    );
    assert.strictEqual(
      d5AfterRollback.rows[0].revoked_at,
      null,
      'Expected ROLLBACK to keep session active on failure'
    );
    console.log('✓ Session revocation transaction rollback verified against PostgreSQL');

    console.log('\nAll Step 3.5 logout and session management tests passed cleanly.');
  } finally {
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

runTests().catch((error) => {
  const message = error instanceof Error ? error.message : 'Session test suite failed';
  console.error(`[Session Test Error] ${message}`);
  process.exitCode = 1;
});
