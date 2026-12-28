import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
]);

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

const runBugCollaborationE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalUploadDir = process.env.UPLOAD_LOCAL_DIR;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const tempUploadDir = path.join(
    os.tmpdir(),
    `debugbridge-e2e-uploads-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  );
  process.env.UPLOAD_LOCAL_DIR = tempUploadDir;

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
    const ownerEmail = `bugcollab.e2e.${suffix}@example.com`;
    const password = 'BugCollabBrowser123';
    createdEmails.push(ownerEmail);

    // 1. Register user, create workspace, project, and bug TEL-1
    await page.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Full name').fill('Devon Lead');
    await page.getByLabel('Work email').fill(ownerEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.waitForURL(`${baseUrl}/dashboard`);

    await page.getByRole('link', { name: 'Workspaces' }).click();
    await page.waitForURL('**/workspaces');
    await page.getByRole('button', { name: 'Create your first workspace' }).click();
    await page.getByLabel('Workspace name').fill('Collab Hub');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await page.getByRole('heading', { name: 'Collab Hub' }).waitFor();

    await page.getByRole('link', { name: 'Projects' }).click();
    await page.waitForURL('**/projects');
    await page.getByRole('button', { name: 'Create First Project' }).click();
    await page.getByLabel(/Project name/i).fill('Telemetry');
    await page.getByLabel(/Issue prefix/i).fill('TEL');
    await page.getByRole('button', { name: 'Create Project' }).click();
    await page.getByRole('link', { name: 'Telemetry' }).waitFor();

    await page.getByRole('link', { name: 'Bug Reports' }).first().click();
    await page.waitForURL('**/bugs');
    await page.getByRole('button', { name: 'Report First Bug' }).click();
    await page.getByLabel(/Bug title/i).fill('Crash on multipart upload');
    await page.getByRole('button', { name: 'Submit Bug Report' }).click();
    await page.getByRole('link', { name: 'TEL-1' }).click();
    await page.waitForURL('**/bugs/**');
    await page.getByRole('heading', { name: 'Crash on multipart upload' }).waitFor();
    console.log('✓ 1. Created TEL-1 and opened bug detail view');

    // 2. Investigation checklist: add, complete, edit, delete
    await page.getByLabel('Add investigation checklist item').fill('Check memory limits');
    await page.getByRole('button', { name: 'Add Checklist Item' }).click();
    await page.getByText('Checklist item added.').waitFor();

    await page.getByLabel('Add investigation checklist item').fill('Inspect parser boundary');
    await page.getByRole('button', { name: 'Add Checklist Item' }).click();
    await page.getByText('0 of 2 completed').waitFor();

    await page.getByLabel('Toggle checklist item: Check memory limits').click();
    await page.getByText('1 of 2 completed').waitFor();

    await page.getByRole('button', { name: 'Edit checklist item: Inspect parser boundary' }).click();
    await page.getByLabel('Edit checklist item description').fill('Inspect multipart boundary header');
    await page.getByRole('button', { name: 'Save Item' }).click();
    await page.getByText('Checklist item updated.').waitFor();

    await page.getByRole('button', { name: 'Delete checklist item: Check memory limits' }).click();
    await page.getByText('0 of 1 completed').waitFor();
    console.log('✓ 2. Checklist items added, completed, edited, and deleted');

    // 3. Evidence attachments: upload PNG & LOG, preview LOG, delete LOG
    const fileInput = page.locator('#evidence-file-input');
    await fileInput.setInputFiles({
      name: 'crash-frame.png',
      mimeType: 'image/png',
      buffer: VALID_PNG_BYTES,
    });
    await page.getByText('Uploaded evidence "crash-frame.png".').waitFor();

    await fileInput.setInputFiles({
      name: 'worker.log',
      mimeType: 'text/plain',
      buffer: Buffer.from('2026-12-13 ERROR Boundary EOF reached unexpectedly\n', 'utf8'),
    });
    await page.getByText('Uploaded evidence "worker.log".').waitFor();

    await page.getByRole('button', { name: 'Preview worker.log' }).click();
    await page.getByText('2026-12-13 ERROR Boundary EOF reached unexpectedly').waitFor();
    await page.getByRole('button', { name: 'Close preview' }).click();

    await page.getByRole('button', { name: 'Delete attachment worker.log' }).click();
    await page.getByText('Deleted attachment "worker.log".').waitFor();
    console.log('✓ 3. Uploaded PNG & LOG evidence, previewed log, and deleted log');

    // 4. Comments & discussion: post, edit, reload persistence
    await page.getByLabel('Add a comment').fill('Confirmed root cause in parser stream.');
    await page.getByRole('button', { name: 'Post Comment' }).click();
    await page.getByText('Comment posted.').waitFor();

    const editButtons = page.locator('button[aria-label^="Edit comment "]');
    await editButtons.first().click();
    await page.getByLabel('Edit comment body').fill('Confirmed root cause in multipart stream.');
    await page.getByRole('button', { name: 'Save Comment' }).click();
    await page.getByText('Comment updated.').waitFor();
    await page.getByText('(edited)').waitFor();

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Inspect multipart boundary header', { exact: true }).waitFor();
    await page.getByText('crash-frame.png', { exact: true }).waitFor();
    await page.getByText('Confirmed root cause in multipart stream.').waitFor();
    console.log('✓ 4. Comments, checklist, and evidence persisted cleanly across reload');

    // 5. Activity timeline verification
    const timelineText = await page.getByTestId('bug-activity-timeline').innerText();
    assert.ok(timelineText.includes('bug_created'));
    assert.ok(timelineText.includes('checklist_updated'));
    assert.ok(timelineText.includes('attachment_added'));
    assert.ok(timelineText.includes('comment_added'));
    console.log('✓ 5. Activity timeline recorded all collaboration events');

    // 6. Soft-delete bug report -> returns to empty bug queue
    await page.getByRole('button', { name: 'Delete Bug' }).click();
    await page.getByRole('button', { name: 'Confirm Delete Bug' }).click();
    await page.waitForURL('**/bugs?projectId=*');
    await page.getByText('Bug report TEL-1 deleted successfully.').waitFor();
    await page.getByText('No bug reports found').waitFor();
    console.log('✓ 6. Soft-deleted bug TEL-1 and verified exclusion from bug queue');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    await context.close();
    console.log('\nAll Step 5.2 bug collaboration browser E2E tests passed cleanly.');
  } finally {
    await fsPromises.rm(tempUploadDir, { recursive: true, force: true }).catch(() => {});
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

runBugCollaborationE2E().catch((error) => {
  console.error('[bugCollaboration.e2e] Failed:', error);
  process.exit(1);
});
