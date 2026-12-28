import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import { AddressInfo } from 'net';
import { Pool } from 'pg';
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
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run workspace tests.');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = env.corsOrigin;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const owner = await registerUser(
      { email: `ws.owner.${suffix}@example.com`, password: 'WorkspaceStrong123', fullName: 'WS Owner' },
      {},
      pool
    );
    const admin = await registerUser(
      { email: `ws.admin.${suffix}@example.com`, password: 'WorkspaceStrong123', fullName: 'WS Admin' },
      {},
      pool
    );
    const member = await registerUser(
      { email: `ws.member.${suffix}@example.com`, password: 'WorkspaceStrong123', fullName: 'WS Member' },
      {},
      pool
    );
    const viewer = await registerUser(
      { email: `ws.viewer.${suffix}@example.com`, password: 'WorkspaceStrong123', fullName: 'WS Viewer' },
      {},
      pool
    );
    const outsider = await registerUser(
      { email: `ws.outsider.${suffix}@example.com`, password: 'WorkspaceStrong123', fullName: 'WS Outsider' },
      {},
      pool
    );

    createdUserIds.push(
      owner.user.id,
      admin.user.id,
      member.user.id,
      viewer.user.id,
      outsider.user.id
    );

    const authHeaders = (user: typeof owner, withCsrf = false): Record<string, string> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.accessToken}`,
      };
      if (withCsrf) {
        headers.Origin = origin;
        headers.Cookie = `${CSRF_COOKIE_NAME}=${user.csrfToken}`;
        headers['X-CSRF-Token'] = user.csrfToken;
      }
      return headers;
    };

    // 1. Unauthenticated requests rejected (401)
    assert.strictEqual((await fetch(`${baseUrl}/api/workspaces`)).status, 401);
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'No Auth' }),
        })
      ).status,
      401
    );

    // 2. CSRF & Origin protection on POST /api/workspaces (403)
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces`, {
          method: 'POST',
          headers: authHeaders(owner, false),
          body: JSON.stringify({ name: 'Missing CSRF' }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces`, {
          method: 'POST',
          headers: {
            ...authHeaders(owner, true),
            Origin: 'https://evil.example',
          },
          body: JSON.stringify({ name: 'Bad Origin' }),
        })
      ).status,
      403
    );

    // 3. Invalid request data returns 400
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces`, {
          method: 'POST',
          headers: authHeaders(owner, true),
          body: JSON.stringify({ name: 'A' }),
        })
      ).status,
      400
    );
    console.log('✓ Authentication, CSRF/Origin, and input validation checks passed');

    // 4. Successful workspace creation + owner membership + spoofed createdBy ignored
    const createRes = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: authHeaders(owner, true),
      body: JSON.stringify({
        name: 'Platform Core',
        description: 'Telemetry and triage workspace',
        organizationName: 'DebugBridge Labs',
        region: 'us-west-2',
        createdBy: outsider.user.id,
        userId: outsider.user.id,
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const createJson = (await createRes.json()) as {
      status: string;
      workspace: {
        id: string;
        name: string;
        slug: string;
        description: string;
        organizationName: string;
        region: string;
        role: string;
        memberCount: number;
      };
    };
    const wsId = createJson.workspace.id;
    createdWorkspaceIds.push(wsId);

    assert.strictEqual(createJson.workspace.name, 'Platform Core');
    assert.strictEqual(createJson.workspace.description, 'Telemetry and triage workspace');
    assert.strictEqual(createJson.workspace.organizationName, 'DebugBridge Labs');
    assert.strictEqual(createJson.workspace.region, 'us-west-2');
    assert.strictEqual(createJson.workspace.role, 'owner');
    assert.strictEqual(createJson.workspace.memberCount, 1);

    // Verify DB workspace & owner membership directly
    const dbWs = await pool.query<{ created_by: string; description: string }>(
      `SELECT created_by, description FROM workspaces WHERE id = $1`,
      [wsId]
    );
    assert.strictEqual(dbWs.rows[0].created_by, owner.user.id);
    assert.strictEqual(dbWs.rows[0].description, 'Telemetry and triage workspace');

    const dbOwnerMember = await pool.query<{
      role: string;
      status: string;
      joined_at: string | null;
    }>(
      `SELECT role, status, joined_at::text
       FROM workspace_members
       WHERE workspace_id = $1 AND user_id = $2`,
      [wsId, owner.user.id]
    );
    assert.strictEqual(dbOwnerMember.rows.length, 1);
    assert.strictEqual(dbOwnerMember.rows[0].role, 'owner');
    assert.strictEqual(dbOwnerMember.rows[0].status, 'active');
    assert.ok(dbOwnerMember.rows[0].joined_at);

    // Explicit duplicate slug returns 409
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces`, {
          method: 'POST',
          headers: authHeaders(owner, true),
          body: JSON.stringify({ name: 'Duplicate Slug', slug: createJson.workspace.slug }),
        })
      ).status,
      409
    );
    console.log('✓ Workspace creation, owner membership, and slug uniqueness verified');

    // 5. Atomic transaction rollback on membership failure (no orphaned workspace row)
    const rollbackName = `Rollback WS ${suffix}`;
    const rollbackSlug = `rollback-ws-${suffix.replace('.', '-')}`;
    const failingPool = {
      query: (...args: unknown[]) => (pool.query as (...a: unknown[]) => Promise<unknown>)(...args),
      connect: async () => {
        const realClient = await pool.connect();
        return {
          query: async (sql: string, params?: unknown[]) => {
            if (typeof sql === 'string' && sql.includes('INSERT INTO workspace_members')) {
              throw new Error('Simulated membership insert failure');
            }
            return realClient.query(sql, params);
          },
          release: () => realClient.release(),
        };
      },
    } as unknown as Pool;

    await assert.rejects(
      () =>
        createWorkspace(
          owner.user.id,
          { name: rollbackName, slug: rollbackSlug, region: 'us-east-1' },
          failingPool
        ),
      /Simulated membership insert failure/
    );
    const orphanCheck = await pool.query<{ id: string }>(
      `SELECT id FROM workspaces WHERE slug = $1`,
      [rollbackSlug]
    );
    assert.strictEqual(orphanCheck.rows.length, 0, 'Expected rollback to leave 0 orphaned workspaces');
    console.log('✓ Atomic workspace creation rollback verified against PostgreSQL');

    // 6. Outsider workspace creation & isolation on GET /api/workspaces and GET /api/workspaces/:id
    const outsiderWsRes = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: authHeaders(outsider, true),
      body: JSON.stringify({ name: 'Outsider Private WS' }),
    });
    assert.strictEqual(outsiderWsRes.status, 201);
    const outsiderWsId = ((await outsiderWsRes.json()) as { workspace: { id: string } }).workspace
      .id;
    createdWorkspaceIds.push(outsiderWsId);

    const ownerListRes = await fetch(`${baseUrl}/api/workspaces`, {
      headers: authHeaders(owner),
    });
    assert.strictEqual(ownerListRes.status, 200);
    const ownerList = ((await ownerListRes.json()) as { workspaces: Array<{ id: string }> })
      .workspaces;
    assert.strictEqual(ownerList.some((w) => w.id === wsId), true);
    assert.strictEqual(ownerList.some((w) => w.id === outsiderWsId), false);

    // Outsider cannot view owner's workspace (403); invalid UUID -> 400; nonexistent -> 404
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsId}`, {
          headers: authHeaders(outsider),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/not-a-uuid`, {
          headers: authHeaders(owner),
        })
      ).status,
      400
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${crypto.randomUUID()}`, {
          headers: authHeaders(owner),
        })
      ).status,
      404
    );

    const detailRes = await fetch(`${baseUrl}/api/workspaces/${wsId}`, {
      headers: authHeaders(owner),
    });
    assert.strictEqual(detailRes.status, 200);
    console.log('✓ Workspace listing isolation, details lookup, and error status codes verified');

    // 7. Add admin, member, and viewer to wsId and verify PATCH & archive permissions
    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status)
       VALUES
         ($1, $2, 'admin', 'active'),
         ($1, $3, 'member', 'active'),
         ($1, $4, 'viewer', 'active')`,
      [wsId, admin.user.id, member.user.id, viewer.user.id]
    );

    // Empty PATCH body -> 400
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsId}`, {
          method: 'PATCH',
          headers: authHeaders(owner, true),
          body: JSON.stringify({}),
        })
      ).status,
      400
    );

    // Missing CSRF on PATCH -> 403
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsId}`, {
          method: 'PATCH',
          headers: authHeaders(owner, false),
          body: JSON.stringify({ name: 'No CSRF' }),
        })
      ).status,
      403
    );

    // Owner updates workspace -> 200
    const ownerPatchRes = await fetch(`${baseUrl}/api/workspaces/${wsId}`, {
      method: 'PATCH',
      headers: authHeaders(owner, true),
      body: JSON.stringify({
        name: 'Platform Core v2',
        description: 'Updated by owner',
      }),
    });
    assert.strictEqual(ownerPatchRes.status, 200);
    const ownerPatched = (
      (await ownerPatchRes.json()) as { workspace: { name: string; description: string } }
    ).workspace;
    assert.strictEqual(ownerPatched.name, 'Platform Core v2');
    assert.strictEqual(ownerPatched.description, 'Updated by owner');

    // Admin updates workspace -> 200
    const adminPatchRes = await fetch(`${baseUrl}/api/workspaces/${wsId}`, {
      method: 'PATCH',
      headers: authHeaders(admin, true),
      body: JSON.stringify({
        description: 'Updated by admin',
      }),
    });
    assert.strictEqual(adminPatchRes.status, 200);
    const adminPatched = (
      (await adminPatchRes.json()) as { workspace: { description: string; role: string } }
    ).workspace;
    assert.strictEqual(adminPatched.description, 'Updated by admin');
    assert.strictEqual(adminPatched.role, 'admin');

    // Member, viewer, and outsider denied PATCH -> 403
    for (const deniedUser of [member, viewer, outsider]) {
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/workspaces/${wsId}`, {
            method: 'PATCH',
            headers: authHeaders(deniedUser, true),
            body: JSON.stringify({ name: 'Unauthorized Update' }),
          })
        ).status,
        403
      );
    }
    console.log('✓ Workspace PATCH permissions (owner/admin allowed, member/viewer/outsider denied) verified');

    // 8. Archive permissions: only owner allowed; admin/member/viewer/outsider denied; CSRF required; soft-archive only
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/workspaces/${wsId}/archive`, {
          method: 'POST',
          headers: authHeaders(owner, false),
        })
      ).status,
      403
    );

    for (const nonOwner of [admin, member, viewer, outsider]) {
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/workspaces/${wsId}/archive`, {
            method: 'POST',
            headers: authHeaders(nonOwner, true),
          })
        ).status,
        403
      );
    }

    const archiveRes = await fetch(`${baseUrl}/api/workspaces/${wsId}/archive`, {
      method: 'POST',
      headers: authHeaders(owner, true),
    });
    assert.strictEqual(archiveRes.status, 200);

    // Row still exists in PostgreSQL with archived_at set (not physically deleted)
    const archivedDb = await pool.query<{ archived_at: string | null }>(
      `SELECT archived_at::text FROM workspaces WHERE id = $1`,
      [wsId]
    );
    assert.strictEqual(archivedDb.rows.length, 1);
    assert.ok(archivedDb.rows[0].archived_at, 'Expected archived_at timestamp to be set');

    // Subsequent GET /workspaces excludes it and GET /workspaces/:id returns 404
    const postArchiveList = (
      (
        await (
          await fetch(`${baseUrl}/api/workspaces`, { headers: authHeaders(owner) })
        ).json()
      ) as { workspaces: Array<{ id: string }> }
    ).workspaces;
    assert.strictEqual(postArchiveList.some((w) => w.id === wsId), false);
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/workspaces/${wsId}`, { headers: authHeaders(owner) })).status,
      404
    );
    console.log('✓ Owner-only workspace soft-archive and post-archive isolation verified');

    console.log('\nAll Step 4.1 workspace API & authorization tests passed cleanly.');
  } finally {
    if (createdWorkspaceIds.length > 0) {
      await pool
        .query(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [createdWorkspaceIds])
        .catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await pool
        .query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds])
        .catch(() => {});
    }

    if (originalJwtSecret === undefined) {
      delete process.env.JWT_ACCESS_SECRET;
    } else {
      process.env.JWT_ACCESS_SECRET = originalJwtSecret;
    }

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDbPool();
  }
};

runTests().catch((error) => {
  const message = error instanceof Error ? error.message : 'Workspace test suite failed';
  console.error(`[Workspace Test Error] ${message}`);
  process.exitCode = 1;
});
