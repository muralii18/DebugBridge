import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  AutomatedBugReproductionEngine,
  AutomationBrowserError,
  AutomationConfigError,
  AutomationSecurityError,
  AutomationValidationError,
  createTestFixtureAutomationConfig,
  getProductionAutomationConfig,
  redactSensitiveDiagnosticsText,
  sanitizeUrlForDiagnostics,
  TemporaryAutomationEvidenceProvider,
  validateAutomationRunInput,
  validateAutomationTargetUrl,
} from '../automation';
import { startAutomationTestFixture } from './fixtures/automationTestFixture';

const run = async (): Promise<void> => {
  const originalNodeEnv = process.env.NODE_ENV;
  const fixture = await startAutomationTestFixture();
  const evidenceRoot = path.join(
    os.tmpdir(),
    `debugbridge-p81-tests-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );

  try {
    // 1. Fail-closed production defaults & NODE_ENV=production refusal on test helper
    const prodDefaults = getProductionAutomationConfig();
    assert.strictEqual(prodDefaults.headless, true);
    assert.strictEqual(prodDefaults.security.allowLoopbackTestHost, false);
    assert.deepStrictEqual(prodDefaults.security.allowedHosts, []);

    process.env.NODE_ENV = 'production';
    assert.throws(
      () => createTestFixtureAutomationConfig({ allowedHosts: [fixture.hostWithPort] }),
      AutomationConfigError
    );
    process.env.NODE_ENV = originalNodeEnv ?? 'test';

    const evidenceProvider = new TemporaryAutomationEvidenceProvider(evidenceRoot);

    // Path traversal rejection in evidence storage provider
    assert.throws(
      () => evidenceProvider.resolveArtifactAbsolutePath('../../../../etc/passwd'),
      AutomationSecurityError
    );

    const testConfig = createTestFixtureAutomationConfig({
      allowedHosts: [fixture.hostWithPort],
      evidenceRootDir: evidenceRoot,
      maxSteps: 10,
      defaultPerStepTimeoutMs: 4000,
      defaultMaxExecutionMs: 25000,
    });

    // 2. Security validation: schemes, unauthorized hosts, metadata, loopback/private IPs
    for (const blockedUrl of [
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      'javascript:alert(1)',
      'https://example.com/login',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://10.0.0.5/admin',
      'http://192.168.1.10/',
      'http://192.0.2.1/',
      'http://198.18.0.1/',
      'http://[::1]:5000/',
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://[::127.0.0.1]/',
      'http://[fe80::1]/',
      'http://[fec0::1]/',
      'http://[fc00::1]/',
      'http://[fd00:ec2::254]/',
      'http://[64:ff9b::169.254.169.254]/',
      'http://[2002:0a00:0001::1]/',
      'http://2130706433/',
      'http://metadata/computeMetadata/v1/',
      'https://user:secret@example.com/',
      'http://localhost:5000/',
    ]) {
      await assert.rejects(
        () => validateAutomationTargetUrl(blockedUrl, testConfig.security),
        AutomationSecurityError,
        `Expected blocked URL: ${blockedUrl}`
      );
    }

    // Production policy blocks 127.0.0.1 even if somehow listed
    await assert.rejects(
      () =>
        validateAutomationTargetUrl(fixture.baseUrl, {
          allowedHosts: [fixture.hostWithPort],
          allowLoopbackTestHost: false,
        }),
      AutomationSecurityError
    );

    // 3. Invalid step definitions & max steps validation
    assert.throws(
      () =>
        validateAutomationRunInput(
          { steps: [{ action: 'eval', code: 'alert(1)' }] },
          testConfig.maxSteps
        ),
      AutomationValidationError
    );
    assert.throws(
      () =>
        validateAutomationRunInput(
          { steps: [{ action: 'navigate', url: fixture.baseUrl, headers: { X: '1' } }] },
          testConfig.maxSteps
        ),
      AutomationValidationError
    );
    assert.throws(
      () => validateAutomationRunInput({ steps: [] }, testConfig.maxSteps),
      AutomationValidationError
    );
    assert.throws(
      () =>
        validateAutomationRunInput(
          { steps: [{ action: 'click', selector: '' }] },
          testConfig.maxSteps
        ),
      AutomationValidationError
    );
    assert.throws(
      () =>
        validateAutomationRunInput(
          { steps: [{ action: 'fill', selector: '#u', value: 'bad\x00char' }] },
          testConfig.maxSteps
        ),
      AutomationValidationError
    );
    assert.throws(
      () =>
        validateAutomationRunInput(
          {
            steps: [{ action: 'navigate', url: fixture.baseUrl }],
            storageState: { cookies: [] },
          },
          testConfig.maxSteps
        ),
      AutomationValidationError
    );
    assert.throws(
      () =>
        validateAutomationRunInput(
          {
            steps: Array.from({ length: testConfig.maxSteps + 1 }, () => ({
              action: 'assert_visible',
              selector: '#page-heading',
            })),
          },
          testConfig.maxSteps
        ),
      AutomationValidationError
    );

    // URL fragment & JSON secret redaction verification
    const cleanFragUrl = sanitizeUrlForDiagnostics(
      'https://staging.example.com/cb#access_token=frag_secret_123&state=ok'
    );
    assert(!cleanFragUrl.includes('frag_secret_123'));
    const cleanJsonDiag = redactSensitiveDiagnosticsText(
      '{"password":"pw_secret_1","x-ml-api-key":"ml_secret_2","cookie":"sid=s_secret_3","refresh_token":"rt_4"}'
    );
    assert(!cleanJsonDiag.includes('pw_secret_1'));
    assert(!cleanJsonDiag.includes('ml_secret_2'));
    assert(!cleanJsonDiag.includes('s_secret_3'));
    assert(!cleanJsonDiag.includes('rt_4'));

    // 4. Happy-path Playwright lifecycle: navigate, fill, select_option, click, press_key, wait_for_visible, assert_visible, assert_text, capture_screenshot, trace
    const traceEngine = new AutomatedBugReproductionEngine(
      { ...testConfig, captureTrace: true, captureScreenshotPerStep: true },
      evidenceProvider
    );
    const happyResult = await traceEngine.execute({
      runId: 'happy-path-run',
      steps: [
        { stepOrder: 1, action: 'navigate', url: `${fixture.baseUrl}/` },
        { stepOrder: 2, action: 'wait_for_visible', selector: '#page-heading' },
        { stepOrder: 3, action: 'assert_visible', selector: '#submit-btn' },
        { stepOrder: 4, action: 'fill', selector: '#username', value: 'alice_dev' },
        {
          stepOrder: 5,
          action: 'fill',
          selector: '#password',
          value: 'TopSecretPassword!99',
          sensitive: true,
        },
        { stepOrder: 6, action: 'select_option', selector: '#role-select', value: 'triager' },
        { stepOrder: 7, action: 'click', selector: '#submit-btn' },
        {
          stepOrder: 8,
          action: 'assert_text',
          selector: '#status-banner',
          expectedText: 'Submitted alice_dev as triager',
        },
        { stepOrder: 9, action: 'fill', selector: '#quick-search', value: 'bug-42' },
        { stepOrder: 10, action: 'press_key', key: 'Enter', selector: '#quick-search' },
      ],
    });

    assert.strictEqual(happyResult.status, 'passed');
    assert.strictEqual(happyResult.stepsCompleted, 10);
    assert.strictEqual(happyResult.stepsTotal, 10);
    assert(happyResult.artifacts.some((a) => a.artifactType === 'screenshot'));
    assert(happyResult.artifacts.some((a) => a.artifactType === 'trace'));
    assert(happyResult.artifacts.some((a) => a.artifactType === 'diagnostics'));
    assert(happyResult.artifacts.some((a) => a.artifactType === 'execution_log'));

    for (const artifact of happyResult.artifacts) {
      const absPath = evidenceProvider.resolveArtifactAbsolutePath(artifact.storageKey);
      assert.strictEqual(fs.existsSync(absPath), true, `Missing artifact: ${absPath}`);
    }

    // Confirm sensitive password is NOT present anywhere in artifacts
    const happyLogPath = evidenceProvider.resolveArtifactAbsolutePath(
      happyResult.artifacts.find((a) => a.artifactType === 'execution_log')!.storageKey
    );
    assert(!fs.readFileSync(happyLogPath, 'utf8').includes('TopSecretPassword!99'));

    // Test navigation to /next-page and assert_text + capture_screenshot
    const navResult = await traceEngine.execute({
      runId: 'nav-screenshot-run',
      steps: [
        { action: 'navigate', url: `${fixture.baseUrl}/next-page` },
        { action: 'assert_text', selector: '#next-heading', expectedText: 'Navigation Succeeded' },
        { action: 'capture_screenshot', label: 'verified-next-page' },
      ],
    });
    assert.strictEqual(navResult.status, 'passed');

    const engine = new AutomatedBugReproductionEngine(testConfig, evidenceProvider);

    // 5. Deliberate UI assertion failure -> failed status + failure screenshot + cleanup
    const failAssertResult = await engine.execute({
      runId: 'deliberate-fail-run',
      steps: [
        { action: 'navigate', url: `${fixture.baseUrl}/` },
        { action: 'assert_text', selector: '#status-banner', expectedText: 'NEVER_MATCHES' },
        { action: 'click', selector: '#submit-btn' },
      ],
    });
    assert.strictEqual(failAssertResult.status, 'failed');
    assert.strictEqual(failAssertResult.stepsCompleted, 1);
    assert.strictEqual(failAssertResult.stepResults.length, 2);
    assert.strictEqual(failAssertResult.stepResults[1].status, 'failed');
    assert(failAssertResult.artifacts.some((a) => a.label === 'failure'));

    // 6. Per-step timeout enforcement
    const stepTimeoutResult = await engine.execute({
      runId: 'step-timeout-run',
      steps: [
        { action: 'navigate', url: `${fixture.baseUrl}/slow-element` },
        { action: 'wait_for_visible', selector: '#delayed-ready' },
      ],
      options: { perStepTimeoutMs: 350, maxExecutionMs: 10000 },
    });
    assert.strictEqual(stepTimeoutResult.status, 'timed_out');
    assert.strictEqual(stepTimeoutResult.stepResults[1].status, 'failed');

    // 7. Total execution timeout enforcement
    const totalTimeoutResult = await engine.execute({
      runId: 'total-timeout-run',
      steps: [
        { action: 'navigate', url: `${fixture.baseUrl}/slow-element` },
        { action: 'wait_for_visible', selector: '#delayed-ready' },
      ],
      options: { perStepTimeoutMs: 5000, maxExecutionMs: 1200 },
    });
    assert.strictEqual(totalTimeoutResult.status, 'timed_out');

    // 8. Browser diagnostics: JavaScript pageerror + console.error + sensitive redaction
    const jsErrorRun = await engine.execute({
      runId: 'js-error-capture-run',
      steps: [
        { action: 'navigate', url: `${fixture.baseUrl}/js-error` },
        { action: 'wait_for_visible', selector: '#nonexistent-wait-500ms' },
      ],
      options: { perStepTimeoutMs: 500 },
    });
    assert(jsErrorRun.diagnostics.some((d) => d.type === 'console_error'));
    assert(jsErrorRun.diagnostics.some((d) => d.type === 'page_error'));
    const diagText = JSON.stringify(jsErrorRun.diagnostics);
    assert(!diagText.includes('leaky_secret_value'), 'Console token secret must be redacted');
    assert(!diagText.includes('abcdef12345'), 'Bearer token must be redacted');
    assert(!diagText.includes('eyJhbGciOiJIUzI1NiJ9'), 'JWT must be redacted');

    // 9. Failed network requests & HTTP 500 capture with query secret redaction
    const netFailRun = await engine.execute({
      runId: 'network-fail-capture-run',
      steps: [
        { action: 'navigate', url: `${fixture.baseUrl}/failed-request` },
        { action: 'click', selector: '#trigger-fail-btn' },
        { action: 'wait_for_visible', selector: '#net-done' },
      ],
      options: { perStepTimeoutMs: 2500 },
    });
    assert(
      netFailRun.diagnostics.some(
        (d) => d.type === 'http_error' && d.statusCode === 500
      )
    );
    assert(netFailRun.diagnostics.some((d) => d.type === 'request_failed'));
    const netDiagText = JSON.stringify(netFailRun.diagnostics);
    assert(!netDiagText.includes('topsecret999'), 'Query token must be redacted');
    assert(!netDiagText.includes('badpass'), 'Query password must be redacted');

    // 10. Runtime blocking: unauthorized host, unsupported scheme, and HTTP 302 redirect bypass
    const blockedSchemeRun = await engine.execute({
      runId: 'blocked-scheme-run',
      steps: [{ action: 'navigate', url: 'javascript:alert(1)' }],
    });
    assert.strictEqual(blockedSchemeRun.status, 'blocked');

    const blockedHostRun = await engine.execute({
      runId: 'blocked-host-run',
      steps: [{ action: 'navigate', url: 'https://example.com/' }],
    });
    assert.strictEqual(blockedHostRun.status, 'blocked');

    const blockedRedirectRun = await engine.execute({
      runId: 'blocked-redirect-run',
      steps: [
        {
          action: 'navigate',
          url: `${fixture.baseUrl}/redirect-unauthorized?target=${encodeURIComponent(
            'http://169.254.169.254/latest/meta-data/'
          )}`,
        },
      ],
    });
    assert.strictEqual(blockedRedirectRun.status, 'blocked');
    assert(blockedRedirectRun.diagnostics.some((d) => d.type === 'security_blocked'));

    // 11. Concurrent isolated browser contexts: Run A state never leaks into Run B
    await engine.execute({
      runId: 'isolation-writer',
      steps: [
        { action: 'navigate', url: `${fixture.baseUrl}/isolation-write` },
        { action: 'assert_visible', selector: '#iso-write' },
      ],
    });

    const [isoRead1, isoRead2] = await Promise.all([
      engine.execute({
        runId: 'isolation-reader-1',
        steps: [
          { action: 'navigate', url: `${fixture.baseUrl}/isolation-read` },
          { action: 'assert_text', selector: '#iso-state', expectedText: 'CLEAN' },
        ],
      }),
      engine.execute({
        runId: 'isolation-reader-2',
        steps: [
          { action: 'navigate', url: `${fixture.baseUrl}/isolation-read` },
          { action: 'assert_text', selector: '#iso-state', expectedText: 'CLEAN' },
        ],
      }),
    ]);
    assert.strictEqual(isoRead1.status, 'passed');
    assert.strictEqual(isoRead2.status, 'passed');

    // Confirm evidence cleanup deletes temp run files cleanly without browser file locks
    await evidenceProvider.cleanupRun('happy-path-run');
    assert.strictEqual(
      fs.existsSync(path.join(evidenceRoot, 'happy-path-run')),
      false
    );

    // Browser launch failure surfaces clean AutomationBrowserError
    const brokenEngine = new AutomatedBugReproductionEngine(
      {
        ...testConfig,
        chromiumExecutablePath: path.join(os.tmpdir(), 'nonexistent-chromium-binary.exe'),
      },
      evidenceProvider
    );
    await assert.rejects(
      () =>
        brokenEngine.execute({
          runId: 'broken-browser-launch',
          steps: [{ action: 'navigate', url: `${fixture.baseUrl}/` }],
        }),
      AutomationBrowserError
    );

    console.log('ALL_AUTOMATION_ENGINE_PHASE_8_1_TESTS_PASSED');
  } finally {
    process.env.NODE_ENV = originalNodeEnv;
    await fixture.close();
    await fs.promises.rm(evidenceRoot, { recursive: true, force: true }).catch(() => undefined);
  }
};

run().catch((err) => {
  console.error('testAutomationEngine failed:', err);
  process.exit(1);
});
