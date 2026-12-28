import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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

const findMlPythonExecutable = () => {
  const winPython = path.join(rootDir, 'ml-service', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winPython)) {
    return winPython;
  }
  const unixPython = path.join(rootDir, 'ml-service', '.venv', 'bin', 'python');
  if (fs.existsSync(unixPython)) {
    return unixPython;
  }
  throw new Error('ML service virtual environment python executable not found.');
};

const waitForMlHealth = async (baseUrl, timeoutMs = 30000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) {
        return;
      }
    } catch {
      // Service still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for real ML service at ${baseUrl}/health`);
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

const runBugSimilarityE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalMlUrl = process.env.ML_SERVICE_URL;
  const originalMlKey = process.env.ML_SERVICE_API_KEY;
  const originalMlTimeout = process.env.ML_SERVICE_TIMEOUT_MS;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const sharedMlKey = `e2e-ml-key-${crypto.randomBytes(12).toString('hex')}`;
  let mlMode = 'normal';
  let mlDelayMs = 250;
  let mlCallCount = 0;

  // Ephemeral local HTTP mock matching FastAPI /api/v1/similarity/search contract
  const mockMlServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      mlCallCount += 1;
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      setTimeout(() => {
        if (mlMode === 'error') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'error', code: 'HTTP_500', message: 'ML down' }));
          return;
        }

        const candidates = Array.isArray(body.candidates) ? body.candidates : [];
        const queryLower = String(body.query_description || '').toLowerCase();

        if (mlMode === 'empty' || queryLower.includes('unrelated')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              status: 'success',
              matches: [],
              evaluated_candidates: candidates.length,
              total_matches: 0,
            })
          );
          return;
        }

        const matches = candidates
          .map((c) => {
            const desc = String(c.description || '').toLowerCase();
            let score = 0.05;
            if (desc.includes('oauth') && desc.includes('refresh')) score = 0.92;
            else if (desc.includes('oauth') || desc.includes('refresh')) score = 0.45;
            return { bug_id: c.bug_id, score };
          })
          .filter((m) => m.score >= (body.min_similarity ?? 0))
          .sort((a, b) => b.score - a.score)
          .slice(0, body.top_k ?? 5);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'success',
            matches,
            evaluated_candidates: candidates.length,
            total_matches: matches.length,
          })
        );
      }, mlDelayMs);
    });
  });

  await new Promise((resolve) => mockMlServer.listen(0, '127.0.0.1', resolve));
  const mockMlPort = mockMlServer.address().port;
  process.env.ML_SERVICE_URL = `http://127.0.0.1:${mockMlPort}`;
  process.env.ML_SERVICE_API_KEY = sharedMlKey;
  process.env.ML_SERVICE_TIMEOUT_MS = '3000';

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  const { createApp } = require(path.join(backendDir, 'dist/app.js'));
  const { getDbPool, closeDbPool } = require(
    path.join(backendDir, 'dist/config/database.js')
  );
  const { registerUser } = require(
    path.join(backendDir, 'dist/services/auth.service.js')
  );
  const { createWorkspace } = require(
    path.join(backendDir, 'dist/services/workspace.service.js')
  );
  const { createProject } = require(
    path.join(backendDir, 'dist/services/project.service.js')
  );
  const { createBugReport } = require(
    path.join(backendDir, 'dist/services/bug.service.js')
  );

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
    const password = 'StrongSimE2E!123';

    const owner = await registerUser(
      {
        email: `e2e.sim.owner.${suffix}@example.com`,
        password,
        fullName: 'Sim Owner',
      },
      {},
      pool
    );
    createdUserIds.push(owner.user.id);

    const ws = await createWorkspace(
      owner.user.id,
      { name: `Sim WS ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(ws.id);

    const project1 = await createProject(ws.id, owner.user.id, 'owner', {
      name: 'Auth Core',
      issuePrefix: 'SIM',
      environment: 'production',
      healthStatus: 'healthy',
    });
    const project2 = await createProject(ws.id, owner.user.id, 'owner', {
      name: 'Billing UI',
      issuePrefix: 'BIL',
      environment: 'staging',
      healthStatus: 'healthy',
    });

    const bugHigh = await createBugReport(project1.id, ws.id, owner.user.id, {
      title: 'OAuth refresh fails with 401',
      description: 'OAuth token refresh returns HTTP 401 under concurrent calls',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });
    const bugMid = await createBugReport(project1.id, ws.id, owner.user.id, {
      title: 'Refresh session cookie missing path',
      description: 'Browser does not send refresh cookie across subpaths',
      severity: 'medium',
      priority: 'medium',
      reproductionSteps: [],
    });

    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await loginInBrowser(page, baseUrl, owner.user.email, password);
    await page.goto(`${baseUrl}/bugs?projectId=${project1.id}`, {
      waitUntil: 'domcontentloaded',
    });

    await page.getByRole('button', { name: 'Report Bug' }).click();

    // 1 & 2. Action appears in form & is disabled until description >= 3 chars
    const findBtn = page.getByTestId('find-similar-bugs-btn');
    await findBtn.waitFor({ state: 'visible' });
    assert.strictEqual(await findBtn.isDisabled(), true);

    await page.getByLabel(/Bug title/i).fill('OAuth refresh endpoint broken');
    await page.getByLabel('Description').fill('ab');
    assert.strictEqual(await findBtn.isDisabled(), true);

    await page
      .getByLabel('Description')
      .fill('OAuth token refresh fails with HTTP 401 in browser');
    assert.strictEqual(await findBtn.isDisabled(), false);

    // 3, 4, 5 & 6. Click -> loading state appears -> ranked matches render accurately
    const callsBefore = mlCallCount;
    await findBtn.click();
    await page.getByTestId('similar-bugs-loading').waitFor({ state: 'visible' });
    await page.getByTestId('similar-bugs-list').waitFor({ state: 'visible' });
    assert.strictEqual(mlCallCount, callsBefore + 1);

    const itemsText = await page.getByTestId('similar-bug-item').allTextContents();
    assert.strictEqual(itemsText.length, 2);
    assert.ok(itemsText[0].includes(bugHigh.issueKey));
    assert.ok(itemsText[0].includes('92% match'));
    assert.ok(itemsText[1].includes(bugMid.issueKey));
    assert.ok(itemsText[1].includes('45% match'));
    await page
      .getByTestId('similar-bugs-panel')
      .getByText('Possible similar bugs')
      .waitFor({ state: 'visible' });

    // 7. Changing description clears stale results cleanly without calling backend
    const callsBeforeEdit = mlCallCount;
    await page
      .getByLabel('Description')
      .fill('Completely unrelated CSS table border issue');
    assert.strictEqual(await page.getByTestId('similar-bugs-panel').count(), 0);
    assert.strictEqual(mlCallCount, callsBeforeEdit);

    // 8. Empty match state renders clearly
    await findBtn.click();
    await page.getByTestId('similar-bugs-empty').waitFor({ state: 'visible' });

    // 9 & 10. Error state renders on ML outage, Retry recovers cleanly, and submission still works
    mlDelayMs = 30;
    mlMode = 'error';
    await page
      .getByLabel('Description')
      .fill('OAuth token refresh returns HTTP 401 again');
    await findBtn.click();
    await page.getByTestId('similar-bugs-error').waitFor({ state: 'visible' });

    // Retry works once ML recovers
    mlMode = 'normal';
    await page.getByTestId('similar-bugs-retry-btn').click();
    await page.getByTestId('similar-bugs-list').waitFor({ state: 'visible' });

    // Leave in error state -> submitting bug STILL succeeds normally!
    mlMode = 'error';
    await page
      .getByLabel('Description')
      .fill('New OAuth token refresh edge case under retry');
    await findBtn.click();
    await page.getByTestId('similar-bugs-error').waitFor({ state: 'visible' });

    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page
      .getByText(`Created bug SIM-3: "OAuth refresh endpoint broken".`)
      .waitFor({ state: 'visible' });

    // 11. Clicking "Open Bug" from match list navigates to BugDetailPage cleanly
    mlMode = 'normal';
    await page.getByRole('button', { name: 'Report Bug' }).click();
    await page.getByLabel(/Bug title/i).fill('Check match navigation');
    await page
      .getByLabel('Description')
      .fill('OAuth token refresh fails with HTTP 401');
    await findBtn.click();
    await page.getByTestId('similar-bugs-list').waitFor({ state: 'visible' });

    // Switching project closes form & clears stale similarity state
    await page.getByLabel('Select project for bug reports').selectOption(project2.id);
    assert.strictEqual(await page.getByTestId('similar-bugs-panel').count(), 0);

    // Switch back, re-run, and click Open Bug -> navigates to /bugs/:bugId
    await page.getByLabel('Select project for bug reports').selectOption(project1.id);
    await page.getByRole('button', { name: 'Report Bug' }).click();
    await page.getByLabel('Description').fill('OAuth token refresh HTTP 401');
    await findBtn.click();
    await page.getByTestId('similar-bugs-list').waitFor({ state: 'visible' });
    await page
      .getByTestId('similar-bug-item')
      .filter({ hasText: bugHigh.issueKey })
      .getByRole('link', { name: 'Open Bug' })
      .click();
    await page.waitForURL(`**/bugs/${bugHigh.id}`);
    await page.getByText(bugHigh.title).waitFor({ state: 'visible' });

    // 12. Phase 7.1.6 Real FastAPI + scikit-learn E2E integration (no mock ML server)
    const realMlPort = await findFreePort();
    const realMlUrl = `http://127.0.0.1:${realMlPort}`;
    const mlDir = path.join(rootDir, 'ml-service');
    realMlProcess = spawn(
      findMlPythonExecutable(),
      ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(realMlPort)],
      {
        cwd: mlDir,
        env: {
          ...process.env,
          ML_INTERNAL_API_KEY: sharedMlKey,
          ML_ENVIRONMENT: 'test',
        },
        stdio: 'ignore',
      }
    );
    await waitForMlHealth(realMlUrl);
    process.env.ML_SERVICE_URL = realMlUrl;

    await page.goto(`${baseUrl}/bugs?projectId=${project1.id}`, {
      waitUntil: 'domcontentloaded',
    });
    await page.getByRole('button', { name: 'Report Bug' }).click();
    await page.getByLabel(/Bug title/i).fill('Real ML OAuth refresh duplicate check');
    await page
      .getByLabel('Description')
      .fill('OAuth token refresh endpoint returns HTTP 401 under concurrent calls');
    await page.getByTestId('find-similar-bugs-btn').click();
    await page.getByTestId('similar-bugs-list').waitFor({ state: 'visible' });

    const realItemsText = await page.getByTestId('similar-bug-item').allTextContents();
    assert.ok(realItemsText.length >= 1);
    assert.ok(realItemsText[0].includes(bugHigh.issueKey));

    // Completely unrelated title + description yields empty result from real TF-IDF service
    await page.getByLabel(/Bug title/i).fill('Mobile safari footer alignment');
    await page
      .getByLabel('Description')
      .fill('Dark mode gradient shifts footer alignment on mobile safari');
    await page.getByTestId('find-similar-bugs-btn').click();
    await page.getByTestId('similar-bugs-empty').waitFor({ state: 'visible' });

    // Stopping real ML process triggers graceful non-blocking error & still lets user submit bug
    await stopChildProcess(realMlProcess);
    realMlProcess = null;
    await page.getByLabel(/Bug title/i).fill('Real ML OAuth refresh duplicate check');
    await page
      .getByLabel('Description')
      .fill('OAuth refresh fails when Python service is offline');
    await page.getByTestId('find-similar-bugs-btn').click();
    await page.getByTestId('similar-bugs-error').waitFor({ state: 'visible' });

    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page
      .getByText('Created bug SIM-4: "Real ML OAuth refresh duplicate check".')
      .waitFor({ state: 'visible' });

    assert.deepStrictEqual(pageErrors, []);
    await context.close();
    console.log('✓ Phase 7.1.5 + 7.1.6 frontend/backend/real-ML E2E tests passed.');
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

runBugSimilarityE2E().catch((err) => {
  console.error('bugSimilarity E2E failed:', err);
  process.exit(1);
});
