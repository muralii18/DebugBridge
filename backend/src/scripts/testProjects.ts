import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { env } from '../config/env';
import { CSRF_COOKIE_NAME } from '../controllers/auth.controller';
import { registerUser } from '../services/auth.service';
import { createWorkspace } from '../services/workspace.service';

const runTests = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');

  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run project tests.');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = env.corsOrigin;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const owner = await registerUser(
      { email: `proj.owner.${suffix}@example.com`, password: 'ProjectStrong123', fullName: 'Project Owner' },
      {},
      pool
    );
    const admin = await registerUser(
      { email: `proj.admin.${suffix}@example.com`, password: 'ProjectStrong123', fullName: 'Project Admin' },
      {},
      pool
    );
    const member = await registerUser(
      { email: `proj.member.${suffix}@example.com`, password: 'ProjectStrong123', fullName: 'Project Member' },
      {},
      pool
    );
    const secondLead = await registerUser(
      { email: `proj.lead2.${suffix}@example.com`, password: 'ProjectStrong123', fullName: 'Second Lead' },
      {},
      pool
    );
    const viewer = await registerUser(
      { email: `proj.viewer.${suffix}@example.com`, password: 'ProjectStrong123', fullName: 'Workspace Viewer' },
      {},
      pool
    );
    const outsider = await registerUser(
      { email: `proj.outsider.${suffix}@example.com`, password: 'ProjectStrong123', fullName: 'Project Outsider' },
      {},
      pool
    );

    createdUserIds.push(
      owner.user.id,
      admin.user.id,
      member.user.id,
      secondLead.user.id,
      viewer.user.id,
      outsider.user.id
    );

    const authHeaders = (
      user: typeof owner,
      options: { withCsrf?: boolean; workspaceId?: string; customOrigin?: string } = {}
    ): Record<string, string> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.accessToken}`,
      };
      if (options.workspaceId) {
        headers['X-Workspace-Id'] = options.workspaceId;
      }
      if (options.withCsrf) {
        headers.Origin = options.customOrigin ?? origin;
        headers.Cookie = `${CSRF_COOKIE_NAME}=${user.csrfToken}`;
        headers['X-CSRF-Token'] = user.csrfToken;
      }
      return headers;
    };

    const wsA = await createWorkspace(
      owner.user.id,
      { name: `Alpha Project Workspace ${suffix}`, region: 'us-east-1' },
      pool
    );
    const wsB = await createWorkspace(
      outsider.user.id,
      { name: `Beta Isolated Workspace ${suffix}`, region: 'eu-west-1' },
      pool
    );
    createdWorkspaceIds.push(wsA.id, wsB.id);

    // Seed active workspace memberships for wsA
    await pool.query(
      `
      INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
      VALUES
        ($1, $2, 'admin', 'active', NOW()),
        ($1, $3, 'member', 'active', NOW()),
        ($1, $4, 'member', 'active', NOW()),
        ($1, $5, 'viewer', 'active', NOW())
      `,
      [wsA.id, admin.user.id, member.user.id, secondLead.user.id, viewer.user.id]
    );

    // 1. Unauthenticated & CSRF & Origin protection
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`)).status,
      401
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
          method: 'POST',
          headers: authHeaders(owner, { withCsrf: false }),
          body: JSON.stringify({ name: 'Missing CSRF' }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
          method: 'POST',
          headers: authHeaders(owner, { withCsrf: true, customOrigin: 'https://evil.example' }),
          body: JSON.stringify({ name: 'Bad Origin' }),
        })
      ).status,
      403
    );

    // 2. Invalid UUID and invalid input
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/not-a-uuid/projects`, {
          headers: authHeaders(owner),
        })
      ).status,
      400
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
          method: 'POST',
          headers: authHeaders(owner, { withCsrf: true }),
          body: JSON.stringify({ name: 'A', issuePrefix: 'bad-prefix!' }),
        })
      ).status,
      400
    );

    // 3. Role restrictions on project creation (member, viewer, outsider rejected)
    for (const deniedUser of [member, viewer, outsider]) {
      const deniedRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
        method: 'POST',
        headers: authHeaders(deniedUser, { withCsrf: true }),
        body: JSON.stringify({ name: 'Denied Project' }),
      });
      assert.strictEqual(deniedRes.status, 403);
    }

    // 4. Create projects by owner & admin + unique issue prefixes
    const createProjARes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
      method: 'POST',
      headers: authHeaders(owner, { withCsrf: true }),
      body: JSON.stringify({
        name: 'Payments Gateway',
        issuePrefix: 'pay',
        description: 'Handles Stripe and webhook processing.',
        repositorySlug: 'debugbridge/payments-gateway',
        environment: 'production',
        healthStatus: 'healthy',
      }),
    });
    assert.strictEqual(createProjARes.status, 201);
    const createProjAData = (await createProjARes.json()) as {
      project: {
        id: string;
        workspaceId: string;
        name: string;
        issuePrefix: string;
        effectiveRole: string;
        memberCount: number;
      };
    };
    const projA = createProjAData.project;
    assert.strictEqual(projA.workspaceId, wsA.id);
    assert.strictEqual(projA.issuePrefix, 'PAY');
    assert.strictEqual(projA.effectiveRole, 'lead');
    assert.strictEqual(projA.memberCount, 1);

    // Verify duplicate explicit issue_prefix in same workspace returns 409 (and rolls back cleanly)
    const beforeCountRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM projects WHERE workspace_id = $1`,
      [wsA.id]
    );
    const dupPrefixRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
      method: 'POST',
      headers: authHeaders(admin, { withCsrf: true }),
      body: JSON.stringify({
        name: 'Payments Duplicate',
        issuePrefix: 'PAY',
      }),
    });
    assert.strictEqual(dupPrefixRes.status, 409);
    const afterCountRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM projects WHERE workspace_id = $1`,
      [wsA.id]
    );
    assert.strictEqual(beforeCountRes.rows[0].cnt, afterCountRes.rows[0].cnt);

    // Same prefix in a DIFFERENT workspace (wsB) succeeds!
    const createProjBRes = await fetch(`${baseUrl}/api/workspaces/${wsB.id}/projects`, {
      method: 'POST',
      headers: authHeaders(outsider, { withCsrf: true }),
      body: JSON.stringify({
        name: 'Isolated Payments',
        issuePrefix: 'PAY',
      }),
    });
    assert.strictEqual(createProjBRes.status, 201);
    const projB = ((await createProjBRes.json()) as { project: typeof projA }).project;

    // Auto-generated unique issue prefix collision handling in wsA
    const auto1Res = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
      method: 'POST',
      headers: authHeaders(admin, { withCsrf: true }),
      body: JSON.stringify({ name: 'Core Engine' }),
    });
    assert.strictEqual(auto1Res.status, 201);
    const auto1 = ((await auto1Res.json()) as { project: typeof projA }).project;

    const auto2Res = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
      method: 'POST',
      headers: authHeaders(admin, { withCsrf: true }),
      body: JSON.stringify({ name: 'Core Engine' }),
    });
    assert.strictEqual(auto2Res.status, 201);
    const auto2 = ((await auto2Res.json()) as { project: typeof projA }).project;
    assert.notStrictEqual(auto1.issuePrefix, auto2.issuePrefix);

    // 5. Project listing isolation & details
    const ownerListRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
      headers: authHeaders(owner),
    });
    assert.strictEqual(ownerListRes.status, 200);
    const ownerList = ((await ownerListRes.json()) as { projects: Array<{ id: string }> }).projects;
    assert.ok(ownerList.some((p) => p.id === projA.id));
    assert.ok(!ownerList.some((p) => p.id === projB.id));

    // Unassigned member sees 0 projects and gets 403 on project details
    const unassignedListRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
      headers: authHeaders(member),
    });
    assert.strictEqual(unassignedListRes.status, 200);
    const unassignedList = (
      (await unassignedListRes.json()) as { projects: Array<{ id: string }> }
    ).projects;
    assert.strictEqual(unassignedList.length, 0);

    assert.strictEqual(
      (await fetch(`${baseUrl}/api/projects/${projA.id}`, { headers: authHeaders(member) })).status,
      403
    );

    // Cross-workspace rejection (outsider in wsB tries accessing projA; or header mismatch)
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}`, {
          headers: authHeaders(outsider, { workspaceId: wsB.id }),
        })
      ).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projB.id}`, {
          headers: authHeaders(owner, { workspaceId: wsA.id }),
        })
      ).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projB.id}`, {
          headers: authHeaders(owner),
        })
      ).status,
      403
    );

    // 6. Workspace members endpoint + Project member management
    const wsMembersRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/members`, {
      headers: authHeaders(owner),
    });
    assert.strictEqual(wsMembersRes.status, 200);
    const wsMembers = (
      (await wsMembersRes.json()) as { members: Array<{ userId: string }> }
    ).members;
    assert.strictEqual(wsMembers.length, 5);

    // Add outsider (not in wsA) -> 400
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}/members`, {
          method: 'POST',
          headers: authHeaders(owner, { withCsrf: true }),
          body: JSON.stringify({ userId: outsider.user.id, role: 'contributor' }),
        })
      ).status,
      400
    );

    // Workspace viewer cannot be added with elevated project role -> 400
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}/members`, {
          method: 'POST',
          headers: authHeaders(owner, { withCsrf: true }),
          body: JSON.stringify({ userId: viewer.user.id, role: 'contributor' }),
        })
      ).status,
      400
    );

    // Add workspace viewer as viewer -> 201
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}/members`, {
          method: 'POST',
          headers: authHeaders(owner, { withCsrf: true }),
          body: JSON.stringify({ userId: viewer.user.id, role: 'viewer' }),
        })
      ).status,
      201
    );

    // Add member as contributor -> 201
    const addMemberRes = await fetch(`${baseUrl}/api/projects/${projA.id}/members`, {
      method: 'POST',
      headers: authHeaders(owner, { withCsrf: true }),
      body: JSON.stringify({ userId: member.user.id, role: 'contributor' }),
    });
    assert.strictEqual(addMemberRes.status, 201);

    // Assigned member can now view project list and details
    const assignedDetailRes = await fetch(`${baseUrl}/api/projects/${projA.id}`, {
      headers: authHeaders(member),
    });
    assert.strictEqual(assignedDetailRes.status, 200);

    // Contributor and viewer cannot update project, manage members, or archive
    for (const nonLead of [member, viewer]) {
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/projects/${projA.id}`, {
            method: 'PATCH',
            headers: authHeaders(nonLead, { withCsrf: true }),
            body: JSON.stringify({ description: 'Unauthorized change' }),
          })
        ).status,
        403
      );
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/projects/${projA.id}/members/${member.user.id}`, {
            method: 'PATCH',
            headers: authHeaders(nonLead, { withCsrf: true }),
            body: JSON.stringify({ role: 'lead' }),
          })
        ).status,
        403
      );
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/projects/${projA.id}/archive`, {
            method: 'POST',
            headers: authHeaders(nonLead, { withCsrf: true }),
          })
        ).status,
        403
      );
    }

    // Update member role contributor -> triager
    const rolePatchRes = await fetch(
      `${baseUrl}/api/projects/${projA.id}/members/${member.user.id}`,
      {
        method: 'PATCH',
        headers: authHeaders(owner, { withCsrf: true }),
        body: JSON.stringify({ role: 'triager' }),
      }
    );
    assert.strictEqual(rolePatchRes.status, 200);
    const rolePatchData = (await rolePatchRes.json()) as { member: { role: string } };
    assert.strictEqual(rolePatchData.member.role, 'triager');

    // Protect final lead from demotion and removal
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}/members/${owner.user.id}`, {
          method: 'PATCH',
          headers: authHeaders(owner, { withCsrf: true }),
          body: JSON.stringify({ role: 'contributor' }),
        })
      ).status,
      409
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}/members/${owner.user.id}`, {
          method: 'DELETE',
          headers: authHeaders(owner, { withCsrf: true }),
        })
      ).status,
      409
    );

    // Add secondLead as 'lead' -> now removing member works and preserves workspace_members
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}/members`, {
          method: 'POST',
          headers: authHeaders(owner, { withCsrf: true }),
          body: JSON.stringify({ userId: secondLead.user.id, role: 'lead' }),
        })
      ).status,
      201
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}/members/${member.user.id}`, {
          method: 'DELETE',
          headers: authHeaders(secondLead, { withCsrf: true }),
        })
      ).status,
      200
    );
    const preservedWsMember = await pool.query<{ status: string }>(
      `SELECT status FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [wsA.id, member.user.id]
    );
    assert.strictEqual(preservedWsMember.rows[0]?.status, 'active');

    // 7. Project update & issue_prefix immutability once bugs exist
    const patchBeforeBugsRes = await fetch(`${baseUrl}/api/projects/${projA.id}`, {
      method: 'PATCH',
      headers: authHeaders(owner, { withCsrf: true }),
      body: JSON.stringify({
        name: 'Payments Core',
        issuePrefix: 'PAYC',
        environment: 'staging',
        healthStatus: 'attention',
      }),
    });
    assert.strictEqual(patchBeforeBugsRes.status, 200);
    const patchedProject = (
      (await patchBeforeBugsRes.json()) as {
        project: { name: string; issuePrefix: string; environment: string; healthStatus: string };
      }
    ).project;
    assert.strictEqual(patchedProject.name, 'Payments Core');
    assert.strictEqual(patchedProject.issuePrefix, 'PAYC');
    assert.strictEqual(patchedProject.environment, 'staging');
    assert.strictEqual(patchedProject.healthStatus, 'attention');

    // Insert a bug report row directly to verify prefix immutability trigger enforcement
    await pool.query(
      `
      INSERT INTO bug_reports (
        workspace_id, project_id, issue_number, issue_key, title, reporter_id
      )
      VALUES ($1, $2, 1, 'PAYC-1', 'Sample Webhook Bug', $3)
      `,
      [wsA.id, projA.id, owner.user.id]
    );

    const prefixBlockedRes = await fetch(`${baseUrl}/api/projects/${projA.id}`, {
      method: 'PATCH',
      headers: authHeaders(owner, { withCsrf: true }),
      body: JSON.stringify({ issuePrefix: 'PAYX' }),
    });
    assert.strictEqual(prefixBlockedRes.status, 409);

    const descAllowedRes = await fetch(`${baseUrl}/api/projects/${projA.id}`, {
      method: 'PATCH',
      headers: authHeaders(owner, { withCsrf: true }),
      body: JSON.stringify({ description: 'Updated description with existing bugs.' }),
    });
    assert.strictEqual(descAllowedRes.status, 200);

    // 8. Archive project & confirm active endpoints reject archived projects
    const archiveRes = await fetch(`${baseUrl}/api/projects/${projA.id}/archive`, {
      method: 'POST',
      headers: authHeaders(owner, { withCsrf: true }),
    });
    assert.strictEqual(archiveRes.status, 200);
    const archiveData = (await archiveRes.json()) as {
      archivedProject: { id: string; archivedAt: string };
    };
    assert.ok(archiveData.archivedProject.archivedAt);

    // Archived project data & bug report preserved in DB
    const bugCountPreserved = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM bug_reports WHERE project_id = $1`,
      [projA.id]
    );
    assert.strictEqual(bugCountPreserved.rows[0].cnt, '1');

    // Normal active endpoints reject archived project with 404
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/projects/${projA.id}`, { headers: authHeaders(owner) })).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}`, {
          method: 'PATCH',
          headers: authHeaders(owner, { withCsrf: true }),
          body: JSON.stringify({ name: 'Should Fail' }),
        })
      ).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/projects/${projA.id}/archive`, {
          method: 'POST',
          headers: authHeaders(owner, { withCsrf: true }),
        })
      ).status,
      404
    );

    // Archived project excluded from default workspace project listing
    const listAfterArchiveRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/projects`, {
      headers: authHeaders(owner),
    });
    const listAfterArchive = (
      (await listAfterArchiveRes.json()) as { projects: Array<{ id: string }> }
    ).projects;
    assert.ok(!listAfterArchive.some((p) => p.id === projA.id));

    console.log('ALL_PROJECT_TESTS_PASSED');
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
  console.error('[testProjects] Failed:', error);
  process.exit(1);
});
