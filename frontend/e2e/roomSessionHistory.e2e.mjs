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

const runRoomSessionHistoryE2E = async () => {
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
    const password = 'StrongHistoryE2E!123';

    const owner = await registerUser(
      {
        email: `e2e.hist.owner.${suffix}@example.com`,
        password,
        fullName: 'Lead Owner',
      },
      {},
      pool
    );
    const peer = await registerUser(
      {
        email: `e2e.hist.peer.${suffix}@example.com`,
        password,
        fullName: 'Sam Member',
      },
      {},
      pool
    );
    const outsider = await registerUser(
      {
        email: `e2e.hist.outsider.${suffix}@example.com`,
        password,
        fullName: 'Outside User',
      },
      {},
      pool
    );
    createdUserIds.push(owner.user.id, peer.user.id, outsider.user.id);

    const ws = await createWorkspace(
      owner.user.id,
      { name: `Session Hist WS ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(ws.id);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'active', NOW())`,
      [ws.id, peer.user.id]
    );

    const project = await createProject(ws.id, owner.user.id, 'owner', {
      name: 'Reliability Core',
      issuePrefix: 'REL',
      environment: 'staging',
      healthStatus: 'healthy',
    });

    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor')`,
      [ws.id, project.id, peer.user.id]
    );

    const bug = await createBugReport(project.id, ws.id, owner.user.id, {
      title: 'Session history and reconnection check',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });

    const room = (await createDebuggingRoom(bug.id, ws.id, project.id, owner.user.id))
      .room;
    const roomUrl = `${baseUrl}/rooms/${room.id}`;

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const contextC = await browser.newContext();

    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageOutsider = await contextC.newPage();

    pageA.on('pageerror', (err) => pageErrors.push(`pageA: ${err.message}`));
    pageB.on('pageerror', (err) => pageErrors.push(`pageB: ${err.message}`));
    pageOutsider.on('pageerror', (err) =>
      pageErrors.push(`pageOutsider: ${err.message}`)
    );

    await Promise.all([
      loginInBrowser(pageA, baseUrl, owner.user.email, password),
      loginInBrowser(pageB, baseUrl, peer.user.email, password),
      loginInBrowser(pageOutsider, baseUrl, outsider.user.email, password),
    ]);

    await pageA.goto(roomUrl, { waitUntil: 'domcontentloaded' });
    await pageA.getByText('connected', { exact: true }).waitFor({ state: 'visible' });

    // 1. Session History shows room_created and participant_joined
    await pageA.getByTestId('room-history-panel').waitFor({ state: 'visible' });
    await pageA.waitForFunction(() => {
      const list = document.querySelector('[data-testid="room-history-list"]');
      return (
        list?.textContent?.includes('room_created') &&
        list?.textContent?.includes('participant_joined')
      );
    });

    // 2. Peer joins -> Owner's presence and Session History update
    await pageB.goto(roomUrl, { waitUntil: 'domcontentloaded' });
    await pageB.getByText('connected', { exact: true }).waitFor({ state: 'visible' });
    await pageB.waitForFunction(() => {
      const el = document.querySelector('[data-testid="room-chat-input"]');
      return el && !el.hasAttribute('disabled');
    });
    await pageA.waitForFunction(() => {
      const count = document.querySelector('[data-testid="room-participant-count"]');
      const list = document.querySelector('[data-testid="room-history-list"]');
      return (
        count?.textContent?.trim() === '2' &&
        list?.textContent?.includes('Sam Member')
      );
    });

    // 3. Simulate Peer dropping offline cleanly via Context setOffline(true)
    await contextB.setOffline(true);
    await pageB.getByTestId('room-reconnecting-banner').waitFor({ state: 'visible' });

    // Drop Peer transport cleanly while offline without triggering permanent `io server disconnect`
    await pageB.waitForTimeout(300);
    for (const sock of ioServer.sockets.sockets.values()) {
      if (sock.data?.auth?.userId === peer.user.id) {
        sock.conn.close();
      }
    }

    // Owner sees Peer leave and sends a message while Peer is offline
    await pageA.waitForFunction(() => {
      const count = document.querySelector('[data-testid="room-participant-count"]');
      return count?.textContent?.trim() === '1';
    });

    const missedMessageText = 'Missed message sent while Peer was offline';
    await pageA.getByTestId('room-chat-input').fill(missedMessageText);
    await pageA.getByTestId('room-chat-input').press('Enter');
    await pageA
      .getByTestId('room-chat-messages')
      .getByText(missedMessageText, { exact: true })
      .waitFor({ state: 'visible' });

    // 4. Bring Peer back online -> automatic reconnect restores presence & catches up missed message
    await contextB.setOffline(false);
    await pageB.getByText('connected', { exact: true }).waitFor({
      state: 'visible',
      timeout: 15000,
    });
    await pageB
      .getByTestId('room-chat-messages')
      .getByText(missedMessageText, { exact: true })
      .waitFor({ state: 'visible', timeout: 15000 });

    // Confirm no duplicate messages on Peer after catch-up
    const peerMsgCount = await pageB.getByTestId('room-chat-message-item').count();
    assert.strictEqual(peerMsgCount, 1);

    // 5. Outsider cannot view room or session history
    await pageOutsider.goto(roomUrl, { waitUntil: 'domcontentloaded' });
    await pageOutsider
      .getByRole('heading', { name: 'Debugging Room Unavailable' })
      .waitFor({ state: 'visible' });
    assert.strictEqual(await pageOutsider.getByTestId('room-history-panel').count(), 0);

    // 6. Owner closes room -> Session History records room_closed & session_ended and persists on reload
    await pageA.getByRole('button', { name: 'Close Room' }).click();
    await pageA.getByRole('button', { name: 'Confirm Close Room' }).click();
    await pageA
      .getByRole('heading', { name: 'Debugging Room Closed' })
      .waitFor({ state: 'visible' });

    await pageA.reload({ waitUntil: 'domcontentloaded' });
    await pageA
      .getByRole('heading', { name: 'Debugging Room Closed' })
      .waitFor({ state: 'visible' });
    await pageA.waitForFunction(() => {
      const list = document.querySelector('[data-testid="room-history-list"]');
      return (
        list?.textContent?.includes('room_closed') &&
        list?.textContent?.includes('session_ended')
      );
    });

    assert.deepStrictEqual(pageErrors, []);
    await contextA.close();
    await contextB.close();
    await contextC.close();
    console.log('✓ Phase 6.4 session history and reconnection browser E2E test passed.');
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

runRoomSessionHistoryE2E().catch((err) => {
  console.error('roomSessionHistory E2E failed:', err);
  process.exit(1);
});
