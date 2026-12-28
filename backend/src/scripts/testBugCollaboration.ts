import assert from 'assert';
import crypto from 'crypto';
import fsPromises from 'fs/promises';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { env } from '../config/env';
import { CSRF_COOKIE_NAME } from '../controllers/auth.controller';
import { registerUser } from '../services/auth.service';
import { createBugReport } from '../services/bug.service';
import { uploadBugAttachment } from '../services/bugCollaboration.service';
import { createProject } from '../services/project.service';
import { createWorkspace } from '../services/workspace.service';

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
]);

const countFilesRecursive = async (dirPath: string): Promise<number> => {
  try {
    const entries = await fsPromises.readdir(dirPath, { withFileTypes: true });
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
  } catch {
    return 0;
  }
};

const runTests = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const originalUploadDir = process.env.UPLOAD_LOCAL_DIR;
  const originalMaxBytes = process.env.UPLOAD_MAX_BYTES;

  const tempUploadDir = path.join(
    os.tmpdir(),
    `debugbridge-test-uploads-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  );
  process.env.JWT_ACCESS_SECRET = crypto.randomBytes(48).toString('hex');
  process.env.UPLOAD_LOCAL_DIR = tempUploadDir;

  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run collaboration tests.');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = env.corsOrigin;

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const owner = await registerUser(
      { email: `collab.owner.${suffix}@example.com`, password: 'CollabStrong123', fullName: 'Lead Owner' },
      {},
      pool
    );
    const devA = await registerUser(
      { email: `collab.deva.${suffix}@example.com`, password: 'CollabStrong123', fullName: 'Dev Alpha' },
      {},
      pool
    );
    const devB = await registerUser(
      { email: `collab.devb.${suffix}@example.com`, password: 'CollabStrong123', fullName: 'Dev Beta' },
      {},
      pool
    );
    const viewer = await registerUser(
      { email: `collab.viewer.${suffix}@example.com`, password: 'CollabStrong123', fullName: 'WS Viewer' },
      {},
      pool
    );
    const outsider = await registerUser(
      { email: `collab.outsider.${suffix}@example.com`, password: 'CollabStrong123', fullName: 'Outsider' },
      {},
      pool
    );

    createdUserIds.push(
      owner.user.id,
      devA.user.id,
      devB.user.id,
      viewer.user.id,
      outsider.user.id
    );

    const authHeaders = (
      user: typeof owner,
      opts: {
        withCsrf?: boolean;
        isMultipart?: boolean;
        projectId?: string;
        customOrigin?: string;
      } = {}
    ): Record<string, string> => {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${user.accessToken}`,
      };
      if (!opts.isMultipart) {
        headers['Content-Type'] = 'application/json';
      }
      if (opts.projectId) {
        headers['X-Project-Id'] = opts.projectId;
      }
      if (opts.withCsrf) {
        headers.Origin = opts.customOrigin ?? origin;
        headers.Cookie = `${CSRF_COOKIE_NAME}=${user.csrfToken}`;
        headers['X-CSRF-Token'] = user.csrfToken;
      }
      return headers;
    };

    const wsA = await createWorkspace(
      owner.user.id,
      { name: `Collab Workspace ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(wsA.id);

    await pool.query(
      `
      INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
      VALUES
        ($1, $2, 'member', 'active', NOW()),
        ($1, $3, 'member', 'active', NOW()),
        ($1, $4, 'viewer', 'active', NOW())
      `,
      [wsA.id, devA.user.id, devB.user.id, viewer.user.id]
    );

    const proj1 = await createProject(wsA.id, owner.user.id, 'owner', {
      name: 'Evidence Engine',
      issuePrefix: 'EVD',
      environment: 'production',
      healthStatus: 'healthy',
    });
    const proj2 = await createProject(wsA.id, owner.user.id, 'owner', {
      name: 'Other Isolated Project',
      issuePrefix: 'OTH',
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
      [wsA.id, proj1.id, devA.user.id, devB.user.id, viewer.user.id]
    );

    const bug = await createBugReport(proj1.id, wsA.id, devA.user.id, {
      title: 'Race condition drops webhook logs',
      severity: 'high',
      priority: 'urgent',
      reproductionSteps: [],
    });

    // =========================================================
    // 1. COMMENTS
    // =========================================================
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/comments`, {
          method: 'POST',
          headers: authHeaders(viewer, { withCsrf: true }),
          body: JSON.stringify({ body: 'Viewer cannot comment' }),
        })
      ).status,
      403
    );

    const commentRes = await fetch(`${baseUrl}/api/bugs/${bug.id}/comments`, {
      method: 'POST',
      headers: authHeaders(devA, { withCsrf: true }),
      body: JSON.stringify({ body: 'Reproduced locally under high concurrency.' }),
    });
    assert.strictEqual(commentRes.status, 201);
    const comment1 = (
      (await commentRes.json()) as {
        comment: { id: string; body: string; author: { id: string }; editedAt: string | null };
      }
    ).comment;
    assert.strictEqual(comment1.author.id, devA.user.id);
    assert.strictEqual(comment1.editedAt, null);

    // Other contributor/triager (devB) cannot edit devA's comment -> 403
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/comments/${comment1.id}`, {
          method: 'PATCH',
          headers: authHeaders(devB, { withCsrf: true }),
          body: JSON.stringify({ body: 'Unauthorized overwrite' }),
        })
      ).status,
      403
    );

    // Author edits own comment -> 200 & editedAt set
    const editCommentRes = await fetch(`${baseUrl}/api/bugs/${bug.id}/comments/${comment1.id}`, {
      method: 'PATCH',
      headers: authHeaders(devA, { withCsrf: true }),
      body: JSON.stringify({ body: 'Reproduced locally with 16 concurrent workers.' }),
    });
    assert.strictEqual(editCommentRes.status, 200);
    const editedComment = ((await editCommentRes.json()) as { comment: typeof comment1 }).comment;
    assert.ok(editedComment.editedAt);

    // Create second comment by devB, verify chronological listing, then project lead deletes comment1
    await fetch(`${baseUrl}/api/bugs/${bug.id}/comments`, {
      method: 'POST',
      headers: authHeaders(devB, { withCsrf: true }),
      body: JSON.stringify({ body: 'Confirmed stack trace on worker pool.' }),
    });

    const listCommentsRes = await fetch(`${baseUrl}/api/bugs/${bug.id}/comments`, {
      headers: authHeaders(viewer),
    });
    assert.strictEqual(listCommentsRes.status, 200);
    const listedComments = (
      (await listCommentsRes.json()) as { comments: Array<{ id: string; body: string }> }
    ).comments;
    assert.strictEqual(listedComments.length, 2);
    assert.strictEqual(listedComments[0].id, comment1.id);

    // Non-author non-lead devB cannot delete comment1 -> 403
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/comments/${comment1.id}`, {
          method: 'DELETE',
          headers: authHeaders(devB, { withCsrf: true }),
        })
      ).status,
      403
    );

    // Lead deletes comment1 -> 200
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/comments/${comment1.id}`, {
          method: 'DELETE',
          headers: authHeaders(owner, { withCsrf: true }),
        })
      ).status,
      200
    );

    const listAfterDel = (
      (await (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/comments`, { headers: authHeaders(devA) })
      ).json()) as { comments: Array<{ id: string }> }
    ).comments;
    assert.strictEqual(listAfterDel.length, 1);

    // =========================================================
    // 2. EVIDENCE ATTACHMENTS
    // =========================================================
    const postFile = async (
      user: typeof owner,
      fileName: string,
      bytes: Buffer,
      mime: string
    ) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), fileName);
      return fetch(`${baseUrl}/api/bugs/${bug.id}/attachments`, {
        method: 'POST',
        headers: authHeaders(user, { withCsrf: true, isMultipart: true }),
        body: form,
      });
    };

    // Valid PNG upload
    const pngRes = await postFile(devA, '../unsafe/screenshot.png', VALID_PNG_BYTES, 'image/png');
    assert.strictEqual(pngRes.status, 201);
    const pngAtt = (
      (await pngRes.json()) as {
        attachment: { id: string; fileName: string; mimeType: string; fileSizeBytes: number };
      }
    ).attachment;
    assert.strictEqual(pngAtt.fileName, 'screenshot.png');
    assert.strictEqual(pngAtt.mimeType, 'image/png');
    assert.strictEqual(pngAtt.fileSizeBytes, VALID_PNG_BYTES.length);

    // Valid LOG file upload
    const logBytes = Buffer.from('2026-12-13 ERROR Request timed out\n', 'utf8');
    const logRes = await postFile(devB, 'worker.log', logBytes, 'text/plain');
    assert.strictEqual(logRes.status, 201);
    const logAtt = ((await logRes.json()) as { attachment: typeof pngAtt }).attachment;
    assert.strictEqual(logAtt.mimeType, 'text/plain');

    // Reject unsupported extension (.svg, .exe)
    assert.strictEqual(
      (await postFile(devA, 'payload.svg', Buffer.from('<svg></svg>'), 'image/svg+xml')).status,
      400
    );

    // Reject spoofed MIME / executable content disguised as .png or .log
    const exeHeader = Buffer.from('MZ\x90\x00\x03\x00\x00\x00fake-exe', 'binary');
    assert.strictEqual((await postFile(devA, 'malware.png', exeHeader, 'image/png')).status, 400);
    assert.strictEqual(
      (await postFile(devA, 'binary.log', VALID_PNG_BYTES, 'text/plain')).status,
      400
    );
    assert.strictEqual(
      (await postFile(devA, 'wrongmime.png', VALID_PNG_BYTES, 'text/html')).status,
      400
    );

    // Reject oversized upload (413)
    process.env.UPLOAD_MAX_BYTES = '16';
    const oversizedRes = await postFile(devA, 'too-big.png', VALID_PNG_BYTES, 'image/png');
    assert.strictEqual(oversizedRes.status, 413);
    if (originalMaxBytes === undefined) delete process.env.UPLOAD_MAX_BYTES;
    else process.env.UPLOAD_MAX_BYTES = originalMaxBytes;

    // Cross-project attachment access rejected (404), outsider rejected (403)
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/attachments/${pngAtt.id}`, {
          headers: authHeaders(owner, { projectId: proj2.id }),
        })
      ).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/attachments/${pngAtt.id}`, {
          headers: authHeaders(outsider),
        })
      ).status,
      403
    );

    // Authorized download verifies exact bytes + nosniff
    const dlRes = await fetch(`${baseUrl}/api/bugs/${bug.id}/attachments/${pngAtt.id}`, {
      headers: authHeaders(viewer),
    });
    assert.strictEqual(dlRes.status, 200);
    assert.strictEqual(dlRes.headers.get('x-content-type-options'), 'nosniff');
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.ok(dlBuf.equals(VALID_PNG_BYTES));

    // Delete log attachment verifies DB + disk removal
    const filesBeforeDelete = await countFilesRecursive(tempUploadDir);
    assert.strictEqual(filesBeforeDelete, 2);
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/attachments/${logAtt.id}`, {
          method: 'DELETE',
          headers: authHeaders(devB, { withCsrf: true }),
        })
      ).status,
      200
    );
    assert.strictEqual(await countFilesRecursive(tempUploadDir), 1);

    // Storage/DB failure leaves zero orphan files
    const filesBeforeFailure = await countFilesRecursive(tempUploadDir);
    let failedUploadRejected = false;
    try {
      await uploadBugAttachment(
        crypto.randomUUID(),
        wsA.id,
        proj1.id,
        devA.user.id,
        { buffer: VALID_PNG_BYTES, originalname: 'orphan.png', mimetype: 'image/png' }
      );
    } catch {
      failedUploadRejected = true;
    }
    assert.ok(failedUploadRejected);
    assert.strictEqual(await countFilesRecursive(tempUploadDir), filesBeforeFailure);

    // =========================================================
    // 3. CHECKLISTS
    // =========================================================
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/checklist`, {
          method: 'POST',
          headers: authHeaders(viewer, { withCsrf: true }),
          body: JSON.stringify({ title: 'Viewer blocked' }),
        })
      ).status,
      403
    );

    const addChk1Res = await fetch(`${baseUrl}/api/bugs/${bug.id}/checklist`, {
      method: 'POST',
      headers: authHeaders(devA, { withCsrf: true }),
      body: JSON.stringify({ title: 'Verify lock contention metrics' }),
    });
    assert.strictEqual(addChk1Res.status, 201);
    await fetch(`${baseUrl}/api/bugs/${bug.id}/checklist`, {
      method: 'POST',
      headers: authHeaders(devB, { withCsrf: true }),
      body: JSON.stringify({ title: 'Add integration regression test' }),
    });

    const listChkRes = await fetch(`${baseUrl}/api/bugs/${bug.id}/checklist`, {
      headers: authHeaders(devA),
    });
    const chkData1 = (await listChkRes.json()) as {
      items: Array<{ id: string; title: string; isCompleted: boolean; position: number }>;
      summary: { total: number; completed: number };
    };
    assert.strictEqual(chkData1.summary.total, 2);
    assert.strictEqual(chkData1.summary.completed, 0);

    // Complete item 1
    const completeRes = await fetch(
      `${baseUrl}/api/bugs/${bug.id}/checklist/${chkData1.items[0].id}`,
      {
        method: 'PATCH',
        headers: authHeaders(devB, { withCsrf: true }),
        body: JSON.stringify({
          title: 'Verify PostgreSQL row-lock contention metrics',
          isCompleted: true,
        }),
      }
    );
    assert.strictEqual(completeRes.status, 200);
    const completedData = (await completeRes.json()) as {
      items: Array<{
        isCompleted: boolean;
        completedBy: { id: string } | null;
        completedAt: string | null;
      }>;
      summary: { total: number; completed: number };
    };
    assert.strictEqual(completedData.summary.completed, 1);
    assert.strictEqual(completedData.items[0].completedBy?.id, devB.user.id);
    assert.ok(completedData.items[0].completedAt);

    // Reopen item 1
    const reopenChkRes = await fetch(
      `${baseUrl}/api/bugs/${bug.id}/checklist/${chkData1.items[0].id}`,
      {
        method: 'PATCH',
        headers: authHeaders(devA, { withCsrf: true }),
        body: JSON.stringify({ isCompleted: false }),
      }
    );
    assert.strictEqual(reopenChkRes.status, 200);
    const reopenedData = (await reopenChkRes.json()) as typeof completedData;
    assert.strictEqual(reopenedData.summary.completed, 0);
    assert.strictEqual(reopenedData.items[0].completedBy, null);
    assert.strictEqual(reopenedData.items[0].completedAt, null);

    // Delete item 1 -> position compacts
    const delChkRes = await fetch(
      `${baseUrl}/api/bugs/${bug.id}/checklist/${chkData1.items[0].id}`,
      {
        method: 'DELETE',
        headers: authHeaders(devA, { withCsrf: true }),
      }
    );
    assert.strictEqual(delChkRes.status, 200);
    const afterDelChk = (await delChkRes.json()) as typeof chkData1;
    assert.strictEqual(afterDelChk.items.length, 1);
    assert.strictEqual(afterDelChk.items[0].position, 1);

    // =========================================================
    // 4. ACTIVITY TIMELINE
    // =========================================================
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/bugs/${bug.id}/activity`, { headers: authHeaders(outsider) }))
        .status,
      403
    );

    const activityRes = await fetch(`${baseUrl}/api/bugs/${bug.id}/activity`, {
      headers: authHeaders(viewer),
    });
    assert.strictEqual(activityRes.status, 200);
    const activityEvents = (
      (await activityRes.json()) as {
        activityEvents: Array<{ eventType: string; createdAt: string }>;
      }
    ).activityEvents;

    const types = activityEvents.map((e) => e.eventType);
    assert.ok(types.includes('bug_created'));
    assert.ok(types.includes('comment_added'));
    assert.ok(types.includes('attachment_added'));
    assert.ok(types.includes('checklist_updated'));

    for (let i = 1; i < activityEvents.length; i += 1) {
      assert.ok(
        new Date(activityEvents[i].createdAt).getTime() >=
          new Date(activityEvents[i - 1].createdAt).getTime(),
        'Activity events must be chronologically ordered'
      );
    }

    // =========================================================
    // 5. SOFT-DELETE BUG REPORT
    // =========================================================
    // Unrelated triager (devB, not reporter and not lead) cannot delete -> 403
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}`, {
          method: 'DELETE',
          headers: authHeaders(devB, { withCsrf: true }),
        })
      ).status,
      403
    );

    // Reporter (devA) soft-deletes bug -> 200, cleans up remaining png attachment, preserves DB row
    const deleteBugRes = await fetch(`${baseUrl}/api/bugs/${bug.id}`, {
      method: 'DELETE',
      headers: authHeaders(devA, { withCsrf: true }),
    });
    assert.strictEqual(deleteBugRes.status, 200);

    // Storage cleaned up (0 files left)
    assert.strictEqual(await countFilesRecursive(tempUploadDir), 0);

    // Deleted bug excluded from queue & returns 404 on normal endpoints
    const queueAfterDel = (
      (await (
        await fetch(`${baseUrl}/api/projects/${proj1.id}/bugs`, { headers: authHeaders(owner) })
      ).json()) as { bugs: Array<{ id: string }> }
    ).bugs;
    assert.ok(!queueAfterDel.some((b) => b.id === bug.id));

    for (const endpoint of [
      `/api/bugs/${bug.id}`,
      `/api/bugs/${bug.id}/comments`,
      `/api/bugs/${bug.id}/attachments`,
      `/api/bugs/${bug.id}/checklist`,
      `/api/bugs/${bug.id}/activity`,
    ]) {
      assert.strictEqual(
        (await fetch(`${baseUrl}${endpoint}`, { headers: authHeaders(owner) })).status,
        404
      );
    }

    // Historical row still exists in PostgreSQL with deleted_at set
    const dbDeletedCheck = await pool.query<{ deleted_at: Date | null }>(
      `SELECT deleted_at FROM bug_reports WHERE id = $1`,
      [bug.id]
    );
    assert.ok(dbDeletedCheck.rows[0]?.deleted_at);

    console.log('ALL_BUG_COLLABORATION_TESTS_PASSED');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fsPromises.rm(tempUploadDir, { recursive: true, force: true }).catch(() => {});
    if (createdWorkspaceIds.length > 0) {
      await pool.query('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', [
        createdWorkspaceIds,
      ]);
    }
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await closeDbPool();

    if (originalJwtSecret === undefined) delete process.env.JWT_ACCESS_SECRET;
    else process.env.JWT_ACCESS_SECRET = originalJwtSecret;

    if (originalUploadDir === undefined) delete process.env.UPLOAD_LOCAL_DIR;
    else process.env.UPLOAD_LOCAL_DIR = originalUploadDir;

    if (originalMaxBytes === undefined) delete process.env.UPLOAD_MAX_BYTES;
    else process.env.UPLOAD_MAX_BYTES = originalMaxBytes;
  }
};

runTests().catch((error) => {
  console.error('[testBugCollaboration] Failed:', error);
  process.exit(1);
});
