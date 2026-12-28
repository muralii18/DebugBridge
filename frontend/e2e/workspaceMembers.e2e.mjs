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

const runWorkspaceMembersE2E = async () => {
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
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    const pageErrors = [];
    ownerPage.on('pageerror', (err) => pageErrors.push(err.message));

    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const ownerEmail = `wm.e2e.owner.${suffix}@example.com`;
    const inviteeEmail = `wm.e2e.invitee.${suffix}@example.com`;
    const revokedEmail = `wm.e2e.revoked.${suffix}@example.com`;
    const password = 'MemberBrowser123';
    createdEmails.push(ownerEmail, inviteeEmail, revokedEmail);

    // Pre-register invitee user account so they can sign in when accepting invite link
    await registerUser(
      { email: inviteeEmail, password, fullName: 'Riley Invitee' },
      {},
      pool
    );

    // 1. Register owner & create workspace
    await ownerPage.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await ownerPage.getByLabel('Full name').fill('Morgan Owner');
    await ownerPage.getByLabel('Work email').fill(ownerEmail);
    await ownerPage.getByLabel('Password', { exact: true }).fill(password);
    await ownerPage.getByLabel('Confirm password').fill(password);
    await ownerPage.getByRole('button', { name: 'Create account' }).click();
    await ownerPage.waitForURL(`${baseUrl}/dashboard`);

    await ownerPage.getByRole('link', { name: 'Workspaces' }).click();
    await ownerPage.waitForURL('**/workspaces');
    await ownerPage.getByRole('button', { name: 'Create your first workspace' }).click();
    await ownerPage.getByLabel('Workspace name').fill('Design Systems');
    await ownerPage.getByRole('button', { name: 'Create workspace' }).click();
    await ownerPage.getByRole('heading', { name: 'Design Systems' }).waitFor();

    // 2. Navigate to Settings -> Workspace Members section
    await ownerPage.getByRole('link', { name: 'Settings' }).first().click();
    await ownerPage.waitForURL('**/settings');
    await ownerPage.getByRole('heading', { name: 'Workspace Members' }).waitFor();

    // Final owner remove button must be disabled
    const removeOwnerBtn = ownerPage.getByRole('button', { name: 'Remove Morgan Owner' });
    assert.equal(await removeOwnerBtn.isDisabled(), true);
    console.log('✓ 1. Owner opens Workspace Members UI with final-owner removal disabled');

    // 3. Invite and revoke a pending invitation
    await ownerPage.getByLabel('Invitee email address').fill(revokedEmail);
    await ownerPage.getByLabel('Invited workspace role').selectOption('viewer');
    await ownerPage.getByRole('button', { name: 'Send Invite' }).click();
    await ownerPage.getByText(`Invitation created for ${revokedEmail} (viewer).`).waitFor();

    await ownerPage.getByRole('button', { name: `Revoke invitation for ${revokedEmail}` }).click();
    await ownerPage.getByText(`Revoked pending invitation for ${revokedEmail}.`).waitFor();
    console.log('✓ 2. Created and revoked pending invitation cleanly');

    // 4. Invite Riley Invitee as member and capture development invite link
    await ownerPage.getByLabel('Invitee email address').fill(inviteeEmail);
    await ownerPage.getByLabel('Invited workspace role').selectOption('member');
    await ownerPage.getByRole('button', { name: 'Send Invite' }).click();
    await ownerPage.getByText(`Invitation created for ${inviteeEmail} (member).`).waitFor();

    const inviteLink = await ownerPage.getByTestId('dev-invite-link').innerText();
    assert.ok(inviteLink.includes('/invitations/accept?token='));
    console.log('✓ 3. Sent invitation and surfaced development-only invite acceptance link');

    // 5. Invitee opens link in separate browser context, signs in, accepts invite
    const inviteeContext = await browser.newContext();
    const inviteePage = await inviteeContext.newPage();
    inviteePage.on('pageerror', (err) => pageErrors.push(err.message));

    await inviteePage.goto(inviteLink, { waitUntil: 'domcontentloaded' });
    await inviteePage.waitForURL('**/login');
    await inviteePage.getByLabel('Work email').fill(inviteeEmail);
    await inviteePage.getByLabel('Password', { exact: true }).fill(password);
    await inviteePage.getByRole('button', { name: 'Sign in' }).click();

    await inviteePage.waitForURL('**/invitations/accept?token=*');
    await inviteePage.getByRole('button', { name: 'Accept Invitation' }).click();
    await inviteePage.getByText(/Joined .*Design Systems.* successfully!/).waitFor();

    await inviteePage.getByRole('button', { name: 'Open Workspace Settings' }).click();
    await inviteePage.waitForURL('**/settings');
    await inviteePage.getByRole('heading', { name: 'Workspace Members' }).waitFor();

    // Verify member cannot access invite form or management actions
    assert.equal(await inviteePage.getByRole('button', { name: 'Send Invite' }).count(), 0);
    assert.equal(await inviteePage.getByRole('heading', { name: 'Pending Invitations' }).count(), 0);
    await inviteeContext.close();
    console.log('✓ 4. Invitee logged in via return URL, accepted invite, and saw read-only directory');

    // 6. Owner reloads Settings, sees Riley as active member, promotes to admin, then removes Riley
    await ownerPage.reload({ waitUntil: 'domcontentloaded' });
    await ownerPage.getByRole('heading', { name: 'Workspace Members' }).waitFor();
    await ownerPage.getByText('No pending invitations for this workspace.').waitFor();
    await ownerPage.getByRole('main').getByText('Riley Invitee').waitFor();

    await ownerPage.getByLabel('Workspace role for Riley Invitee').selectOption('admin');
    await ownerPage.getByText("Updated Riley Invitee's role to admin.").waitFor();

    await ownerPage.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(
      await ownerPage.getByLabel('Workspace role for Riley Invitee').inputValue(),
      'admin'
    );

    // Phase 10.4.1 checks: no hardcoded Sidebar badges, honest Notifications empty state, real TeamPage members
    const projectsNavText = await ownerPage
      .locator('aside')
      .getByRole('link', { name: /Projects/i })
      .first()
      .innerText();
    const bugsNavText = await ownerPage
      .locator('aside')
      .getByRole('link', { name: /Bug Reports/i })
      .first()
      .innerText();
    assert.equal(projectsNavText.trim(), 'Projects');
    assert.equal(bugsNavText.trim(), 'Bug Reports');

    await ownerPage.getByRole('button', { name: 'Notifications' }).click();
    await ownerPage.getByTestId('notifications-empty-state').waitFor();
    assert.equal(await ownerPage.getByText('Sample Feed').count(), 0);
    await ownerPage.keyboard.press('Escape');

    await ownerPage.getByRole('link', { name: 'Team' }).first().click();
    await ownerPage.waitForURL('**/team');
    await ownerPage.getByTestId('team-members-grid').waitFor();
    assert.equal(await ownerPage.getByText('Sample Data').count(), 0);
    await ownerPage.getByTestId('team-members-grid').getByText('Riley Invitee').waitFor();
    await ownerPage.getByRole('link', { name: /Manage Members & Invitations/i }).click();
    await ownerPage.waitForURL('**/settings');
    await ownerPage.getByRole('heading', { name: 'Workspace Members' }).waitFor();
    console.log('✓ 5a. Verified clean Sidebar badges, Notifications empty state, and real TeamPage');

    await ownerPage.getByRole('button', { name: 'Remove Riley Invitee' }).click();
    await ownerPage.getByText('Removed Riley Invitee from Design Systems.').waitFor();
    assert.equal(
      await ownerPage.getByLabel('Workspace role for Riley Invitee').count(),
      0
    );
    console.log('✓ 5. Owner updated member role across reload and removed member cleanly');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    await ownerContext.close();
    console.log('\nAll Step 4.3 workspace member browser E2E tests passed cleanly.');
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

runWorkspaceMembersE2E().catch((error) => {
  console.error('[workspaceMembers.e2e] Failed:', error);
  process.exit(1);
});
