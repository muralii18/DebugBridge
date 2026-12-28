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

const runRoomChatE2E = async () => {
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
    const password = 'StrongChatE2E!123';

    const owner = await registerUser(
      {
        email: `e2e.chat.owner.${suffix}@example.com`,
        password,
        fullName: 'E2E Chat Owner',
      },
      {},
      pool
    );
    const peer = await registerUser(
      {
        email: `e2e.chat.peer.${suffix}@example.com`,
        password,
        fullName: 'E2E Chat Peer',
      },
      {},
      pool
    );
    const outsider = await registerUser(
      {
        email: `e2e.chat.outsider.${suffix}@example.com`,
        password,
        fullName: 'E2E Chat Outsider',
      },
      {},
      pool
    );
    createdUserIds.push(owner.user.id, peer.user.id, outsider.user.id);

    const ws = await createWorkspace(
      owner.user.id,
      { name: `E2E Chat WS ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(ws.id);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'active', NOW())`,
      [ws.id, peer.user.id]
    );

    const project = await createProject(ws.id, owner.user.id, 'owner', {
      name: 'Chat UI Project',
      issuePrefix: 'CHT',
      environment: 'staging',
      healthStatus: 'healthy',
    });

    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor')`,
      [ws.id, project.id, peer.user.id]
    );

    const bug1 = await createBugReport(project.id, ws.id, owner.user.id, {
      title: 'Live Socket Chat Bug 1',
      description: 'Real-time chat verification bug',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });

    const bug2 = await createBugReport(project.id, ws.id, owner.user.id, {
      title: 'Isolated Room Bug 2',
      description: 'Second room for cross-room isolation test',
      severity: 'medium',
      priority: 'medium',
      reproductionSteps: [],
    });

    const room2Result = await createDebuggingRoom(
      bug2.id,
      ws.id,
      project.id,
      owner.user.id
    );

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const contextOutsider = await browser.newContext();

    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageOutsider = await contextOutsider.newPage();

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

    // 1. Owner opens bug1 and launches a debugging room
    await pageA.goto(`${baseUrl}/bugs/${bug1.id}`, { waitUntil: 'domcontentloaded' });
    await pageA.getByRole('button', { name: 'Start Debugging Room' }).click();
    await pageA.waitForURL((url) => new URL(url).pathname.startsWith('/rooms/'), {
      timeout: 15000,
    });

    const room1Id = new URL(pageA.url()).pathname.split('/rooms/')[1];
    assert.ok(room1Id, 'Room 1 ID should exist in URL');

    await pageA.getByTestId('room-chat-panel').waitFor({ state: 'visible' });
    await pageA.getByTestId('room-chat-empty').waitFor({ state: 'visible' });
    await pageA
      .waitForFunction(() => {
        const input = document.querySelector('[data-testid="room-chat-input"]');
        return input && !input.hasAttribute('disabled');
      });

    // 2. Owner sends first message + literal XSS payload test via Enter key
    const firstMsgText = 'Owner says hi <script>window.__xss=1</script>';
    const inputA = pageA.getByTestId('room-chat-input');
    await inputA.fill(firstMsgText);
    await inputA.press('Enter');

    await pageA
      .getByTestId('room-chat-messages')
      .getByText(firstMsgText, { exact: true })
      .waitFor({ state: 'visible' });

    const xssTriggered = await pageA.evaluate(() => Boolean(window.__xss));
    assert.strictEqual(xssTriggered, false, 'XSS payload must render as text only');

    // 3. Peer joins the same room and sees persisted message + sends reply instantaneously to Owner
    await pageB.goto(`${baseUrl}/rooms/${room1Id}`, { waitUntil: 'domcontentloaded' });
    await pageB.getByTestId('room-chat-panel').waitFor({ state: 'visible' });
    await pageB
      .getByTestId('room-chat-messages')
      .getByText(firstMsgText, { exact: true })
      .waitFor({ state: 'visible' });
    await pageB
      .waitForFunction(() => {
        const input = document.querySelector('[data-testid="room-chat-input"]');
        return input && !input.hasAttribute('disabled');
      });

    const peerReplyText = 'Peer instantaneous reply via Enter';
    const inputB = pageB.getByTestId('room-chat-input');
    await inputB.fill(peerReplyText);
    await inputB.press('Enter');

    // Both Peer B and Owner A see the reply live without page reload
    await Promise.all([
      pageB
        .getByTestId('room-chat-messages')
        .getByText(peerReplyText, { exact: true })
        .waitFor({ state: 'visible', timeout: 10000 }),
      pageA
        .getByTestId('room-chat-messages')
        .getByText(peerReplyText, { exact: true })
        .waitFor({ state: 'visible', timeout: 10000 }),
    ]);

    // 4. Owner reloads page -> history persists in chronological order
    await pageA.reload({ waitUntil: 'domcontentloaded' });
    await pageA.getByTestId('room-chat-panel').waitFor({ state: 'visible' });
    await pageA
      .getByTestId('room-chat-messages')
      .getByText(firstMsgText, { exact: true })
      .waitFor({ state: 'visible' });
    await pageA
      .getByTestId('room-chat-messages')
      .getByText(peerReplyText, { exact: true })
      .waitFor({ state: 'visible' });

    const messageTexts = await pageA
      .getByTestId('room-chat-message-item')
      .allTextContents();
    assert.strictEqual(messageTexts.length, 2);
    assert.ok(messageTexts[0].includes(firstMsgText));
    assert.ok(messageTexts[1].includes(peerReplyText));

    // 5. Cross-room isolation: Peer switches to Room 2 and sends a message there
    await pageB.goto(`${baseUrl}/rooms/${room2Result.room.id}`, {
      waitUntil: 'domcontentloaded',
    });
    await pageB.getByTestId('room-chat-empty').waitFor({ state: 'visible' });
    await pageB
      .waitForFunction(() => {
        const input = document.querySelector('[data-testid="room-chat-input"]');
        return input && !input.hasAttribute('disabled');
      });

    const room2Msg = 'Room 2 isolated note';
    await pageB.getByTestId('room-chat-input').fill(room2Msg);
    await pageB.getByTestId('room-chat-send-btn').click();
    await pageB
      .getByTestId('room-chat-messages')
      .getByText(room2Msg, { exact: true })
      .waitFor({ state: 'visible' });

    // Confirm Room 1 on Owner page A still does NOT contain Room 2's message
    const pageAChatContent = await pageA
      .getByTestId('room-chat-messages')
      .textContent();
    assert.ok(
      !pageAChatContent?.includes(room2Msg),
      'Room 2 message must not leak into Room 1'
    );

    // 6. Unauthorized user cannot view Room 1 or its messages
    await pageOutsider.goto(`${baseUrl}/rooms/${room1Id}`, {
      waitUntil: 'domcontentloaded',
    });
    await pageOutsider
      .getByRole('heading', { name: 'Debugging Room Unavailable' })
      .waitFor({ state: 'visible', timeout: 10000 });
    const outsiderChatCount = await pageOutsider
      .getByTestId('room-chat-panel')
      .count();
    assert.strictEqual(
      outsiderChatCount,
      0,
      'Unauthorized user must not render room chat panel'
    );

    // 7. Close Room 1 -> chat switches to read-only while preserving history
    await pageA.getByRole('button', { name: 'Close Room' }).click();
    await pageA.getByRole('button', { name: 'Confirm Close Room' }).click();
    await pageA
      .getByRole('heading', { name: 'Debugging Room Closed' })
      .waitFor({ state: 'visible', timeout: 10000 });
    assert.strictEqual(
      await pageA.getByTestId('room-chat-input').count(),
      0,
      'Closed room must disable/hide chat composer'
    );
    await pageA
      .getByTestId('room-chat-messages')
      .getByText(peerReplyText, { exact: true })
      .waitFor({ state: 'visible' });

    assert.deepStrictEqual(pageErrors, []);
    console.log('Room chat browser E2E test passed.');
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
  }
};

runRoomChatE2E().catch((err) => {
  console.error('roomChat E2E failed:', err);
  process.exit(1);
});
