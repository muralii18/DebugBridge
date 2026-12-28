import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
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
  throw new Error('No Chromium-based browser executable found.');
};

const waitForCondition = async (fn, timeoutMs = 15000, stepMs = 150) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
};

const runStreamAnalyticsE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  const { createApp } = require(path.join(backendDir, 'dist/app.js'));
  const { getDbPool, closeDbPool } = require(path.join(backendDir, 'dist/config/database.js'));
  const {
    drainAvailableAnalyticsBatches,
    DEFAULT_ANALYTICS_WORKER_NAME,
  } = require(path.join(backendDir, 'dist/services/streamAnalyticsWorker.service.js'));

  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env.');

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
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const ownerEmail = `stream.e2e.${suffix}@example.com`;
    const password = 'StreamPassword123!';
    createdEmails.push(ownerEmail);

    // 1. Register user, create workspace & project
    await page.goto(`${baseUrl}/register`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    await page.getByLabel('Full name').fill('Taylor Stream');
    await page.getByLabel('Work email').fill(ownerEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);

    // Before workspace exists -> clean no-workspace state & zero Sample Data badges
    await page.getByTestId('stream-analytics-section').waitFor();
    assert.equal(await page.getByText('Sample Data').count(), 0);

    await page.getByRole('link', { name: 'Workspaces' }).click();
    await page.waitForURL('**/workspaces');
    await page.getByRole('button', { name: 'Create your first workspace' }).click();
    await page.getByLabel('Workspace name').fill('Stream Analytics WS');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await page.getByRole('heading', { name: 'Stream Analytics WS' }).waitFor();

    // Workspace created, zero projects yet -> real empty states on Dashboard
    await page.getByRole('link', { name: 'Dashboard' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);
    await page.getByTestId('dashboard-empty-projects').waitFor();
    await page.getByTestId('dashboard-empty-bugs').waitFor();
    assert.equal(await page.getByText('Sample Data').count(), 0);

    await page.getByRole('link', { name: 'Projects' }).first().click();
    await page.waitForURL('**/projects');
    await page.getByRole('button', { name: 'Create First Project' }).click();
    await page.getByLabel(/Project name/i).fill('Stream Core');
    await page.getByLabel(/Issue prefix/i).fill('STM');
    await page.getByRole('button', { name: 'Create Project' }).click();
    await page.getByRole('link', { name: 'Stream Core' }).waitFor();

    // 2. Dashboard empty/no-data + API error + loading states
    await page.getByRole('link', { name: 'Dashboard' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);
    await page.getByTestId('analytics-empty-state').waitFor();
    console.log('✓ 1. Dashboard renders no-data empty state cleanly before activity');

    // Controlled loading + API error + retry verification
    let interceptMode = 'loading_error';
    await page.route('**/api/workspaces/*/analytics*', async (route) => {
      if (interceptMode === 'loading_error') {
        await new Promise((r) => setTimeout(r, 200));
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'error', message: 'Analytics query failed test error' }),
        });
      } else {
        await route.continue();
      }
    });
    await page.getByTestId('analytics-range-15m').click();
    await page.getByTestId('analytics-error').waitFor();
    assert.ok(
      (await page.getByTestId('analytics-error').innerText()).includes(
        'Analytics query failed test error'
      )
    );
    await page.unroute('**/api/workspaces/*/analytics*');
    await page.getByTestId('analytics-range-1h').click();
    await page.getByTestId('analytics-empty-state').waitFor();
    console.log('✓ 2. Dashboard loading and API error retry states verified');

    // 3. Full E2E workflow: create bug -> escalate severity -> add comment -> resolve bug
    await page.getByRole('link', { name: 'Bug Reports' }).first().click();
    await page.waitForURL('**/bugs');
    await page.getByRole('button', { name: 'Report First Bug' }).click();
    await page.getByLabel(/Bug title/i).fill('Memory spike in 1m window aggregator');
    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page.getByRole('link', { name: 'STM-1' }).click();
    await page.waitForURL('**/bugs/**');
    await page.getByRole('heading', { name: 'Memory spike in 1m window aggregator' }).waitFor();

    // Change severity (medium -> critical)
    await page.getByRole('button', { name: 'Edit Bug' }).click();
    await page.locator('#edit-bug-severity').selectOption('critical');
    await page.getByRole('button', { name: 'Save Bug Changes' }).click();
    await page.getByText('Bug details updated successfully.').waitFor();

    // Add comment
    await page.getByLabel('Add a comment').fill('Confirmed event-time window boundary behavior.');
    await page.getByRole('button', { name: 'Post Comment' }).click();
    await page.getByText('Comment posted.').waitFor();

    // Resolve bug
    await page.locator('#bug-status-select').selectOption('resolved');
    await page.getByText('Status changed to Resolved.').waitFor();
    console.log('✓ 3. Created bug, escalated severity, commented, and resolved via React UI');

    // 4. Trigger analytics worker drain against PostgreSQL & verify dashboard updates
    await drainAvailableAnalyticsBatches({
      pool,
      workerName: DEFAULT_ANALYTICS_WORKER_NAME,
    });

    await page.getByRole('link', { name: 'Dashboard' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);

    // Poll cleanly until live KPI values appear (no arbitrary long sleeps)
    await waitForCondition(async () => {
      const createdEl = page.getByTestId('analytics-kpi-created');
      if ((await createdEl.count()) === 0) return false;
      const text = await createdEl.innerText();
      return text.includes('1');
    });

    const createdText = await page.getByTestId('analytics-kpi-created').innerText();
    const resolvedText = await page.getByTestId('analytics-kpi-resolved').innerText();
    const escalationText = await page.getByTestId('analytics-kpi-escalations').innerText();
    const collabText = await page.getByTestId('analytics-kpi-collaboration').innerText();
    assert.ok(createdText.includes('1'));
    assert.ok(resolvedText.includes('1'));
    assert.ok(escalationText.includes('1'));
    assert.ok(collabText.includes('1'));

    assert.equal(
      await page.getByTestId('analytics-freshness-badge').innerText(),
      'Live · Worker Synced'
    );
    await page.getByTestId('analytics-last-refreshed').waitFor();
    const lastRefreshedText = await page.getByTestId('analytics-last-refreshed').innerText();
    assert.ok(lastRefreshedText.includes('Last refreshed:'));
    assert.ok(lastRefreshedText.includes('Auto 30s'));

    // Verify creation severity breakdown stayed Medium: 1 even though severity was edited to Critical
    assert.equal(await page.getByTestId('analytics-severity-critical').innerText(), 'Critical: 0');
    assert.equal(await page.getByTestId('analytics-severity-high').innerText(), 'High: 0');
    assert.equal(await page.getByTestId('analytics-severity-medium').innerText(), 'Medium: 1');
    assert.equal(await page.getByTestId('analytics-severity-low').innerText(), 'Low: 0');

    // Verify Dashboard real DB-backed portfolio and recent bug reports (no sample data!)
    assert.equal(await page.getByText('Sample Data').count(), 0);
    await page.getByTestId('dashboard-projects-section').getByRole('link', { name: /Stream Core/i }).waitFor();
    await page.getByTestId('dashboard-recent-bugs-card').getByRole('link', { name: /STM-1/i }).waitFor();

    await page.getByTestId('analytics-lifecycle-chart').locator('svg').first().waitFor();
    await page.getByTestId('analytics-collaboration-chart').locator('svg').first().waitFor();
    console.log('✓ 4. Live dashboard DB cards, severity breakdown, auto-refresh badge, and Recharts SVGs verified');

    // 5. Time range filter, project filter, automatic 30s refresh timer, and mobile layout
    const requestedUrls = [];
    page.on('request', (req) => {
      if (req.url().includes('/analytics')) {
        requestedUrls.push(req.url());
      }
    });

    await page.getByTestId('analytics-range-15m').click();
    await waitForCondition(() => requestedUrls.some((u) => u.includes('range=15m')));

    await page.getByTestId('analytics-range-24h').click();
    await waitForCondition(() => requestedUrls.some((u) => u.includes('range=24h')));

    const projectSelect = page.getByTestId('analytics-project-filter');
    const firstProjectVal = await projectSelect.evaluate(
      (el) => Array.from(el.options).find((o) => o.value !== '')?.value || ''
    );
    assert.ok(firstProjectVal.length > 0);
    await projectSelect.selectOption(firstProjectVal);
    await waitForCondition(() =>
      requestedUrls.some((u) => u.includes(`projectId=${firstProjectVal}`))
    );

    // Verify automatic 30-second refresh preserves filters cleanly using fake clock on isolated tab
    const autoPage = await context.newPage();
    await autoPage.clock.install({ time: Date.now() });
    const autoUrls = [];
    autoPage.on('request', (req) => {
      if (req.url().includes('/analytics')) {
        autoUrls.push(req.url());
      }
    });
    await autoPage.goto(`${baseUrl}/dashboard`, { waitUntil: 'domcontentloaded' });
    await autoPage.getByTestId('analytics-range-15m').waitFor();
    await autoPage.getByTestId('analytics-range-15m').click();
    await autoPage.getByTestId('analytics-project-filter').selectOption(firstProjectVal);
    await waitForCondition(() =>
      autoUrls.some((u) => u.includes('range=15m') && u.includes(`projectId=${firstProjectVal}`))
    );
    const countBeforeTick = autoUrls.length;
    await autoPage.clock.runFor(31_000);
    await waitForCondition(() => autoUrls.length > countBeforeTick);
    const lastAutoUrl = autoUrls[autoUrls.length - 1];
    assert.ok(lastAutoUrl.includes('range=15m'));
    assert.ok(lastAutoUrl.includes(`projectId=${firstProjectVal}`));
    await autoPage.close();

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2
    );
    assert.equal(mobileOverflow, false, 'Detected horizontal overflow on mobile DashboardPage');
    console.log('✓ 5. Time-range filter, project filter, and mobile responsive layout verified');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    await context.close();
    console.log('\nAll Phase 9 stream processing analytics browser E2E tests passed cleanly.');
  } finally {
    if (createdEmails.length > 0) {
      await pool
        .query(
          `DELETE FROM workspaces WHERE created_by IN (SELECT id FROM users WHERE email = ANY($1::text[]))`,
          [createdEmails]
        )
        .catch(() => {});
      await pool
        .query(`DELETE FROM users WHERE email = ANY($1::text[])`, [createdEmails])
        .catch(() => {});
    }
    await browser.close();
    await viteServer.close();
    await new Promise((resolve) => backendServer.close(resolve));
    await closeDbPool();

    if (originalJwtSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalCorsOrigin;
  }
};

runStreamAnalyticsE2E().catch((error) => {
  console.error('[streamAnalytics.e2e] Failed:', error);
  process.exit(1);
});
