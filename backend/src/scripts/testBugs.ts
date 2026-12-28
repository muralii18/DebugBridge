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
import { createProject } from '../services/project.service';
import { createWorkspace } from '../services/workspace.service';

const runTests = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');

  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run bug tests.');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = env.corsOrigin;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const owner = await registerUser(
      { email: `bug.owner.${suffix}@example.com`, password: 'BugStrong123', fullName: 'Bug Owner' },
      {},
      pool
    );
    const contributor = await registerUser(
      { email: `bug.contrib.${suffix}@example.com`, password: 'BugStrong123', fullName: 'Dev Contributor' },
      {},
      pool
    );
    const triager = await registerUser(
      { email: `bug.triager.${suffix}@example.com`, password: 'BugStrong123', fullName: 'QA Triager' },
      {},
      pool
    );
    const unassignedMember = await registerUser(
      { email: `bug.unassigned.${suffix}@example.com`, password: 'BugStrong123', fullName: 'Unassigned Member' },
      {},
      pool
    );
    const wsViewer = await registerUser(
      { email: `bug.viewer.${suffix}@example.com`, password: 'BugStrong123', fullName: 'WS Viewer' },
      {},
      pool
    );
    const outsider = await registerUser(
      { email: `bug.outsider.${suffix}@example.com`, password: 'BugStrong123', fullName: 'Outsider User' },
      {},
      pool
    );

    createdUserIds.push(
      owner.user.id,
      contributor.user.id,
      triager.user.id,
      unassignedMember.user.id,
      wsViewer.user.id,
      outsider.user.id
    );

    const headersFor = (
      user: typeof owner,
      opts: {
        withCsrf?: boolean;
        workspaceId?: string;
        projectId?: string;
        customOrigin?: string;
      } = {}
    ): Record<string, string> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.accessToken}`,
      };
      if (opts.workspaceId) headers['X-Workspace-Id'] = opts.workspaceId;
      if (opts.projectId) headers['X-Project-Id'] = opts.projectId;
      if (opts.withCsrf) {
        headers.Origin = opts.customOrigin ?? origin;
        headers.Cookie = `${CSRF_COOKIE_NAME}=${user.csrfToken}`;
        headers['X-CSRF-Token'] = user.csrfToken;
      }
      return headers;
    };

    const wsA = await createWorkspace(
      owner.user.id,
      { name: `Bug Workspace A ${suffix}`, region: 'us-east-1' },
      pool
    );
    const wsB = await createWorkspace(
      outsider.user.id,
      { name: `Bug Workspace B ${suffix}`, region: 'eu-west-1' },
      pool
    );
    createdWorkspaceIds.push(wsA.id, wsB.id);

    await pool.query(
      `
      INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
      VALUES
        ($1, $2, 'member', 'active', NOW()),
        ($1, $3, 'member', 'active', NOW()),
        ($1, $4, 'member', 'active', NOW()),
        ($1, $5, 'viewer', 'active', NOW())
      `,
      [wsA.id, contributor.user.id, triager.user.id, unassignedMember.user.id, wsViewer.user.id]
    );

    const proj1 = await createProject(wsA.id, owner.user.id, 'owner', {
      name: 'Checkout API',
      issuePrefix: 'CHK',
      environment: 'production',
      healthStatus: 'healthy',
    });
    const proj2 = await createProject(wsA.id, owner.user.id, 'owner', {
      name: 'Auth Edge',
      issuePrefix: 'AUTH',
      environment: 'production',
      healthStatus: 'healthy',
    });
    const projB = await createProject(wsB.id, outsider.user.id, 'owner', {
      name: 'External Service',
      issuePrefix: 'EXT',
      environment: 'production',
      healthStatus: 'healthy',
    });

    await pool.query(
      `
      INSERT INTO project_members (workspace_id, project_id, user_id, role)
      VALUES
        ($1, $2, $3, 'contributor'),
        ($1, $2, $4, 'triager'),
        ($1, $2, $5, 'viewer')
      `,
      [wsA.id, proj1.id, contributor.user.id, triager.user.id, wsViewer.user.id]
    );

    // 1. Auth, CSRF, Origin, Missing/Invalid Project IDs
    assert.strictEqual((await fetch(`${baseUrl}/api/projects/${proj1.id}/bugs`)).status, 401);
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${proj1.id}/bugs`, {
          method: 'POST',
          headers: headersFor(contributor, { withCsrf: false }),
          body: JSON.stringify({ title: 'No CSRF Bug' }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${proj1.id}/bugs`, {
          method: 'POST',
          headers: headersFor(contributor, { withCsrf: true, customOrigin: 'https://bad.origin.test' }),
          body: JSON.stringify({ title: 'Bad Origin Bug' }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/not-a-uuid/bugs`, {
          headers: headersFor(owner),
        })
      ).status,
      400
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${crypto.randomUUID()}/bugs`, {
          headers: headersFor(owner),
        })
      ).status,
      404
    );

    // 2. Role denials on bug creation (wsViewer, unassignedMember, outsider)
    for (const denied of [wsViewer, unassignedMember, outsider]) {
      const res = await fetch(`${baseUrl}/api/projects/${proj1.id}/bugs`, {
        method: 'POST',
        headers: headersFor(denied, { withCsrf: true }),
        body: JSON.stringify({ title: 'Unauthorized Bug Report' }),
      });
      assert.strictEqual(res.status, 403);
    }

    // 3. Invalid input rejected with 400 and project next_issue_number unchanged
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${proj1.id}/bugs`, {
          method: 'POST',
          headers: headersFor(contributor, { withCsrf: true }),
          body: JSON.stringify({ title: 'ab', severity: 'invalid', priority: 'wrong' }),
        })
      ).status,
      400
    );

    // 4. Successful bug creation + initial repro steps + reporter forced from JWT
    const createBug1Res = await fetch(`${baseUrl}/api/projects/${proj1.id}/bugs`, {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true }),
      body: JSON.stringify({
        title: 'Webhook signature check fails for multi-byte payloads',
        description: 'HMAC verification mismatches when UTF-8 emojis are present.',
        severity: 'critical',
        priority: 'urgent',
        expectedResult: 'Valid HMAC passes verification',
        actualResult: '401 invalid signature returned',
        environment: 'production-us-east',
        moduleName: 'webhooks',
        reproductionSteps: [
          {
            instruction: 'Send POST payload with UTF-8 character',
            expectedResult: 'HTTP 200',
            actualResult: 'HTTP 401',
          },
          {
            instruction: 'Inspect computed HMAC digest in middleware logs',
          },
        ],
      }),
    });
    assert.strictEqual(createBug1Res.status, 201);
    const bug1Data = (await createBug1Res.json()) as {
      bug: {
        id: string;
        issueKey: string;
        issueNumber: number;
        severity: string;
        priority: string;
        status: string;
        expectedResult: string;
        actualResult: string;
        reporter: { id: string } | null;
        reproductionSteps: Array<{ id: string; stepOrder: number; instruction: string }>;
        activityEvents: Array<{ eventType: string }>;
      };
    };
    const bug1 = bug1Data.bug;
    assert.strictEqual(bug1.issueKey, 'CHK-1');
    assert.strictEqual(bug1.issueNumber, 1);
    assert.strictEqual(bug1.severity, 'critical');
    assert.strictEqual(bug1.priority, 'urgent');
    assert.strictEqual(bug1.status, 'open');
    assert.strictEqual(bug1.reporter?.id, contributor.user.id);
    assert.strictEqual(bug1.reproductionSteps.length, 2);
    assert.strictEqual(bug1.reproductionSteps[0].stepOrder, 1);
    assert.strictEqual(bug1.reproductionSteps[1].stepOrder, 2);
    assert.ok(bug1.activityEvents.some((e) => e.eventType === 'bug_created'));

    // 5. Concurrent bug creation produces distinct sequential issue keys
    const [concA, concB] = await Promise.all([
      fetch(`${baseUrl}/api/projects/${proj1.id}/bugs`, {
        method: 'POST',
        headers: headersFor(triager, { withCsrf: true }),
        body: JSON.stringify({
          title: 'Concurrent Timeout Bug A',
          severity: 'high',
          priority: 'medium',
        }),
      }),
      fetch(`${baseUrl}/api/projects/${proj1.id}/bugs`, {
        method: 'POST',
        headers: headersFor(owner, { withCsrf: true }),
        body: JSON.stringify({
          title: 'Concurrent Cache Bug B',
          severity: 'low',
          priority: 'low',
        }),
      }),
    ]);
    assert.strictEqual(concA.status, 201);
    assert.strictEqual(concB.status, 201);
    const bug2 = ((await concA.json()) as { bug: typeof bug1 }).bug;
    const bug3 = ((await concB.json()) as { bug: typeof bug1 }).bug;
    assert.notStrictEqual(bug2.issueKey, bug3.issueKey);
    assert.deepStrictEqual([bug2.issueNumber, bug3.issueNumber].sort(), [2, 3]);

    // Transaction rollback proof: creating bug against archived/missing project does not leak issue_number
    let rollbackTriggered = false;
    try {
      await createBugReport(crypto.randomUUID(), wsA.id, owner.user.id, {
        title: 'Rollback test bug',
        severity: 'medium',
        priority: 'medium',
        reproductionSteps: [],
      });
    } catch {
      rollbackTriggered = true;
    }
    assert.ok(rollbackTriggered);

    // Create a soft-deleted bug and a bug in proj2/projB to test isolation & exclusion
    const deletedInsert = await pool.query<{ id: string }>(
      `
      INSERT INTO bug_reports (
        workspace_id, project_id, issue_number, issue_key, title, reporter_id, deleted_at
      )
      VALUES ($1, $2, 999, 'CHK-999', 'Soft Deleted Ghost Bug', $3, NOW())
      RETURNING id
      `,
      [wsA.id, proj1.id, owner.user.id]
    );
    const deletedBugId = deletedInsert.rows[0].id;

    const proj2Bug = await createBugReport(proj2.id, wsA.id, owner.user.id, {
      title: 'Auth Edge Token Parsing Bug',
      severity: 'medium',
      priority: 'high',
      reproductionSteps: [],
    });

    // 6. Listing, filtering, searching, pagination & soft-delete exclusion
    const listAllRes = await fetch(`${baseUrl}/api/projects/${proj1.id}/bugs?limit=2&page=1`, {
      headers: headersFor(wsViewer),
    });
    assert.strictEqual(listAllRes.status, 200);
    const listAll = (await listAllRes.json()) as {
      bugs: Array<{ id: string; issueKey: string }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    };
    assert.strictEqual(listAll.pagination.total, 3);
    assert.strictEqual(listAll.pagination.totalPages, 2);
    assert.strictEqual(listAll.bugs.length, 2);
    assert.ok(!listAll.bugs.some((b) => b.id === deletedBugId || b.id === proj2Bug.id));

    const filterRes = await fetch(
      `${baseUrl}/api/projects/${proj1.id}/bugs?severity=critical&priority=urgent&search=CHK-1`,
      { headers: headersFor(contributor) }
    );
    assert.strictEqual(filterRes.status, 200);
    const filtered = (await filterRes.json()) as { bugs: Array<{ id: string }> };
    assert.strictEqual(filtered.bugs.length, 1);
    assert.strictEqual(filtered.bugs[0].id, bug1.id);

    // 7. Cross-project and deleted bug rejection
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/bugs/${deletedBugId}`, { headers: headersFor(owner) })).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}`, {
          headers: headersFor(owner, { projectId: proj2.id }),
        })
      ).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}`, {
          headers: headersFor(outsider, { workspaceId: wsB.id }),
        })
      ).status,
      404
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/bugs/${bug1.id}`, { headers: headersFor(outsider) })).status,
      403
    );

    // 8. Bug updates + protected field rejection + viewer restriction
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}`, {
          method: 'PATCH',
          headers: headersFor(wsViewer, { withCsrf: true }),
          body: JSON.stringify({ title: 'Viewer Cannot Edit' }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}`, {
          method: 'PATCH',
          headers: headersFor(contributor, { withCsrf: true }),
          body: JSON.stringify({ issueKey: 'CHK-999' }),
        })
      ).status,
      400
    );

    const patchBugRes = await fetch(`${baseUrl}/api/bugs/${bug1.id}`, {
      method: 'PATCH',
      headers: headersFor(triager, { withCsrf: true }),
      body: JSON.stringify({
        title: 'Webhook signature fails for UTF-8 emoji payloads',
        severity: 'high',
        priority: 'high',
        expectedResult: 'Raw buffer HMAC matches signature header',
      }),
    });
    assert.strictEqual(patchBugRes.status, 200);
    const updatedBug1 = ((await patchBugRes.json()) as { bug: typeof bug1 }).bug;
    assert.strictEqual(updatedBug1.severity, 'high');
    assert.strictEqual(updatedBug1.priority, 'high');
    assert.ok(updatedBug1.activityEvents.some((e) => e.eventType === 'severity_changed'));

    // 9. Reproduction step add, list, edit, reorder, delete
    const addStepRes = await fetch(`${baseUrl}/api/bugs/${bug1.id}/reproduction-steps`, {
      method: 'POST',
      headers: headersFor(contributor, { withCsrf: true }),
      body: JSON.stringify({
        instruction: 'Compare rawBody Buffer bytes against parsed JSON string',
        expectedResult: 'Identical byte length',
        actualResult: 'Mismatch observed',
      }),
    });
    assert.strictEqual(addStepRes.status, 201);
    const stepsAfterAdd = (
      (await addStepRes.json()) as {
        steps: Array<{ id: string; stepOrder: number; instruction: string }>;
      }
    ).steps;
    assert.strictEqual(stepsAfterAdd.length, 3);
    assert.strictEqual(stepsAfterAdd[2].stepOrder, 3);

    const step3Id = stepsAfterAdd[2].id;
    const editStepRes = await fetch(
      `${baseUrl}/api/bugs/${bug1.id}/reproduction-steps/${step3Id}`,
      {
        method: 'PATCH',
        headers: headersFor(contributor, { withCsrf: true }),
        body: JSON.stringify({
          instruction: 'Compare rawBody Buffer bytes in express verify hook',
          stepOrder: 1,
        }),
      }
    );
    assert.strictEqual(editStepRes.status, 200);
    const stepsAfterMove = ((await editStepRes.json()) as { steps: typeof stepsAfterAdd }).steps;
    assert.strictEqual(stepsAfterMove[0].id, step3Id);
    assert.strictEqual(stepsAfterMove[0].stepOrder, 1);

    // Invalid permutation rejected with 400
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}/reproduction-steps/reorder`, {
          method: 'PUT',
          headers: headersFor(contributor, { withCsrf: true }),
          body: JSON.stringify({ stepIds: [step3Id] }),
        })
      ).status,
      400
    );

    const reversedIds = [...stepsAfterMove].reverse().map((s) => s.id);
    const reorderRes = await fetch(`${baseUrl}/api/bugs/${bug1.id}/reproduction-steps/reorder`, {
      method: 'PUT',
      headers: headersFor(contributor, { withCsrf: true }),
      body: JSON.stringify({ stepIds: reversedIds }),
    });
    assert.strictEqual(reorderRes.status, 200);
    const stepsAfterReorder = ((await reorderRes.json()) as { steps: typeof stepsAfterAdd }).steps;
    assert.deepStrictEqual(
      stepsAfterReorder.map((s) => s.id),
      reversedIds
    );
    assert.deepStrictEqual(
      stepsAfterReorder.map((s) => s.stepOrder),
      [1, 2, 3]
    );

    const deleteStepRes = await fetch(
      `${baseUrl}/api/bugs/${bug1.id}/reproduction-steps/${reversedIds[1]}`,
      {
        method: 'DELETE',
        headers: headersFor(contributor, { withCsrf: true }),
      }
    );
    assert.strictEqual(deleteStepRes.status, 200);
    const stepsAfterDelete = ((await deleteStepRes.json()) as { steps: typeof stepsAfterAdd }).steps;
    assert.strictEqual(stepsAfterDelete.length, 2);
    assert.deepStrictEqual(
      stepsAfterDelete.map((s) => s.stepOrder),
      [1, 2]
    );

    // 10. Bug assignment (eligible member, unassign, reject non-project member & outsider)
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}/assignee`, {
          method: 'PATCH',
          headers: headersFor(triager, { withCsrf: true }),
          body: JSON.stringify({ assigneeId: outsider.user.id }),
        })
      ).status,
      400
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}/assignee`, {
          method: 'PATCH',
          headers: headersFor(triager, { withCsrf: true }),
          body: JSON.stringify({ assigneeId: unassignedMember.user.id }),
        })
      ).status,
      400
    );

    const assignRes = await fetch(`${baseUrl}/api/bugs/${bug1.id}/assignee`, {
      method: 'PATCH',
      headers: headersFor(triager, { withCsrf: true }),
      body: JSON.stringify({ assigneeId: contributor.user.id }),
    });
    assert.strictEqual(assignRes.status, 200);
    const assignedBug = (
      (await assignRes.json()) as {
        bug: { assignee: { id: string } | null; activityEvents: Array<{ eventType: string }> };
      }
    ).bug;
    assert.strictEqual(assignedBug.assignee?.id, contributor.user.id);
    assert.ok(assignedBug.activityEvents.some((e) => e.eventType === 'assignee_changed'));

    const unassignRes = await fetch(`${baseUrl}/api/bugs/${bug1.id}/assignee`, {
      method: 'PATCH',
      headers: headersFor(triager, { withCsrf: true }),
      body: JSON.stringify({ assigneeId: null }),
    });
    assert.strictEqual(unassignRes.status, 200);
    assert.strictEqual(
      ((await unassignRes.json()) as { bug: { assignee: null } }).bug.assignee,
      null
    );

    // 11. Status transitions, timestamp constraints, and invalid transitions
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}/status`, {
          method: 'PATCH',
          headers: headersFor(wsViewer, { withCsrf: true }),
          body: JSON.stringify({ status: 'in_progress' }),
        })
      ).status,
      403
    );

    const inProgRes = await fetch(`${baseUrl}/api/bugs/${bug1.id}/status`, {
      method: 'PATCH',
      headers: headersFor(contributor, { withCsrf: true }),
      body: JSON.stringify({ status: 'in_progress' }),
    });
    assert.strictEqual(inProgRes.status, 200);

    // Same-status rejected
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}/status`, {
          method: 'PATCH',
          headers: headersFor(contributor, { withCsrf: true }),
          body: JSON.stringify({ status: 'in_progress' }),
        })
      ).status,
      400
    );

    const resolvedRes = await fetch(`${baseUrl}/api/bugs/${bug1.id}/status`, {
      method: 'PATCH',
      headers: headersFor(contributor, { withCsrf: true }),
      body: JSON.stringify({ status: 'resolved' }),
    });
    assert.strictEqual(resolvedRes.status, 200);
    const resolvedData = (
      (await resolvedRes.json()) as {
        bug: { status: string; resolvedAt: string | null; closedAt: string | null };
      }
    ).bug;
    assert.strictEqual(resolvedData.status, 'resolved');
    assert.ok(resolvedData.resolvedAt);
    assert.strictEqual(resolvedData.closedAt, null);

    const closedRes = await fetch(`${baseUrl}/api/bugs/${bug1.id}/status`, {
      method: 'PATCH',
      headers: headersFor(triager, { withCsrf: true }),
      body: JSON.stringify({ status: 'closed' }),
    });
    assert.strictEqual(closedRes.status, 200);
    const closedData = ((await closedRes.json()) as { bug: typeof resolvedData }).bug;
    assert.strictEqual(closedData.status, 'closed');
    assert.ok(closedData.closedAt);

    // Invalid transition closed -> resolved rejected (400)
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug1.id}/status`, {
          method: 'PATCH',
          headers: headersFor(triager, { withCsrf: true }),
          body: JSON.stringify({ status: 'resolved' }),
        })
      ).status,
      400
    );

    // Reopen closed -> open clears timestamps and logs bug_reopened
    const reopenRes = await fetch(`${baseUrl}/api/bugs/${bug1.id}/status`, {
      method: 'PATCH',
      headers: headersFor(owner, { withCsrf: true }),
      body: JSON.stringify({ status: 'open' }),
    });
    assert.strictEqual(reopenRes.status, 200);
    const reopenedData = (
      (await reopenRes.json()) as {
        bug: {
          status: string;
          resolvedAt: string | null;
          closedAt: string | null;
          activityEvents: Array<{ eventType: string }>;
        };
      }
    ).bug;
    assert.strictEqual(reopenedData.status, 'open');
    assert.strictEqual(reopenedData.resolvedAt, null);
    assert.strictEqual(reopenedData.closedAt, null);
    assert.ok(reopenedData.activityEvents.some((e) => e.eventType === 'bug_reopened'));

    assert.ok(projB.id);
    console.log('ALL_BUG_TESTS_PASSED');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (createdWorkspaceIds.length > 0) {
      await pool.query('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', [
        createdWorkspaceIds,
      ]);
    }
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await closeDbPool();
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_ACCESS_SECRET;
    } else {
      process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    }
  }
};

runTests().catch((error) => {
  console.error('[testBugs] Failed:', error);
  process.exit(1);
});
