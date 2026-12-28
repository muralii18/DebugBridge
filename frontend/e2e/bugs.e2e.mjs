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
  throw new Error('No Chromium-based browser executable found.');
};

const runBugsE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  const { createApp } = require(path.join(backendDir, 'dist/app.js'));
  const { getDbPool, closeDbPool } = require(path.join(backendDir, 'dist/config/database.js'));
  const { registerUser } = require(path.join(backendDir, 'dist/services/auth.service.js'));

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
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const ownerEmail = `bugs.browser.owner.${suffix}@example.com`;
    const devEmail = `bugs.browser.dev.${suffix}@example.com`;
    const password = 'BugBrowser123';
    createdEmails.push(ownerEmail, devEmail);

    const devReg = await registerUser(
      { email: devEmail, password, fullName: 'Elena Vance' },
      {},
      pool
    );

    // 1. Register owner, create workspace, create project, add Elena Vance as project contributor
    await page.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Full name').fill('Marcus Lead');
    await page.getByLabel('Work email').fill(ownerEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);

    await page.getByRole('link', { name: 'Workspaces' }).click();
    await page.waitForURL('**/workspaces');
    await page.getByRole('button', { name: 'Create your first workspace' }).click();
    await page.getByLabel('Workspace name').fill('QA Command');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await page.getByRole('heading', { name: 'QA Command' }).waitFor();

    await page.getByRole('link', { name: 'Projects' }).click();
    await page.waitForURL('**/projects');
    await page.getByRole('button', { name: 'Create First Project' }).click();
    await page.getByLabel(/Project name/i).fill('Checkout API');
    await page.getByLabel(/Issue prefix/i).fill('CHK');
    await page.getByRole('button', { name: 'Create Project' }).click();
    await page.getByRole('link', { name: 'Checkout API' }).waitFor();

    // Lookup workspace/project IDs and add Elena Vance as active workspace & project contributor
    const projRow = await pool.query(
      `SELECT p.id, p.workspace_id
       FROM projects p
       JOIN workspaces w ON w.id = p.workspace_id
       WHERE p.name = 'Checkout API' AND w.name = 'QA Command'
       ORDER BY p.created_at DESC LIMIT 1`
    );
    assert.equal(projRow.rows.length, 1);
    const { id: projectId, workspace_id: workspaceId } = projRow.rows[0];
    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'active', NOW())`,
      [workspaceId, devReg.user.id]
    );
    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor')`,
      [workspaceId, projectId, devReg.user.id]
    );

    // Navigate via Project Details -> View Bug Reports
    await page.getByRole('link', { name: 'Manage Project' }).click();
    await page.waitForURL('**/projects/**');
    await page.getByRole('link', { name: 'View Bug Reports' }).click();
    await page.waitForURL(`**/bugs?projectId=${projectId}`);
    await page.getByText('No bug reports found').waitFor();
    console.log('✓ 1. Opened project bug queue and observed empty bug state');

    // 2. Create first bug report with expected/actual result and initial reproduction step
    await page.getByRole('button', { name: 'Report First Bug' }).click();
    await page.getByLabel(/Bug title/i).fill('Stripe webhook rejects UTF-8 customer names');
    await page.getByLabel('Severity', { exact: true }).selectOption('critical');
    await page.getByLabel('Priority', { exact: true }).selectOption('urgent');
    await page.getByLabel('Environment').fill('production-us');
    await page.getByLabel(/Module/i).fill('webhooks/hmac');
    await page.getByLabel('Description').fill('Signature validation fails when payload contains emojis.');
    await page.getByLabel('Expected result').fill('Valid webhook returns HTTP 200.');
    await page.getByLabel('Actual result').fill('Middleware throws 401 signature mismatch.');

    await page.getByRole('button', { name: 'Add step' }).click();
    await page.getByLabel('Step 1 instruction').fill('Send signed webhook containing emoji name');
    await page.getByLabel('Step 1 expected result').fill('200 OK');
    await page.getByLabel('Step 1 actual result').fill('401 Unauthorized');

    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page.getByText('Created bug CHK-1: "Stripe webhook rejects UTF-8 customer names".').waitFor();
    await page.getByRole('link', { name: 'CHK-1' }).waitFor();
    console.log('✓ 2. Created bug CHK-1 with severity, priority, results, and initial repro step');

    // Create a second low-severity bug so filtering can be tested meaningfully
    await page.getByRole('button', { name: 'Report Bug' }).click();
    await page.getByLabel(/Bug title/i).fill('Minor alignment glitch on receipt footer');
    await page.getByLabel('Severity', { exact: true }).selectOption('low');
    await page.getByLabel('Priority', { exact: true }).selectOption('low');
    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page.getByRole('link', { name: 'CHK-2' }).waitFor();

    // 3. Filter bugs in list by search & severity
    const filteredResponsePromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/projects/${projectId}/bugs`) &&
        res.url().includes('severity=critical') &&
        res.url().includes('search=UTF-8') &&
        res.request().method() === 'GET' &&
        res.status() === 200
    );
    await page.getByLabel('Search bug reports', { exact: true }).fill('UTF-8');
    await page.getByLabel('Filter bugs by severity').selectOption('critical');
    await filteredResponsePromise;
    await page.getByRole('link', { name: 'CHK-1' }).waitFor();
    await page.getByRole('link', { name: 'CHK-2' }).waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('link', { name: 'CHK-2' }).count(), 0);
    await page.getByRole('button', { name: 'Reset' }).click();
    await page.getByRole('link', { name: 'CHK-2' }).waitFor();
    console.log('✓ 3. Filtered and searched bug reports accurately');

    // 3a. Phase 10.4.3: Global search sync while on /bugs, direct URL ?q=, and stale response protection
    const globalSearchInput = page.getByPlaceholder('Search bugs, projects, or IDs...');
    const receiptResPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/projects/${projectId}/bugs`) &&
        res.url().includes('search=receipt') &&
        res.request().method() === 'GET' &&
        res.status() === 200
    );
    await globalSearchInput.fill('receipt');
    await globalSearchInput.press('Enter');
    await page.waitForURL((url) => url.pathname === '/bugs' && url.searchParams.get('q') === 'receipt');
    await receiptResPromise;
    assert.equal(await page.getByLabel('Search bug reports', { exact: true }).inputValue(), 'receipt');
    await page.getByRole('link', { name: 'CHK-2' }).waitFor();
    await page.getByRole('link', { name: 'CHK-1' }).waitFor({ state: 'detached' });

    // Direct URL search loads matching bug cleanly
    await page.goto(`${baseUrl}/bugs?projectId=${projectId}&q=UTF-8`, {
      waitUntil: 'domcontentloaded',
    });
    assert.equal(await page.getByLabel('Search bug reports', { exact: true }).inputValue(), 'UTF-8');
    await page.getByRole('link', { name: 'CHK-1' }).waitFor();
    await page.getByRole('link', { name: 'CHK-2' }).waitFor({ state: 'detached' });

    // Rapid search: delay older 'Stripe' request and let newer 'receipt' return immediately
    let delayedResolve;
    const delayedStarted = new Promise((resolve) => {
      delayedResolve = resolve;
    });
    await page.route(`**/api/projects/${projectId}/bugs*`, async (route) => {
      const url = route.request().url();
      if (url.includes('search=Stripe')) {
        delayedResolve();
        await new Promise((r) => setTimeout(r, 450));
      }
      await route.continue().catch(() => {});
    });
    await page.getByLabel('Search bug reports', { exact: true }).fill('Stripe');
    await delayedStarted;
    const finalReceiptPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/projects/${projectId}/bugs`) &&
        res.url().includes('search=receipt') &&
        res.status() === 200
    );
    await page.getByLabel('Search bug reports', { exact: true }).fill('receipt');
    await finalReceiptPromise;
    // Wait longer than the delayed stale request and verify latest results remain intact
    await new Promise((r) => setTimeout(r, 550));
    await page.unroute(`**/api/projects/${projectId}/bugs*`);
    await page.getByRole('link', { name: 'CHK-2' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'CHK-1' }).count(), 0);
    await page.getByRole('button', { name: 'Reset' }).click();
    await page.getByRole('link', { name: 'CHK-1' }).waitFor();
    await page.getByRole('link', { name: 'CHK-2' }).waitFor();
    console.log('✓ 3a. Global search sync, direct URL ?q=, and stale response protection verified');

    // 4. Open bug details (CHK-1)
    await page.getByRole('link', { name: 'CHK-1' }).click();
    await page.waitForURL('**/bugs/**');
    await page.getByRole('heading', { name: 'Stripe webhook rejects UTF-8 customer names' }).waitFor();
    await page.getByText('Valid webhook returns HTTP 200.').waitFor();
    await page.getByText('Send signed webhook containing emoji name').waitFor();
    console.log('✓ 4. Opened bug detail page with specification and step 1');

    // 5. Edit bug details
    await page.getByRole('button', { name: 'Edit Bug' }).click();
    await page.getByLabel('Bug title').fill('Stripe webhook HMAC fails on UTF-8 payloads');
    await page.getByLabel('Severity').selectOption('high');
    await page.getByRole('button', { name: 'Save Bug Changes' }).click();
    await page.getByText('Bug details updated successfully.').waitFor();
    await page.getByRole('heading', { name: 'Stripe webhook HMAC fails on UTF-8 payloads' }).waitFor();
    console.log('✓ 5. Edited bug title and severity cleanly');

    // 6. Add, edit, reorder, and delete reproduction steps
    await page.getByLabel('New reproduction step instruction').fill('Inspect req.rawBody encoding');
    await page.getByRole('button', { name: 'Add Reproduction Step' }).click();
    await page.getByText('Reproduction step added.').waitFor();
    await page.getByText('Inspect req.rawBody encoding').waitFor();

    await page.getByRole('button', { name: 'Move step 2 up' }).click();
    await page.getByText('Reproduction steps reordered.').waitFor();

    await page.getByRole('button', { name: 'Edit step 1' }).click();
    await page.getByLabel('Edit step instruction').fill('Inspect req.rawBody Buffer length');
    await page.getByRole('button', { name: 'Save Step' }).click();
    await page.getByText('Reproduction step updated.').waitFor();
    await page.getByText('Inspect req.rawBody Buffer length').waitFor();

    await page.getByRole('button', { name: 'Delete step 2' }).click();
    await page.getByText('Reproduction step deleted.').waitFor();
    console.log('✓ 6. Added, reordered, edited, and deleted reproduction steps');

    // 7. Assign developer & update status through workflow
    await page.getByLabel('Assign bug to developer').selectOption(devReg.user.id);
    await page.getByText('Assigned bug to Elena Vance.').waitFor();

    await page.getByLabel('Update bug status').selectOption('in_progress');
    await page.getByText('Status changed to In Progress.').waitFor();
    await page.getByLabel('Update bug status').selectOption('resolved');
    await page.getByText('Status changed to Resolved.').waitFor();
    await page.getByLabel('Update bug status').selectOption('closed');
    await page.getByText('Status changed to Closed.').waitFor();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Stripe webhook HMAC fails on UTF-8 payloads' }).waitFor();
    assert.equal(await page.getByLabel('Assign bug to developer').inputValue(), devReg.user.id);
    assert.equal(await page.getByLabel('Update bug status').inputValue(), 'closed');
    console.log('✓ 7. Assigned developer and transitioned bug status with reload persistence');

    // 8. Return to bug list and verify closed status + assignee reflected
    await page.getByRole('link', { name: /Back to Checkout API Bugs/i }).click();
    await page.waitForURL(`**/bugs?projectId=${projectId}`);
    await page.getByLabel('Filter bugs by status').selectOption('closed');
    await page.getByRole('link', { name: 'CHK-1' }).waitFor();
    await page.getByRole('main').getByText('Elena Vance').waitFor();
    console.log('✓ 8. Bug list reflects updated status and assignee cleanly');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    await context.close();
    console.log('\nAll Step 5.1 bug report browser E2E tests passed cleanly.');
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

runBugsE2E().catch((error) => {
  console.error('[bugs.e2e] Failed:', error);
  process.exit(1);
});
