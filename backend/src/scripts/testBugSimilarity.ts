import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { env } from '../config/env';
import { CSRF_COOKIE_NAME } from '../controllers/auth.controller';
import { registerUser } from '../services/auth.service';
import { createBugReport } from '../services/bug.service';
import { findSimilarBugsInProject } from '../services/bugSimilarity.service';
import { searchSimilarBugsInMlService } from '../services/mlClient.service';
import { createProject } from '../services/project.service';
import { createWorkspace } from '../services/workspace.service';

interface MockMlCapture {
  headers: http.IncomingHttpHeaders;
  body: any;
}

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

  // Ephemeral mock FastAPI ML server for deterministic Node integration testing
  const sharedApiKey = `mock-ml-secret-${crypto.randomBytes(16).toString('hex')}`;
  let mockMode:
    | 'normal'
    | 'timeout'
    | 'bad_json'
    | 'bad_schema'
    | 'unauthorized'
    | 'server_error' = 'normal';
  const captures: MockMlCapture[] = [];

  const mockMlServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const parsedBody = rawBody ? JSON.parse(rawBody) : {};
      captures.push({ headers: req.headers, body: parsedBody });

      if (mockMode === 'timeout') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                status: 'success',
                matches: [],
                evaluated_candidates: 0,
                total_matches: 0,
              })
            );
          }
        }, 400);
        return;
      }

      if (mockMode === 'bad_json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{invalid-json');
        return;
      }

      if (mockMode === 'bad_schema') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'success', matches: 'not-an-array' }));
        return;
      }

      if (mockMode === 'unauthorized') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', code: 'HTTP_401', message: 'Denied' }));
        return;
      }

      if (mockMode === 'server_error') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', code: 'HTTP_500', message: 'Boom' }));
        return;
      }

      const providedKey = req.headers['x-ml-api-key'];
      if (providedKey !== sharedApiKey) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error', code: 'HTTP_401', message: 'Unauthorized' }));
        return;
      }

      const candidates = Array.isArray(parsedBody.candidates) ? parsedBody.candidates : [];
      const matches = candidates
        .map((c: { bug_id: string; description: string }, idx: number) => ({
          bug_id: c.bug_id,
          score: c.description.toLowerCase().includes('refresh')
            ? Math.max(0.1, 0.92 - idx * 0.05)
            : 0.15,
        }))
        .sort((a: any, b: any) => b.score - a.score)
        .slice(0, parsedBody.top_k ?? 5);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'success',
          matches,
          evaluated_candidates: candidates.length,
          total_matches: matches.length,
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

  const headersFor = (
    user: { accessToken: string; csrfToken: string },
    opts: { withCsrf?: boolean; workspaceId?: string } = {}
  ): Record<string, string> => {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${user.accessToken}`,
    };
    if (opts.workspaceId) h['X-Workspace-Id'] = opts.workspaceId;
    if (opts.withCsrf) {
      h.Origin = env.corsOrigin;
      h.Cookie = `${CSRF_COOKIE_NAME}=${user.csrfToken}`;
      h['X-CSRF-Token'] = user.csrfToken;
    }
    return h;
  };

  try {
    const owner = await registerUser(
      {
        email: `ml-owner-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'ML Owner',
      },
      {},
      pool
    );
    const member = await registerUser(
      {
        email: `ml-member-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'ML Member',
      },
      {},
      pool
    );
    const unassigned = await registerUser(
      {
        email: `ml-unassigned-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'ML Unassigned',
      },
      {},
      pool
    );
    const outsider = await registerUser(
      {
        email: `ml-outsider-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'ML Outsider',
      },
      {},
      pool
    );
    createdUserIds.push(
      owner.user.id,
      member.user.id,
      unassigned.user.id,
      outsider.user.id
    );

    const ws1 = await createWorkspace(
      owner.user.id,
      { name: `ML WS 1 ${suffix}`, region: 'us-east-1' },
      pool
    );
    const ws2 = await createWorkspace(
      outsider.user.id,
      { name: `ML WS 2 ${suffix}`, region: 'eu-west-1' },
      pool
    );
    createdWorkspaceIds.push(ws1.id, ws2.id);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'active', NOW()),
              ($1, $3, 'member', 'active', NOW())`,
      [ws1.id, member.user.id, unassigned.user.id]
    );

    const proj1 = await createProject(ws1.id, owner.user.id, 'owner', {
      name: `Proj One ${suffix}`,
      issuePrefix: `P1${suffix.slice(0, 2).toUpperCase()}`,
      environment: 'production',
      healthStatus: 'healthy',
    });
    const proj2 = await createProject(ws1.id, owner.user.id, 'owner', {
      name: `Proj Two ${suffix}`,
      issuePrefix: `P2${suffix.slice(0, 2).toUpperCase()}`,
      environment: 'production',
      healthStatus: 'healthy',
    });
    const emptyProj = await createProject(ws1.id, owner.user.id, 'owner', {
      name: `Empty Proj ${suffix}`,
      issuePrefix: `EP${suffix.slice(0, 2).toUpperCase()}`,
      environment: 'staging',
      healthStatus: 'healthy',
    });

    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor')`,
      [ws1.id, proj1.id, member.user.id]
    );

    const p1Bug1 = await createBugReport(proj1.id, ws1.id, owner.user.id, {
      title: 'Token refresh fails with HTTP 401',
      description: 'Concurrent calls race during refresh token rotation',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });
    const p1Bug2 = await createBugReport(proj1.id, ws1.id, member.user.id, {
      title: 'Sidebar alignment jitter on tablet',
      description: 'Minor CSS alignment issue at 768px breakpoint',
      severity: 'low',
      priority: 'low',
      reproductionSteps: [],
    });
    const p1BugDeleted = await createBugReport(proj1.id, ws1.id, owner.user.id, {
      title: 'Soft deleted refresh token crash',
      description: 'Should never be sent to ML service',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });
    await pool.query(`UPDATE bug_reports SET deleted_at = NOW() WHERE id = $1`, [
      p1BugDeleted.id,
    ]);

    const p2Bug = await createBugReport(proj2.id, ws1.id, owner.user.id, {
      title: 'Project 2 isolated refresh bug',
      description: 'Must never appear in Project 1 candidates',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });

    // 1. Unauthenticated request rejected -> 401
    const unauthRes = await fetch(
      `${apiUrl}/api/projects/${proj1.id}/bugs/similarity`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Login refresh error' }),
      }
    );
    assert.strictEqual(unauthRes.status, 401);

    // 2. Unassigned & outsider users rejected -> 403/404
    const unassignedRes = await fetch(
      `${apiUrl}/api/projects/${proj1.id}/bugs/similarity`,
      {
        method: 'POST',
        headers: headersFor(unassigned, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify({ title: 'Login refresh error' }),
      }
    );
    assert.strictEqual(unassignedRes.status, 403);

    const outsiderRes = await fetch(
      `${apiUrl}/api/projects/${proj1.id}/bugs/similarity`,
      {
        method: 'POST',
        headers: headersFor(outsider, { withCsrf: true }),
        body: JSON.stringify({ title: 'Login refresh error' }),
      }
    );
    assert(outsiderRes.status === 403 || outsiderRes.status === 404);

    // 3. Client cannot submit arbitrary candidates array -> 400
    const spoofCandidatesRes = await fetch(
      `${apiUrl}/api/projects/${proj1.id}/bugs/similarity`,
      {
        method: 'POST',
        headers: headersFor(member, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify({
          title: 'Login refresh error',
          candidates: [{ bug_id: p2Bug.id, description: 'forged' }],
        }),
      }
    );
    assert.strictEqual(spoofCandidatesRes.status, 400);

    // 4. Empty project returns 0 evaluated candidates cleanly without calling ML
    const capturesBeforeEmpty = captures.length;
    const emptyProjRes = await fetch(
      `${apiUrl}/api/projects/${emptyProj.id}/bugs/similarity`,
      {
        method: 'POST',
        headers: headersFor(owner, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify({ title: 'Refresh token fails' }),
      }
    );
    assert.strictEqual(emptyProjRes.status, 200);
    const emptyProjBody = await emptyProjRes.json();
    assert.deepStrictEqual(emptyProjBody, {
      status: 'success',
      matches: [],
      evaluatedCandidates: 0,
      totalMatches: 0,
    });
    assert.strictEqual(captures.length, capturesBeforeEmpty);

    // 5. Authorized member comparison: project-scoped DB candidates only + API key forwarded
    const validRes = await fetch(
      `${apiUrl}/api/projects/${proj1.id}/bugs/similarity`,
      {
        method: 'POST',
        headers: headersFor(member, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify({
          title: 'Refresh error HTTP 401',
          description: 'Refresh rotation fails concurrently',
          excludeBugId: p1Bug2.id,
          topK: 5,
          minSimilarity: 0.1,
        }),
      }
    );
    assert.strictEqual(validRes.status, 200);
    const validBody = await validRes.json();
    assert.strictEqual(validBody.status, 'success');
    assert.strictEqual(validBody.evaluatedCandidates, 1);
    assert.strictEqual(validBody.totalMatches, 1);
    assert.strictEqual(validBody.matches[0].bugId, p1Bug1.id);
    assert.strictEqual(validBody.matches[0].issueKey, p1Bug1.issueKey);
    assert.strictEqual(validBody.matches[0].title, p1Bug1.title);
    assert.strictEqual(validBody.matches[0].score, 0.92);

    const lastCapture = captures[captures.length - 1];
    assert.strictEqual(lastCapture.headers['x-ml-api-key'], sharedApiKey);
    const sentCandidateIds = lastCapture.body.candidates.map((c: any) => c.bug_id);
    assert.deepStrictEqual(sentCandidateIds, [p1Bug1.id]);
    assert(!sentCandidateIds.includes(p1Bug2.id), 'excludeBugId must exclude target bug');
    assert(!sentCandidateIds.includes(p1BugDeleted.id), 'soft-deleted bug must be excluded');
    assert(!sentCandidateIds.includes(p2Bug.id), 'other project bugs must be excluded');

    // 6. Defensive cross-project filtering inside findSimilarBugsInProject
    const poisonedResult = await findSimilarBugsInProject(
      {
        projectId: proj1.id,
        workspaceId: ws1.id,
        input: {
          title: 'Check poisoned ML ID defense',
          topK: 5,
          minSimilarity: 0,
        },
      },
      async () => ({
        status: 'success',
        matches: [
          { bug_id: p2Bug.id, score: 0.99 },
          { bug_id: p1Bug1.id, score: 0.85 },
        ],
        evaluated_candidates: 2,
        total_matches: 2,
      })
    );
    assert.deepStrictEqual(
      poisonedResult.matches.map((m) => m.bugId),
      [p1Bug1.id]
    );

    // 7. Failure mode handling (no secrets leaked)
    const callSearch = async () =>
      fetch(`${apiUrl}/api/projects/${proj1.id}/bugs/similarity`, {
        method: 'POST',
        headers: headersFor(member, { withCsrf: true, workspaceId: ws1.id }),
        body: JSON.stringify({ title: 'Failure test query' }),
      });

    // Timeout -> 504
    mockMode = 'timeout';
    process.env.ML_SERVICE_TIMEOUT_MS = '80';
    const timeoutRes = await callSearch();
    assert.strictEqual(timeoutRes.status, 504);
    assert(!(await timeoutRes.text()).includes(sharedApiKey));
    process.env.ML_SERVICE_TIMEOUT_MS = '2500';

    // Invalid JSON -> 502
    mockMode = 'bad_json';
    const badJsonRes = await callSearch();
    assert.strictEqual(badJsonRes.status, 502);

    // Invalid schema -> 502
    mockMode = 'bad_schema';
    const badSchemaRes = await callSearch();
    assert.strictEqual(badSchemaRes.status, 502);

    // Unauthorized ML internal key -> 502 without leaking key
    mockMode = 'unauthorized';
    const badAuthRes = await callSearch();
    assert.strictEqual(badAuthRes.status, 502);
    assert(!(await badAuthRes.text()).includes(sharedApiKey));

    // Internal ML 500 -> 502
    mockMode = 'server_error';
    const err500Res = await callSearch();
    assert.strictEqual(err500Res.status, 502);

    // Missing backend ML_SERVICE_API_KEY -> 503
    mockMode = 'normal';
    delete process.env.ML_SERVICE_API_KEY;
    const missingKeyRes = await callSearch();
    assert.strictEqual(missingKeyRes.status, 503);
    process.env.ML_SERVICE_API_KEY = sharedApiKey;

    // Connection refused (closed port) -> 503
    const closedPort = await new Promise<number>((resolve) => {
      const s = http.createServer();
      s.listen(0, '127.0.0.1', () => {
        const port = (s.address() as AddressInfo).port;
        s.close(() => resolve(port));
      });
    });
    process.env.ML_SERVICE_URL = `http://127.0.0.1:${closedPort}`;
    await assert.rejects(
      () =>
        searchSimilarBugsInMlService({
          query_description: 'test connection refused',
          candidates: [{ bug_id: p1Bug1.id, description: 'test' }],
        }),
      (err: any) => err.statusCode === 503
    );

    console.log('ALL_BUG_SIMILARITY_BACKEND_TESTS_PASSED');
  } finally {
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
  console.error('testBugSimilarity failed:', err);
  process.exit(1);
});
