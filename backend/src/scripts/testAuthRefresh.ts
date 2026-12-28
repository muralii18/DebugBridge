import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { env } from '../config/env';
import { CSRF_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../controllers/auth.controller';
import { createAuthRateLimiter } from '../middleware/rateLimit';
import { loginUser, refreshUserSession, registerUser } from '../services/auth.service';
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

const runTests = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');

  const createdUserIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run refresh tests.');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const validOrigin = env.corsOrigin;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const emailA = `refresh.a.${suffix}@example.com`;
    const emailB = `refresh.b.${suffix}@example.com`;
    const password = 'RefreshStrong123';

    // Seed User A and unrelated User B
    const regA = await registerUser(
      { email: emailA, password, fullName: 'Refresh User A' },
      { userAgent: 'RefreshTest/1.0', ipAddress: '127.0.0.1' },
      pool
    );
    createdUserIds.push(regA.user.id);

    const regB = await registerUser(
      { email: emailB, password, fullName: 'Refresh User B' },
      { userAgent: 'RefreshTest/1.0', ipAddress: '127.0.0.1' },
      pool
    );
    createdUserIds.push(regB.user.id);

    const oldRefreshToken = regA.refreshToken;
    const oldCsrfToken = regA.csrfToken;
    const oldTokenHash = hashRefreshToken(oldRefreshToken);

    // 1. Invalid Origin rejected (403) without revoking session
    const missingOriginRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Cookie: `${REFRESH_COOKIE_NAME}=${oldRefreshToken}; ${CSRF_COOKIE_NAME}=${oldCsrfToken}`,
        'X-CSRF-Token': oldCsrfToken,
      },
    });
    assert.strictEqual(missingOriginRes.status, 403);

    const evilOriginRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        Cookie: `${REFRESH_COOKIE_NAME}=${oldRefreshToken}; ${CSRF_COOKIE_NAME}=${oldCsrfToken}`,
        'X-CSRF-Token': oldCsrfToken,
      },
    });
    assert.strictEqual(evilOriginRes.status, 403);
    console.log('✓ Missing and invalid Origin rejected with HTTP 403');

    // 2. Missing or mismatched CSRF token rejected (403) without revoking session
    const missingCsrfHeaderRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${REFRESH_COOKIE_NAME}=${oldRefreshToken}; ${CSRF_COOKIE_NAME}=${oldCsrfToken}`,
      },
    });
    assert.strictEqual(missingCsrfHeaderRes.status, 403);

    const missingCsrfCookieRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${REFRESH_COOKIE_NAME}=${oldRefreshToken}`,
        'X-CSRF-Token': oldCsrfToken,
      },
    });
    assert.strictEqual(missingCsrfCookieRes.status, 403);

    const mismatchedCsrfRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${REFRESH_COOKIE_NAME}=${oldRefreshToken}; ${CSRF_COOKIE_NAME}=${oldCsrfToken}`,
        'X-CSRF-Token': crypto.randomBytes(32).toString('hex'),
      },
    });
    assert.strictEqual(mismatchedCsrfRes.status, 403);
    console.log('✓ Missing and mismatched CSRF tokens rejected with HTTP 403');

    // 3. Missing or malformed refresh cookie rejected (401)
    const missingRefreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${CSRF_COOKIE_NAME}=${oldCsrfToken}`,
        'X-CSRF-Token': oldCsrfToken,
      },
    });
    assert.strictEqual(missingRefreshRes.status, 401);

    const malformedRefreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${REFRESH_COOKIE_NAME}=bad!short; ${CSRF_COOKIE_NAME}=${oldCsrfToken}`,
        'X-CSRF-Token': oldCsrfToken,
      },
    });
    assert.strictEqual(malformedRefreshRes.status, 401);
    console.log('✓ Missing and malformed refresh cookies rejected with HTTP 401');

    // 4. Successful refresh token rotation
    const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${REFRESH_COOKIE_NAME}=${oldRefreshToken}; ${CSRF_COOKIE_NAME}=${oldCsrfToken}`,
        'X-CSRF-Token': oldCsrfToken,
        'User-Agent': 'RefreshTest-Rotated/2.0',
      },
    });
    assert.strictEqual(refreshRes.status, 200);
    assert.ok(refreshRes.headers.get('ratelimit-policy'), 'Expected refresh rate-limit headers');

    const refreshJson = (await refreshRes.json()) as Record<string, unknown>;
    assert.strictEqual(refreshJson.status, 'success');
    assert.strictEqual(typeof refreshJson.accessToken, 'string');
    assert.strictEqual('refreshToken' in refreshJson, false);
    assert.strictEqual('refresh_token_hash' in refreshJson, false);

    const newCookies = parseSetCookies(refreshRes.headers.getSetCookie());
    const newRefreshCookie = newCookies[REFRESH_COOKIE_NAME];
    const newCsrfCookie = newCookies[CSRF_COOKIE_NAME];
    assert.ok(newRefreshCookie, 'Expected rotated refresh cookie');
    assert.ok(newCsrfCookie, 'Expected rotated CSRF cookie');
    assert.notStrictEqual(newRefreshCookie.value, oldRefreshToken);
    assert.notStrictEqual(newCsrfCookie.value, oldCsrfToken);
    assert.match(newRefreshCookie.attrs, /HttpOnly/i);
    assert.match(newRefreshCookie.attrs, /SameSite=Lax/i);
    assert.match(newRefreshCookie.attrs, /Path=\/api\/auth/i);
    assert.match(newRefreshCookie.attrs, /Expires=/i);

    // Check cookie expiry matches configured JWT_REFRESH_EXPIRES_DAYS
    const expiresMatch = /Expires=([^;]+)/i.exec(newRefreshCookie.attrs);
    assert.ok(expiresMatch, 'Expected Expires attribute on refresh cookie');
    const cookieExpiryMs = new Date(expiresMatch[1]).getTime() - Date.now();
    const expectedMs = env.auth.jwtRefreshExpiresDays * 24 * 60 * 60 * 1000;
    assert.ok(
      Math.abs(cookieExpiryMs - expectedMs) < 60_000,
      'Refresh cookie expiry should match configured JWT_REFRESH_EXPIRES_DAYS'
    );

    // Check DB: old session revoked, new session active with SHA-256 hash
    const oldSessionRow = await pool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text FROM user_sessions WHERE refresh_token_hash = $1`,
      [oldTokenHash]
    );
    assert.strictEqual(oldSessionRow.rows.length, 1);
    assert.ok(oldSessionRow.rows[0].revoked_at, 'Old refresh session must be revoked');

    const newTokenHash = hashRefreshToken(newRefreshCookie.value);
    const newSessionRow = await pool.query<{
      id: string;
      revoked_at: string | null;
      user_agent: string | null;
    }>(
      `SELECT id, revoked_at::text, user_agent FROM user_sessions WHERE refresh_token_hash = $1`,
      [newTokenHash]
    );
    assert.strictEqual(newSessionRow.rows.length, 1);
    assert.strictEqual(newSessionRow.rows[0].revoked_at, null);
    assert.strictEqual(newSessionRow.rows[0].user_agent, 'RefreshTest-Rotated/2.0');

    const verifiedJwt = verifyAccessToken(refreshJson.accessToken as string);
    assert.strictEqual(verifiedJwt.sub, regA.user.id);
    assert.strictEqual(verifiedJwt.sid, newSessionRow.rows[0].id);
    console.log('✓ Successful refresh rotation, old token invalidation, and new hash storage verified');

    // 5. Reuse detection: replay OLD rotated token -> 401 + revokes User A's NEW session, leaves User B untouched
    const reuseRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${REFRESH_COOKIE_NAME}=${oldRefreshToken}; ${CSRF_COOKIE_NAME}=${oldCsrfToken}`,
        'X-CSRF-Token': oldCsrfToken,
      },
    });
    assert.strictEqual(reuseRes.status, 401);

    const userASessionsAfterReuse = await pool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text FROM user_sessions WHERE user_id = $1`,
      [regA.user.id]
    );
    assert.ok(
      userASessionsAfterReuse.rows.every((r) => r.revoked_at !== null),
      'All User A sessions must be revoked upon refresh token reuse detection'
    );

    const userBSessionsAfterReuse = await pool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text FROM user_sessions WHERE user_id = $1`,
      [regB.user.id]
    );
    assert.strictEqual(
      userBSessionsAfterReuse.rows[0].revoked_at,
      null,
      'Unrelated User B sessions must remain active'
    );
    console.log('✓ Refresh token reuse detection revokes compromised user sessions without affecting other users');

    // 6. Expired session rejected (401) and marked revoked without revoking unrelated active sessions for User B
    const loginBSecond = await loginUser({ email: emailB, password }, {}, pool);
    const expiredHash = hashRefreshToken(loginBSecond.refreshToken);
    await pool.query(
      `UPDATE user_sessions
       SET created_at = NOW() - INTERVAL '8 days',
           expires_at = NOW() - INTERVAL '5 minutes'
       WHERE refresh_token_hash = $1`,
      [expiredHash]
    );

    const expiredRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${REFRESH_COOKIE_NAME}=${loginBSecond.refreshToken}; ${CSRF_COOKIE_NAME}=${loginBSecond.csrfToken}`,
        'X-CSRF-Token': loginBSecond.csrfToken,
      },
    });
    assert.strictEqual(expiredRes.status, 401);

    const expiredRowCheck = await pool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text FROM user_sessions WHERE refresh_token_hash = $1`,
      [expiredHash]
    );
    assert.ok(expiredRowCheck.rows[0].revoked_at, 'Expired session should be marked revoked');

    const userBPrimaryCheck = await pool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text FROM user_sessions WHERE refresh_token_hash = $1`,
      [hashRefreshToken(regB.refreshToken)]
    );
    assert.strictEqual(
      userBPrimaryCheck.rows[0].revoked_at,
      null,
      'Expired token check should not revoke User B other active sessions'
    );
    console.log('✓ Expired session rejected safely with HTTP 401');

    // 7. Explicitly revoked session rejected (401)
    const loginBThird = await loginUser({ email: emailB, password }, {}, pool);
    await pool.query(
      `UPDATE user_sessions SET revoked_at = NOW() WHERE refresh_token_hash = $1`,
      [hashRefreshToken(loginBThird.refreshToken)]
    );
    const revokedRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        Origin: validOrigin,
        Cookie: `${REFRESH_COOKIE_NAME}=${loginBThird.refreshToken}; ${CSRF_COOKIE_NAME}=${loginBThird.csrfToken}`,
        'X-CSRF-Token': loginBThird.csrfToken,
      },
    });
    assert.strictEqual(revokedRes.status, 401);
    console.log('✓ Explicitly revoked session rejected with HTTP 401');

    // 8. Concurrent refresh attempts: SELECT ... FOR UPDATE serializes rotation so only one succeeds
    const concurrentLogin = await loginUser({ email: emailA, password }, {}, pool);
    const [conc1, conc2] = await Promise.all([
      fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: {
          Origin: validOrigin,
          Cookie: `${REFRESH_COOKIE_NAME}=${concurrentLogin.refreshToken}; ${CSRF_COOKIE_NAME}=${concurrentLogin.csrfToken}`,
          'X-CSRF-Token': concurrentLogin.csrfToken,
        },
      }),
      fetch(`${baseUrl}/api/auth/refresh`, {
        method: 'POST',
        headers: {
          Origin: validOrigin,
          Cookie: `${REFRESH_COOKIE_NAME}=${concurrentLogin.refreshToken}; ${CSRF_COOKIE_NAME}=${concurrentLogin.csrfToken}`,
          'X-CSRF-Token': concurrentLogin.csrfToken,
        },
      }),
    ]);

    const statuses = [conc1.status, conc2.status].sort();
    assert.deepStrictEqual(
      statuses,
      [200, 401],
      `Expected exactly one 200 and one 401 for concurrent refreshes, got ${statuses.join(', ')}`
    );
    console.log('✓ Concurrent refresh attempts serialized cleanly (one 200, one 401)');

    // 9. Transaction rollback on mid-rotation failure
    const rollbackLogin = await loginUser({ email: emailA, password }, {}, pool);
    const rollbackHash = hashRefreshToken(rollbackLogin.refreshToken);
    const savedSecret = process.env.JWT_ACCESS_SECRET;
    process.env.JWT_ACCESS_SECRET = 'short-bad';
    let rollbackFailed = false;
    try {
      await refreshUserSession(rollbackLogin.refreshToken, {}, pool);
    } catch {
      rollbackFailed = true;
    } finally {
      process.env.JWT_ACCESS_SECRET = savedSecret;
    }
    assert.strictEqual(rollbackFailed, true);

    const postRollbackSession = await pool.query<{ revoked_at: string | null }>(
      `SELECT revoked_at::text FROM user_sessions WHERE refresh_token_hash = $1`,
      [rollbackHash]
    );
    assert.strictEqual(
      postRollbackSession.rows[0].revoked_at,
      null,
      'Expected ROLLBACK to keep original session unrevoked on failure'
    );
    console.log('✓ Refresh transaction rollback on failure verified against PostgreSQL');

    // 10. Refresh rate limiter triggers HTTP 429
    const rlApp = express();
    rlApp.post(
      '/limited-refresh',
      createAuthRateLimiter({
        prodLimit: 2,
        devLimit: 2,
        message: 'Too many token refresh attempts from this IP. Please try again later.',
      }),
      (_req, res) => res.status(200).json({ ok: true })
    );
    const rlServer = http.createServer(rlApp);
    await new Promise<void>((resolve) => rlServer.listen(0, '127.0.0.1', resolve));
    const rlPort = (rlServer.address() as AddressInfo).port;
    try {
      const r1 = await fetch(`http://127.0.0.1:${rlPort}/limited-refresh`, { method: 'POST' });
      const r2 = await fetch(`http://127.0.0.1:${rlPort}/limited-refresh`, { method: 'POST' });
      const r3 = await fetch(`http://127.0.0.1:${rlPort}/limited-refresh`, { method: 'POST' });
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(r2.status, 200);
      assert.strictEqual(r3.status, 429);
    } finally {
      await new Promise<void>((resolve) => rlServer.close(() => resolve()));
    }
    console.log('✓ Refresh rate limiter returns HTTP 429 when limit exceeded');

    console.log('\nAll Step 3.4 refresh rotation, reuse detection, and CSRF tests passed cleanly.');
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
  const message = error instanceof Error ? error.message : 'Refresh test suite failed';
  console.error(`[Refresh Test Error] ${message}`);
  process.exitCode = 1;
});
