import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { assertJwtSecretStrength } from '../config/env';
import { CSRF_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../controllers/auth.controller';
import { registerUser } from '../services/auth.service';
import { hashPassword, verifyPassword } from '../utils/password';
import {
  generateAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  verifyAccessToken,
} from '../utils/tokens';
import { deriveInitials } from '../validators/auth.validator';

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
  // Ensure a strong JWT secret is available during test execution without modifying backend/.env
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const testSecret = crypto.randomBytes(48).toString('hex');
  process.env.JWT_ACCESS_SECRET = testSecret;

  const createdUserIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run auth tests.');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Password hashing & verification tests
    const samplePass = 'BridgeStrong99';
    const hashed = await hashPassword(samplePass);
    assert.ok(hashed.startsWith('$argon2id$'), 'Expected Argon2id hash prefix');
    assert.notStrictEqual(hashed, samplePass);
    assert.strictEqual(await verifyPassword(hashed, samplePass), true);
    assert.strictEqual(await verifyPassword(hashed, 'WrongPass99'), false);
    assert.strictEqual(await verifyPassword('invalid-hash', samplePass), false);
    console.log('✓ Argon2id password hashing and verification tests passed');

    // 2. Token utilities & secret strength tests
    assert.throws(() => assertJwtSecretStrength('short'), /at least 32 characters/);
    assert.throws(() => assertJwtSecretStrength('changeme_secret_value_1234567890123'), /weak/);
    const testUserId = crypto.randomUUID();
    const testSessionId = crypto.randomUUID();
    const token = generateAccessToken({ userId: testUserId, sessionId: testSessionId });
    const claims = verifyAccessToken(token);
    assert.strictEqual(claims.sub, testUserId);
    assert.strictEqual(claims.sid, testSessionId);
    assert.strictEqual(claims.type, 'access');
    assert.deepStrictEqual(Object.keys(claims).sort(), ['exp', 'iat', 'sid', 'sub', 'type']);

    const refresh = generateRefreshToken();
    assert.ok(refresh.rawToken.length >= 64);
    assert.strictEqual(refresh.tokenHash.length, 64);
    assert.notStrictEqual(refresh.tokenHash, refresh.rawToken);
    assert.strictEqual(hashRefreshToken(refresh.rawToken), refresh.tokenHash);
    console.log('✓ JWT access token, secret strength, and opaque refresh token tests passed');

    // 3. Initials derivation check
    assert.strictEqual(deriveInitials('Alex Rivera'), 'AR');
    assert.strictEqual(deriveInitials('Mary Jane Watson Parker Smith'), 'MJWP');
    assert.strictEqual(deriveInitials('Ada'), 'AD');

    // 4. Preserve GET /api/health & CORS headers
    const healthRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.headers.get('access-control-allow-credentials'), 'true');
    assert.ok(
      healthRes.headers.get('access-control-allow-headers')?.includes('X-CSRF-Token'),
      'Expected X-CSRF-Token in Access-Control-Allow-Headers'
    );
    console.log('✓ GET /api/health and credentialed CORS headers verified');

    // 5. Validation error tests (400)
    const invalidEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'not-an-email',
        password: 'StrongPassword1',
        fullName: 'Test Engineer',
      }),
    });
    assert.strictEqual(invalidEmailRes.status, 400);

    const weakPassRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'weak.pass@example.com',
        password: 'weak',
        fullName: 'Test Engineer',
      }),
    });
    assert.strictEqual(weakPassRes.status, 400);

    const missingFieldsRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'missing@example.com',
      }),
    });
    assert.strictEqual(missingFieldsRes.status, 400);
    console.log('✓ Invalid email, weak password, and missing fields return HTTP 400');

    // 6. Successful registration + email normalization + cookie & DB checks
    const uniqueSuffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const rawEmail = `  Alice.Reg.${uniqueSuffix}@Example.COM  `;
    const normalizedEmail = `alice.reg.${uniqueSuffix}@example.com`;
    const regPassword = 'StrongPassword123';

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'DebugBridge-AuthTest/1.0',
      },
      body: JSON.stringify({
        email: rawEmail,
        password: regPassword,
        fullName: '  Alice   Rivera  ',
        jobTitle: '  Staff Security Engineer ',
      }),
    });

    assert.strictEqual(regRes.status, 201);
    const regJson = (await regRes.json()) as Record<string, unknown>;
    assert.strictEqual(regJson.status, 'success');
    assert.strictEqual(typeof regJson.accessToken, 'string');
    assert.strictEqual('refreshToken' in regJson, false);
    assert.strictEqual('refresh_token_hash' in regJson, false);

    const userObj = regJson.user as Record<string, unknown>;
    assert.ok(typeof userObj.id === 'string');
    createdUserIds.push(userObj.id);
    assert.strictEqual(userObj.email, normalizedEmail);
    assert.strictEqual(userObj.fullName, 'Alice   Rivera');
    assert.strictEqual(userObj.initials, 'AR');
    assert.strictEqual(userObj.jobTitle, 'Staff Security Engineer');
    assert.strictEqual('password_hash' in userObj, false);
    assert.strictEqual('passwordHash' in userObj, false);

    // Check cookies
    const setCookieHeaders = regRes.headers.getSetCookie();
    const cookies = parseSetCookies(setCookieHeaders);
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

    // Verify DB state directly
    const dbUserRes = await pool.query<{ email: string; password_hash: string }>(
      `SELECT email, password_hash FROM users WHERE id = $1`,
      [userObj.id]
    );
    assert.strictEqual(dbUserRes.rows.length, 1);
    assert.strictEqual(dbUserRes.rows[0].email, normalizedEmail);
    assert.ok(dbUserRes.rows[0].password_hash.startsWith('$argon2id$'));
    assert.strictEqual(await verifyPassword(dbUserRes.rows[0].password_hash, regPassword), true);
    assert.strictEqual(await verifyPassword(dbUserRes.rows[0].password_hash, 'Wrong1234'), false);

    const dbSessionRes = await pool.query<{
      id: string;
      refresh_token_hash: string;
      user_agent: string | null;
    }>(
      `SELECT id, refresh_token_hash, user_agent FROM user_sessions WHERE user_id = $1`,
      [userObj.id]
    );
    assert.strictEqual(dbSessionRes.rows.length, 1);
    assert.notStrictEqual(dbSessionRes.rows[0].refresh_token_hash, refreshCookie.value);
    assert.strictEqual(
      dbSessionRes.rows[0].refresh_token_hash,
      hashRefreshToken(refreshCookie.value)
    );
    assert.strictEqual(dbSessionRes.rows[0].user_agent, 'DebugBridge-AuthTest/1.0');

    // Verify access token claims match DB user and session
    const verifiedJwt = verifyAccessToken(regJson.accessToken as string);
    assert.strictEqual(verifiedJwt.sub, userObj.id);
    assert.strictEqual(verifiedJwt.sid, dbSessionRes.rows[0].id);

    // Verify NO automatic workspace was created
    const wsMemberRes = await pool.query<{ id: string }>(
      `SELECT id FROM workspace_members WHERE user_id = $1`,
      [userObj.id]
    );
    assert.strictEqual(wsMemberRes.rows.length, 0);
    console.log('✓ Successful registration, DB hashes, cookies, and no-auto-workspace verified');

    // 7. Duplicate email returns 409 (case-insensitive)
    const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: normalizedEmail.toUpperCase(),
        password: 'StrongPassword123',
        fullName: 'Duplicate User',
      }),
    });
    assert.strictEqual(dupRes.status, 409);
    console.log('✓ Duplicate email registration returns HTTP 409');

    // 8. Transaction rollback on mid-transaction failure
    const rollbackEmail = `rollback.${uniqueSuffix}@example.com`;
    const savedSecret = process.env.JWT_ACCESS_SECRET;
    process.env.JWT_ACCESS_SECRET = 'short-invalid-secret';
    let rollbackFailed = false;
    try {
      await registerUser(
        {
          email: rollbackEmail,
          password: 'StrongPassword123',
          fullName: 'Rollback Tester',
        },
        {},
        pool
      );
    } catch {
      rollbackFailed = true;
    } finally {
      process.env.JWT_ACCESS_SECRET = savedSecret;
    }
    assert.strictEqual(rollbackFailed, true, 'Expected registerUser to fail with weak JWT secret');

    const rollbackCheck = await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE email = $1`,
      [rollbackEmail]
    );
    assert.strictEqual(
      rollbackCheck.rows.length,
      0,
      'Expected transaction ROLLBACK to leave zero persisted rows'
    );
    console.log('✓ Transaction rollback on failure verified against PostgreSQL');

    console.log('\nAll Step 3.2 authentication & registration tests passed cleanly.');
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
  const message = error instanceof Error ? error.message : 'Auth test suite failed';
  console.error(`[Auth Test Error] ${message}`);
  process.exitCode = 1;
});
