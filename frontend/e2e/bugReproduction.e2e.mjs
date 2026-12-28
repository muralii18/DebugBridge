import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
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

const waitForResultPanel = async (page) => {
  const runErrLocator = page.getByTestId('reproduction-run-error');
  const outcomeAppeared = await Promise.race([
    page
      .getByTestId('bug-reproduction-result-panel')
      .waitFor({ timeout: 30000 })
      .then(() => 'result'),
    runErrLocator
      .waitFor({ timeout: 30000 })
      .then(async () => `error:${await runErrLocator.innerText()}`),
  ]);
  assert.equal(outcomeAppeared, 'result', `Expected result panel, got ${outcomeAppeared}`);
};

const runBugReproductionE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalUploadDir = process.env.UPLOAD_LOCAL_DIR;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const tempUploadDir = path.join(
    os.tmpdir(),
    `debugbridge-e2e-repro-uploads-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  );
  const tempEvidenceDir = path.join(
    os.tmpdir(),
    `debugbridge-e2e-repro-tmp-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  );
  process.env.UPLOAD_LOCAL_DIR = tempUploadDir;

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  const { createApp } = require(path.join(backendDir, 'dist/app.js'));
  const { getDbPool, closeDbPool } = require(path.join(backendDir, 'dist/config/database.js'));
  const { createTestFixtureAutomationConfig } = require(
    path.join(backendDir, 'dist/automation/index.js')
  );
  const { LocalAttachmentStorageProvider } = require(
    path.join(backendDir, 'dist/storage/attachmentStorage.js')
  );
  const { startAutomationTestFixture } = require(
    path.join(backendDir, 'dist/scripts/fixtures/automationTestFixture.js')
  );

  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env.');

  const fixture = await startAutomationTestFixture();
  const testConfig = createTestFixtureAutomationConfig({
    allowedHosts: [fixture.hostWithPort],
    evidenceRootDir: tempEvidenceDir,
    maxSteps: 15,
    defaultPerStepTimeoutMs: 4000,
    defaultMaxExecutionMs: 15000,
  });

  const backendApp = createApp({
    automationConfigProvider: () => testConfig,
    attachmentStorageProvider: new LocalAttachmentStorageProvider(tempUploadDir),
  });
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
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const ownerEmail = `repro.owner.${suffix}@example.com`;
    const viewerEmail = `repro.viewer.${suffix}@example.com`;
    const password = 'ReproBrowserPass123!';
    createdEmails.push(ownerEmail, viewerEmail);

    // 1. Register user, create workspace, project, and bug REP-1
    await page.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Full name').fill('Morgan Repro');
    await page.getByLabel('Work email').fill(ownerEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);

    await page.getByRole('link', { name: 'Workspaces' }).click();
    await page.waitForURL('**/workspaces');
    await page.getByRole('button', { name: 'Create your first workspace' }).click();
    await page.getByLabel('Workspace name').fill('Repro Studio');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await page.getByRole('heading', { name: 'Repro Studio' }).waitFor();

    await page.getByRole('link', { name: 'Projects' }).click();
    await page.waitForURL('**/projects');
    await page.getByRole('button', { name: 'Create First Project' }).click();
    await page.getByLabel(/Project name/i).fill('Runner Suite');
    await page.getByLabel(/Issue prefix/i).fill('REP');
    await page.getByRole('button', { name: 'Create Project' }).click();
    await page.getByRole('link', { name: 'Runner Suite' }).waitFor();

    await page.getByRole('link', { name: 'Bug Reports' }).first().click();
    await page.waitForURL('**/bugs');
    await page.getByRole('button', { name: 'Report First Bug' }).click();
    await page.getByLabel(/Bug title/i).fill('Form submits wrong user role');
    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page.getByRole('link', { name: 'REP-1' }).click();
    await page.waitForURL('**/bugs/**');
    const bugDetailUrl = page.url();

    await page.getByTestId('bug-reproduction-panel').waitFor();
    console.log('✓ 1. Reproduction panel appears on authorized bug detail page');

    // 2. Client-side target URL & invalid step validation
    await page.getByTestId('run-reproduction-btn').click();
    await page.getByTestId('repro-target-url-error').waitFor();
    assert.ok(
      (await page.getByTestId('repro-target-url-error').innerText()).includes(
        'Target application URL is required'
      )
    );

    await page.locator('#repro-target-url').fill('javascript:alert(1)');
    await page.getByTestId('run-reproduction-btn').click();
    assert.ok(
      (await page.getByTestId('repro-target-url-error').innerText()).includes(
        'http:// or https://'
      )
    );

    await page.locator('#repro-target-url').fill(`${fixture.baseUrl}/`);
    // Clear required selector in default step 0 -> inline step error
    const firstRow = page.getByTestId('repro-step-row-0');
    await firstRow.getByLabel(/CSS Selector/i).fill('');
    await page.getByTestId('run-reproduction-btn').click();
    await page.getByTestId('repro-step-error-0').waitFor();
    console.log('✓ 2. Target URL and invalid structured action validation verified');

    // 3. Real end-to-end successful run against controlled Playwright fixture + duplicate submit lock + evidence preview & download
    await firstRow.getByLabel(/Step 1 action type/i).selectOption('fill');
    await firstRow.getByLabel(/CSS Selector/i).fill('#username');
    await firstRow.getByLabel(/Input Value/i).fill('alice_e2e');

    await page.getByTestId('repro-add-step-btn').click();
    const secondRow = page.getByTestId('repro-step-row-1');
    await secondRow.getByLabel(/Step 2 action type/i).selectOption('select_option');
    await secondRow.getByLabel(/CSS Selector/i).fill('#role-select');
    await secondRow.getByLabel(/Option Value/i).fill('triager');

    await page.getByTestId('repro-add-step-btn').click();
    const thirdRow = page.getByTestId('repro-step-row-2');
    await thirdRow.getByLabel(/Step 3 action type/i).selectOption('click');
    await thirdRow.getByLabel(/CSS Selector/i).fill('#submit-btn');

    await page.getByTestId('repro-add-step-btn').click();
    const fourthRow = page.getByTestId('repro-step-row-3');
    await fourthRow.getByLabel(/Step 4 action type/i).selectOption('assert_text');
    await fourthRow.getByLabel(/CSS Selector/i).fill('#status-banner');
    await fourthRow.getByLabel(/Expected Substring/i).fill('Submitted alice_e2e as triager');

    // Track real POST count to verify duplicate submission lock
    let realPostCount = 0;
    const countListener = (req) => {
      if (req.method() === 'POST' && req.url().includes('/reproduction-runs')) {
        realPostCount += 1;
      }
    };
    page.on('request', countListener);

    await page.getByTestId('run-reproduction-btn').click();
    await page.getByTestId('reproduction-loading-banner').waitFor();
    assert.equal(await page.getByTestId('run-reproduction-btn').isDisabled(), true);
    // Attempt keyboard/forced click while disabled; must remain single flight
    await page
      .getByTestId('run-reproduction-btn')
      .click({ force: true })
      .catch(() => {});

    await waitForResultPanel(page);
    page.off('request', countListener);
    assert.equal(realPostCount, 1, 'Duplicate submission occurred while running');

    assert.equal(await page.getByTestId('reproduction-outcome-badge').innerText(), 'Completed');
    await page.getByTestId('reproduction-advisory-notice').waitFor();
    assert.equal(
      await page.getByTestId('evidence-persistence-badge').innerText(),
      'Persisted to Evidence Attachments'
    );
    await page.getByTestId('reproduction-artifact-row-screenshot').waitFor();
    await page.getByTestId('reproduction-artifact-row-diagnostics').waitFor();
    await page.getByTestId('reproduction-artifact-row-execution_log').waitFor();

    // Preview persisted screenshot artifact via authenticated attachment endpoint
    await page
      .getByTestId('reproduction-artifact-row-screenshot')
      .getByRole('button', { name: /Preview/i })
      .click();
    const previewImg = page.getByTestId('reproduction-artifact-preview').locator('img');
    await previewImg.waitFor();
    assert.ok((await previewImg.evaluate((el) => el.naturalWidth)) > 0);
    await page.getByRole('button', { name: 'Close reproduction artifact preview' }).click();

    // Preview persisted JSON diagnostics artifact inline via authenticated attachment endpoint
    await page
      .getByTestId('reproduction-artifact-row-diagnostics')
      .getByRole('button', { name: /Preview/i })
      .click();
    const previewJsonPre = page.getByTestId('reproduction-artifact-preview').locator('pre');
    await previewJsonPre.waitFor();
    const diagPreviewText = (await previewJsonPre.innerText()).trim();
    assert.ok(diagPreviewText.startsWith('[') || diagPreviewText.startsWith('{'));
    await page.getByRole('button', { name: 'Close reproduction artifact preview' }).click();

    // Preview persisted summary JSON object too
    await page
      .getByTestId('reproduction-artifact-row-execution_log')
      .getByRole('button', { name: /Preview/i })
      .click();
    const summaryPreText = await page
      .getByTestId('reproduction-artifact-preview')
      .locator('pre')
      .innerText();
    assert.ok(summaryPreText.includes('"runId"'));
    await page.getByRole('button', { name: 'Close reproduction artifact preview' }).click();

    // Download persisted summary artifact via authenticated attachment endpoint
    const downloadPromise = page.waitForEvent('download');
    await page
      .getByTestId('reproduction-artifact-row-execution_log')
      .getByRole('button', { name: /Download/i })
      .click();
    const download = await downloadPromise;
    assert.ok(download.suggestedFilename().endsWith('.json'));

    // Delete persisted screenshot directly from result panel & verify Evidence Attachments sync
    const diagFileName = await page
      .getByTestId('reproduction-artifact-row-diagnostics')
      .innerText();
    assert.ok(diagFileName.includes('.json'));
    const shotRowTextBeforeDel = await page
      .getByTestId('reproduction-artifact-row-screenshot')
      .innerText();
    const deletedShotFileName = shotRowTextBeforeDel.split(/\s+/)[0];
    await page
      .getByTestId('reproduction-artifact-row-screenshot')
      .getByRole('button', { name: /Delete/i })
      .click();
    await page
      .getByTestId('reproduction-artifact-row-screenshot')
      .getByText('Deleted')
      .waitFor();
    assert.equal(
      await page.getByRole('button', { name: `Download ${deletedShotFileName}` }).count(),
      0
    );

    // Also verify Evidence Attachments section & timeline synced
    const timelineText = await page.getByTestId('bug-activity-timeline').innerText();
    assert.ok(timelineText.includes('attachment_added'));
    console.log(
      '✓ 3. Completed real Playwright run, prevented duplicate submit, verified screenshot/JSON preview, download, and deletion sync'
    );

    // 4. Stale result clearing when editing form
    await page.locator('#repro-target-url').fill(`${fixture.baseUrl}/slow-element`);
    assert.equal(await page.getByTestId('bug-reproduction-result-panel').count(), 0);
    console.log('✓ 4. Stale result cleared cleanly after editing form inputs');

    // 5. Real assertion failure against fixture
    await page.locator('#repro-target-url').fill(`${fixture.baseUrl}/`);
    await page
      .getByTestId('repro-step-row-3')
      .getByLabel(/Expected Substring/i)
      .fill('IMPOSSIBLE_TEXT_VALUE');
    await page.getByTestId('run-reproduction-btn').click();
    await waitForResultPanel(page);
    assert.equal(
      await page.getByTestId('reproduction-outcome-badge').innerText(),
      'Assertion Failed'
    );
    await page.getByTestId('reproduction-failure-details').waitFor();
    console.log('✓ 5. Real assertion failure rendered cleanly');

    // 6. Real timeout against /slow-element with tight step timeout
    await page.locator('#repro-target-url').fill(`${fixture.baseUrl}/slow-element`);
    // Remove extra steps down to 1 step wait_for_visible on #delayed-ready
    await page.getByRole('button', { name: 'Remove structured step 4' }).click();
    await page.getByRole('button', { name: 'Remove structured step 3' }).click();
    await page.getByRole('button', { name: 'Remove structured step 2' }).click();
    await page.getByTestId('repro-step-row-0').getByLabel(/Step 1 action type/i).selectOption('wait_for_visible');
    await page.getByTestId('repro-step-row-0').getByLabel(/CSS Selector/i).fill('#delayed-ready');
    await page.getByRole('button', { name: /Execution & Evidence Capture Options/i }).click();
    await page.locator('#repro-step-timeout').fill('250');
    await page.locator('#repro-max-timeout').fill('600');
    await page.getByTestId('run-reproduction-btn').click();
    await waitForResultPanel(page);
    assert.equal(await page.getByTestId('reproduction-outcome-badge').innerText(), 'Timed Out');
    console.log('✓ 6. Real timeout outcome rendered with timed-out metrics cleanly');

    // 7. Blocked target URL rejected by backend security allowlist (403)
    await page.locator('#repro-target-url').fill('https://example.com/');
    await page.locator('#repro-step-timeout').fill('');
    await page.locator('#repro-max-timeout').fill('');
    await page.getByTestId('run-reproduction-btn').click();
    await page.getByTestId('reproduction-run-error').waitFor({ timeout: 15000 });
    await page.getByTestId('reproduction-blocked-badge').waitFor();
    console.log('✓ 7. Security-blocked host surfaced cleanly as Blocked by Security Policy');

    // 8. Controlled UI coverage for execution_failed, partial_failure, network error, 503 unavailable, and request cancel
    await page.locator('#repro-target-url').fill(`${fixture.baseUrl}/`);
    let mockMode = 'execution_failed';
    await page.route('**/api/bugs/*/reproduction-runs', async (route) => {
      if (mockMode === 'network_error') {
        await route.abort('failed');
        return;
      }
      if (mockMode === 'unavailable_503') {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'error', message: 'Upstream down' }),
        });
        return;
      }
      if (mockMode === 'slow_cancel') {
        await new Promise((r) => setTimeout(r, 3000));
        await route.abort('failed').catch(() => {});
        return;
      }
      if (mockMode === 'execution_failed') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'success',
            run: {
              runId: '11111111-1111-4111-8111-111111111111',
              bugId: 'bug-mock',
              projectId: 'proj-mock',
              status: 'failed',
              outcome: 'execution_failed',
              evidencePersistenceStatus: 'partial_failure',
              advisoryNotice:
                'Automated run did not complete all assertions cleanly; inspect step results and sanitized diagnostics below.',
              startedAt: new Date().toISOString(),
              finishedAt: new Date().toISOString(),
              durationMs: 320,
              stepsTotal: 2,
              stepsCompleted: 1,
              stepResults: [
                { stepIndex: 0, stepOrder: 1, action: 'navigate', status: 'passed', durationMs: 120 },
                {
                  stepIndex: 1,
                  stepOrder: 2,
                  action: 'click',
                  status: 'failed',
                  durationMs: 200,
                  errorMessage: 'Target #missing-control was not attached',
                },
              ],
              failedStep: {
                stepIndex: 1,
                stepOrder: 2,
                action: 'click',
                status: 'failed',
                durationMs: 200,
                errorMessage: 'Target #missing-control was not attached',
              },
              diagnostics: [
                {
                  type: 'console_error',
                  timestamp: new Date().toISOString(),
                  message: 'Uncaught ReferenceError in mock page',
                },
              ],
              artifacts: [
                {
                  attachmentId: '22222222-2222-4222-8222-222222222222',
                  artifactType: 'diagnostics',
                  fileName: 'repro-11111111-diagnostics.json',
                  contentType: 'application/json',
                  sizeBytes: 420,
                  checksumSha256: 'a'.repeat(64),
                  storageStatus: 'persisted',
                  downloadPath: '/api/bugs/mock/attachments/22222222-2222-4222-8222-222222222222',
                },
                {
                  attachmentId: null,
                  artifactType: 'screenshot',
                  fileName: 'repro-11111111-failure.png',
                  contentType: 'image/png',
                  sizeBytes: 99000,
                  checksumSha256: null,
                  stepOrder: 2,
                  storageStatus: 'failed',
                  downloadPath: null,
                  error: 'Evidence file exceeds maximum allowed size.',
                },
              ],
              failureSummary: 'Target #missing-control was not attached',
            },
          }),
        });
      }
    });

    await page.getByTestId('run-reproduction-btn').click();
    await page.getByTestId('bug-reproduction-result-panel').waitFor();
    assert.equal(
      await page.getByTestId('reproduction-outcome-badge').innerText(),
      'Execution Failed'
    );
    assert.ok(
      (await page.getByTestId('evidence-persistence-badge').innerText()).includes(
        'Partially Persisted'
      )
    );
    await page.getByText('Evidence file exceeds maximum allowed size.').waitFor();

    // Edit form to clear stale result, then verify network error, 503 unavailable, and browser request cancel
    mockMode = 'network_error';
    await page.locator('#repro-target-url').fill(`${fixture.baseUrl}/slow-element`);
    await page.getByTestId('run-reproduction-btn').click();
    await page.getByTestId('reproduction-run-error').waitFor();
    assert.ok(
      (await page.getByTestId('reproduction-run-error').innerText()).includes('Network error')
    );

    mockMode = 'unavailable_503';
    await page.getByTestId('run-reproduction-btn').click();
    await page.getByTestId('reproduction-run-error').waitFor();
    assert.ok(
      (await page.getByTestId('reproduction-run-error').innerText()).includes(
        'temporarily unavailable'
      )
    );

    mockMode = 'slow_cancel';
    await page.getByTestId('run-reproduction-btn').click();
    await page.getByTestId('repro-cancel-btn').waitFor();
    await page.getByTestId('repro-cancel-btn').click();
    await page.getByTestId('reproduction-run-error').waitFor();
    assert.ok(
      (await page.getByTestId('reproduction-run-error').innerText()).includes(
        'cancelled in the browser'
      )
    );
    assert.equal(await page.getByTestId('run-reproduction-btn').isDisabled(), false);

    await page.unroute('**/api/bugs/*/reproduction-runs');
    console.log(
      '✓ 8. Execution failure, partial persistence, network/503 errors, and browser cancellation verified'
    );

    // 9. Preserve existing bug editing & collaboration alongside reproduction panel
    await page.getByLabel('New reproduction step instruction').fill('Open login form');
    await page.getByRole('button', { name: 'Add Reproduction Step' }).click();
    await page.getByText('Reproduction step added.').waitFor();

    await page.getByLabel('Add a comment').fill('Verified reproduction evidence attached.');
    await page.getByRole('button', { name: 'Post Comment' }).click();
    await page.getByText('Comment posted.').waitFor();
    console.log('✓ 9. Existing bug reproduction steps and comments still work seamlessly');

    // 10. Responsive mobile viewport & keyboard accessibility check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#repro-target-url').focus();
    const focusedId = await page.evaluate(() => document.activeElement?.id);
    assert.equal(focusedId, 'repro-target-url');
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2
    );
    assert.equal(mobileOverflow, false, 'Detected horizontal overflow on mobile viewport');
    console.log('✓ 10. Keyboard focus and mobile responsive layout verified');

    // 11. Unauthorized / cross-project outsider + read-only project viewer RBAC checks
    const viewerCtx = await browser.newContext();
    const viewerPage = await viewerCtx.newPage();
    await viewerPage.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await viewerPage.getByLabel('Full name').fill('Casey Outsider');
    await viewerPage.getByLabel('Work email').fill(viewerEmail);
    await viewerPage.getByLabel('Password', { exact: true }).fill(password);
    await viewerPage.getByLabel('Confirm password').fill(password);
    await viewerPage.getByRole('button', { name: 'Create account' }).click();
    await viewerPage.waitForURL(`${baseUrl}/dashboard`);

    await viewerPage.goto(bugDetailUrl, { waitUntil: 'domcontentloaded' });
    await viewerPage.getByRole('heading', { name: 'Bug Report Unavailable' }).waitFor();

    // Grant viewer role in the bug's workspace/project -> can read bug, sees read-only notice
    const bugIdMatch = bugDetailUrl.match(/\/bugs\/([^/?#]+)/);
    assert.ok(bugIdMatch, 'Expected bug UUID in URL');
    const bugRowRes = await pool.query(
      `SELECT workspace_id, project_id FROM bug_reports WHERE id = $1`,
      [bugIdMatch[1]]
    );
    const { workspace_id: bugWsId, project_id: bugProjId } = bugRowRes.rows[0];
    const viewerUserRes = await pool.query(`SELECT id FROM users WHERE email = $1`, [
      viewerEmail,
    ]);
    const viewerUserId = viewerUserRes.rows[0].id;
    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', NOW())`,
      [bugWsId, viewerUserId]
    );
    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'viewer')`,
      [bugWsId, bugProjId, viewerUserId]
    );

    await viewerPage.goto(bugDetailUrl, { waitUntil: 'domcontentloaded' });
    await viewerPage.getByTestId('bug-reproduction-panel').waitFor();
    await viewerPage.getByTestId('reproduction-readonly-notice').waitFor();
    assert.equal(await viewerPage.getByTestId('run-reproduction-btn').count(), 0);
    await viewerCtx.close();

    // Direct unauthenticated API call rejected cleanly with 401
    const unauthApiRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/bugs/${bugIdMatch[1]}/reproduction-runs`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetUrl: `${fixture.baseUrl}/`,
          steps: [{ action: 'assert_visible', selector: 'body' }],
        }),
      }
    );
    assert.equal(unauthApiRes.status, 401);
    console.log(
      '✓ 11. Cross-project outsider, read-only viewer UI, and unauthenticated API checks verified'
    );

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    await context.close();
    console.log('\nAll Phase 8.4 bug reproduction browser E2E tests passed cleanly.');
  } finally {
    await fixture.close().catch(() => {});
    await fsPromises.rm(tempUploadDir, { recursive: true, force: true }).catch(() => {});
    await fsPromises.rm(tempEvidenceDir, { recursive: true, force: true }).catch(() => {});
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

    if (originalUploadDir === undefined) delete process.env.UPLOAD_LOCAL_DIR;
    else process.env.UPLOAD_LOCAL_DIR = originalUploadDir;
  }
};

runBugReproductionE2E().catch((error) => {
  console.error('[bugReproduction.e2e] Failed:', error);
  process.exit(1);
});
