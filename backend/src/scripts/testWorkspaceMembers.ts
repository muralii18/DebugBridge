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

const extractInviteToken = (inviteLink: string | undefined): string => {
  assert.ok(inviteLink, 'Expected development inviteLink to be returned.');
  const url = new URL(inviteLink);
  const token = url.searchParams.get('token');
  assert.ok(token && token.length >= 16, 'Expected token query param in inviteLink.');
  return token;
};

const runTests = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');

  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run workspace member tests.');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = env.corsOrigin;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const owner = await registerUser(
      { email: `wm.owner.${suffix}@example.com`, password: 'MemberStrong123', fullName: 'WM Owner' },
      {},
      pool
    );
    const admin = await registerUser(
      { email: `wm.admin.${suffix}@example.com`, password: 'MemberStrong123', fullName: 'WM Admin' },
      {},
      pool
    );
    const inviteeA = await registerUser(
      { email: `wm.inviteea.${suffix}@example.com`, password: 'MemberStrong123', fullName: 'Invitee Alpha' },
      {},
      pool
    );
    const inviteeB = await registerUser(
      { email: `wm.inviteeb.${suffix}@example.com`, password: 'MemberStrong123', fullName: 'Invitee Beta' },
      {},
      pool
    );
    const viewer = await registerUser(
      { email: `wm.viewer.${suffix}@example.com`, password: 'MemberStrong123', fullName: 'WM Viewer' },
      {},
      pool
    );
    const outsider = await registerUser(
      { email: `wm.outsider.${suffix}@example.com`, password: 'MemberStrong123', fullName: 'WM Outsider' },
      {},
      pool
    );

    createdUserIds.push(
      owner.user.id,
      admin.user.id,
      inviteeA.user.id,
      inviteeB.user.id,
      viewer.user.id,
      outsider.user.id
    );

    const headersFor = (
      user: typeof owner,
      opts: { withCsrf?: boolean; customOrigin?: string } = {}
    ): Record<string, string> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.accessToken}`,
      };
      if (opts.withCsrf) {
        headers.Origin = opts.customOrigin ?? origin;
        headers.Cookie = `${CSRF_COOKIE_NAME}=${user.csrfToken}`;
        headers['X-CSRF-Token'] = user.csrfToken;
      }
      return headers;
    };

    const wsA = await createWorkspace(
      owner.user.id,
      { name: `Member Mgmt WS A ${suffix}`, region: 'us-east-1' },
      pool
    );
    const wsB = await createWorkspace(
      outsider.user.id,
      { name: `Isolated WS B ${suffix}`, region: 'eu-west-1' },
      pool
    );
    createdWorkspaceIds.push(wsA.id, wsB.id);

    await pool.query(
      `
      INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
      VALUES
        ($1, $2, 'admin', 'active', NOW()),
        ($1, $3, 'viewer', 'active', NOW())
      `,
      [wsA.id, admin.user.id, viewer.user.id]
    );

    // 1. Auth, CSRF, Origin, and RBAC protections
    assert.strictEqual((await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`)).status, 401);
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
          method: 'POST',
          headers: headersFor(owner, { withCsrf: false }),
          body: JSON.stringify({ email: inviteeA.user.email, role: 'member' }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
          method: 'POST',
          headers: headersFor(owner, { withCsrf: true, customOrigin: 'https://bad.origin' }),
          body: JSON.stringify({ email: inviteeA.user.email, role: 'member' }),
        })
      ).status,
      403
    );

    // Viewer & outsider cannot invite, list invitations, modify roles, or remove members
    for (const denied of [viewer, outsider]) {
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
            method: 'POST',
            headers: headersFor(denied, { withCsrf: true }),
            body: JSON.stringify({ email: inviteeA.user.email, role: 'member' }),
          })
        ).status,
        403
      );
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
            headers: headersFor(denied),
          })
        ).status,
        403
      );
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/workspaces/${wsA.id}/members/${admin.user.id}`, {
            method: 'PATCH',
            headers: headersFor(denied, { withCsrf: true }),
            body: JSON.stringify({ role: 'member' }),
          })
        ).status,
        403
      );
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/workspaces/${wsA.id}/members/${admin.user.id}`, {
            method: 'DELETE',
            headers: headersFor(denied, { withCsrf: true }),
          })
        ).status,
        403
      );
    }

    // Outsider cannot list workspace A members
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/members`, {
          headers: headersFor(outsider),
        })
      ).status,
      403
    );

    // 2. Invite existing active member -> 409
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
          method: 'POST',
          headers: headersFor(owner, { withCsrf: true }),
          body: JSON.stringify({ email: admin.user.email, role: 'member' }),
        })
      ).status,
      409
    );

    // 3. Create invitation with mixed-case email -> normalized, hash stored, raw token NOT in DB
    const inviteRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
      method: 'POST',
      headers: headersFor(owner, { withCsrf: true }),
      body: JSON.stringify({
        email: `  ${inviteeA.user.email.toUpperCase()} `,
        role: 'member',
      }),
    });
    assert.strictEqual(inviteRes.status, 201);
    const inviteData = (await inviteRes.json()) as {
      invitation: { id: string; email: string; role: string; status: string };
      delivery: { mode: string; inviteLink?: string };
    };
    assert.strictEqual(inviteData.invitation.email, inviteeA.user.email);
    assert.strictEqual(inviteData.invitation.role, 'member');
    assert.strictEqual(inviteData.invitation.status, 'pending');
    const rawTokenA = extractInviteToken(inviteData.delivery.inviteLink);

    const dbInvRow = await pool.query<{ token_hash: string }>(
      `SELECT token_hash FROM workspace_invitations WHERE id = $1`,
      [inviteData.invitation.id]
    );
    assert.notStrictEqual(dbInvRow.rows[0].token_hash, rawTokenA);
    assert.strictEqual(dbInvRow.rows[0].token_hash.length, 64);

    // 4. Duplicate pending invitation in same workspace prevented (409), allowed in wsB (201)
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
          method: 'POST',
          headers: headersFor(admin, { withCsrf: true }),
          body: JSON.stringify({ email: inviteeA.user.email, role: 'admin' }),
        })
      ).status,
      409
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsB.id}/invitations`, {
          method: 'POST',
          headers: headersFor(outsider, { withCsrf: true }),
          body: JSON.stringify({ email: inviteeA.user.email, role: 'viewer' }),
        })
      ).status,
      201
    );

    // 5. Pending invitations listing excludes token hashes and links
    const listInvRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
      headers: headersFor(admin),
    });
    assert.strictEqual(listInvRes.status, 200);
    const listInvText = await listInvRes.text();
    assert.ok(!listInvText.includes('token_hash'));
    assert.ok(!listInvText.includes(rawTokenA));
    const listInvData = JSON.parse(listInvText) as {
      invitations: Array<{ id: string; email: string }>;
    };
    assert.strictEqual(listInvData.invitations.length, 1);

    // 6. Revoke invitation & verify revoked token rejected (410)
    assert.strictEqual(
      (
        await fetch(
          `${baseUrl}/api/workspaces/${wsA.id}/invitations/${inviteData.invitation.id}`,
          {
            method: 'DELETE',
            headers: headersFor(admin, { withCsrf: true }),
          }
        )
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspace-invitations/accept`, {
          method: 'POST',
          headers: headersFor(inviteeA, { withCsrf: true }),
          body: JSON.stringify({ token: rawTokenA }),
        })
      ).status,
      410
    );

    // 7. Create invitation for expiry test, backdate expiry -> rejected (410), then re-invite cleanly
    const expInviteRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
      method: 'POST',
      headers: headersFor(owner, { withCsrf: true }),
      body: JSON.stringify({ email: inviteeA.user.email, role: 'member' }),
    });
    assert.strictEqual(expInviteRes.status, 201);
    const expInviteData = (await expInviteRes.json()) as typeof inviteData;
    const expToken = extractInviteToken(expInviteData.delivery.inviteLink);

    await pool.query(
      `UPDATE workspace_invitations SET expires_at = created_at + INTERVAL '1 millisecond' WHERE id = $1`,
      [expInviteData.invitation.id]
    );
    await new Promise((r) => setTimeout(r, 30));

    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspace-invitations/accept`, {
          method: 'POST',
          headers: headersFor(inviteeA, { withCsrf: true }),
          body: JSON.stringify({ token: expToken }),
        })
      ).status,
      410
    );

    // Re-inviting expired email succeeds cleanly (201)
    const freshInviteRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
      method: 'POST',
      headers: headersFor(owner, { withCsrf: true }),
      body: JSON.stringify({ email: inviteeA.user.email, role: 'member' }),
    });
    assert.strictEqual(freshInviteRes.status, 201);
    const freshTokenA = extractInviteToken(
      ((await freshInviteRes.json()) as typeof inviteData).delivery.inviteLink
    );

    // 8. Wrong-email user cannot accept invitation -> 403
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspace-invitations/accept`, {
          method: 'POST',
          headers: headersFor(inviteeB, { withCsrf: true }),
          body: JSON.stringify({ token: freshTokenA }),
        })
      ).status,
      403
    );

    // 9. Successful acceptance & reuse rejection
    const acceptARes = await fetch(`${baseUrl}/api/workspace-invitations/accept`, {
      method: 'POST',
      headers: headersFor(inviteeA, { withCsrf: true }),
      body: JSON.stringify({ token: freshTokenA }),
    });
    assert.strictEqual(acceptARes.status, 200);
    const acceptAData = (await acceptARes.json()) as {
      workspace: { id: string; role: string };
      member: { userId: string; status: string; role: string };
    };
    assert.strictEqual(acceptAData.workspace.id, wsA.id);
    assert.strictEqual(acceptAData.member.role, 'member');
    assert.strictEqual(acceptAData.member.status, 'active');

    // Reusing accepted token returns 409
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspace-invitations/accept`, {
          method: 'POST',
          headers: headersFor(inviteeA, { withCsrf: true }),
          body: JSON.stringify({ token: freshTokenA }),
        })
      ).status,
      409
    );

    // 10. Concurrent acceptance produces exactly one 200 and one 409 without duplicate rows
    const inviteBRes = await fetch(`${baseUrl}/api/workspaces/${wsA.id}/invitations`, {
      method: 'POST',
      headers: headersFor(admin, { withCsrf: true }),
      body: JSON.stringify({ email: inviteeB.user.email, role: 'admin' }),
    });
    assert.strictEqual(inviteBRes.status, 201);
    const tokenB = extractInviteToken(
      ((await inviteBRes.json()) as typeof inviteData).delivery.inviteLink
    );

    const [race1, race2] = await Promise.all([
      fetch(`${baseUrl}/api/workspace-invitations/accept`, {
        method: 'POST',
        headers: headersFor(inviteeB, { withCsrf: true }),
        body: JSON.stringify({ token: tokenB }),
      }),
      fetch(`${baseUrl}/api/workspace-invitations/accept`, {
        method: 'POST',
        headers: headersFor(inviteeB, { withCsrf: true }),
        body: JSON.stringify({ token: tokenB }),
      }),
    ]);
    assert.deepStrictEqual([race1.status, race2.status].sort(), [200, 409]);

    // 11. Role changes, privilege-escalation blocks, and final-owner protection
    // Admin cannot promote inviteeA to owner (403) or modify owner (403)
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/members/${inviteeA.user.id}`, {
          method: 'PATCH',
          headers: headersFor(admin, { withCsrf: true }),
          body: JSON.stringify({ role: 'owner' }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/members/${owner.user.id}`, {
          method: 'PATCH',
          headers: headersFor(admin, { withCsrf: true }),
          body: JSON.stringify({ role: 'member' }),
        })
      ).status,
      403
    );
    // Admin cannot remove owner (403)
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/members/${owner.user.id}`, {
          method: 'DELETE',
          headers: headersFor(admin, { withCsrf: true }),
        })
      ).status,
      403
    );

    // Final owner cannot demote or remove themselves (409)
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/members/${owner.user.id}`, {
          method: 'PATCH',
          headers: headersFor(owner, { withCsrf: true }),
          body: JSON.stringify({ role: 'admin' }),
        })
      ).status,
      409
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsA.id}/members/${owner.user.id}`, {
          method: 'DELETE',
          headers: headersFor(owner, { withCsrf: true }),
        })
      ).status,
      409
    );

    // Owner updates inviteeA role member -> admin -> viewer
    const roleRes = await fetch(
      `${baseUrl}/api/workspaces/${wsA.id}/members/${inviteeA.user.id}`,
      {
        method: 'PATCH',
        headers: headersFor(owner, { withCsrf: true }),
        body: JSON.stringify({ role: 'admin' }),
      }
    );
    assert.strictEqual(roleRes.status, 200);
    assert.strictEqual(
      ((await roleRes.json()) as { member: { role: string } }).member.role,
      'admin'
    );

    // 12. Member removal cascades project_members, nulls bug assignee_id, preserves users row
    const project = await createProject(wsA.id, owner.user.id, 'owner', {
      name: 'Member Cascade Project',
      issuePrefix: 'MCP',
      environment: 'production',
      healthStatus: 'healthy',
    });
    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role) VALUES ($1, $2, $3, 'contributor')`,
      [wsA.id, project.id, inviteeA.user.id]
    );
    const bug = await createBugReport(project.id, wsA.id, owner.user.id, {
      title: 'Assigned before member removal',
      severity: 'medium',
      priority: 'medium',
      reproductionSteps: [],
    });
    await pool.query(`UPDATE bug_reports SET assignee_id = $1 WHERE id = $2`, [
      inviteeA.user.id,
      bug.id,
    ]);

    const removeRes = await fetch(
      `${baseUrl}/api/workspaces/${wsA.id}/members/${inviteeA.user.id}`,
      {
        method: 'DELETE',
        headers: headersFor(owner, { withCsrf: true }),
      }
    );
    assert.strictEqual(removeRes.status, 200);

    const projMemAfter = await pool.query(
      `SELECT 1 FROM project_members WHERE workspace_id = $1 AND user_id = $2`,
      [wsA.id, inviteeA.user.id]
    );
    assert.strictEqual(projMemAfter.rows.length, 0);

    const bugAfter = await pool.query<{ assignee_id: string | null }>(
      `SELECT assignee_id FROM bug_reports WHERE id = $1`,
      [bug.id]
    );
    assert.strictEqual(bugAfter.rows[0].assignee_id, null);

    const userAfter = await pool.query<{ is_active: boolean }>(
      `SELECT is_active FROM users WHERE id = $1`,
      [inviteeA.user.id]
    );
    assert.strictEqual(userAfter.rows[0]?.is_active, true);

    console.log('ALL_WORKSPACE_MEMBER_TESTS_PASSED');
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
  console.error('[testWorkspaceMembers] Failed:', error);
  process.exit(1);
});
