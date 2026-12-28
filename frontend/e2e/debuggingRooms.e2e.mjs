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

const runDebuggingRoomsE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  const { createApp } = require(path.join(backendDir, 'dist/app.js'));
  const { getDbPool, closeDbPool } = require(path.join(backendDir, 'dist/config/database.js'));
  const { attachSocketServer } = require(path.join(backendDir, 'dist/realtime/socketServer.js'));
  const { registerUser } = require(path.join(backendDir, 'dist/services/auth.service.js'));

  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env.');

  const backendApp = createApp();
  const backendServer = http.createServer(backendApp);
  const ioServer = attachSocketServer(backendServer);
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
        '/socket.io': {
          target: `http://127.0.0.1:${backendPort}`,
          ws: true,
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
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const ownerEmail = `rt.e2e.owner.${suffix}@example.com`;
    const memberEmail = `rt.e2e.member.${suffix}@example.com`;
    const outsiderEmail = `rt.e2e.outsider.${suffix}@example.com`;
    const password = 'RoomBrowser123';
    createdEmails.push(ownerEmail, memberEmail, outsiderEmail);

    // Pre-register member2 and outsider
    const memberReg = await registerUser(
      { email: memberEmail, password, fullName: 'Sam Contributor' },
      {},
      pool
    );
    await registerUser(
      { email: outsiderEmail, password, fullName: 'Una Outsider' },
      {},
      pool
    );

    const pageErrors = [];

    // 1. Browser Session 1: Owner registers, creates workspace, project, bug STR-1
    const context1 = await browser.newContext();
    const page1 = await context1.newPage();
    page1.on('pageerror', (err) => pageErrors.push(err.message));

    await page1.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await page1.getByLabel('Full name').fill('Aria Owner');
    await page1.getByLabel('Work email').fill(ownerEmail);
    await page1.getByLabel('Password', { exact: true }).fill(password);
    await page1.getByLabel('Confirm password').fill(password);
    await page1.getByRole('button', { name: 'Create account' }).click();
    await page1.waitForURL(`${baseUrl}/dashboard`);

    await page1.getByRole('link', { name: 'Workspaces' }).click();
    await page1.waitForURL('**/workspaces');
    await page1.getByRole('button', { name: 'Create your first workspace' }).click();
    await page1.getByLabel('Workspace name').fill('Realtime Hub');
    await page1.getByRole('button', { name: 'Create workspace' }).click();
    await page1.getByRole('heading', { name: 'Realtime Hub' }).waitFor();

    await page1.getByRole('link', { name: 'Projects' }).click();
    await page1.waitForURL('**/projects');
    await page1.getByRole('button', { name: 'Create First Project' }).click();
    await page1.getByLabel(/Project name/i).fill('StreamCore');
    await page1.getByLabel(/Issue prefix/i).fill('STR');
    await page1.getByRole('button', { name: 'Create Project' }).click();
    await page1.getByRole('link', { name: 'StreamCore' }).waitFor();

    // Grant Sam Contributor workspace & project membership in PostgreSQL
    const projRow = await pool.query(
      `SELECT p.id, p.workspace_id
       FROM projects p
       JOIN workspaces w ON w.id = p.workspace_id
       WHERE p.name = 'StreamCore' AND w.name = 'Realtime Hub'
       ORDER BY p.created_at DESC LIMIT 1`
    );
    assert.equal(projRow.rows.length, 1);
    const { id: projectId, workspace_id: workspaceId } = projRow.rows[0];
    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'active', NOW())`,
      [workspaceId, memberReg.user.id]
    );
    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor')`,
      [workspaceId, projectId, memberReg.user.id]
    );

    await page1.getByRole('link', { name: 'Bug Reports' }).first().click();
    await page1.waitForURL('**/bugs');
    await page1.getByRole('button', { name: 'Report First Bug' }).click();
    await page1.getByLabel(/Bug title/i).fill('Live stream heartbeat drops after 30s');
    await page1.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page1.getByRole('link', { name: 'STR-1' }).click();
    await page1.waitForURL('**/bugs/**');
    const bugUrl = page1.url();
    console.log('✓ 1. Browser 1 created workspace, project, bug STR-1, and seeded member2');

    // 2. Browser 1 creates & joins debugging room
    await page1.getByRole('button', { name: 'Start Debugging Room' }).click();
    await page1.waitForURL('**/rooms/**');
    const roomUrl = page1.url();
    await page1.getByText('connected', { exact: true }).waitFor();
    await page1.getByTestId('room-participants-list').getByText('Aria Owner').waitFor();
    assert.equal(await page1.getByTestId('room-participant-count').innerText(), '1');
    console.log('✓ 2. Browser 1 started debugging room and joined live presence (1 participant)');

    // 3. Browser Session 2: Sam Contributor logs in, opens STR-1, opens debugging room
    const context2 = await browser.newContext();
    const page2 = await context2.newPage();
    page2.on('pageerror', (err) => pageErrors.push(err.message));

    await page2.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await page2.getByLabel('Work email').fill(memberEmail);
    await page2.getByLabel('Password', { exact: true }).fill(password);
    await page2.getByRole('button', { name: 'Sign in' }).click();
    await page2.waitForURL(`${baseUrl}/dashboard`);

    await page2.goto(bugUrl, { waitUntil: 'domcontentloaded' });
    await page2.getByRole('button', { name: 'Open Debugging Room' }).click();
    await page2.waitForURL('**/rooms/**');
    await page2.getByText('connected', { exact: true }).waitFor();
    await page2.getByTestId('room-participants-list').getByText('Aria Owner').waitFor();
    await page2.getByTestId('room-participants-list').getByText('Sam Contributor').waitFor();
    assert.equal(await page2.getByTestId('room-participant-count').innerText(), '2');

    // Verify Browser 1 receives Sam Contributor live WITHOUT refreshing
    await page1.getByTestId('room-participants-list').getByText('Sam Contributor').waitFor();
    assert.equal(await page1.getByTestId('room-participant-count').innerText(), '2');
    console.log('✓ 3. Browser 2 joined room and Browser 1 showed both participants in real time');

    // 4. Browser Session 3: Unauthorized outsider tries visiting room URL directly
    const context3 = await browser.newContext();
    const page3 = await context3.newPage();
    page3.on('pageerror', (err) => pageErrors.push(err.message));

    await page3.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await page3.getByLabel('Work email').fill(outsiderEmail);
    await page3.getByLabel('Password', { exact: true }).fill(password);
    await page3.getByRole('button', { name: 'Sign in' }).click();
    await page3.waitForURL(`${baseUrl}/dashboard`);

    await page3.goto(roomUrl, { waitUntil: 'domcontentloaded' });
    await page3.getByRole('heading', { name: 'Debugging Room Unavailable' }).waitFor();
    await context3.close();
    assert.equal(await page1.getByTestId('room-participant-count').innerText(), '2');
    console.log('✓ 4. Unauthorized user rejected from joining debugging room');

    // 5. Close Browser 2 -> Browser 1 automatically removes Sam Contributor
    await context2.close();
    await page1.waitForFunction(
      () => {
        const countEl = document.querySelector('[data-testid="room-participant-count"]');
        const listEl = document.querySelector('[data-testid="room-participants-list"]');
        return (
          countEl?.textContent?.trim() === '1' &&
          listEl &&
          !listEl.textContent?.includes('Sam Contributor')
        );
      },
      { timeout: 10000 }
    );
    console.log('✓ 5. Disconnecting Browser 2 automatically removed participant from Browser 1');

    // 6. Browser 1 closes debugging room cleanly
    await page1.getByRole('button', { name: 'Close Room' }).click();
    await page1.getByRole('button', { name: 'Confirm Close Room' }).click();
    await page1.getByText('Debugging room closed.', { exact: true }).waitFor();
    await page1.getByText('Room: closed', { exact: true }).waitFor();
    await context1.close();
    console.log('✓ 6. Room closed cleanly with live UI status update');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log('\nAll Phase 6.1 debugging room browser E2E tests passed cleanly.');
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
    await new Promise((resolve) => ioServer.close(() => resolve()));
    await closeDbPool();

    if (originalJwtSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = originalJwtSecret;

    if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalCorsOrigin;
  }
};

runDebuggingRoomsE2E().catch((error) => {
  console.error('[debuggingRooms.e2e] Failed:', error);
  process.exit(1);
});
