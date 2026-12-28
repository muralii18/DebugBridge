import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { CSRF_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../controllers/auth.controller';
import { createAuthRateLimiter } from '../middleware/rateLimit';
import { loginUser, registerUser } from '../services/auth.service';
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
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run login tests.');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const userEmail = `login.user.${suffix}@example.com`;
    const userPassword = 'LoginStrong123';

    // Seed active user via existing registerUser service (verifies registration remains intact)
    const reg = await registerUser(
      {
        email: userEmail,
        password: userPassword,
        fullName: 'Login Tester',
        jobTitle: 'QA Engineer',
      },
      { userAgent: 'Seed-Agent/1.0', ipAddress: '127.0.0.1' },
      pool
    );
    createdUserIds.push(reg.user.id);

    // Confirm last_login_at starts NULL
    const beforeLoginDb = await pool.query<{ last_login_at: string | null }>(
      `SELECT last_login_at::text FROM users WHERE id = $1`,
      [reg.user.id]
    );
    assert.strictEqual(beforeLoginDb.rows[0].last_login_at, null);

    // 1. Invalid request data returns 400
    const invalidEmailRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bad-email', password: userPassword }),
    });
    assert.strictEqual(invalidEmailRes.status, 400);

    const missingPassRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: userEmail }),
    });
    assert.strictEqual(missingPassRes.status, 400);

    const emptyBodyRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(emptyBodyRes.status, 400);
    console.log('✓ Invalid login request payloads return HTTP 400');

    // 2. Nonexistent email returns generic 401
    const nonExistentRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `missing.${suffix}@example.com`,
        password: userPassword,
      }),
    });
    assert.strictEqual(nonExistentRes.status, 401);
    const nonExistentJson = (await nonExistentRes.json()) as { message: string };
    assert.strictEqual(nonExistentJson.message, 'Invalid email or password.');

    // 3. Incorrect password returns identical generic 401
    const wrongPassRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: userEmail,
        password: 'WrongPassword999',
      }),
    });
    assert.strictEqual(wrongPassRes.status, 401);
    const wrongPassJson = (await wrongPassRes.json()) as { message: string };
    assert.strictEqual(wrongPassJson.message, 'Invalid email or password.');
    console.log('✓ Nonexistent email and wrong password return uniform HTTP 401');

    // 4. Transaction rollback check before successful login (last_login_at stays NULL, no extra session)
    const savedSecret = process.env.JWT_ACCESS_SECRET;
    process.env.JWT_ACCESS_SECRET = 'too-short';
    let loginRollbackTriggered = false;
    try {
      await loginUser({ email: userEmail, password: userPassword }, {}, pool);
    } catch {
      loginRollbackTriggered = true;
    } finally {
      process.env.JWT_ACCESS_SECRET = savedSecret;
    }
    assert.strictEqual(loginRollbackTriggered, true);

    const postRollbackUser = await pool.query<{ last_login_at: string | null }>(
      `SELECT last_login_at::text FROM users WHERE id = $1`,
      [reg.user.id]
    );
    assert.strictEqual(
      postRollbackUser.rows[0].last_login_at,
      null,
      'Expected ROLLBACK to keep last_login_at as NULL'
    );
    const postRollbackSessions = await pool.query<{ id: string }>(
      `SELECT id FROM user_sessions WHERE user_id = $1`,
      [reg.user.id]
    );
    assert.strictEqual(
      postRollbackSessions.rows.length,
      1,
      'Expected ROLLBACK to prevent orphaned login session creation'
    );
    console.log('✓ Login transaction rollback on failure verified against PostgreSQL');

    // 5. Successful login (with mixed-case & whitespace email normalization)
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:5173',
        'User-Agent': 'DebugBridge-LoginTest/1.0',
      },
      body: JSON.stringify({
        email: `  ${userEmail.toUpperCase()}  `,
        password: userPassword,
      }),
    });

    assert.strictEqual(loginRes.status, 200);
    assert.strictEqual(loginRes.headers.get('access-control-allow-credentials'), 'true');
    assert.ok(loginRes.headers.get('ratelimit-policy'), 'Expected login rate-limit headers');

    const loginJson = (await loginRes.json()) as Record<string, unknown>;
    assert.strictEqual(loginJson.status, 'success');
    assert.strictEqual(typeof loginJson.accessToken, 'string');
    assert.strictEqual('refreshToken' in loginJson, false);
    assert.strictEqual('refresh_token_hash' in loginJson, false);

    const profile = loginJson.user as Record<string, unknown>;
    assert.strictEqual(profile.id, reg.user.id);
    assert.strictEqual(profile.email, userEmail);
    assert.strictEqual('password_hash' in profile, false);
    assert.strictEqual('passwordHash' in profile, false);

    // Verify cookies
    const cookies = parseSetCookies(loginRes.headers.getSetCookie());
    const refreshCookie = cookies[REFRESH_COOKIE_NAME];
    const csrfCookie = cookies[CSRF_COOKIE_NAME];
    assert.ok(refreshCookie, 'Missing refresh cookie');
    assert.ok(csrfCookie, 'Missing CSRF cookie');
    assert.notStrictEqual(csrfCookie.value, refreshCookie.value);
    assert.match(refreshCookie.attrs, /HttpOnly/i);
    assert.match(refreshCookie.attrs, /SameSite=Lax/i);
    assert.match(refreshCookie.attrs, /Path=\/api\/auth/i);
    assert.match(refreshCookie.attrs, /Expires=/i);
    assert.doesNotMatch(csrfCookie.attrs, /HttpOnly/i);

    // Verify session row + SHA-256 hash + last_login_at update
    const afterLoginUser = await pool.query<{ last_login_at: string | null }>(
      `SELECT last_login_at::text FROM users WHERE id = $1`,
      [reg.user.id]
    );
    assert.ok(afterLoginUser.rows[0].last_login_at, 'Expected last_login_at to be updated');

    const sessionsRes = await pool.query<{
      id: string;
      refresh_token_hash: string;
      user_agent: string | null;
    }>(
      `SELECT id, refresh_token_hash, user_agent
       FROM user_sessions
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [reg.user.id]
    );
    assert.strictEqual(sessionsRes.rows.length, 2);

    const expectedHash = hashRefreshToken(refreshCookie.value);
    const matchingSession = sessionsRes.rows.find((s) => s.refresh_token_hash === expectedHash);
    assert.ok(matchingSession, 'Expected SHA-256 hash of refresh cookie in user_sessions');
    assert.notStrictEqual(matchingSession.refresh_token_hash, refreshCookie.value);
    assert.strictEqual(matchingSession.user_agent, 'DebugBridge-LoginTest/1.0');

    const claims = verifyAccessToken(loginJson.accessToken as string);
    assert.strictEqual(claims.sub, reg.user.id);
    assert.strictEqual(claims.sid, matchingSession.id);
    assert.strictEqual(claims.type, 'access');
    console.log('✓ Successful login, session creation, hash storage, cookies, and last_login_at verified');

    // 6. Inactive account rejected with generic 401
    await pool.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [reg.user.id]);
    const inactiveRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: userEmail, password: userPassword }),
    });
    assert.strictEqual(inactiveRes.status, 401);
    const inactiveJson = (await inactiveRes.json()) as { message: string };
    assert.strictEqual(inactiveJson.message, 'Invalid email or password.');

    // 7. Deleted account rejected with generic 401
    await pool.query(`UPDATE users SET is_active = TRUE, deleted_at = NOW() WHERE id = $1`, [
      reg.user.id,
    ]);
    const deletedRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: userEmail, password: userPassword }),
    });
    assert.strictEqual(deletedRes.status, 401);
    const deletedJson = (await deletedRes.json()) as { message: string };
    assert.strictEqual(deletedJson.message, 'Invalid email or password.');
    console.log('✓ Inactive and soft-deleted accounts rejected with HTTP 401');

    // 8. Rate-limiting behavior verification (429 after exceeding limit)
    const rlApp = express();
    rlApp.post(
      '/limited-login',
      createAuthRateLimiter({
        prodLimit: 2,
        devLimit: 2,
        message: 'Too many login attempts from this IP. Please try again later.',
      }),
      (_req, res) => res.status(200).json({ ok: true })
    );
    const rlServer = http.createServer(rlApp);
    await new Promise<void>((resolve) => rlServer.listen(0, '127.0.0.1', resolve));
    const rlPort = (rlServer.address() as AddressInfo).port;
    try {
      const r1 = await fetch(`http://127.0.0.1:${rlPort}/limited-login`, { method: 'POST' });
      const r2 = await fetch(`http://127.0.0.1:${rlPort}/limited-login`, { method: 'POST' });
      const r3 = await fetch(`http://127.0.0.1:${rlPort}/limited-login`, { method: 'POST' });
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(r2.status, 200);
      assert.strictEqual(r3.status, 429);
      const r3Json = (await r3.json()) as { statusCode: number; message: string };
      assert.strictEqual(r3Json.statusCode, 429);
    } finally {
      await new Promise<void>((resolve) => rlServer.close(() => resolve()));
    }
    console.log('✓ Login rate limiter returns HTTP 429 when limit exceeded');

    console.log('\nAll Step 3.3 user login tests passed cleanly.');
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
  const message = error instanceof Error ? error.message : 'Login test suite failed';
  console.error(`[Login Test Error] ${message}`);
  process.exitCode = 1;
});
