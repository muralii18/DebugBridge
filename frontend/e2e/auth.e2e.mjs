import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(frontendDir, '..');
const backendDir = path.resolve(rootDir, 'backend');

const require = createRequire(import.meta.url);

// Load backend/.env without touching or printing credentials
const dotenv = require(path.join(backendDir, 'node_modules/dotenv'));
dotenv.config({ path: path.join(backendDir, '.env') });

const findFreePort = () =>
  new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close((err) => {
        if (err) reject(err);
        else resolve(addr.port);
      });
    });
  });

const findBrowserExecutable = () => {
  const fs = require('node:fs');
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('No Chromium-based browser executable found for Playwright E2E tests.');
};

const runBrowserE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  // Import compiled backend after setting CORS_ORIGIN & JWT_ACCESS_SECRET
  const { createApp } = require(path.join(backendDir, 'dist/app.js'));
  const { getDbPool, closeDbPool } = require(path.join(backendDir, 'dist/config/database.js'));

  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env for E2E tests.');

  const backendApp = createApp();
  const backendServer = http.createServer(backendApp);
  await new Promise((resolve) => backendServer.listen(0, '127.0.0.1', resolve));
  const backendPort = backendServer.address().port;

  const viteServer = await createViteServer({
    root: frontendDir,
    configFile: false,
    plugins: [react()],
    logLevel: 'error',
    server: {
      port: vitePort,
      strictPort: true,
      host: 'localhost',
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${backendPort}`,
          changeOrigin: true,
        },
      },
    },
  });
  await viteServer.listen();

  const browser = await chromium.launch({
    headless: true,
    executablePath: findBrowserExecutable(),
  });

  const baseUrl = `http://localhost:${vitePort}`;
  const createdEmails = [];

  try {
    const context = await browser.newContext();
    const page = await context.newPage();

    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Unauthenticated user visiting protected /dashboard is redirected to /login
    await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/login');
    await page.getByRole('heading', { name: 'Sign in to DebugBridge' }).waitFor();
    console.log('✓ 1. Unauthenticated user redirected from /dashboard to /login');

    // 2. Registration succeeds & dashboard shows authenticated user profile (no localStorage/sessionStorage tokens)
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const email = `browser.e2e.${suffix}@example.com`;
    const password = 'BrowserStrong123';
    const fullName = 'Elena Vance';
    const jobTitle = 'Principal QA';
    createdEmails.push(email);

    await page.getByRole('link', { name: 'Create a DebugBridge account' }).click();
    await page.waitForURL('**/register');

    await page.getByLabel('Full name').fill(fullName);
    await page.getByLabel('Work email').fill(email);
    await page.getByLabel(/Role \/ Job title/i).fill(jobTitle);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.waitForURL(`${baseUrl}/dashboard`);
    await page.getByRole('heading', { name: 'Welcome back, Elena' }).waitFor();
    const profileBtn = page.getByRole('button', { name: 'User account menu' });
    await profileBtn.waitFor();
    assert.match(await profileBtn.innerText(), /Elena Vance/);
    assert.match(await profileBtn.innerText(), /Principal QA/);

    const storageCounts = await page.evaluate(() => ({
      localCount: window.localStorage.length,
      sessionCount: window.sessionStorage.length,
    }));
    assert.equal(storageCounts.localCount, 0, 'localStorage must not contain auth tokens');
    assert.equal(storageCounts.sessionCount, 0, 'sessionStorage must not contain auth tokens');

    const cookies = await context.cookies();
    const refreshCookie = cookies.find((c) => c.name === 'db_refresh_token');
    const csrfCookie = cookies.find((c) => c.name === 'db_csrf_token');
    assert.ok(refreshCookie?.httpOnly, 'db_refresh_token must be HttpOnly');
    assert.equal(csrfCookie?.httpOnly, false, 'db_csrf_token must be JS-readable');
    console.log('✓ 2. Registration succeeded, dashboard displays authenticated profile, zero web-storage tokens');

    // 3. Browser reload restores authentication via HTTP-only refresh cookie
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(`${baseUrl}/dashboard`);
    await page.getByRole('heading', { name: 'Welcome back, Elena' }).waitFor();
    console.log('✓ 3. Browser reload restored authenticated session seamlessly');

    // 4. Multiple simultaneous API requests with expired access token trigger ONLY ONE /api/auth/refresh
    let simulated401Remaining = 3;
    let refreshRequestCount = 0;

    await page.route('**/api/auth/me', async (route) => {
      if (simulated401Remaining > 0) {
        simulated401Remaining -= 1;
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'error', statusCode: 401, message: 'Token expired' }),
        });
        return;
      }
      await route.continue();
    });

    const onRequest = (req) => {
      if (req.url().includes('/api/auth/refresh') && req.method() === 'POST') {
        refreshRequestCount += 1;
      }
    };
    page.on('request', onRequest);

    const concurrentResults = await page.evaluate(async () => {
      const api = await import('/src/services/api.ts');
      const responses = await Promise.all([
        api.apiFetch('/api/auth/me'),
        api.apiFetch('/api/auth/me'),
        api.apiFetch('/api/auth/me'),
      ]);
      return responses.map((r) => r.user.email);
    });

    page.off('request', onRequest);
    await page.unroute('**/api/auth/me');

    assert.equal(refreshRequestCount, 1, `Expected single-flight refresh count = 1, got ${refreshRequestCount}`);
    assert.deepEqual(concurrentResults, [email, email, email]);
    console.log('✓ 4. Multiple simultaneous 401 requests triggered exactly 1 refresh rotation');

    // 5. Logout clears authentication state & blocks protected routes
    await page.getByRole('button', { name: 'User account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
    await page.waitForURL('**/login');

    await page.goto(`${baseUrl}/projects`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/login');
    await page.goto(`${baseUrl}/bugs`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/login');
    console.log('✓ 5. Logout cleared auth state and protected routes (/projects, /bugs) redirect to /login');

    // 6. Login succeeds and restores intended protected destination (/bugs)
    await page.getByLabel('Work email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(`${baseUrl}/bugs`);
    await page.getByRole('link', { name: 'Dashboard' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);
    await page.getByRole('heading', { name: 'Welcome back, Elena' }).waitFor();
    console.log('✓ 6. Login succeeded, restored return URL (/bugs), and hydrated authenticated dashboard');

    // 7. Revoked session returns user to /login
    await pool.query(
      `UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = (SELECT id FROM users WHERE email = $1)`,
      [email]
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/login');
    console.log('✓ 7. Revoked session returned user to /login on reload');

    // 8. Logout-all invalidates all sessions across multiple browser contexts
    const context2 = await browser.newContext();
    const page2 = await context2.newPage();
    page2.on('pageerror', (err) => pageErrors.push(err.message));

    // Sign in on Device 1 (page)
    await page.getByLabel('Work email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);

    // Sign in on Device 2 (page2)
    await page2.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await page2.getByLabel('Work email').fill(email);
    await page2.getByLabel('Password', { exact: true }).fill(password);
    await page2.getByRole('button', { name: 'Sign in' }).click();
    await page2.waitForURL(`${baseUrl}/dashboard`);

    // 7b. Active Sessions in Settings: list both, hide IP addresses, revoke Device 2, keep Device 1 active
    await page.getByRole('link', { name: 'Settings' }).first().click();
    await page.waitForURL('**/settings');
    await page.getByTestId('sessions-list').waitFor();
    assert.equal(await page.getByTestId('session-item-current').count(), 1);
    assert.equal(await page.getByTestId('session-item-other').count(), 1);
    assert.equal(
      await page.getByTestId('session-item-current').getByRole('button', { name: /Revoke/i }).count(),
      0
    );

    const sessionsText = await page.getByTestId('active-sessions-section').innerText();
    assert.equal(/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(sessionsText), false, 'IPv4 must not appear in UI');
    assert.equal(sessionsText.includes('::1'), false, 'IPv6 loopback must not appear in UI');

    await page.getByTestId('session-item-other').getByTestId('revoke-session-btn').click();
    await page.getByTestId('confirm-revoke-session-btn').click();
    await page.getByTestId('sessions-feedback').waitFor();
    assert.equal(await page.getByTestId('session-item-other').count(), 0);
    assert.equal(await page.getByTestId('session-item-current').count(), 1);

    // Reload Device 1 -> current session stays active after revoking Device 2
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('sessions-list').waitFor();
    assert.equal(await page.getByTestId('session-item-current').count(), 1);
    assert.equal(await page.getByTestId('session-item-other').count(), 0);

    // Device 2's existing access JWT is immediately invalidated (401 on /api/auth/me)
    const device2MeStatus = await page2.evaluate(async () => {
      const api = await import('/src/services/api.ts');
      try {
        await api.apiFetch('/api/auth/me', { allowRefreshRetry: false });
        return 200;
      } catch (err) {
        return err?.statusCode ?? 0;
      }
    });
    assert.equal(device2MeStatus, 401);

    // Reload Device 2 -> revoked session redirects to /login
    await page2.reload({ waitUntil: 'domcontentloaded' });
    await page2.waitForURL('**/login');
    console.log('✓ 7b. Listed active sessions (no IPs), revoked other session, and preserved current session');

    // Re-sign in both devices to verify logout-all across both contexts
    await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Work email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);

    await page2.getByLabel('Work email').fill(email);
    await page2.getByLabel('Password', { exact: true }).fill(password);
    await page2.getByRole('button', { name: 'Sign in' }).click();
    await page2.waitForURL(`${baseUrl}/dashboard`);

    // Trigger Sign out all devices on Device 1
    await page.getByRole('button', { name: 'User account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out all devices' }).click();
    await page.waitForURL('**/login');

    // Reload Device 2 -> must be invalidated and redirected to /login
    await page2.reload({ waitUntil: 'domcontentloaded' });
    await page2.waitForURL('**/login');
    console.log('✓ 8. Logout-all invalidated sessions across both browser contexts');

    assert.equal(pageErrors.length, 0, `Unexpected browser pageerror(s): ${pageErrors.join('; ')}`);
    await context2.close();
    await context.close();

    console.log('\nAll Step 3.8 browser E2E authentication tests passed cleanly.');
  } finally {
    if (createdEmails.length > 0) {
      await pool
        .query(`DELETE FROM users WHERE email = ANY($1::text[])`, [createdEmails])
        .catch(() => {});
    }

    if (originalJwtSecret === undefined) {
      delete process.env.JWT_ACCESS_SECRET;
    } else {
      process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    }
    if (originalCorsOrigin === undefined) {
      delete process.env.CORS_ORIGIN;
    } else {
      process.env.CORS_ORIGIN = originalCorsOrigin;
    }

    await browser.close().catch(() => {});
    await viteServer.close().catch(() => {});
    await new Promise((resolve) => backendServer.close(resolve));
    await closeDbPool();
  }
};

runBrowserE2E().catch((error) => {
  console.error('[Browser E2E Error]', error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
