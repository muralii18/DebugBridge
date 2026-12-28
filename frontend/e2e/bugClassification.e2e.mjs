import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('No Chromium-based browser executable found.');
};

const findMlPythonExecutable = () => {
  const winPython = path.join(rootDir, 'ml-service', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winPython)) return winPython;
  const unixPython = path.join(rootDir, 'ml-service', '.venv', 'bin', 'python');
  if (fs.existsSync(unixPython)) return unixPython;
  throw new Error('ML service virtual environment python executable not found.');
};

const waitForMlHealth = async (baseUrl, child, getDiagnostics, timeoutMs = 45000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      const diag = getDiagnostics ? getDiagnostics() : '';
      throw new Error(
        `ML service exited prematurely (code=${child.exitCode}, signal=${child.signalCode}) before ${baseUrl}/health became ready.${diag ? `\n${diag}` : ''}`
      );
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // Starting up
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const diag = getDiagnostics ? getDiagnostics() : '';
  throw new Error(
    `Timed out waiting for ML service at ${baseUrl}/health after ${timeoutMs}ms.${diag ? `\n${diag}` : ''}`
  );
};

const stopChildProcess = (child) =>
  new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
      resolve();
      return;
    }
    child.once('exit', () => resolve());
    child.kill();
    setTimeout(() => resolve(), 3000);
  });

const loginInBrowser = async (page, baseUrl, email, password) => {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => new URL(url).pathname === '/dashboard', {
    timeout: 15000,
  });
};

const runBugClassificationE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalMlUrl = process.env.ML_SERVICE_URL;
  const originalMlKey = process.env.ML_SERVICE_API_KEY;
  const originalMlTimeout = process.env.ML_SERVICE_TIMEOUT_MS;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const sharedMlKey = `e2e-clf-key-${crypto.randomBytes(12).toString('hex')}`;
  let mockMode = 'classified';
  let mockDelayMs = 220;
  let mlCallCount = 0;

  const mockMlServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      mlCallCount += 1;
      setTimeout(() => {
        if (mockMode === 'error') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 'error',
              code: 'HTTP_503',
              message: 'Classifier unavailable',
            })
          );
          return;
        }

        if (mockMode === 'uncertain') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 'uncertain',
              predicted_category: null,
              top_candidate_category: 'database_issues',
              confidence: 0.13,
              is_uncertain: true,
              uncertainty_reason: 'below_confidence_threshold',
              predictions: [
                { category: 'database_issues', confidence: 0.13 },
                { category: 'api_backend_errors', confidence: 0.12 },
                { category: 'performance_issues', confidence: 0.11 },
              ],
              trained_on_synthetic_data: true,
            })
          );
          return;
        }

        if (mockMode === 'empty_uncertain') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 'uncertain',
              predicted_category: null,
              top_candidate_category: null,
              confidence: 0.0,
              is_uncertain: true,
              uncertainty_reason: 'no_known_tokens',
              predictions: [],
              trained_on_synthetic_data: true,
            })
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'classified',
            predicted_category: 'database_issues',
            top_candidate_category: 'database_issues',
            confidence: 0.24,
            is_uncertain: false,
            uncertainty_reason: null,
            predictions: [
              { category: 'database_issues', confidence: 0.24 },
              { category: 'api_backend_errors', confidence: 0.14 },
              { category: 'performance_issues', confidence: 0.11 },
            ],
            trained_on_synthetic_data: true,
          })
        );
      }, mockDelayMs);
    });
  });

  await new Promise((resolve) => mockMlServer.listen(0, '127.0.0.1', resolve));
  const mockMlPort = mockMlServer.address().port;
  process.env.ML_SERVICE_URL = `http://127.0.0.1:${mockMlPort}`;
  process.env.ML_SERVICE_API_KEY = sharedMlKey;
  process.env.ML_SERVICE_TIMEOUT_MS = '3000';

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  const { createApp } = await import(
    pathToFileURL(path.join(backendDir, 'dist/app.js')).href
  );
  const { closeDbPool, getDbPool } = await import(
    pathToFileURL(path.join(backendDir, 'dist/config/database.js')).href
  );
  const { registerUser } = await import(
    pathToFileURL(path.join(backendDir, 'dist/services/auth.service.js')).href
  );
  const { createWorkspace } = await import(
    pathToFileURL(path.join(backendDir, 'dist/services/workspace.service.js')).href
  );
  const { createProject } = await import(
    pathToFileURL(path.join(backendDir, 'dist/services/project.service.js')).href
  );

  const pool = getDbPool();
  const app = createApp();
  const backendServer = http.createServer(app);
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
  const baseUrl = `http://localhost:${vitePort}`;
  const browser = await chromium.launch({
    executablePath: findBrowserExecutable(),
    headless: true,
  });

  const createdUserIds = [];
  const createdWorkspaceIds = [];
  const pageErrors = [];
  let realMlProcess = null;

  try {
    const suffix = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const password = 'StrongClfE2E!123';

    const owner = await registerUser(
      {
        email: `e2e.clf.owner.${suffix}@example.com`,
        password,
        fullName: 'Clf Owner',
      },
      {},
      pool
    );
    createdUserIds.push(owner.user.id);

    const ws = await createWorkspace(
      owner.user.id,
      { name: `Clf WS ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(ws.id);

    const project1 = await createProject(ws.id, owner.user.id, 'owner', {
      name: 'Core Platform',
      issuePrefix: 'CLF',
      environment: 'production',
      healthStatus: 'healthy',
    });
    const project2 = await createProject(ws.id, owner.user.id, 'owner', {
      name: 'Docs Portal',
      issuePrefix: 'DOC',
      environment: 'staging',
      healthStatus: 'healthy',
    });

    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      const hdrs = req.headers();
      assert.strictEqual(hdrs['x-ml-api-key'], undefined);
      assert.ok(!req.url().includes(sharedMlKey));
    });
    page.on('response', async (res) => {
      if (res.url().includes('/api/projects/')) {
        const txt = await res.text().catch(() => '');
        assert.ok(!txt.includes(sharedMlKey), 'Secret ML key leaked into browser response');
      }
    });

    await loginInBrowser(page, baseUrl, owner.user.email, password);
    await page.goto(`${baseUrl}/bugs?projectId=${project1.id}`, {
      waitUntil: 'domcontentloaded',
    });

    await page.getByRole('button', { name: 'Report Bug' }).click();

    // 1. Missing title or description keeps action disabled & does not auto-call on keystrokes
    const suggestBtn = page.getByTestId('suggest-bug-category-btn');
    await suggestBtn.waitFor({ state: 'visible' });
    assert.strictEqual(await suggestBtn.isDisabled(), true);

    await page.getByLabel(/Bug title/i).fill('PostgreSQL 23505 unique violation');
    assert.strictEqual(await suggestBtn.isDisabled(), true);
    assert.strictEqual(mlCallCount, 0);

    await page
      .getByLabel('Description')
      .fill('Concurrent bug creation fails on bug_reports_proj_num_uq constraint');
    assert.strictEqual(await suggestBtn.isDisabled(), false);
    assert.strictEqual(mlCallCount, 0);

    await page.getByLabel(/Module \/ component/i).fill('payments/db');

    // 2. Confident prediction: loading spinner -> predicted category, alternatives, synthetic badge, no auto-submit
    await suggestBtn.click();
    await page.getByTestId('classification-loading').waitFor({ state: 'visible' });
    await page.getByTestId('classification-confident').waitFor({ state: 'visible' });
    assert.strictEqual(mlCallCount, 1);

    assert.strictEqual(
      (await page.getByTestId('classification-predicted-category').textContent())?.trim(),
      'Database Issues'
    );
    assert.ok(
      (await page.getByTestId('classification-confidence-badge').textContent())?.includes(
        '24% confidence'
      )
    );
    await page.getByTestId('classification-synthetic-badge').waitFor({ state: 'visible' });
    await page.getByTestId('classification-advisory-note').waitFor({ state: 'visible' });
    assert.strictEqual(
      await page.getByTestId('classification-candidate-item').count(),
      3
    );
    assert.strictEqual(
      await page.getByLabel(/Module \/ component/i).inputValue(),
      'payments/db'
    );

    // 3. Changing title clears stale result without calling API
    const callsBeforeEdit = mlCallCount;
    await page.getByLabel(/Bug title/i).fill('Ambiguous ticket after edit');
    assert.strictEqual(await page.getByTestId('bug-classification-panel').count(), 0);
    assert.strictEqual(mlCallCount, callsBeforeEdit);

    // 4. Cancel closes form and clears stale classification state upon reopen
    await suggestBtn.click();
    await page.getByTestId('classification-confident').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Report Bug' }).click();
    assert.strictEqual(await page.getByTestId('bug-classification-panel').count(), 0);

    // Switching project closes form & clears stale state safely
    await suggestBtn.click();
    await page.getByTestId('classification-confident').waitFor({ state: 'visible' });
    await page.getByLabel('Select project for bug reports').selectOption(project2.id);
    assert.strictEqual(await page.getByTestId('bug-classification-panel').count(), 0);

    // 5. Return to project1 & inspect Uncertain state with tentative alternatives
    await page.getByLabel('Select project for bug reports').selectOption(project1.id);
    await page.getByRole('button', { name: 'Report Bug' }).click();
    mockMode = 'uncertain';
    mockDelayMs = 40;
    await page.getByLabel(/Bug title/i).fill('Unclear multi-domain defect');
    await page.getByLabel('Description').fill('Something looks inconsistent across save');
    await page.getByLabel(/Module \/ component/i).fill('payments/db');
    await suggestBtn.click();

    await page.getByTestId('classification-uncertain').waitFor({ state: 'visible' });
    assert.strictEqual(await page.getByTestId('classification-predicted-category').count(), 0);
    await page.getByTestId('classification-tentative-list').waitFor({ state: 'visible' });

    // 6. Empty predictions state renders cleanly
    mockMode = 'empty_uncertain';
    await suggestBtn.click();
    await page.getByTestId('classification-empty').waitFor({ state: 'visible' });

    // 7. Outage error state + Retry recovery + ordinary bug creation still works while failing
    mockMode = 'error';
    await suggestBtn.click();
    await page.getByTestId('classification-error').waitFor({ state: 'visible' });

    mockMode = 'classified';
    await page.getByTestId('classification-retry-btn').click();
    await page.getByTestId('classification-confident').waitFor({ state: 'visible' });

    mockMode = 'error';
    await suggestBtn.click();
    await page.getByTestId('classification-error').waitFor({ state: 'visible' });

    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page
      .getByText('Created bug CLF-1: "Unclear multi-domain defect".')
      .waitFor({ state: 'visible' });

    // 8. Live FastAPI classification test from BugDetailPage edit interface
    const realMlPort = await findFreePort();
    const realMlUrl = `http://127.0.0.1:${realMlPort}`;
    const mlOutputChunks = [];
    const recordMlOutput = (prefix, chunk) => {
      mlOutputChunks.push(`[${prefix}] ${String(chunk).trimEnd()}`);
      if (mlOutputChunks.length > 40) {
        mlOutputChunks.shift();
      }
    };
    realMlProcess = spawn(
      findMlPythonExecutable(),
      ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(realMlPort)],
      {
        cwd: path.join(rootDir, 'ml-service'),
        env: {
          ...process.env,
          ML_INTERNAL_API_KEY: sharedMlKey,
          ML_SERVICE_ENV: 'test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    realMlProcess.stdout?.on('data', (chunk) => recordMlOutput('stdout', chunk));
    realMlProcess.stderr?.on('data', (chunk) => recordMlOutput('stderr', chunk));
    realMlProcess.on('error', (err) => recordMlOutput('spawn-error', err.message));
    await waitForMlHealth(
      realMlUrl,
      realMlProcess,
      () => mlOutputChunks.join('\n'),
      45000
    );
    process.env.ML_SERVICE_URL = realMlUrl;

    await page.getByRole('link', { name: 'CLF-1' }).click();
    await page.waitForURL('**/bugs/*');
    await page.getByRole('button', { name: 'Edit Bug' }).click();

    await page.getByLabel('Bug title').fill('PostgreSQL 23505 unique constraint error');
    await page
      .getByLabel('Description')
      .fill('Concurrent bug creation violates bug_reports_proj_num_uq unique constraint in Postgres');

    await page.getByTestId('edit-suggest-bug-category-btn').click();
    await page.getByTestId('bug-classification-panel').waitFor({ state: 'visible' });
    await page.getByTestId('classification-loading').waitFor({ state: 'hidden' });
    assert.strictEqual(await page.getByTestId('classification-error').count(), 0);
    assert.strictEqual(
      await page.getByTestId('classification-candidate-item').count(),
      3
    );

    // Modifying edit title clears stale suggestion
    await page.getByLabel('Bug title').fill('Edited title clears panel');
    assert.strictEqual(await page.getByTestId('bug-classification-panel').count(), 0);

    // 9. Full live end-to-end Bug Creation flow on BugReportsPage against real FastAPI ML
    await page.goto(`${baseUrl}/bugs?projectId=${project1.id}`, {
      waitUntil: 'domcontentloaded',
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Report Bug' }).click();

    await page.getByLabel(/Bug title/i).fill('PostgreSQL 23505 unique constraint error');
    await page
      .getByLabel('Description')
      .fill('Concurrent bug creation violates bug_reports_proj_num_uq unique constraint in Postgres');

    // Keyboard activation on focused button works cleanly
    await suggestBtn.focus();
    await page.keyboard.press('Enter');
    await page.getByTestId('bug-classification-panel').waitFor({ state: 'visible' });
    await page.getByTestId('classification-loading').waitFor({ state: 'hidden' });
    assert.strictEqual(await page.getByTestId('classification-error').count(), 0);
    assert.strictEqual(
      await page.getByTestId('classification-candidate-item').count(),
      3
    );

    // Responsive check: panel fits mobile 390px viewport without horizontal page overflow
    const hasMobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    assert.strictEqual(hasMobileOverflow, false);

    // Live uncertain prediction from real FastAPI classifier (out-of-vocabulary / no known signal)
    await page.getByLabel(/Bug title/i).fill('Qqq_unseen_quasar');
    await page
      .getByLabel('Description')
      .fill('Zxq_unrecognized_xylophone_token_999');
    await suggestBtn.click();
    await page.getByTestId('classification-loading').waitFor({ state: 'hidden' });
    await page.getByTestId('classification-uncertain').waitFor({ state: 'visible' });

    // Editing description clears stale live suggestion, normal bug submission works
    await page.getByLabel('Description').fill('Clean bug report submission after check');
    assert.strictEqual(await page.getByTestId('bug-classification-panel').count(), 0);
    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page
      .getByText('Created bug CLF-2: "Qqq_unseen_quasar".')
      .waitFor({ state: 'visible' });

    // 10. Real FastAPI outage still allows normal bug submission without blocking
    await stopChildProcess(realMlProcess);
    realMlProcess = null;
    await page.getByRole('button', { name: 'Report Bug' }).click();
    await page.getByLabel(/Bug title/i).fill('Bug created while real ML offline');
    await page
      .getByLabel('Description')
      .fill('PostgreSQL outage fallback submission works normally');
    await suggestBtn.click();
    await page.getByTestId('classification-error').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page
      .getByText('Created bug CLF-3: "Bug created while real ML offline".')
      .waitFor({ state: 'visible' });

    assert.deepStrictEqual(pageErrors, []);
    await context.close();
    console.log('✓ Phase 7.2.5 React + Backend + FastAPI bug classification E2E tests passed.');
  } finally {
    await stopChildProcess(realMlProcess);
    await browser.close();
    await viteServer.close();
    await new Promise((resolve) => backendServer.close(resolve));
    await new Promise((resolve) => mockMlServer.close(resolve));

    if (createdWorkspaceIds.length > 0) {
      await pool.query('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', [
        createdWorkspaceIds,
      ]);
    }
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
    }
    await closeDbPool();

    if (originalJwtSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalCorsOrigin;
    if (originalMlUrl === undefined) delete process.env.ML_SERVICE_URL;
    else process.env.ML_SERVICE_URL = originalMlUrl;
    if (originalMlKey === undefined) delete process.env.ML_SERVICE_API_KEY;
    else process.env.ML_SERVICE_API_KEY = originalMlKey;
    if (originalMlTimeout === undefined) delete process.env.ML_SERVICE_TIMEOUT_MS;
    else process.env.ML_SERVICE_TIMEOUT_MS = originalMlTimeout;
  }
};

runBugClassificationE2E().catch((err) => {
  console.error('bugClassification E2E failed:', err);
  process.exit(1);
});
