import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { createApp } from '../app';
import { createTestFixtureAutomationConfig } from '../automation';
import { closeDbPool, getDbPool } from '../config/database';
import { CSRF_COOKIE_NAME } from '../controllers/auth.controller';
import { registerUser } from '../services/auth.service';
import { createBugReport, softDeleteBugReport } from '../services/bug.service';
import { sharedAutomationConcurrencyGate } from '../services/bugReproduction.service';
import { createProject } from '../services/project.service';
import { uploadBugAttachment } from '../services/bugCollaboration.service';
import { persistReproductionEvidence } from '../services/bugReproductionEvidence.service';
import { createWorkspace } from '../services/workspace.service';
import {
  LocalAttachmentStorageProvider,
  inspectAndValidateEvidenceBuffer,
} from '../storage/attachmentStorage';
import { startAutomationTestFixture } from './fixtures/automationTestFixture';

const countFilesRecursive = async (dirPath: string): Promise<number> => {
  if (!fs.existsSync(dirPath)) return 0;
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      count += await countFilesRecursive(fullPath);
    } else {
      count += 1;
    }
  }
  return count;
};

const run = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalMaxUploadBytes = process.env.UPLOAD_MAX_BYTES;
  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }
  process.env.NODE_ENV = 'test';

  const pool = getDbPool();
  assert(pool, 'PostgreSQL pool must be initialized');

  const fixture = await startAutomationTestFixture();
  const evidenceRoot = path.join(
    os.tmpdir(),
    `debugbridge-p82-tests-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  );
  const uploadRoot = path.join(
    os.tmpdir(),
    `debugbridge-p83-uploads-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  );
  const rollbackUploadRoot = path.join(
    os.tmpdir(),
    `debugbridge-p83-rollback-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  );
  const testStorageProvider = new LocalAttachmentStorageProvider(uploadRoot);
  const testConfig = createTestFixtureAutomationConfig({
    allowedHosts: [fixture.hostWithPort],
    evidenceRootDir: evidenceRoot,
    maxSteps: 10,
    defaultPerStepTimeoutMs: 4000,
    defaultMaxExecutionMs: 15000,
  });

  // Strict default app (uses getProductionAutomationConfig -> fail closed)
  const prodApp = createApp();
  const prodServer = http.createServer(prodApp);
  await new Promise<void>((resolve) => prodServer.listen(0, '127.0.0.1', resolve));
  const prodApiUrl = `http://127.0.0.1:${(prodServer.address() as AddressInfo).port}`;

  // Controlled fixture app for Playwright integration tests + isolated attachment storage
  const testApp = createApp({
    automationConfigProvider: () => testConfig,
    attachmentStorageProvider: testStorageProvider,
  });
  const testServer = http.createServer(testApp);
  await new Promise<void>((resolve) => testServer.listen(0, '127.0.0.1', resolve));
  const testApiUrl = `http://127.0.0.1:${(testServer.address() as AddressInfo).port}`;

  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];

  const headersFor = (
    user: { accessToken: string; csrfToken: string },
    opts?: { withCsrf?: boolean; workspaceId?: string; projectId?: string; origin?: string }
  ): Record<string, string> => {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${user.accessToken}`,
      Origin: opts?.origin ?? 'http://localhost:5173',
    };
    if (opts?.withCsrf) {
      h.Cookie = `${CSRF_COOKIE_NAME}=${user.csrfToken}`;
      h['X-CSRF-Token'] = user.csrfToken;
    }
    if (opts?.workspaceId) h['X-Workspace-Id'] = opts.workspaceId;
    if (opts?.projectId) h['X-Project-Id'] = opts.projectId;
    return h;
  };

  try {
    const owner = await registerUser(
      {
        email: `p82-owner-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase82 Owner',
      },
      {},
      pool
    );
    const contributor = await registerUser(
      {
        email: `p82-contrib-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase82 Contributor',
      },
      {},
      pool
    );
    const viewer = await registerUser(
      {
        email: `p82-viewer-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase82 Viewer',
      },
      {},
      pool
    );
    const unassigned = await registerUser(
      {
        email: `p82-unassigned-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase82 Unassigned',
      },
      {},
      pool
    );
    const outsider = await registerUser(
      {
        email: `p82-outsider-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase82 Outsider',
      },
      {},
      pool
    );
    createdUserIds.push(
      owner.user.id,
      contributor.user.id,
      viewer.user.id,
      unassigned.user.id,
      outsider.user.id
    );

    const ws1 = await createWorkspace(
      owner.user.id,
      { name: `P82 WS1 ${suffix}`, region: 'us-east-1' },
      pool
    );
    const ws2 = await createWorkspace(
      outsider.user.id,
      { name: `P82 WS2 ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(ws1.id, ws2.id);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', NOW()), ($1, $3, 'member', NOW()), ($1, $4, 'member', NOW())`,
      [ws1.id, contributor.user.id, viewer.user.id, unassigned.user.id]
    );

    const proj1 = await createProject(ws1.id, owner.user.id, 'owner', {
      name: 'Automation Proj 1',
      issuePrefix: 'AUT',
      environment: 'staging',
      healthStatus: 'healthy',
    });
    const proj2 = await createProject(ws1.id, owner.user.id, 'owner', {
      name: 'Automation Proj 2',
      issuePrefix: 'PRJ',
      environment: 'staging',
      healthStatus: 'healthy',
    });
    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor'), ($1, $2, $4, 'viewer')`,
      [ws1.id, proj1.id, contributor.user.id, viewer.user.id]
    );

    const bug1 = await createBugReport(proj1.id, ws1.id, owner.user.id, {
      title: 'Form submits wrong user role',
      description: 'Clicking Submit updates banner unexpectedly',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });
    const bug2 = await createBugReport(proj2.id, ws1.id, owner.user.id, {
      title: 'Isolated project 2 bug',
      description: 'Should not be accessible to proj1 contributor',
      severity: 'medium',
      priority: 'medium',
      reproductionSteps: [],
    });
    const bugDeleted = await createBugReport(proj1.id, ws1.id, owner.user.id, {
      title: 'Deleted bug',
      description: 'Soft deleted bug must reject automation',
      severity: 'low',
      priority: 'low',
      reproductionSteps: [],
    });
    await softDeleteBugReport(bugDeleted.id, ws1.id, proj1.id, owner.user.id, 'lead');

    const runEndpoint = (baseUrl: string, id = bug1.id) =>
      `${baseUrl}/api/bugs/${id}/reproduction-runs`;

    const validHappyBody = {
      targetUrl: `${fixture.baseUrl}/`,
      steps: [
        { action: 'fill', selector: '#username', value: 'alice_p82' },
        {
          action: 'fill',
          selector: '#password',
          value: 'SecretPassword!P82',
          sensitive: true,
        },
        { action: 'select_option', selector: '#role-select', value: 'triager' },
        { action: 'click', selector: '#submit-btn' },
        {
          action: 'assert_text',
          selector: '#status-banner',
          expectedText: 'Submitted alice_p82 as triager',
        },
      ],
    };

    // 1. Default strict production config rejects loopback & external URLs cleanly (403)
    const prodRejectedRes = await fetch(runEndpoint(prodApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(prodRejectedRes.status, 403);

    // 2. Auth, CSRF, Origin, Role & Cross-Project / Deleted Bug checks
    const unauthRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(unauthRes.status, 401);

    const noCsrfRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: false, workspaceId: ws1.id }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(noCsrfRes.status, 403);

    const badOriginRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, {
        withCsrf: true,
        workspaceId: ws1.id,
        origin: 'http://evil.example',
      }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(badOriginRes.status, 403);

    const viewerRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(viewer, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(viewerRes.status, 403);

    const unassignedRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(unassigned, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(unassignedRes.status, 403);

    const crossProjectRes = await fetch(runEndpoint(testApiUrl, bug2.id), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(crossProjectRes.status, 403);

    const outsiderRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(outsider, { withCsrf: true }),
      body: JSON.stringify(validHappyBody),
    });
    assert(outsiderRes.status === 403 || outsiderRes.status === 404);

    const deletedBugRes = await fetch(runEndpoint(testApiUrl, bugDeleted.id), {
      method: 'POST',
      headers: headersFor(owner, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(deletedBugRes.status, 404);

    // 3. Invalid request validation (unknown actions, client-supplied allowlist) & blocked URLs
    for (const badReq of [
      { targetUrl: `${fixture.baseUrl}/`, steps: [{ action: 'eval', code: 'alert(1)' }] },
      {
        targetUrl: `${fixture.baseUrl}/`,
        steps: [{ action: 'click', selector: '#submit-btn' }],
        allowedHosts: ['127.0.0.1'],
      },
      { targetUrl: `${fixture.baseUrl}/`, steps: [] },
      {
        targetUrl: `${fixture.baseUrl}/`,
        steps: [{ action: 'click', selector: '#submit-btn' }],
        options: { perStepTimeoutMs: 999999 },
      },
    ]) {
      const badRes = await fetch(runEndpoint(testApiUrl), {
        method: 'POST',
        headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify(badReq),
      });
      assert.strictEqual(badRes.status, 400);
    }

    for (const unsafeUrl of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://example.com/',
      'http://169.254.169.254/latest/meta-data/',
    ]) {
      const blockedRes = await fetch(runEndpoint(testApiUrl), {
        method: 'POST',
        headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify({
          targetUrl: unsafeUrl,
          steps: [{ action: 'assert_visible', selector: 'body' }],
        }),
      });
      assert.strictEqual(blockedRes.status, 403, `Expected 403 for ${unsafeUrl}`);
    }

    // Redirect bypass to metadata endpoint rejected cleanly (403)
    const redirectRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify({
        targetUrl: `${fixture.baseUrl}/redirect-unauthorized?target=${encodeURIComponent(
          'http://169.254.169.254/latest/meta-data/'
        )}`,
        steps: [{ action: 'assert_visible', selector: 'body' }],
      }),
    });
    assert.strictEqual(redirectRes.status, 403);

    // 4. Successful reproduction run -> real Chromium + persistent evidence storage + temp cleanup
    const happyRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(happyRes.status, 200);
    const happyText = await happyRes.text();
    assert(!happyText.includes('SecretPassword!P82'), 'Sensitive fill value leaked');
    assert(!happyText.includes(evidenceRoot), 'Filesystem evidence root path leaked');
    assert(!happyText.includes(uploadRoot), 'Filesystem upload root path leaked');

    const happyBody = JSON.parse(happyText);
    assert.strictEqual(happyBody.status, 'success');
    assert.strictEqual(happyBody.run.status, 'passed');
    assert.strictEqual(happyBody.run.outcome, 'completed');
    assert.strictEqual(happyBody.run.evidencePersistenceStatus, 'persisted');
    assert.strictEqual(happyBody.run.bugId, bug1.id);
    assert.strictEqual(happyBody.run.stepsTotal, 6);
    assert.strictEqual(happyBody.run.stepsCompleted, 6);
    assert(happyBody.run.advisoryNotice.includes('developer review'));

    const persistedScreenshot = happyBody.run.artifacts.find(
      (a: any) => a.artifactType === 'screenshot'
    );
    const persistedDiagnostics = happyBody.run.artifacts.find(
      (a: any) => a.artifactType === 'diagnostics'
    );
    const persistedSummary = happyBody.run.artifacts.find(
      (a: any) => a.artifactType === 'execution_log'
    );
    assert(persistedScreenshot && persistedScreenshot.storageStatus === 'persisted');
    assert(persistedDiagnostics && persistedDiagnostics.storageStatus === 'persisted');
    assert(persistedSummary && persistedSummary.storageStatus === 'persisted');
    assert(persistedScreenshot.attachmentId && persistedScreenshot.checksumSha256?.length === 64);
    assert.strictEqual(
      persistedScreenshot.downloadPath,
      `/api/bugs/${bug1.id}/attachments/${persistedScreenshot.attachmentId}`
    );

    const persistedDbRows = await pool.query<{
      id: string;
      workspace_id: string;
      uploaded_by: string;
      mime_type: string;
      checksum_sha256: string;
      storage_provider: string;
    }>(
      `SELECT id, workspace_id, uploaded_by, mime_type, checksum_sha256, storage_provider
       FROM bug_attachments
       WHERE bug_report_id = $1
       ORDER BY created_at ASC`,
      [bug1.id]
    );
    assert(persistedDbRows.rows.length >= 3);
    const persistedIds = new Set(persistedDbRows.rows.map((r) => r.id));
    assert(persistedIds.has(persistedScreenshot.attachmentId));
    assert(persistedIds.has(persistedDiagnostics.attachmentId));
    assert(persistedIds.has(persistedSummary.attachmentId));
    for (const row of persistedDbRows.rows) {
      assert.strictEqual(row.workspace_id, ws1.id);
      assert.strictEqual(row.uploaded_by, contributor.user.id);
      assert.strictEqual(row.storage_provider, 'local');
      assert.match(row.checksum_sha256, /^[a-f0-9]{64}$/);
    }

    const activityRes = await pool.query<{ event_type: string }>(
      `SELECT event_type FROM bug_activity_events
       WHERE bug_report_id = $1 AND event_type = 'attachment_added'`,
      [bug1.id]
    );
    assert(activityRes.rows.length >= 3, 'Expected attachment_added activity events');
    assert.strictEqual(await countFilesRecursive(evidenceRoot), 0, 'Temp evidence files leaked');

    // 4b. Trace (.zip) stays ephemeral_only while PNG/JSON persist & retrieve securely
    const traceRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify({
        ...validHappyBody,
        options: { captureTrace: true, captureFinalScreenshot: true },
      }),
    });
    assert.strictEqual(traceRes.status, 200);
    const traceBody = await traceRes.json();
    assert.strictEqual(traceBody.run.evidencePersistenceStatus, 'persisted');
    const traceArtifact = traceBody.run.artifacts.find((a: any) => a.artifactType === 'trace');
    assert(traceArtifact);
    assert.strictEqual(traceArtifact.storageStatus, 'ephemeral_only');
    assert.strictEqual(traceArtifact.attachmentId, null);
    assert.strictEqual(traceArtifact.downloadPath, null);
    assert.strictEqual(await countFilesRecursive(evidenceRoot), 0, 'Trace temp file leaked');

    // 4c. Retrieval via existing attachment listing & download endpoints + authorization isolation
    const listAttachmentsRes = await fetch(
      `${testApiUrl}/api/bugs/${bug1.id}/attachments`,
      {
        headers: headersFor(contributor, { withCsrf: false, workspaceId: ws1.id }),
      }
    );
    assert.strictEqual(listAttachmentsRes.status, 200);
    const listAttachmentsBody = await listAttachmentsRes.json();
    assert(
      listAttachmentsBody.attachments.some(
        (a: any) => a.id === persistedScreenshot.attachmentId
      )
    );

    const downloadShotRes = await fetch(
      `${testApiUrl}${persistedScreenshot.downloadPath}`,
      {
        headers: headersFor(contributor, { withCsrf: false, workspaceId: ws1.id }),
      }
    );
    assert.strictEqual(downloadShotRes.status, 200);
    assert.strictEqual(downloadShotRes.headers.get('x-content-type-options'), 'nosniff');
    assert.strictEqual(downloadShotRes.headers.get('content-type'), 'image/png');
    const shotBytes = Buffer.from(await downloadShotRes.arrayBuffer());
    assert.strictEqual(
      crypto.createHash('sha256').update(shotBytes).digest('hex'),
      persistedScreenshot.checksumSha256
    );
    assert(shotBytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));

    const downloadSummaryRes = await fetch(
      `${testApiUrl}${persistedSummary.downloadPath}`,
      {
        headers: headersFor(contributor, { withCsrf: false, workspaceId: ws1.id }),
      }
    );
    assert.strictEqual(downloadSummaryRes.status, 200);
    assert.strictEqual(downloadSummaryRes.headers.get('content-type'), 'application/json');
    const summaryText = await downloadSummaryRes.text();
    assert(!summaryText.includes('SecretPassword!P82'));
    assert(!summaryText.includes(uploadRoot));
    assert(!summaryText.includes(evidenceRoot));
    const summaryJson = JSON.parse(summaryText);
    assert.strictEqual(summaryJson.runId, happyBody.run.runId);
    assert(!JSON.stringify(summaryJson).includes('storageKey'));

    const unauthDownloadRes = await fetch(
      `${testApiUrl}${persistedScreenshot.downloadPath}`
    );
    assert.strictEqual(unauthDownloadRes.status, 401);

    const outsiderDownloadRes = await fetch(
      `${testApiUrl}${persistedScreenshot.downloadPath}`,
      {
        headers: headersFor(outsider, { withCsrf: false }),
      }
    );
    assert(outsiderDownloadRes.status === 403 || outsiderDownloadRes.status === 404);

    const crossProjectDownloadRes = await fetch(
      `${testApiUrl}${persistedScreenshot.downloadPath}`,
      {
        headers: headersFor(unassigned, { withCsrf: false, workspaceId: ws1.id }),
      }
    );
    assert.strictEqual(crossProjectDownloadRes.status, 403);

    const crossBugDownloadRes = await fetch(
      `${testApiUrl}/api/bugs/${bug2.id}/attachments/${persistedScreenshot.attachmentId}`,
      {
        headers: headersFor(owner, { withCsrf: false, workspaceId: ws1.id }),
      }
    );
    assert.strictEqual(crossBugDownloadRes.status, 404);

    // 5. Assertion failure still persists captured failure evidence
    const countBeforeFailedAssert = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM bug_attachments WHERE bug_report_id = $1`,
      [bug1.id]
    );
    const failedAssertRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify({
        targetUrl: `${fixture.baseUrl}/`,
        steps: [
          { action: 'assert_text', selector: '#status-banner', expectedText: 'NON_EXISTENT' },
        ],
      }),
    });
    assert.strictEqual(failedAssertRes.status, 200);
    const failedAssertBody = await failedAssertRes.json();
    assert.strictEqual(failedAssertBody.run.status, 'failed');
    assert.strictEqual(failedAssertBody.run.outcome, 'assertion_failed');
    assert.strictEqual(failedAssertBody.run.evidencePersistenceStatus, 'persisted');
    assert(failedAssertBody.run.failedStep);
    const countAfterFailedAssert = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM bug_attachments WHERE bug_report_id = $1`,
      [bug1.id]
    );
    assert(
      Number(countAfterFailedAssert.rows[0].cnt) >
        Number(countBeforeFailedAssert.rows[0].cnt)
    );

    // 6. Timeout handling persists available sanitized diagnostics & cleans up temp files
    const timeoutRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify({
        targetUrl: `${fixture.baseUrl}/slow-element`,
        steps: [{ action: 'wait_for_visible', selector: '#delayed-ready' }],
        options: { perStepTimeoutMs: 350, maxExecutionMs: 700 },
      }),
    });
    assert.strictEqual(timeoutRes.status, 200);
    const timeoutBody = await timeoutRes.json();
    assert.strictEqual(timeoutBody.run.status, 'timed_out');
    assert.strictEqual(timeoutBody.run.outcome, 'timed_out');
    assert.strictEqual(timeoutBody.run.evidencePersistenceStatus, 'persisted');
    assert.strictEqual(await countFilesRecursive(evidenceRoot), 0);

    // 7. Diagnostics redaction check persisted inside JSON attachment (/js-error)
    const diagRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify({
        targetUrl: `${fixture.baseUrl}/js-error`,
        steps: [{ action: 'wait_for_visible', selector: '#never-appears' }],
        options: { perStepTimeoutMs: 250, maxExecutionMs: 600 },
      }),
    });
    assert.strictEqual(diagRes.status, 200);
    const diagText = await diagRes.text();
    assert(!diagText.includes('leaky_secret_value'));
    assert(!diagText.includes('eyJhbGciOiJIUzI1NiJ9'));
    const diagBody = JSON.parse(diagText);
    const diagJsonArtifact = diagBody.run.artifacts.find(
      (a: any) => a.artifactType === 'diagnostics' && a.storageStatus === 'persisted'
    );
    assert(diagJsonArtifact?.downloadPath);
    const downloadedDiagRes = await fetch(
      `${testApiUrl}${diagJsonArtifact.downloadPath}`,
      {
        headers: headersFor(contributor, { withCsrf: false, workspaceId: ws1.id }),
      }
    );
    assert.strictEqual(downloadedDiagRes.status, 200);
    const downloadedDiagText = await downloadedDiagRes.text();
    assert(!downloadedDiagText.includes('leaky_secret_value'));
    assert(!downloadedDiagText.includes('eyJhbGciOiJIUzI1NiJ9'));

    // 8. Per-user concurrency cap -> 429 on overlapping run, then releases slot
    const slowBody = {
      targetUrl: `${fixture.baseUrl}/slow-element`,
      steps: [{ action: 'wait_for_visible', selector: '#delayed-ready' }],
      options: { perStepTimeoutMs: 900, maxExecutionMs: 1200 },
    };
    const firstSlowPromise = fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(slowBody),
    });

    await new Promise((r) => setTimeout(r, 120));
    const concurrentSecondRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(slowBody),
    });
    assert.strictEqual(concurrentSecondRes.status, 429);

    const firstSlowRes = await firstSlowPromise;
    assert.strictEqual(firstSlowRes.status, 200);
    assert.strictEqual(sharedAutomationConcurrencyGate.getActiveCounts().global, 0);

    // 9. Blocked run & client disconnect do NOT persist evidence & wipe temp files
    const blockedCountBefore = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM bug_attachments WHERE bug_report_id = $1`,
      [bug1.id]
    );
    const blockedNavRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify({
        targetUrl: `${fixture.baseUrl}/redirect-unauthorized?target=${encodeURIComponent(
          'http://169.254.169.254/latest/meta-data/'
        )}`,
        steps: [{ action: 'assert_visible', selector: 'body' }],
      }),
    });
    assert.strictEqual(blockedNavRes.status, 403);
    const blockedCountAfter = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM bug_attachments WHERE bug_report_id = $1`,
      [bug1.id]
    );
    assert.strictEqual(blockedCountAfter.rows[0].cnt, blockedCountBefore.rows[0].cnt);
    assert.strictEqual(await countFilesRecursive(evidenceRoot), 0);

    const disconnectCountBefore = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM bug_attachments WHERE bug_report_id = $1`,
      [bug1.id]
    );
    const clientAbort = new AbortController();
    const disconnectedPromise = fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify({
        targetUrl: `${fixture.baseUrl}/slow-element`,
        steps: [{ action: 'wait_for_visible', selector: '#delayed-ready' }],
        options: { perStepTimeoutMs: 3500, maxExecutionMs: 4000 },
      }),
      signal: clientAbort.signal,
    }).catch((err) => err);

    await new Promise((r) => setTimeout(r, 250));
    clientAbort.abort();
    await disconnectedPromise;

    const releaseDeadline = Date.now() + 8000;
    while (
      sharedAutomationConcurrencyGate.getActiveCounts().global > 0 &&
      Date.now() < releaseDeadline
    ) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.strictEqual(sharedAutomationConcurrencyGate.getActiveCounts().global, 0);
    const disconnectCountAfter = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM bug_attachments WHERE bug_report_id = $1`,
      [bug1.id]
    );
    assert.strictEqual(
      disconnectCountAfter.rows[0].cnt,
      disconnectCountBefore.rows[0].cnt,
      'Disconnected run must not persist attachments'
    );
    assert.strictEqual(await countFilesRecursive(evidenceRoot), 0);

    // 10. File validation (.json, spoofing rejection, oversized rejection)
    const validJsonMeta = inspectAndValidateEvidenceBuffer(
      Buffer.from(JSON.stringify({ ok: true }), 'utf8'),
      'repro-summary.json',
      'application/json'
    );
    assert.strictEqual(validJsonMeta.canonicalMimeType, 'application/json');

    assert.throws(
      () =>
        inspectAndValidateEvidenceBuffer(
          Buffer.from([0x4d, 0x5a, 0x90, 0x00]),
          'payload.json',
          'application/json'
        ),
      /Binary or non-UTF8/i
    );
    assert.throws(
      () =>
        inspectAndValidateEvidenceBuffer(
          Buffer.from('{not-json', 'utf8'),
          'broken.json',
          'application/json'
        ),
      /not valid UTF-8 JSON/i
    );
    assert.throws(
      () =>
        inspectAndValidateEvidenceBuffer(
          Buffer.from('<html><script>alert(1)</script></html>', 'utf8'),
          'evil.html',
          'text/html'
        ),
      /Unsupported file extension/i
    );
    assert.throws(
      () =>
        inspectAndValidateEvidenceBuffer(
          Buffer.from('not-actually-png', 'utf8'),
          'fake.png',
          'image/png'
        ),
      /not a valid PNG image/i
    );

    // 11. Oversized partial failure leaves zero orphaned oversized blobs & reports partial_failure
    const uploadFilesBeforeOversize = await countFilesRecursive(uploadRoot);
    process.env.UPLOAD_MAX_BYTES = '4500';
    let oversizeBody: any;
    try {
      const oversizeRes = await fetch(runEndpoint(testApiUrl), {
        method: 'POST',
        headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify({
          targetUrl: `${fixture.baseUrl}/`,
          steps: [{ action: 'assert_visible', selector: '#status-banner' }],
          options: { captureFinalScreenshot: true },
        }),
      });
      assert.strictEqual(oversizeRes.status, 200);
      oversizeBody = await oversizeRes.json();
    } finally {
      if (originalMaxUploadBytes === undefined) delete process.env.UPLOAD_MAX_BYTES;
      else process.env.UPLOAD_MAX_BYTES = originalMaxUploadBytes;
    }
    assert.strictEqual(oversizeBody.run.evidencePersistenceStatus, 'partial_failure');
    const failedShot = oversizeBody.run.artifacts.find(
      (a: any) => a.artifactType === 'screenshot'
    );
    const okDiag = oversizeBody.run.artifacts.find(
      (a: any) => a.artifactType === 'diagnostics'
    );
    assert.strictEqual(failedShot.storageStatus, 'failed');
    assert(failedShot.error?.includes('exceeds maximum allowed size'));
    assert.strictEqual(okDiag.storageStatus, 'persisted');
    // Only the 2 JSON files should have been written to uploadRoot (failed PNG was never saved)
    assert.strictEqual(await countFilesRecursive(uploadRoot), uploadFilesBeforeOversize + 2);

    // 12. DB insert failure cleans up already-written storage blob (atomic rollback)
    const rollbackStorage = new LocalAttachmentStorageProvider(rollbackUploadRoot);
    let rollbackFailed = false;
    try {
      await uploadBugAttachment(
        bug1.id,
        ws1.id,
        proj1.id,
        '00000000-0000-4000-8000-000000000999', // invalid uploader UUID -> FK error after save
        {
          buffer: Buffer.from(JSON.stringify({ rollbackTest: true }), 'utf8'),
          originalname: 'rollback.json',
          mimetype: 'application/json',
        },
        rollbackStorage
      );
    } catch {
      rollbackFailed = true;
    }
    assert(rollbackFailed, 'Expected DB FK error on invalid uploaderUserId');
    assert.strictEqual(
      await countFilesRecursive(rollbackUploadRoot),
      0,
      'Rollback must delete saved blob when PostgreSQL insert fails'
    );

    const isolatedFailResult = await persistReproductionEvidence({
      runId: 'rollback-run',
      bugId: bug1.id,
      workspaceId: ws1.id,
      projectId: proj1.id,
      uploaderUserId: contributor.user.id,
      recordedArtifacts: [
        {
          artifactType: 'diagnostics',
          fileName: 'diag.json',
          contentType: 'application/json',
          buffer: Buffer.from('{"ok":true}', 'utf8'),
        },
      ],
      sanitizedSummaryPayload: { ok: true },
      storageProvider: rollbackStorage,
      attachmentPersister: async () => {
        throw new Error('Simulated persistence failure');
      },
    });
    assert.strictEqual(isolatedFailResult.persistenceStatus, 'failed');
    assert.strictEqual(isolatedFailResult.artifacts[0].storageStatus, 'failed');

    // 13. Deleting persisted attachment removes both PostgreSQL row and local storage file
    // Outsider cannot delete attachment either
    const unauthDeleteRes = await fetch(
      `${testApiUrl}${persistedScreenshot.downloadPath}`,
      {
        method: 'DELETE',
        headers: headersFor(outsider, { withCsrf: true }),
      }
    );
    assert(unauthDeleteRes.status === 403 || unauthDeleteRes.status === 404);

    const uploadFilesBeforeDelete = await countFilesRecursive(uploadRoot);
    const deleteRes = await fetch(
      `${testApiUrl}${persistedScreenshot.downloadPath}`,
      {
        method: 'DELETE',
        headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      }
    );
    assert.strictEqual(deleteRes.status, 200);
    const deletedRowCheck = await pool.query(
      `SELECT id FROM bug_attachments WHERE id = $1`,
      [persistedScreenshot.attachmentId]
    );
    assert.strictEqual(deletedRowCheck.rows.length, 0);
    assert.strictEqual(await countFilesRecursive(uploadRoot), uploadFilesBeforeDelete - 1);

    // 14. Global concurrency limit (2 concurrent runs allowed across users; 3rd distinct user -> 429)
    const thirdWriter = await registerUser(
      {
        email: `p85-writer3-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Phase85 Writer 3',
      },
      {},
      pool
    );
    createdUserIds.push(thirdWriter.user.id);
    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', NOW())`,
      [ws1.id, thirdWriter.user.id]
    );
    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor')`,
      [ws1.id, proj1.id, thirdWriter.user.id]
    );

    const globalSlowBody = {
      targetUrl: `${fixture.baseUrl}/slow-element`,
      steps: [{ action: 'wait_for_visible', selector: '#delayed-ready' }],
      options: { perStepTimeoutMs: 3500, maxExecutionMs: 4000 },
    };
    const [g1Promise, g2Promise] = [
      fetch(runEndpoint(testApiUrl), {
        method: 'POST',
        headers: headersFor(owner, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify(globalSlowBody),
      }),
      fetch(runEndpoint(testApiUrl), {
        method: 'POST',
        headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify(globalSlowBody),
      }),
    ];
    const acquireDeadline = Date.now() + 3000;
    while (
      sharedAutomationConcurrencyGate.getActiveCounts().global < 2 &&
      Date.now() < acquireDeadline
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.strictEqual(sharedAutomationConcurrencyGate.getActiveCounts().global, 2);
    const g3Res = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(thirdWriter, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(globalSlowBody),
    });
    assert.strictEqual(g3Res.status, 429);
    const [g1Res, g2Res] = await Promise.all([g1Promise, g2Promise]);
    assert.strictEqual(g1Res.status, 200);
    assert.strictEqual(g2Res.status, 200);
    assert.strictEqual(sharedAutomationConcurrencyGate.getActiveCounts().global, 0);

    // 15. Malformed JSON (400), oversized JSON payload (>100kb -> 413), revoked session (401), archived project (404)
    const malformedRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: '{"broken_json": ',
    });
    assert.strictEqual(malformedRes.status, 400);

    const oversizedPayload = JSON.stringify({
      targetUrl: `${fixture.baseUrl}/`,
      steps: [
        {
          action: 'fill',
          selector: '#username',
          value: 'x'.repeat(110 * 1024),
        },
      ],
    });
    const oversizedReqRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true, workspaceId: ws1.id }),
      body: oversizedPayload,
    });
    assert.strictEqual(oversizedReqRes.status, 413);

    const logoutRes = await fetch(`${testApiUrl}/api/auth/logout`, {
      method: 'POST',
      headers: headersFor(thirdWriter, { withCsrf: true }),
    });
    assert.strictEqual(logoutRes.status, 200);
    const revokedAccessRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(thirdWriter, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(revokedAccessRes.status, 401);

    await pool.query(`UPDATE projects SET archived_at = NOW() WHERE id = $1`, [proj1.id]);
    const archivedProjRes = await fetch(runEndpoint(testApiUrl), {
      method: 'POST',
      headers: headersFor(owner, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validHappyBody),
    });
    assert.strictEqual(archivedProjRes.status, 404);

    console.log('ALL_BUG_REPRODUCTION_API_PHASE_8_2_AND_8_3_TESTS_PASSED');
  } finally {
    await new Promise<void>((resolve) => testServer.close(() => resolve()));
    await new Promise<void>((resolve) => prodServer.close(() => resolve()));
    await fixture.close();
    await fs.promises.rm(evidenceRoot, { recursive: true, force: true }).catch(() => undefined);
    await fs.promises.rm(uploadRoot, { recursive: true, force: true }).catch(() => undefined);
    await fs.promises.rm(rollbackUploadRoot, { recursive: true, force: true }).catch(() => undefined);

    if (createdWorkspaceIds.length > 0) {
      await pool.query(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [
        createdWorkspaceIds,
      ]);
    }
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
        createdUserIds,
      ]);
    }
    await closeDbPool();

    if (originalJwtSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalMaxUploadBytes === undefined) delete process.env.UPLOAD_MAX_BYTES;
    else process.env.UPLOAD_MAX_BYTES = originalMaxUploadBytes;
  }
};

run().catch((err) => {
  console.error('testBugReproductionRuns failed:', err);
  process.exit(1);
});
