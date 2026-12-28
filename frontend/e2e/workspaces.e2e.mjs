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

const runWorkspaceE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  const { createApp } = require(path.join(backendDir, 'dist/app.js'));
  const { getDbPool, closeDbPool } = require(path.join(backendDir, 'dist/config/database.js'));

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
    const email = `ws.browser.${suffix}@example.com`;
    const password = 'WorkspaceBrowser123';
    createdEmails.push(email);

    // 1. Register user -> empty workspace state
    await page.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Full name').fill('Jordan Blake');
    await page.getByLabel('Work email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);
    await page.getByText('No active workspace selected.').waitFor();
    console.log('✓ 1. Empty workspace state displayed cleanly after registration');

    // 2. Navigate to Workspaces and create Workspace 1
    await page.getByRole('link', { name: 'Workspaces' }).click();
    await page.waitForURL('**/workspaces');
    await page.getByText('You do not belong to any active workspaces yet').waitFor();

    await page.getByRole('button', { name: 'Create your first workspace' }).click();
    await page.getByLabel('Workspace name').fill('Alpha Core');
    await page.getByLabel(/Description/i).fill('Initial telemetry workspace');
    await page.getByRole('button', { name: 'Create workspace' }).click();

    await page.getByRole('heading', { name: 'Alpha Core' }).waitFor();
    const selectorBtn = page.getByRole('button', { name: 'Select workspace' });
    assert.match(await selectorBtn.innerText(), /Alpha Core/);
    console.log('✓ 2. Created first workspace and updated navigation selector');

    // 3. Create Workspace 2 and switch between workspaces
    await page.getByRole('button', { name: 'New workspace' }).click();
    await page.getByLabel('Workspace name').fill('Beta Ops');
    await page.getByLabel(/Description/i).fill('Incident response workspace');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await page.getByRole('heading', { name: 'Beta Ops' }).waitFor();
    assert.match(await selectorBtn.innerText(), /Beta Ops/);

    // Switch back to Alpha Core via TopNavbar workspace selector
    await selectorBtn.click();
    await page.getByRole('menuitem', { name: /Alpha Core/i }).click();
    assert.match(await selectorBtn.innerText(), /Alpha Core/);
    console.log('✓ 3. Created second workspace and switched active workspace via TopNavbar');

    // 4. Update workspace name & description in Settings and verify reload persistence
    await page.getByRole('link', { name: 'Settings' }).first().click();
    await page.waitForURL('**/settings');
    await page.getByLabel('Workspace name').fill('Alpha Core Updated');
    await page.getByLabel('Description').fill('Updated via Settings UI');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText('Workspace details updated.').waitFor();
    await page.waitForFunction(() => {
      const btn = document.querySelector('button[aria-label="Select workspace"]');
      return btn && btn.textContent && btn.textContent.includes('Alpha Core Updated');
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
    await selectorBtn.click();
    await page.getByRole('menuitem', { name: /Alpha Core Updated/i }).click();
    await page.waitForFunction(() => {
      const input = document.getElementById('ws-edit-desc');
      return input && input.value === 'Updated via Settings UI';
    });
    console.log('✓ 4. Updated workspace name and description persisted across reload');

    // 5. Archive workspace as owner -> switches to remaining active workspace
    await page.getByRole('button', { name: 'Archive' }).click();
    await page.getByRole('button', { name: 'Confirm archive' }).click();

    // Beta Ops remains active in selector and Alpha Core Updated is gone
    await page.waitForFunction(
      () => {
        const btn = document.querySelector('button[aria-label="Select workspace"]');
        return btn && btn.textContent && btn.textContent.includes('Beta Ops');
      },
      { timeout: 10000 }
    );
    console.log('✓ 5. Owner archived workspace and UI switched cleanly to remaining active workspace');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    await context.close();
    console.log('\nAll Step 4.1 workspace browser E2E tests passed cleanly.');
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

runWorkspaceE2E().catch((error) => {
  console.error('[Workspace Browser E2E Error]', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
