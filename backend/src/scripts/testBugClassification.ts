import assert from 'assert';
import { ChildProcess, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import path from 'path';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { CSRF_COOKIE_NAME } from '../controllers/auth.controller';
import { registerUser } from '../services/auth.service';
import { archiveProject, createProject } from '../services/project.service';
import { createWorkspace } from '../services/workspace.service';
import { classifyBugInMlService } from '../services/mlClient.service';

interface MockMlCapture {
  url: string | undefined;
  headers: http.IncomingHttpHeaders;
  body: any;
}

const findMlPythonExecutable = (repoRoot: string): string => {
  const winPython = path.join(repoRoot, 'ml-service', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winPython)) return winPython;
  const unixPython = path.join(repoRoot, 'ml-service', '.venv', 'bin', 'python');
  if (fs.existsSync(unixPython)) return unixPython;
  throw new Error('ml-service virtual environment Python executable not found.');
};

const findFreePort = (): Promise<number> =>
  new Promise((resolve) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });

const waitForHealth = async (baseUrl: string, timeoutMs = 20000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {
      // ML server starting up
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for FastAPI health check at ${baseUrl}`);
};

const stopChildProcess = (child: ChildProcess | null): Promise<void> =>
  new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
      resolve();
      return;
    }
    child.once('exit', () => resolve());
    child.kill();
    setTimeout(() => resolve(), 3000);
  });

const run = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalMlUrl = process.env.ML_SERVICE_URL;
  const originalMlKey = process.env.ML_SERVICE_API_KEY;
  const originalMlTimeout = process.env.ML_SERVICE_TIMEOUT_MS;

  if (!process.env.JWT_ACCESS_SECRET) {
    process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  }

  const pool = getDbPool();
  assert(pool, 'PostgreSQL pool must be initialized');

  const sharedApiKey = `mock-clf-secret-${crypto.randomBytes(16).toString('hex')}`;
  let mockMode:
    | 'classified'
    | 'uncertain'
    | 'timeout'
    | 'bad_json'
    | 'bad_schema'
    | 'inconsistent_uncertain'
    | 'unauthorized'
    | 'init_503'
    | 'server_500' = 'classified';
  const captures: MockMlCapture[] = [];

  const mockMlServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const parsedBody = rawBody ? JSON.parse(rawBody) : {};
      captures.push({ url: req.url, headers: req.headers, body: parsedBody });

      if (mockMode === 'timeout') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'classified' }));
          }
        }, 450);
        return;
      }

      if (mockMode === 'bad_json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{corrupted');
        return;
      }

      if (mockMode === 'bad_schema') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'classified', confidence: 'not-a-number' }));
        return;
      }

      if (mockMode === 'inconsistent_uncertain') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'uncertain',
            predicted_category: 'database_issues',
            top_candidate_category: 'database_issues',
            confidence: 0.14,
            is_uncertain: true,
            uncertainty_reason: 'below_confidence_threshold',
            predictions: [{ category: 'database_issues', confidence: 0.14 }],
          })
        );
        return;
      }

      if (mockMode === 'unauthorized') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', code: 'HTTP_401', message: 'Denied' }));
        return;
      }

      if (mockMode === 'init_503') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'error',
            code: 'HTTP_503',
            message: 'C:/private/model.pkl unavailable',
          })
        );
        return;
      }

      if (mockMode === 'server_500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'error',
            code: 'HTTP_500',
            message: 'Internal traceback leaked',
          })
        );
        return;
      }

      if (req.headers['x-ml-api-key'] !== sharedApiKey) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', code: 'HTTP_401', message: 'Unauthorized' }));
        return;
      }

      const topK = Math.min(Math.max(Number(parsedBody.top_k ?? 3), 1), 9);
      const ranked = [
        { category: 'database_issues', confidence: 0.24 },
        { category: 'api_backend_errors', confidence: 0.14 },
        { category: 'performance_issues', confidence: 0.11 },
        { category: 'authentication_authorization', confidence: 0.09 },
        { category: 'security_issues', confidence: 0.08 },
        { category: 'ui_frontend_issues', confidence: 0.08 },
        { category: 'file_upload_storage', confidence: 0.09 },
        { category: 'realtime_communication', confidence: 0.09 },
        { category: 'other_unclassified', confidence: 0.08 },
      ].slice(0, topK);

      if (mockMode === 'uncertain') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'uncertain',
            predicted_category: null,
            top_candidate_category: 'database_issues',
            confidence: 0.13,
            is_uncertain: true,
            uncertainty_reason: 'below_confidence_threshold',
            predictions: ranked,
            trained_on_synthetic_data: true,
          })
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'classified',
          predicted_category: 'database_issues',
          top_candidate_category: 'database_issues',
          confidence: 0.24,
          is_uncertain: false,
          uncertainty_reason: null,
          predictions: ranked,
          trained_on_synthetic_data: true,
        })
      );
    });
  });

  await new Promise<void>((resolve) => mockMlServer.listen(0, '127.0.0.1', resolve));
  const mockMlPort = (mockMlServer.address() as AddressInfo).port;
  process.env.ML_SERVICE_URL = `http://127.0.0.1:${mockMlPort}`;
  process.env.ML_SERVICE_API_KEY = sharedApiKey;
  process.env.ML_SERVICE_TIMEOUT_MS = '2500';

  const app = createApp();
  const apiServer = http.createServer(app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${(apiServer.address() as AddressInfo).port}`;

  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  let realMlProcess: ChildProcess | null = null;

  const headersFor = (
    user: { accessToken: string; csrfToken: string },
    opts?: { withCsrf?: boolean; workspaceId?: string }
  ): Record<string, string> => {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${user.accessToken}`,
      Origin: 'http://localhost:5173',
    };
    if (opts?.withCsrf) {
      h.Cookie = `${CSRF_COOKIE_NAME}=${user.csrfToken}`;
      h['X-CSRF-Token'] = user.csrfToken;
    }
    if (opts?.workspaceId) {
      h['X-Workspace-Id'] = opts.workspaceId;
    }
    return h;
  };

  try {
    const owner = await registerUser(
      {
        email: `clf-owner-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Classification Owner',
      },
      {},
      pool
    );
    const member = await registerUser(
      {
        email: `clf-member-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Classification Member',
      },
      {},
      pool
    );
    const unassigned = await registerUser(
      {
        email: `clf-unassigned-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Classification Unassigned',
      },
      {},
      pool
    );
    const outsider = await registerUser(
      {
        email: `clf-outsider-${suffix}@example.com`,
        password: 'StrongPassword123!',
        fullName: 'Classification Outsider',
      },
      {},
      pool
    );
    createdUserIds.push(owner.user.id, member.user.id, unassigned.user.id, outsider.user.id);

    const ws1 = await createWorkspace(
      owner.user.id,
      { name: `Clf WS1 ${suffix}`, region: 'us-east-1' },
      pool
    );
    const ws2 = await createWorkspace(
      outsider.user.id,
      { name: `Clf WS2 ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(ws1.id, ws2.id);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', NOW()), ($1, $3, 'member', NOW())`,
      [ws1.id, member.user.id, unassigned.user.id]
    );

    const proj1 = await createProject(ws1.id, owner.user.id, 'owner', {
      name: 'Core Auth',
      issuePrefix: 'CLF',
      environment: 'production',
      healthStatus: 'healthy',
    });
    const projArchived = await createProject(ws1.id, owner.user.id, 'owner', {
      name: 'Archived Proj',
      issuePrefix: 'ARC',
      environment: 'staging',
      healthStatus: 'healthy',
    });
    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor'), ($1, $4, $3, 'contributor')`,
      [ws1.id, proj1.id, member.user.id, projArchived.id]
    );
    await archiveProject(projArchived.id, ws1.id);

    const proj2 = await createProject(ws2.id, outsider.user.id, 'owner', {
      name: 'Other Workspace Proj',
      issuePrefix: 'OTH',
      environment: 'production',
      healthStatus: 'healthy',
    });

    const classifyEndpoint = `${apiUrl}/api/projects/${proj1.id}/bugs/classification`;
    const validPayload = {
      title: 'PostgreSQL 23505 unique key error',
      description: 'Concurrent bug creation fails on bug_reports_proj_num_uq',
      expected_result: 'Sequential issue_number increments cleanly',
      actual_result: 'SQLSTATE 23505 thrown',
      top_k: 5,
    };

    // 1. Missing auth -> 401; missing CSRF or invalid Origin -> 403
    const unauthRes = await fetch(classifyEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validPayload),
    });
    assert.strictEqual(unauthRes.status, 401);

    const missingCsrfRes = await fetch(classifyEndpoint, {
      method: 'POST',
      headers: headersFor(member, { withCsrf: false, workspaceId: ws1.id }),
      body: JSON.stringify(validPayload),
    });
    assert.strictEqual(missingCsrfRes.status, 403);

    const badOriginRes = await fetch(classifyEndpoint, {
      method: 'POST',
      headers: {
        ...headersFor(member, { withCsrf: true, workspaceId: ws1.id }),
        Origin: 'http://evil.example',
      },
      body: JSON.stringify(validPayload),
    });
    assert.strictEqual(badOriginRes.status, 403);

    // 2. Unassigned member & cross-workspace/project outsider & archived project rejected
    const unassignedRes = await fetch(classifyEndpoint, {
      method: 'POST',
      headers: headersFor(unassigned, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validPayload),
    });
    assert.strictEqual(unassignedRes.status, 403);

    const crossProjRes = await fetch(
      `${apiUrl}/api/projects/${proj2.id}/bugs/classification`,
      {
        method: 'POST',
        headers: headersFor(member, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify(validPayload),
      }
    );
    assert(crossProjRes.status === 403 || crossProjRes.status === 404);

    const outsiderRes = await fetch(classifyEndpoint, {
      method: 'POST',
      headers: headersFor(outsider, { withCsrf: true }),
      body: JSON.stringify(validPayload),
    });
    assert(outsiderRes.status === 403 || outsiderRes.status === 404);

    const archivedRes = await fetch(
      `${apiUrl}/api/projects/${projArchived.id}/bugs/classification`,
      {
        method: 'POST',
        headers: headersFor(owner, { withCsrf: true }),
        body: JSON.stringify(validPayload),
      }
    );
    assert.strictEqual(archivedRes.status, 404);

    // 3. Invalid inputs & extra rejected properties -> 400
    const badPayloads = [
      { description: 'Missing title' },
      { title: 'Missing description' },
      { title: '   ', description: 'Valid desc' },
      { title: 'Valid title', description: '' },
      { title: 'Valid title', description: 'Valid desc', top_k: 0 },
      { title: 'Valid title', description: 'Valid desc', top_k: 10 },
      { title: 'Valid title', description: 'Valid desc', top_k: true },
      { title: 'Valid title', description: 'Valid desc', top_k: '3' },
      { title: 'Valid title', description: 'Valid desc', categories: ['custom'] },
      { title: 'Valid title', description: 'Valid desc', training_data: [] },
      { title: 'Valid title', description: 'Valid desc', apiKey: 'spoofed' },
    ];
    for (const bad of badPayloads) {
      const badRes = await fetch(classifyEndpoint, {
        method: 'POST',
        headers: headersFor(member, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify(bad),
      });
      assert.strictEqual(badRes.status, 400, `Expected 400 for payload ${JSON.stringify(bad)}`);
    }

    // 4. Mocked confident classification + verify top_k, headers, no DB persistence, and no API key leakage
    const dbCountBefore = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM bug_reports WHERE project_id = $1`,
      [proj1.id]
    );
    assert.strictEqual(dbCountBefore.rows[0].cnt, '0');

    mockMode = 'classified';
    const confidentRes = await fetch(classifyEndpoint, {
      method: 'POST',
      headers: headersFor(member, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify(validPayload),
    });
    assert.strictEqual(confidentRes.status, 200);
    const confidentText = await confidentRes.text();
    assert(!confidentText.includes(sharedApiKey), 'Internal ML key must never leak in response');
    const confidentBody = JSON.parse(confidentText);
    assert.strictEqual(confidentBody.status, 'success');
    assert.strictEqual(confidentBody.classification.status, 'classified');
    assert.strictEqual(confidentBody.classification.predictedCategory, 'database_issues');
    assert.strictEqual(confidentBody.classification.isUncertain, false);
    assert.strictEqual(confidentBody.classification.predictions.length, 5);
    assert.strictEqual(confidentBody.classification.trainedOnSyntheticData, true);

    const lastCapture = captures[captures.length - 1];
    assert.strictEqual(lastCapture.url, '/api/v1/classification/predict');
    assert.strictEqual(lastCapture.headers['x-ml-api-key'], sharedApiKey);
    assert.strictEqual(lastCapture.body.top_k, 5);

    const dbCountAfter = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM bug_reports WHERE project_id = $1`,
      [proj1.id]
    );
    assert.strictEqual(dbCountAfter.rows[0].cnt, '0', 'Classification must not persist bug rows');

    // 5. Mocked uncertain classification preserves uncertainty cleanly
    mockMode = 'uncertain';
    const uncertainRes = await fetch(classifyEndpoint, {
      method: 'POST',
      headers: headersFor(member, { withCsrf: true, workspaceId: ws1.id }),
      body: JSON.stringify({
        title: 'Something failed',
        description: 'Unknown vague error occurred',
      }),
    });
    assert.strictEqual(uncertainRes.status, 200);
    const uncertainBody = await uncertainRes.json();
    assert.strictEqual(uncertainBody.classification.status, 'uncertain');
    assert.strictEqual(uncertainBody.classification.isUncertain, true);
    assert.strictEqual(uncertainBody.classification.predictedCategory, null);
    assert.strictEqual(
      uncertainBody.classification.uncertaintyReason,
      'below_confidence_threshold'
    );
    assert.strictEqual(uncertainBody.classification.predictions.length, 3);

    // 6. Error mappings (timeout 504, bad JSON/schema 502, unauthorized 502, init 503, Python 500->502, unavailable 503)
    const callClassify = () =>
      fetch(classifyEndpoint, {
        method: 'POST',
        headers: headersFor(member, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify(validPayload),
      });

    process.env.ML_SERVICE_TIMEOUT_MS = '80';
    mockMode = 'timeout';
    const timeoutRes = await callClassify();
    assert.strictEqual(timeoutRes.status, 504);
    process.env.ML_SERVICE_TIMEOUT_MS = '2500';

    for (const badMode of ['bad_json', 'bad_schema', 'inconsistent_uncertain', 'unauthorized', 'server_500'] as const) {
      mockMode = badMode;
      const errRes = await callClassify();
      assert.strictEqual(errRes.status, 502, `Expected 502 for mock mode ${badMode}`);
      const bodyText = await errRes.text();
      assert(!bodyText.includes(sharedApiKey));
      assert(!bodyText.includes('Internal traceback'));
    }

    mockMode = 'init_503';
    const init503Res = await callClassify();
    assert.strictEqual(init503Res.status, 503);
    const init503Text = await init503Res.text();
    assert(!init503Text.includes('C:/private/model.pkl'));

    delete process.env.ML_SERVICE_API_KEY;
    const unconfiguredRes = await callClassify();
    assert.strictEqual(unconfiguredRes.status, 503);
    process.env.ML_SERVICE_API_KEY = sharedApiKey;

    const closedPort = await findFreePort();
    process.env.ML_SERVICE_URL = `http://127.0.0.1:${closedPort}`;
    await assert.rejects(
      () =>
        classifyBugInMlService({
          title: 'Test unavailable',
          description: 'Connection refused check',
          top_k: 3,
        }),
      (err: any) => err.statusCode === 503
    );

    console.log('✓ Mocked backend classification contract & security tests passed.');

    // 7. Live end-to-end integration test against real Python FastAPI classification service
    const repoRoot = path.resolve(__dirname, '../../..');
    const liveMlPort = await findFreePort();
    const liveMlUrl = `http://127.0.0.1:${liveMlPort}`;
    realMlProcess = spawn(
      findMlPythonExecutable(repoRoot),
      ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(liveMlPort)],
      {
        cwd: path.join(repoRoot, 'ml-service'),
        env: {
          ...process.env,
          ML_INTERNAL_API_KEY: sharedApiKey,
          ML_SERVICE_ENV: 'test',
        },
        stdio: 'ignore',
      }
    );
    await waitForHealth(liveMlUrl);
    process.env.ML_SERVICE_URL = liveMlUrl;

    const liveRes = await callClassify();
    assert.strictEqual(liveRes.status, 200);
    const liveBody = await liveRes.json();
    assert.strictEqual(liveBody.status, 'success');
    assert.strictEqual(liveBody.classification.topCandidateCategory, 'database_issues');
    assert.strictEqual(liveBody.classification.predictions.length, 5);
    assert.strictEqual(liveBody.classification.trainedOnSyntheticData, true);
    console.log('✓ Live Express -> FastAPI -> scikit-learn bug classification integration test passed.');

    console.log('ALL_BUG_CLASSIFICATION_BACKEND_TESTS_PASSED');
  } finally {
    await stopChildProcess(realMlProcess);
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockMlServer.close(() => resolve()));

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
    if (originalMlUrl === undefined) delete process.env.ML_SERVICE_URL;
    else process.env.ML_SERVICE_URL = originalMlUrl;
    if (originalMlKey === undefined) delete process.env.ML_SERVICE_API_KEY;
    else process.env.ML_SERVICE_API_KEY = originalMlKey;
    if (originalMlTimeout === undefined) delete process.env.ML_SERVICE_TIMEOUT_MS;
    else process.env.ML_SERVICE_TIMEOUT_MS = originalMlTimeout;
  }
};

run().catch((err) => {
  console.error('testBugClassification failed:', err);
  process.exit(1);
});
