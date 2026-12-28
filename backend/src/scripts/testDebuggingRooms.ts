import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import jwt from 'jsonwebtoken';
import { createRequire } from 'module';
import { AddressInfo } from 'net';
import path from 'path';
import { createApp } from '../app';
import { closeDbPool, getDbPool } from '../config/database';
import { env } from '../config/env';
import { CSRF_COOKIE_NAME } from '../controllers/auth.controller';
import { attachSocketServer } from '../realtime/socketServer';
import { registerUser } from '../services/auth.service';
import { createBugReport } from '../services/bug.service';
import { createProject } from '../services/project.service';
import { createWorkspace } from '../services/workspace.service';

const loadCjsModule = createRequire(__filename);
const socketClientPath = path.resolve(
  __dirname,
  '../../../frontend/node_modules/socket.io-client'
);
const { io: ioClient } = loadCjsModule(socketClientPath) as {
  io: (url: string, opts?: Record<string, unknown>) => any;
};

interface TestSocket {
  id?: string;
  connected: boolean;
  on: (event: string, fn: (...args: any[]) => void) => void;
  once: (event: string, fn: (...args: any[]) => void) => void;
  off: (event: string, fn?: (...args: any[]) => void) => void;
  emit: (event: string, ...args: any[]) => void;
  disconnect: () => void;
}

const waitForEvent = <T = any>(
  socket: TestSocket,
  eventName: string,
  predicate?: (payload: T) => boolean,
  timeoutMs = 5000
): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handler);
      reject(new Error(`Timed out waiting for socket event "${eventName}"`));
    }, timeoutMs);

    const handler = (payload: T) => {
      if (!predicate || predicate(payload)) {
        clearTimeout(timer);
        socket.off(eventName, handler);
        resolve(payload);
      }
    };

    socket.on(eventName, handler);
  });

const connectSocket = (
  baseUrl: string,
  options: Record<string, unknown>
): Promise<TestSocket> =>
  new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      transports: ['websocket'],
      autoConnect: true,
      reconnection: false,
      ...options,
    }) as TestSocket;

    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Socket connect timeout'));
    }, 5000);

    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err: Error) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });

const expectConnectFailure = async (
  baseUrl: string,
  options: Record<string, unknown>
): Promise<string> => {
  try {
    const s = await connectSocket(baseUrl, options);
    s.disconnect();
    assert.fail('Expected socket connection to be rejected');
  } catch (err) {
    return (err as Error).message;
  }
};

const runTests = async (): Promise<void> => {
  const originalJwtSecret = process.env.JWT_ACCESS_SECRET;
  const secret = crypto.randomBytes(48).toString('hex');
  process.env.JWT_ACCESS_SECRET = secret;

  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const pool = getDbPool();
  assert.ok(pool, 'PostgreSQL must be configured in backend/.env to run room tests.');

  const app = createApp();
  const server = http.createServer(app);
  const ioServer = attachSocketServer(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = env.corsOrigin;

  const openSockets: TestSocket[] = [];
  const trackSocket = (s: TestSocket): TestSocket => {
    openSockets.push(s);
    return s;
  };

  try {
    const suffix = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
    const owner = await registerUser(
      { email: `room.owner.${suffix}@example.com`, password: 'RoomStrong123', fullName: 'Lead Owner' },
      {},
      pool
    );
    const devA = await registerUser(
      { email: `room.deva.${suffix}@example.com`, password: 'RoomStrong123', fullName: 'Dev Alpha' },
      {},
      pool
    );
    const devB = await registerUser(
      { email: `room.devb.${suffix}@example.com`, password: 'RoomStrong123', fullName: 'Dev Beta' },
      {},
      pool
    );
    const unassigned = await registerUser(
      { email: `room.unassigned.${suffix}@example.com`, password: 'RoomStrong123', fullName: 'Unassigned User' },
      {},
      pool
    );
    const viewer = await registerUser(
      { email: `room.viewer.${suffix}@example.com`, password: 'RoomStrong123', fullName: 'WS Viewer' },
      {},
      pool
    );
    const outsider = await registerUser(
      { email: `room.outsider.${suffix}@example.com`, password: 'RoomStrong123', fullName: 'Outsider User' },
      {},
      pool
    );
    const revokedUser = await registerUser(
      { email: `room.revoked.${suffix}@example.com`, password: 'RoomStrong123', fullName: 'Revoked User' },
      {},
      pool
    );

    createdUserIds.push(
      owner.user.id,
      devA.user.id,
      devB.user.id,
      unassigned.user.id,
      viewer.user.id,
      outsider.user.id,
      revokedUser.user.id
    );

    const headersFor = (
      user: typeof owner,
      opts: { withCsrf?: boolean; workspaceId?: string; projectId?: string; customOrigin?: string } = {}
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
      { name: `Room Workspace A ${suffix}`, region: 'us-east-1' },
      pool
    );
    const wsB = await createWorkspace(
      outsider.user.id,
      { name: `Room Workspace B ${suffix}`, region: 'eu-west-1' },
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
        ($1, $5, 'viewer', 'active', NOW()),
        ($1, $6, 'member', 'active', NOW())
      `,
      [wsA.id, devA.user.id, devB.user.id, unassigned.user.id, viewer.user.id, revokedUser.user.id]
    );

    const proj1 = await createProject(wsA.id, owner.user.id, 'owner', {
      name: 'Realtime Core',
      issuePrefix: 'RTC',
      environment: 'production',
      healthStatus: 'healthy',
    });
    const proj2 = await createProject(wsA.id, owner.user.id, 'owner', {
      name: 'Isolated Second Project',
      issuePrefix: 'ISO',
      environment: 'production',
      healthStatus: 'healthy',
    });

    await pool.query(
      `
      INSERT INTO project_members (workspace_id, project_id, user_id, role)
      VALUES
        ($1, $2, $3, 'contributor'),
        ($1, $2, $4, 'triager'),
        ($1, $2, $5, 'viewer'),
        ($1, $2, $6, 'contributor')
      `,
      [wsA.id, proj1.id, devA.user.id, devB.user.id, viewer.user.id, revokedUser.user.id]
    );

    const bug = await createBugReport(proj1.id, wsA.id, devA.user.id, {
      title: 'WebSocket race during reconnect',
      severity: 'critical',
      priority: 'urgent',
      reproductionSteps: [],
    });

    // 1. Handshake auth rejections (no token, bad token, expired token, URL query token)
    await expectConnectFailure(baseUrl, {});
    await expectConnectFailure(baseUrl, { auth: { token: 'invalid.jwt.value' } });
    const expiredJwt = jwt.sign(
      { sub: devA.user.id, sid: crypto.randomUUID(), type: 'access' },
      secret,
      { algorithm: 'HS256', expiresIn: '-10s' }
    );
    await expectConnectFailure(baseUrl, { auth: { token: expiredJwt } });
    await expectConnectFailure(baseUrl, {
      auth: { token: devA.accessToken },
      query: { token: devA.accessToken },
    });

    // 2. REST room endpoint validations, CSRF, and RBAC
    assert.strictEqual((await fetch(`${baseUrl}/api/bugs/${bug.id}/room`)).status, 401);
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}/room`, {
          method: 'POST',
          headers: headersFor(devA, { withCsrf: false }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/not-a-uuid/room`, {
          headers: headersFor(devA),
        })
      ).status,
      400
    );

    // Viewer, unassigned member, outsider denied from creating room (403)
    for (const denied of [viewer, unassigned, outsider]) {
      assert.strictEqual(
        (
          await fetch(`${baseUrl}/api/bugs/${bug.id}/room`, {
            method: 'POST',
            headers: headersFor(denied, { withCsrf: true }),
          })
        ).status,
        403
      );
    }

    // Before creation: GET /api/bugs/:bugId/room returns null cleanly
    const initialRoomRes = await fetch(`${baseUrl}/api/bugs/${bug.id}/room`, {
      headers: headersFor(viewer),
    });
    assert.strictEqual(initialRoomRes.status, 200);
    assert.strictEqual(
      ((await initialRoomRes.json()) as { room: null }).room,
      null
    );

    // Concurrent room creation creates only ONE active room (one 201, one 409)
    const [createRes1, createRes2] = await Promise.all([
      fetch(`${baseUrl}/api/bugs/${bug.id}/room`, {
        method: 'POST',
        headers: headersFor(devA, { withCsrf: true }),
      }),
      fetch(`${baseUrl}/api/bugs/${bug.id}/room`, {
        method: 'POST',
        headers: headersFor(devB, { withCsrf: true }),
      }),
    ]);
    assert.deepStrictEqual([createRes1.status, createRes2.status].sort(), [201, 409]);

    // Retrieve room associated with bug & room details endpoint
    const activeRoomFetch = await fetch(`${baseUrl}/api/bugs/${bug.id}/room`, {
      headers: headersFor(devB),
    });
    assert.strictEqual(activeRoomFetch.status, 200);
    const activeRoomData = (await activeRoomFetch.json()) as {
      room: { id: string; status: string; createdBy: string; bugReportId: string };
    };
    const room = activeRoomData.room;
    assert.ok(room && room.id);
    assert.strictEqual(room.status, 'active');
    assert.strictEqual(room.bugReportId, bug.id);
    const creatorUser = room.createdBy === devA.user.id ? devA : devB;
    const otherUser = room.createdBy === devA.user.id ? devB : devA;

    assert.strictEqual(
      (await fetch(`${baseUrl}/api/rooms/${room.id}`, { headers: headersFor(devA) })).status,
      200
    );
    // Cross-project and cross-workspace isolation
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/rooms/${room.id}`, {
          headers: headersFor(owner, { projectId: proj2.id }),
        })
      ).status,
      404
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/rooms/${room.id}`, {
          headers: headersFor(outsider, { workspaceId: wsB.id }),
        })
      ).status,
      404
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/rooms/${room.id}`, { headers: headersFor(outsider) })).status,
      403
    );

    // 3. Socket.IO authorized joining, duplicate joins, multi-tab presence
    const sockDevATab1 = trackSocket(
      await connectSocket(baseUrl, { auth: { token: devA.accessToken } })
    );
    const joinedA1Promise = waitForEvent(sockDevATab1, 'room:joined');
    const presenceA1Promise = waitForEvent(
      sockDevATab1,
      'room:presence',
      (p) => p.event === 'joined' && p.userId === devA.user.id
    );
    sockDevATab1.emit('room:join', { roomId: room.id });
    const joinedA1 = await joinedA1Promise;
    await presenceA1Promise;
    assert.strictEqual(joinedA1.participants.length, 1);
    assert.strictEqual(joinedA1.participants[0].userId, devA.user.id);
    assert.strictEqual(joinedA1.participants[0].connectionCount, 1);

    // Duplicate room:join from same socket keeps connectionCount === 1
    const dupJoinPromise = waitForEvent(sockDevATab1, 'room:joined');
    sockDevATab1.emit('room:join', { roomId: room.id });
    const dupJoined = await dupJoinPromise;
    assert.strictEqual(dupJoined.participants.length, 1);
    assert.strictEqual(dupJoined.participants[0].connectionCount, 1);

    // Second tab for devA joins -> connectionCount becomes 2, participant count remains 1
    const sockDevATab2 = trackSocket(
      await connectSocket(baseUrl, { auth: { token: devA.accessToken } })
    );
    const joinedA2Promise = waitForEvent(sockDevATab2, 'room:joined');
    sockDevATab2.emit('room:join', { roomId: room.id });
    const joinedA2 = await joinedA2Promise;
    assert.strictEqual(joinedA2.participants.length, 1);
    assert.strictEqual(joinedA2.participants[0].connectionCount, 2);

    // devB joins -> devA receives presence update with both participants
    const sockDevB = trackSocket(
      await connectSocket(baseUrl, { auth: { token: devB.accessToken } })
    );
    const presenceDevBJoined = waitForEvent(
      sockDevATab1,
      'room:presence',
      (p) => p.event === 'joined' && p.userId === devB.user.id
    );
    sockDevB.emit('room:join', { roomId: room.id });
    const bPresence = await presenceDevBJoined;
    assert.strictEqual(bPresence.participants.length, 2);

    // 4. Unauthorized & tampered room:join rejections
    const sockOutsider = trackSocket(
      await connectSocket(baseUrl, { auth: { token: outsider.accessToken } })
    );
    const errOutsiderP = waitForEvent(sockOutsider, 'room:error');
    sockOutsider.emit('room:join', { roomId: room.id });
    const errOutsider = await errOutsiderP;
    assert.strictEqual(errOutsider.code, 'FORBIDDEN');

    const sockUnassigned = trackSocket(
      await connectSocket(baseUrl, { auth: { token: unassigned.accessToken } })
    );
    const errUnassignedP = waitForEvent(sockUnassigned, 'room:error');
    sockUnassigned.emit('room:join', { roomId: room.id });
    const errUnassigned = await errUnassignedP;
    assert.strictEqual(errUnassigned.code, 'FORBIDDEN');

    // Invalid UUID tampering
    const errTamperP = waitForEvent(sockOutsider, 'room:error');
    sockOutsider.emit('room:join', { roomId: 'not-a-valid-uuid' });
    assert.strictEqual((await errTamperP).code, 'INVALID_PAYLOAD');

    // Revoked session rejected dynamically during room:join
    const sockRevoked = trackSocket(
      await connectSocket(baseUrl, { auth: { token: revokedUser.accessToken } })
    );
    await pool.query(`UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1`, [
      revokedUser.user.id,
    ]);
    const errRevokedP = waitForEvent(sockRevoked, 'room:error');
    sockRevoked.emit('room:join', { roomId: room.id });
    assert.strictEqual((await errRevokedP).code, 'SESSION_REVOKED');

    // 5. Multi-tab disconnect: disconnecting devA tab 1 keeps devA online via tab 2
    const syncAfterTab1Close = waitForEvent(
      sockDevB,
      'room:presence',
      (p) => p.event === 'sync' && p.userId === devA.user.id
    );
    sockDevATab1.disconnect();
    const syncPayload = await syncAfterTab1Close;
    assert.strictEqual(syncPayload.participants.length, 2);
    const devAEntry = syncPayload.participants.find((p: any) => p.userId === devA.user.id);
    assert.strictEqual(devAEntry.connectionCount, 1);

    // Explicit room:leave on devA tab 2 removes devA and broadcasts 'left' to devB
    const leftBroadcastP = waitForEvent(
      sockDevB,
      'room:presence',
      (p) => p.event === 'left' && p.userId === devA.user.id
    );
    const leftAckP = waitForEvent(sockDevATab2, 'room:left');
    sockDevATab2.emit('room:leave', { roomId: room.id });
    assert.strictEqual((await leftAckP).wasInRoom, true);
    const leftBroadcast = await leftBroadcastP;
    assert.strictEqual(leftBroadcast.participants.length, 1);
    assert.strictEqual(leftBroadcast.participants[0].userId, devB.user.id);

    // 6. Close room authorization & closed-room rejection
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/rooms/${room.id}/close`, {
          method: 'POST',
          headers: headersFor(viewer, { withCsrf: true }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/rooms/${room.id}/close`, {
          method: 'POST',
          headers: headersFor(otherUser, { withCsrf: true }),
        })
      ).status,
      403
    );

    // Creator closes active room -> connected socket notified, subsequent join rejected
    const sockStillInRoom = otherUser === devB ? sockDevB : sockDevATab2;
    if (otherUser === devA) {
      sockDevATab2.emit('room:join', { roomId: room.id });
      await waitForEvent(sockDevATab2, 'room:joined');
    }

    const closedPresenceP = waitForEvent(
      sockStillInRoom,
      'room:presence',
      (p) => p.event === 'closed'
    );
    const closeRes = await fetch(`${baseUrl}/api/rooms/${room.id}/close`, {
      method: 'POST',
      headers: headersFor(creatorUser, { withCsrf: true }),
    });
    assert.strictEqual(closeRes.status, 200);
    const closedData = (await closeRes.json()) as {
      room: { status: string; closedAt: string | null };
    };
    assert.strictEqual(closedData.room.status, 'closed');
    assert.ok(closedData.room.closedAt);
    await closedPresenceP;

    // Joining a closed room yields ROOM_CLOSED error
    const closedErrP = waitForEvent(sockDevATab2, 'room:error');
    sockDevATab2.emit('room:join', { roomId: room.id });
    assert.strictEqual((await closedErrP).code, 'ROOM_CLOSED');

    // Closing already closed room -> 409
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/rooms/${room.id}/close`, {
          method: 'POST',
          headers: headersFor(owner, { withCsrf: true }),
        })
      ).status,
      409
    );

    // Soft-deleting bug hides room from REST and rejects socket join
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/bugs/${bug.id}`, {
          method: 'DELETE',
          headers: headersFor(owner, { withCsrf: true }),
        })
      ).status,
      200
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/rooms/${room.id}`, { headers: headersFor(owner) })).status,
      404
    );
    const deletedErrP = waitForEvent(sockDevB, 'room:error');
    sockDevB.emit('room:join', { roomId: room.id });
    assert.strictEqual((await deletedErrP).code, 'ROOM_NOT_FOUND');

    console.log('ALL_DEBUGGING_ROOM_TESTS_PASSED');
  } finally {
    for (const s of openSockets) {
      try {
        s.disconnect();
      } catch {
        // Ignore
      }
    }
    await new Promise<void>((resolve) => ioServer.close(() => resolve()));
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
  }
};

runTests().catch((error) => {
  console.error('[testDebuggingRooms] Failed:', error);
  process.exit(1);
});
