import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import { AddressInfo } from 'net';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { authenticate } from '../middleware/authenticate';
import { requireProjectAccess, requireWorkspaceMember } from '../middleware/authorize';
import { errorHandler } from '../middleware/errorHandler';
import { registerUser } from '../services/auth.service';
import { generateAccessToken, verifyAccessToken } from '../utils/tokens';

const runTests = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalIssuer = process.env.JWT_ISSUER;
  const originalAudience = process.env.JWT_AUDIENCE;

  const secret = crypto.randomBytes(48).toString('hex');
  process.env.JWT_ACCESS_SECRET = secret;
  delete process.env.JWT_ISSUER;
  delete process.env.JWT_AUDIENCE;

  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run authz tests.');

  // Mount /api/auth + test RBAC routes using the real authenticate & authorize middleware
  const app = createApp();
  const rbacRouter = express.Router();

  rbacRouter.get(
    '/workspaces/:workspaceId/read',
    authenticate,
    requireWorkspaceMember(),
    (req, res) => {
      res.status(200).json({ auth: req.auth, workspace: req.workspace });
    }
  );
  rbacRouter.post(
    '/workspaces/:workspaceId/admin-only',
    authenticate,
    requireWorkspaceMember(['owner', 'admin']),
    (req, res) => {
      res.status(200).json({ workspace: req.workspace });
    }
  );
  rbacRouter.post(
    '/workspaces/:workspaceId/owner-only',
    authenticate,
    requireWorkspaceMember(['owner']),
    (req, res) => {
      res.status(200).json({ workspace: req.workspace });
    }
  );
  rbacRouter.get(
    '/workspaces/:workspaceId/projects/:projectId/read',
    authenticate,
    requireWorkspaceMember(),
    requireProjectAccess(),
    (req, res) => {
      res.status(200).json({ workspace: req.workspace, project: req.project });
    }
  );
  rbacRouter.post(
    '/workspaces/:workspaceId/projects/:projectId/triage',
    authenticate,
    requireWorkspaceMember(['owner', 'admin', 'member']),
    requireProjectAccess(['lead', 'triager']),
    (req, res) => {
      res.status(200).json({ project: req.project });
    }
  );
  rbacRouter.post(
    '/workspaces/:workspaceId/projects/:projectId/contribute',
    authenticate,
    requireWorkspaceMember(['owner', 'admin', 'member']),
    requireProjectAccess(['lead', 'contributor']),
    (req, res) => {
      res.status(200).json({ project: req.project });
    }
  );

  // Build standalone test app that wraps createApp routes + RBAC test router before errorHandler
  const testApp = express();
  testApp.use(express.json());
  testApp.use('/rbac-test', rbacRouter);
  testApp.use(errorHandler);
  testApp.use(app);

  const server = http.createServer(app);
  const rbacServer = http.createServer(testApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => rbacServer.listen(0, '127.0.0.1', resolve));

  const apiBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const rbacBase = `http://127.0.0.1:${(rbacServer.address() as AddressInfo).port}/rbac-test`;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const ownerA = await registerUser(
      { email: `owner.a.${suffix}@example.com`, password: 'AuthzStrong123', fullName: 'Owner Alpha' },
      {},
      pool
    );
    const adminA = await registerUser(
      { email: `admin.a.${suffix}@example.com`, password: 'AuthzStrong123', fullName: 'Admin Alpha' },
      {},
      pool
    );
    const memberA = await registerUser(
      { email: `member.a.${suffix}@example.com`, password: 'AuthzStrong123', fullName: 'Member Alpha' },
      {},
      pool
    );
    const viewerA = await registerUser(
      { email: `viewer.a.${suffix}@example.com`, password: 'AuthzStrong123', fullName: 'Viewer Alpha' },
      {},
      pool
    );
    const invitedA = await registerUser(
      { email: `invited.a.${suffix}@example.com`, password: 'AuthzStrong123', fullName: 'Invited Alpha' },
      {},
      pool
    );
    const ownerB = await registerUser(
      { email: `owner.b.${suffix}@example.com`, password: 'AuthzStrong123', fullName: 'Owner Beta' },
      {},
      pool
    );

    createdUserIds.push(
      ownerA.user.id,
      adminA.user.id,
      memberA.user.id,
      viewerA.user.id,
      invitedA.user.id,
      ownerB.user.id
    );

    // Seed Workspace A, Workspace B, memberships, and Projects A1, A2, B1
    const wsARes = await pool.query<{ id: string }>(
      `INSERT INTO workspaces (name, slug, created_by)
       VALUES ($1, $2, $3) RETURNING id`,
      ['Alpha Workspace', `alpha-ws-${suffix.replace('.', '-')}`, ownerA.user.id]
    );
    const wsAId = wsARes.rows[0].id;
    createdWorkspaceIds.push(wsAId);

    const wsBRes = await pool.query<{ id: string }>(
      `INSERT INTO workspaces (name, slug, created_by)
       VALUES ($1, $2, $3) RETURNING id`,
      ['Beta Workspace', `beta-ws-${suffix.replace('.', '-')}`, ownerB.user.id]
    );
    const wsBId = wsBRes.rows[0].id;
    createdWorkspaceIds.push(wsBId);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status)
       VALUES
         ($1, $2, 'owner', 'active'),
         ($1, $3, 'admin', 'active'),
         ($1, $4, 'member', 'active'),
         ($1, $5, 'viewer', 'active'),
         ($6, $7, 'owner', 'active')`,
      [wsAId, ownerA.user.id, adminA.user.id, memberA.user.id, viewerA.user.id, wsBId, ownerB.user.id]
    );

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'invited', NULL)`,
      [wsAId, invitedA.user.id]
    );

    const projA1Res = await pool.query<{ id: string }>(
      `INSERT INTO projects (workspace_id, name, slug, issue_prefix, created_by)
       VALUES ($1, 'Alpha Core', 'alpha-core', 'AC', $2) RETURNING id`,
      [wsAId, ownerA.user.id]
    );
    const projA1Id = projA1Res.rows[0].id;

    const projA2Res = await pool.query<{ id: string }>(
      `INSERT INTO projects (workspace_id, name, slug, issue_prefix, created_by)
       VALUES ($1, 'Alpha Docs', 'alpha-docs', 'AD', $2) RETURNING id`,
      [wsAId, ownerA.user.id]
    );
    const projA2Id = projA2Res.rows[0].id;

    const projB1Res = await pool.query<{ id: string }>(
      `INSERT INTO projects (workspace_id, name, slug, issue_prefix, created_by)
       VALUES ($1, 'Beta Core', 'beta-core', 'BC', $2) RETURNING id`,
      [wsBId, ownerB.user.id]
    );
    const projB1Id = projB1Res.rows[0].id;

    // Assign memberA as 'contributor' on projA1, viewerA as 'viewer' on projA1 (no access on projA2)
    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES
         ($1, $2, $3, 'contributor'),
         ($1, $2, $4, 'viewer')`,
      [wsAId, projA1Id, memberA.user.id, viewerA.user.id]
    );

    // 1. Missing Bearer token & malformed Authorization -> 401
    for (const headers of [
      {},
      { Authorization: 'Basic dXNlcjpwYXNz' },
      { Authorization: 'Bearer ' },
      { Authorization: 'Bearer not-a-jwt' },
    ]) {
      const res = await fetch(`${apiBase}/api/auth/me`, {
        headers: headers as Record<string, string>,
      });
      assert.strictEqual(res.status, 401);
    }

    // 2. Invalid JWTs (wrong secret, tampered, non-UUID sub/sid, wrong type, expired) -> 401
    const ownerAClaims = verifyAccessToken(ownerA.accessToken);
    const wrongSecretJwt = jwt.sign(
      { sub: ownerA.user.id, sid: ownerAClaims.sid, type: 'access' },
      'wrong-secret-012345678901234567890123456789',
      { algorithm: 'HS256', expiresIn: '15m' }
    );
    const nonUuidJwt = jwt.sign(
      { sub: 'not-a-uuid', sid: 'also-not-a-uuid', type: 'access' },
      secret,
      { algorithm: 'HS256', expiresIn: '15m' }
    );
    const wrongTypeJwt = jwt.sign(
      { sub: ownerA.user.id, sid: ownerAClaims.sid, type: 'refresh' },
      secret,
      { algorithm: 'HS256', expiresIn: '15m' }
    );
    const expiredJwt = jwt.sign(
      { sub: ownerA.user.id, sid: ownerAClaims.sid, type: 'access' },
      secret,
      { algorithm: 'HS256', expiresIn: -10 }
    );

    for (const badToken of [wrongSecretJwt, nonUuidJwt, wrongTypeJwt, expiredJwt]) {
      const res = await fetch(`${apiBase}/api/auth/me`, {
        headers: { Authorization: `Bearer ${badToken}` },
      });
      assert.strictEqual(res.status, 401);
    }
    console.log('✓ Missing, malformed, wrong-secret, non-UUID, wrong-type, and expired JWTs return HTTP 401');

    // 3. Optional JWT issuer / audience verification
    process.env.JWT_ISSUER = 'debugbridge-api';
    process.env.JWT_AUDIENCE = 'debugbridge-web';
    const scopedToken = generateAccessToken({ userId: ownerA.user.id, sessionId: ownerAClaims.sid });
    const scopedOkRes = await fetch(`${apiBase}/api/auth/me`, {
      headers: { Authorization: `Bearer ${scopedToken}` },
    });
    assert.strictEqual(scopedOkRes.status, 200);

    // Token issued without expected issuer/audience is rejected (401)
    const oldUnsignedScopedRes = await fetch(`${apiBase}/api/auth/me`, {
      headers: { Authorization: `Bearer ${ownerA.accessToken}` },
    });
    assert.strictEqual(oldUnsignedScopedRes.status, 401);
    delete process.env.JWT_ISSUER;
    delete process.env.JWT_AUDIENCE;
    console.log('✓ Optional JWT issuer and audience validation verified');

    // 4. Valid JWT -> GET /api/auth/me returns safe user + active workspaces
    const meRes = await fetch(`${apiBase}/api/auth/me`, {
      headers: { Authorization: `Bearer ${ownerA.accessToken}` },
    });
    assert.strictEqual(meRes.status, 200);
    const meJson = (await meRes.json()) as {
      status: string;
      user: Record<string, unknown>;
      workspaces: Array<{ id: string; role: string }>;
    };
    assert.strictEqual(meJson.status, 'success');
    assert.strictEqual(meJson.user.id, ownerA.user.id);
    assert.strictEqual('password_hash' in meJson.user, false);
    assert.strictEqual(meJson.workspaces.length, 1);
    assert.strictEqual(meJson.workspaces[0].id, wsAId);
    assert.strictEqual(meJson.workspaces[0].role, 'owner');
    console.log('✓ GET /api/auth/me returns safe user profile and active workspaces');

    // 5. Workspace role permissions & active membership enforcement
    for (const user of [ownerA, adminA, memberA, viewerA]) {
      const readRes = await fetch(`${rbacBase}/workspaces/${wsAId}/read`, {
        headers: { Authorization: `Bearer ${user.accessToken}` },
      });
      assert.strictEqual(readRes.status, 200);
    }

    // Invited member rejected (403)
    const invitedRes = await fetch(`${rbacBase}/workspaces/${wsAId}/read`, {
      headers: { Authorization: `Bearer ${invitedA.accessToken}` },
    });
    assert.strictEqual(invitedRes.status, 403);

    // Admin-only route: owner/admin -> 200; member/viewer -> 403
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/admin-only`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${ownerA.accessToken}` },
        })
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/admin-only`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminA.accessToken}` },
        })
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/admin-only`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/admin-only`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${viewerA.accessToken}` },
        })
      ).status,
      403
    );

    // Owner-only route: owner -> 200; admin -> 403
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/owner-only`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${ownerA.accessToken}` },
        })
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/owner-only`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminA.accessToken}` },
        })
      ).status,
      403
    );

    // Nonexistent workspace -> 404; invalid UUID -> 400
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${crypto.randomUUID()}/read`, {
          headers: { Authorization: `Bearer ${ownerA.accessToken}` },
        })
      ).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/not-a-uuid/read`, {
          headers: { Authorization: `Bearer ${ownerA.accessToken}` },
        })
      ).status,
      400
    );
    console.log('✓ Workspace role permissions (owner, admin, member, viewer) and status codes verified');

    // 6. Cross-workspace access blocked (403)
    const crossWsRes = await fetch(`${rbacBase}/workspaces/${wsBId}/read`, {
      headers: { Authorization: `Bearer ${ownerA.accessToken}` },
    });
    assert.strictEqual(crossWsRes.status, 403);
    console.log('✓ Cross-workspace access blocked with HTTP 403');

    // 7. Project role permissions (lead, contributor, triager, viewer) & cross-project checks
    // memberA (contributor on projA1) can read and contribute, cannot triage
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA1Id}/read`, {
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA1Id}/contribute`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA1Id}/triage`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      403
    );

    // Promote memberA to 'triager' on projA1 -> triage succeeds, contribute fails (403)
    await pool.query(
      `UPDATE project_members SET role = 'triager' WHERE project_id = $1 AND user_id = $2`,
      [projA1Id, memberA.user.id]
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA1Id}/triage`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA1Id}/contribute`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      403
    );

    // Promote memberA to 'lead' -> both triage and contribute succeed
    await pool.query(
      `UPDATE project_members SET role = 'lead' WHERE project_id = $1 AND user_id = $2`,
      [projA1Id, memberA.user.id]
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA1Id}/triage`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA1Id}/contribute`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      200
    );

    // viewerA (project 'viewer') can read (200), cannot contribute or triage (403)
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA1Id}/read`, {
          headers: { Authorization: `Bearer ${viewerA.accessToken}` },
        })
      ).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA1Id}/contribute`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${viewerA.accessToken}` },
        })
      ).status,
      403
    );

    // Workspace admin/owner has workspace-scoped project access even without project_members row
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA2Id}/contribute`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminA.accessToken}` },
        })
      ).status,
      200
    );

    // Cross-project within same workspace without project membership -> 403
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projA2Id}/read`, {
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      403
    );

    // Cross-workspace project lookup (/workspaces/:wsA/projects/:projB1) -> 404 (no enumeration)
    assert.strictEqual(
      (
        await fetch(`${rbacBase}/workspaces/${wsAId}/projects/${projB1Id}/read`, {
          headers: { Authorization: `Bearer ${ownerA.accessToken}` },
        })
      ).status,
      404
    );
    console.log('✓ Project role permissions (lead, contributor, triager, viewer) & cross-project isolation verified');

    // 8. Revoked session, inactive user, and soft-deleted user -> 401
    await pool.query(`UPDATE user_sessions SET revoked_at = NOW() WHERE id = $1`, [
      ownerAClaims.sid,
    ]);
    assert.strictEqual(
      (
        await fetch(`${apiBase}/api/auth/me`, {
          headers: { Authorization: `Bearer ${ownerA.accessToken}` },
        })
      ).status,
      401
    );

    await pool.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [adminA.user.id]);
    assert.strictEqual(
      (
        await fetch(`${apiBase}/api/auth/me`, {
          headers: { Authorization: `Bearer ${adminA.accessToken}` },
        })
      ).status,
      401
    );

    await pool.query(`UPDATE users SET deleted_at = NOW() WHERE id = $1`, [memberA.user.id]);
    assert.strictEqual(
      (
        await fetch(`${apiBase}/api/auth/me`, {
          headers: { Authorization: `Bearer ${memberA.accessToken}` },
        })
      ).status,
      401
    );
    console.log('✓ Revoked session, inactive user, and deleted user immediately rejected (401)');

    console.log('\nAll Step 3.6 authentication and RBAC authorization tests passed cleanly.');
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
    if (originalIssuer === undefined) {
      delete process.env.JWT_ISSUER;
    } else {
      process.env.JWT_ISSUER = originalIssuer;
    }
    if (originalAudience === undefined) {
      delete process.env.JWT_AUDIENCE;
    } else {
      process.env.JWT_AUDIENCE = originalAudience;
    }

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => rbacServer.close(() => resolve()));
    await closeDbPool();
  }
};

runTests().catch((error) => {
  const message = error instanceof Error ? error.message : 'Authorization test suite failed';
  console.error(`[Authz Test Error] ${message}`);
  process.exitCode = 1;
});
