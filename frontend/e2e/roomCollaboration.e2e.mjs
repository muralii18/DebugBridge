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

const loginInBrowser = async (page, baseUrl, email, password) => {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => new URL(url).pathname === '/dashboard', {
    timeout: 15000,
  });
};

const runRoomCollaborationE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  const { createApp } = require(path.join(backendDir, 'dist/app.js'));
  const { attachSocketServer } = require(
    path.join(backendDir, 'dist/realtime/socketServer.js')
  );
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
  const { createDebuggingRoom } = require(
    path.join(backendDir, 'dist/services/debuggingRoom.service.js')
  );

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
          changeOrigin: true,
          ws: true,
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

  try {
    const suffix = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const password = 'StrongTypingE2E!123';

    const owner = await registerUser(
      {
        email: `e2e.collab.owner.${suffix}@example.com`,
        password,
        fullName: 'Lead Developer',
      },
      {},
      pool
    );
    const peer = await registerUser(
      {
        email: `e2e.collab.peer.${suffix}@example.com`,
        password,
        fullName: 'Sam Triager',
      },
      {},
      pool
    );
    createdUserIds.push(owner.user.id, peer.user.id);

    const ws = await createWorkspace(
      owner.user.id,
      { name: `Collab WS ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(ws.id);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'active', NOW())`,
      [ws.id, peer.user.id]
    );

    const project = await createProject(ws.id, owner.user.id, 'owner', {
      name: 'Collab Core',
      issuePrefix: 'CLB',
      environment: 'staging',
      healthStatus: 'healthy',
    });

    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor')`,
      [ws.id, project.id, peer.user.id]
    );

    const bug = await createBugReport(project.id, ws.id, owner.user.id, {
      title: 'Typing indicator & multi-tab sync bug',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });

    const room = (await createDebuggingRoom(bug.id, ws.id, project.id, owner.user.id))
      .room;
    const roomUrl = `${baseUrl}/rooms/${room.id}`;

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageATab1 = await contextA.newPage();
    const pageATab2 = await contextA.newPage();
    const pageB = await contextB.newPage();

    pageATab1.on('pageerror', (err) => pageErrors.push(`pageATab1: ${err.message}`));
    pageATab2.on('pageerror', (err) => pageErrors.push(`pageATab2: ${err.message}`));
    pageB.on('pageerror', (err) => pageErrors.push(`pageB: ${err.message}`));

    await Promise.all([
      loginInBrowser(pageATab1, baseUrl, owner.user.email, password),
      loginInBrowser(pageB, baseUrl, peer.user.email, password),
    ]);

    // Open Owner Tab 1 and Peer Tab first (avoid parallel same-context cookie rotation race on cold load),
    // then open Owner Tab 2 after Owner Tab 1 completes initial refresh cleanly.
    await Promise.all([
      pageATab1.goto(roomUrl, { waitUntil: 'domcontentloaded' }),
      pageB.goto(roomUrl, { waitUntil: 'domcontentloaded' }),
    ]);

    await Promise.all([
      pageATab1.getByText('connected', { exact: true }).waitFor({ state: 'visible' }),
      pageB.getByText('connected', { exact: true }).waitFor({ state: 'visible' }),
    ]);

    await pageATab2.goto(roomUrl, { waitUntil: 'domcontentloaded' });
    await pageATab2.getByText('connected', { exact: true }).waitFor({ state: 'visible' });

    // 1. Multi-tab presence: unique count must be 2, Owner card must show "2 tabs"
    await pageB.waitForFunction(() => {
      const count = document.querySelector('[data-testid="room-participant-count"]');
      const list = document.querySelector('[data-testid="room-participants-list"]');
      return (
        count?.textContent?.trim() === '2' &&
        list?.textContent?.includes('Online · 2 tabs')
      );
    });
    assert.strictEqual(
      await pageB.getByTestId('room-participant-card').count(),
      2,
      'Must display unique participants without duplicates'
    );

    // 2. Closing Owner Tab 2 keeps Owner online (count remains 2, drops "2 tabs")
    await pageATab2.close();
    await pageB.waitForFunction(() => {
      const count = document.querySelector('[data-testid="room-participant-count"]');
      const list = document.querySelector('[data-testid="room-participants-list"]');
      return (
        count?.textContent?.trim() === '2' &&
        !list?.textContent?.includes('2 tabs') &&
        list?.textContent?.includes('Lead Developer')
      );
    });

    // 3. Peer types in composer -> Owner sees typing indicator, Peer does NOT see own indicator
    await pageB.waitForFunction(() => {
      const el = document.querySelector('[data-testid="room-chat-input"]');
      return el && !el.hasAttribute('disabled');
    });

    const peerInput = pageB.getByTestId('room-chat-input');
    await peerInput.fill('Checking stack trace');

    await pageATab1
      .getByTestId('room-typing-indicator')
      .getByText('Sam Triager is typing...')
      .waitFor({ state: 'visible', timeout: 8000 });
    assert.strictEqual(
      await pageB.getByTestId('room-typing-indicator').count(),
      0,
      'Sender must never see own typing indicator'
    );

    // 4. Clearing message immediately hides typing indicator on Owner page
    await peerInput.fill('');
    await pageATab1.waitForFunction(
      () => !document.querySelector('[data-testid="room-typing-indicator"]')
    );

    // 5. Typing again then pressing Enter sends message AND clears typing indicator cleanly
    await peerInput.fill('Confirmed issue in room sync');
    await pageATab1
      .getByTestId('room-typing-indicator')
      .getByText('Sam Triager is typing...')
      .waitFor({ state: 'visible', timeout: 8000 });

    await peerInput.press('Enter');
    await pageATab1
      .getByTestId('room-chat-messages')
      .getByText('Confirmed issue in room sync', { exact: true })
      .waitFor({ state: 'visible', timeout: 10000 });
    await pageATab1.waitForFunction(
      () => !document.querySelector('[data-testid="room-typing-indicator"]')
    );

    assert.deepStrictEqual(pageErrors, []);
    await contextA.close();
    await contextB.close();
    console.log('✓ Phase 6.3 typing and multi-tab presence browser E2E test passed.');
  } finally {
    await browser.close();
    ioServer.close();
    await viteServer.close();
    await new Promise((resolve) => backendServer.close(resolve));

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
  }
};

runRoomCollaborationE2E().catch((err) => {
  console.error('roomCollaboration E2E failed:', err);
  process.exit(1);
});
