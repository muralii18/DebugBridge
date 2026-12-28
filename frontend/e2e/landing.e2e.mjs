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

const runLandingE2E = async () => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const vitePort = await findFreePort();
  process.env.CORS_ORIGIN = `http://localhost:${vitePort}`;

  const { createApp } = require(path.join(backendDir, 'dist/app.js'));
  const { closeDbPool } = require(path.join(backendDir, 'dist/config/database.js'));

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

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Public landing page loads at / without authentication
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page
      .getByRole('heading', {
        name: /Find Bugs\. Fix Together\. Ship With Confidence\./i,
      })
      .waitFor({ state: 'visible' });
    assert.strictEqual(new URL(page.url()).pathname, '/');

    // Verify key headings & section anchors
    await page
      .getByRole('heading', { name: 'Everything Your Team Needs to Debug Better.' })
      .waitFor();
    await page
      .getByRole('heading', { name: 'From Bug Discovery to Resolution.' })
      .waitFor();
    await page
      .getByRole('heading', { name: 'Ready to Debug Smarter?' })
      .waitFor();

    // Verify section navigation & zero desktop horizontal overflow
    await page.getByRole('link', { name: 'Features' }).first().click();
    await page.getByRole('link', { name: 'How It Works' }).first().click();
    await page.getByRole('link', { name: 'About' }).first().click();

    const desktopOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(
      desktopOverflow.scrollWidth <= desktopOverflow.clientWidth,
      `Desktop overflow detected: ${JSON.stringify(desktopOverflow)}`
    );

    // 2. Sign In button navigates to /login
    await page
      .getByRole('banner')
      .getByRole('link', { name: 'Sign In' })
      .click();
    await page.waitForURL('**/login');
    await page.getByRole('heading', { name: 'Sign in to DebugBridge' }).waitFor();

    // 3. Get Started button navigates to /register
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page
      .getByRole('banner')
      .getByRole('link', { name: 'Get Started' })
      .click();
    await page.waitForURL('**/register');
    await page.getByRole('heading', { name: 'Create your account' }).waitFor();

    // 4. Protected /dashboard remains protected when unauthenticated
    await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/login');

    // 5. Mobile viewport: hamburger menu works and zero horizontal overflow
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const mobilePage = await mobileContext.newPage();
    mobilePage.on('pageerror', (err) => pageErrors.push(err.message));

    await mobilePage.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await mobilePage
      .getByRole('heading', {
        name: /Find Bugs\. Fix Together\. Ship With Confidence\./i,
      })
      .waitFor({ state: 'visible' });

    const mobileOverflow = await mobilePage.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(
      mobileOverflow.scrollWidth <= mobileOverflow.clientWidth,
      `Mobile overflow detected: ${JSON.stringify(mobileOverflow)}`
    );

    await mobilePage.getByTestId('landing-mobile-menu-toggle').click();
    await mobilePage.getByTestId('landing-mobile-menu').waitFor({ state: 'visible' });
    await mobilePage
      .getByTestId('landing-mobile-menu')
      .getByRole('link', { name: 'Get Started' })
      .click();
    await mobilePage.waitForURL('**/register');

    assert.deepStrictEqual(pageErrors, []);
    await mobileContext.close();
    await context.close();
    console.log('✓ Public landing page desktop & mobile Playwright E2E checks passed.');
  } finally {
    await browser.close();
    await viteServer.close();
    await new Promise((resolve) => backendServer.close(resolve));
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

runLandingE2E().catch((err) => {
  console.error('landing E2E failed:', err);
  process.exit(1);
});
