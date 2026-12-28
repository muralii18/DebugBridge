import fs from 'fs';
import path from 'path';
import {
  Browser,
  BrowserContext,
  chromium,
  Page,
  Route,
} from 'playwright-core';
import { AutomationBrowserError, AutomationSecurityError } from './errors';
import {
  redactSensitiveDiagnosticsText,
  sanitizeUrlForDiagnostics,
  validateAutomationTargetUrl,
  validateHttpMethodAllowed,
} from './security';
import {
  AutomationDiagnosticEvent,
  AutomationEngineConfig,
} from './types';

export interface IsolatedBrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  diagnostics: AutomationDiagnosticEvent[];
  getSecurityViolation: () => AutomationSecurityError | null;
  stopTraceIfEnabled: () => Promise<Buffer | null>;
  close: () => Promise<void>;
}

const DEFAULT_BROWSER_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export const resolveChromiumExecutablePath = (
  configuredPath?: string
): string | undefined => {
  if (configuredPath) {
    if (!fs.existsSync(configuredPath)) {
      throw new AutomationBrowserError(
        'Configured Chromium executable path does not exist.'
      );
    }
    return configuredPath;
  }

  for (const candidate of DEFAULT_BROWSER_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
};

/**
 * Launches a dedicated headless Chromium instance, isolated BrowserContext (no shared
 * cookies/storage), network/redirect SSRF interceptor, and redacted diagnostics listeners.
 */
export const createIsolatedBrowserSession = async (params: {
  config: AutomationEngineConfig;
  captureTrace: boolean;
  sensitiveValues: string[];
  signal?: AbortSignal;
}): Promise<IsolatedBrowserSession> => {
  const { config, captureTrace, sensitiveValues, signal } = params;
  if (signal?.aborted) {
    throw new AutomationBrowserError('Reproduction run cancelled before browser launch.');
  }
  const executablePath = resolveChromiumExecutablePath(
    config.chromiumExecutablePath
  );

  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let page: Page | null = null;
  let tracingActive = false;

  const diagnostics: AutomationDiagnosticEvent[] = [];
  let securityViolation: AutomationSecurityError | null = null;

  const recordDiagnostic = (event: AutomationDiagnosticEvent): void => {
    diagnostics.push({
      ...event,
      message: redactSensitiveDiagnosticsText(event.message, sensitiveValues),
      url: event.url ? sanitizeUrlForDiagnostics(event.url) : undefined,
    });
  };

  try {
    browser = await chromium.launch({
      headless: config.headless,
      executablePath,
      args: ['--disable-dev-shm-usage'],
    });

    if (signal?.aborted) {
      throw new AutomationBrowserError(
        'Reproduction run cancelled during Chromium launch.'
      );
    }

    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: false,
      serviceWorkers: 'block',
      ignoreHTTPSErrors: false,
    });

    if (captureTrace) {
      await context.tracing.start({ screenshots: true, snapshots: true });
      tracingActive = true;
    }

    await context.route('**/*', async (route: Route) => {
      const request = route.request();
      const requestUrl = request.url();
      const method = request.method();

      try {
        validateHttpMethodAllowed(method);
        await validateAutomationTargetUrl(requestUrl, config.security);
        await route.continue();
      } catch (err) {
        const secErr =
          err instanceof AutomationSecurityError
            ? err
            : new AutomationSecurityError('Blocked unauthorized browser request.');

        if (!securityViolation) {
          securityViolation = secErr;
        }

        recordDiagnostic({
          type: 'security_blocked',
          timestamp: new Date().toISOString(),
          message: secErr.message,
          url: requestUrl,
          method,
          resourceType: request.resourceType(),
        });

        await route.abort('accessdenied').catch(() => undefined);
      }
    });

    page = await context.newPage();
    context.on('page', (unexpectedPage) => {
      if (unexpectedPage !== page) {
        void unexpectedPage.close().catch(() => undefined);
      }
    });

    page.on('pageerror', (err) => {
      recordDiagnostic({
        type: 'page_error',
        timestamp: new Date().toISOString(),
        message: err?.message || 'Unhandled page JavaScript error.',
      });
    });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const loc = msg.location();
        recordDiagnostic({
          type: 'console_error',
          timestamp: new Date().toISOString(),
          message: msg.text(),
          url: loc?.url || undefined,
        });
      }
    });

    page.on('requestfailed', (req) => {
      const failure = req.failure();
      // Skip duplicate request_failed when our own route interceptor already recorded security_blocked
      if (failure?.errorText === 'net::ERR_ACCESS_DENIED' && securityViolation) {
        return;
      }
      recordDiagnostic({
        type: 'request_failed',
        timestamp: new Date().toISOString(),
        message: failure?.errorText || 'Network request failed.',
        url: req.url(),
        method: req.method(),
        resourceType: req.resourceType(),
      });
    });

    page.on('response', async (response) => {
      const status = response.status();
      if (status >= 300 && status < 400) {
        const locationHeader = response.headers()['location'];
        if (locationHeader) {
          try {
            const resolvedRedirect = new URL(locationHeader, response.url()).toString();
            await validateAutomationTargetUrl(resolvedRedirect, config.security);
          } catch (err) {
            const secErr =
              err instanceof AutomationSecurityError
                ? err
                : new AutomationSecurityError(
                    'Blocked redirect to unauthorized destination.'
                  );
            if (!securityViolation) {
              securityViolation = secErr;
            }
            recordDiagnostic({
              type: 'security_blocked',
              timestamp: new Date().toISOString(),
              message: secErr.message,
              url: response.url(),
              statusCode: status,
            });
          }
        }
      }

      if (status >= 400) {
        recordDiagnostic({
          type: 'http_error',
          timestamp: new Date().toISOString(),
          message: `HTTP ${status} error response received.`,
          url: response.url(),
          method: response.request().method(),
          statusCode: status,
          resourceType: response.request().resourceType(),
        });
      }
    });

    const close = async (): Promise<void> => {
      if (tracingActive && context) {
        tracingActive = false;
        await context.tracing.stop().catch(() => undefined);
      }
      if (page) {
        await page.close().catch(() => undefined);
      }
      if (context) {
        await context.close().catch(() => undefined);
      }
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    };

    const stopTraceIfEnabled = async (): Promise<Buffer | null> => {
      if (!tracingActive || !context) {
        return null;
      }
      tracingActive = false;
      const tempZip = path.join(
        config.evidenceRootDir,
        `trace-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.zip`
      );
      try {
        await fs.promises.mkdir(config.evidenceRootDir, { recursive: true });
        await context.tracing.stop({ path: tempZip });
        return await fs.promises.readFile(tempZip);
      } catch {
        return null;
      } finally {
        await fs.promises.rm(tempZip, { force: true }).catch(() => undefined);
      }
    };

    return {
      browser,
      context,
      page,
      diagnostics,
      getSecurityViolation: () => securityViolation,
      stopTraceIfEnabled,
      close,
    };
  } catch (err) {
    if (context) await context.close().catch(() => undefined);
    if (browser) await browser.close().catch(() => undefined);
    if (err instanceof AutomationBrowserError) {
      throw err;
    }
    throw new AutomationBrowserError(
      'Unable to launch headless Chromium browser session.'
    );
  }
};
