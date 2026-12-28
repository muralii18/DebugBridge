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

const runProjectsE2E = async () => {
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
    const ownerEmail = `proj.browser.owner.${suffix}@example.com`;
    const memberEmail = `proj.browser.member.${suffix}@example.com`;
    const password = 'ProjectBrowser123';
    createdEmails.push(ownerEmail, memberEmail);

    // Pre-register a teammate user in DB who will join the workspace
    const memberReg = await registerUser(
      { email: memberEmail, password, fullName: 'Alex Rivera' },
      {},
      pool
    );

    // 1. Register owner via UI & create workspace
    await page.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Full name').fill('Jordan Owner');
    await page.getByLabel('Work email').fill(ownerEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);

    await page.getByRole('link', { name: 'Workspaces' }).click();
    await page.waitForURL('**/workspaces');
    await page.getByRole('button', { name: 'Create your first workspace' }).click();
    await page.getByLabel('Workspace name').fill('Engineering Hub');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await page.getByRole('heading', { name: 'Engineering Hub' }).waitFor();

    // Lookup created workspace ID and add Alex Rivera as active workspace member
    const wsRow = await pool.query(
      `SELECT id FROM workspaces WHERE name = 'Engineering Hub' AND created_by IN (SELECT id FROM users WHERE email = $1) LIMIT 1`,
      [ownerEmail]
    );
    assert.equal(wsRow.rows.length, 1);
    const workspaceId = wsRow.rows[0].id;
    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'active', NOW())`,
      [workspaceId, memberReg.user.id]
    );
    console.log('✓ 1. Registered owner, created workspace, and seeded teammate membership');

    // 2. Navigate to Projects page & create project
    await page.getByRole('link', { name: 'Projects' }).click();
    await page.waitForURL('**/projects');
    await page.getByText('No projects in this workspace yet').waitFor();

    await page.getByRole('button', { name: 'Create First Project' }).click();
    await page.getByLabel(/Project name/i).fill('Billing Engine');
    await page.getByLabel(/Issue prefix/i).fill('BILL');
    await page.getByLabel(/Repository slug/i).fill('debugbridge/billing');
    await page.getByLabel(/Description/i).fill('Invoice processing & webhooks');
    await page.getByRole('button', { name: 'Create Project' }).click();

    await page.getByRole('link', { name: 'Billing Engine' }).waitFor();
    await page.getByText('BILL', { exact: true }).waitFor();
    console.log('✓ 2. Created project and rendered project card on Projects page');

    // 3. Open Project Details
    await page.getByRole('link', { name: 'Manage Project' }).click();
    await page.waitForURL('**/projects/**');
    await page.getByRole('heading', { name: 'Billing Engine' }).waitFor();
    await page.getByRole('main').getByText('Jordan Owner').waitFor();
    console.log('✓ 3. Opened Project Details view');

    // 4. Edit project details & verify reload persistence
    await page.getByLabel('Project name').fill('Billing Service');
    await page.getByLabel('Repository slug').fill('debugbridge/billing-v2');
    await page.getByLabel('Environment').selectOption('staging');
    await page.getByLabel('Health status').selectOption('attention');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await page.getByText('Project details updated successfully.').waitFor();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Billing Service' }).waitFor();
    assert.equal(await page.getByLabel('Repository slug').inputValue(), 'debugbridge/billing-v2');
    console.log('✓ 4. Updated project details and verified persistence after reload');

    // 5. Project member management (add, change role, remove; protect final lead)
    const addSelect = page.getByLabel('Select workspace member to add');
    await addSelect.selectOption(memberReg.user.id);
    await page.getByLabel('Project role for new member').selectOption('triager');
    await page.getByRole('button', { name: 'Add Member' }).click();
    await page.getByText('Alex Rivera added to the project as triager.').waitFor();

    const alexRoleSelect = page.getByLabel('Project role for Alex Rivera');
    await alexRoleSelect.selectOption('contributor');
    await page.getByText("Updated Alex Rivera's project role to contributor.").waitFor();

    // Final lead Remove button is disabled
    const removeOwnerBtn = page.getByRole('button', { name: 'Remove Jordan Owner' });
    assert.equal(await removeOwnerBtn.isDisabled(), true);

    await page.getByRole('button', { name: 'Remove Alex Rivera' }).click();
    await page
      .getByText('Removed Alex Rivera from this project (workspace membership preserved).')
      .waitFor();
    console.log('✓ 5. Added, updated role, and removed project member cleanly');

    // 6. Archive project with confirmation -> returns to empty project list
    await page.getByRole('button', { name: 'Archive Project' }).click();
    await page.getByRole('button', { name: 'Confirm Archive' }).click();
    await page.waitForURL('**/projects');
    await page.getByText('Project "Billing Service" (BILL) archived.').waitFor();
    await page.getByText('No projects in this workspace yet').waitFor();
    console.log('✓ 6. Archived project with confirmation and refreshed active list');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    await context.close();
    console.log('\nAll Step 4.2 project browser E2E tests passed cleanly.');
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

runProjectsE2E().catch((error) => {
  console.error('[projects.e2e] Failed:', error);
  process.exit(1);
});
