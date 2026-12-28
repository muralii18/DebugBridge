import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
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
import { createDebuggingRoom } from '../services/debuggingRoom.service';
import { createProject } from '../services/project.service';
import { recordRoomEvent } from '../services/roomHistory.service';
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
  io: { engine?: { close: () => void } };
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
  timeoutMs = 6000
): Promise<T> => {
  const originError = new Error(`Timed out waiting for socket event "${eventName}"`);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handler);
      reject(originError);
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
};

const connectSocket = (
  baseUrl: string,
  tokenProvider: string | (() => string),
  opts: { reconnection?: boolean } = {}
): Promise<TestSocket> =>
  new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      transports: ['websocket'],
      autoConnect: true,
      reconnection: opts.reconnection ?? false,
      reconnectionAttempts: 5,
      reconnectionDelay: 100,
      reconnectionDelayMax: 300,
      auth: (cb: (data: { token: string }) => void) => {
        const tok =
          typeof tokenProvider === 'function' ? tokenProvider() : tokenProvider;
        cb({ token: tok });
      },
      extraHeaders: { Origin: env.corsOrigin },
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

const apiJson = async (
  baseUrl: string,
  urlPath: string,
  options: RequestInit & { token?: string } = {}
): Promise<{ status: number; body: any }> => {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${urlPath}`, { ...options, headers });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
};

const run = async (): Promise<void> => {
  const pool = getDbPool();
  assert(pool, 'Database pool must be initialized');

  const app = createApp();
  const server = http.createServer(app);
  const io = attachSocketServer(server);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const openSockets: TestSocket[] = [];
  const track = (s: TestSocket) => {
    openSockets.push(s);
    return s;
  };

  try {
    const owner = await registerUser(
      {
        email: `hist-owner-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'History Owner',
      },
      {},
      pool
    );
    const peer = await registerUser(
      {
        email: `hist-peer-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'History Peer',
      },
      {},
      pool
    );
    const viewer = await registerUser(
      {
        email: `hist-viewer-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'History Viewer',
      },
      {},
      pool
    );
    const outsider = await registerUser(
      {
        email: `hist-outsider-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'History Outsider',
      },
      {},
      pool
    );
    createdUserIds.push(
      owner.user.id,
      peer.user.id,
      viewer.user.id,
      outsider.user.id
    );

    const ws = await createWorkspace(
      owner.user.id,
      { name: `History WS ${suffix}`, region: 'us-east-1' },
      pool
    );
    createdWorkspaceIds.push(ws.id);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'active', NOW()),
              ($1, $3, 'viewer', 'active', NOW())`,
      [ws.id, peer.user.id, viewer.user.id]
    );

    const project = await createProject(ws.id, owner.user.id, 'owner', {
      name: `History Project ${suffix}`,
      issuePrefix: `H${suffix.slice(0, 3).toUpperCase()}`,
      environment: 'production',
      healthStatus: 'healthy',
    });

    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor'),
              ($1, $2, $4, 'viewer')`,
      [ws.id, project.id, peer.user.id, viewer.user.id]
    );

    const bug1 = await createBugReport(project.id, ws.id, owner.user.id, {
      title: 'Session history bug 1',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });
    const bug2 = await createBugReport(project.id, ws.id, owner.user.id, {
      title: 'Isolated history bug 2',
      severity: 'medium',
      priority: 'medium',
      reproductionSteps: [],
    });

    const room1 = (await createDebuggingRoom(bug1.id, ws.id, project.id, owner.user.id))
      .room;
    const room2 = (await createDebuggingRoom(bug2.id, ws.id, project.id, owner.user.id))
      .room;

    // 1. Creation event recorded durably; duplicate singleton ignored cleanly
    const dupCreate = await recordRoomEvent({
      roomId: room1.id,
      actorId: owner.user.id,
      eventType: 'room_created',
    });
    assert.strictEqual(dupCreate.recorded, false);

    // 2 & 3. Authorized users can retrieve history, outsider rejected
    const outsiderRes = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/history`,
      { token: outsider.accessToken }
    );
    assert(outsiderRes.status === 403 || outsiderRes.status === 404);

    const initialOwnerHistory = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/history`,
      { token: owner.accessToken }
    );
    assert.strictEqual(initialOwnerHistory.status, 200);
    assert.strictEqual(initialOwnerHistory.body.events.length, 1);
    assert.strictEqual(initialOwnerHistory.body.events[0].eventType, 'room_created');
    assert.strictEqual(initialOwnerHistory.body.events[0].actorId, owner.user.id);

    // Viewer can read room history cleanly
    const viewerHistory = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/history`,
      { token: viewer.accessToken }
    );
    assert.strictEqual(viewerHistory.status, 200);
    assert.strictEqual(viewerHistory.body.events.length, 1);

    // 4 & 5. Repeated join/reconnect & multi-tab joins do NOT create duplicate entries
    const ownerTab1 = track(await connectSocket(baseUrl, owner.accessToken));
    const ownerTab2 = track(await connectSocket(baseUrl, owner.accessToken));

    const joined1P = waitForEvent(ownerTab1, 'room:joined', (p) => p.roomId === room1.id);
    ownerTab1.emit('room:join', { roomId: room1.id });
    await joined1P;

    // Emit duplicate room:join on same socket AND second tab -> still only 1 participant_joined
    const joined1DupP = waitForEvent(ownerTab1, 'room:joined', (p) => p.roomId === room1.id);
    const joined2P = waitForEvent(ownerTab2, 'room:joined', (p) => p.roomId === room1.id);
    ownerTab1.emit('room:join', { roomId: room1.id });
    ownerTab2.emit('room:join', { roomId: room1.id });
    await Promise.all([joined1DupP, joined2P]);

    // Multi-tab partial leave (ownerTab1 leaves while ownerTab2 stays) must NOT record participant_left
    const tab1LeftP = waitForEvent(ownerTab1, 'room:left', (p) => p.roomId === room1.id);
    ownerTab1.emit('room:leave', { roomId: room1.id });
    await tab1LeftP;

    const afterMultiTabHistory = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/history`,
      { token: owner.accessToken }
    );
    assert.strictEqual(afterMultiTabHistory.body.events.length, 2);
    assert.deepStrictEqual(
      afterMultiTabHistory.body.events.map((e: any) => e.eventType),
      ['room_created', 'participant_joined']
    );

    // Peer joins with automatic reconnection enabled
    let peerSocket = track(
      await connectSocket(baseUrl, () => peer.accessToken, { reconnection: true })
    );
    const peerJoinP = waitForEvent(peerSocket, 'room:joined', (p) => p.roomId === room1.id);
    peerSocket.emit('room:join', { roomId: room1.id });
    await peerJoinP;

    // Peer starts typing, then loses transport unexpectedly (simulates drop before reconnect)
    const ownerTypingStartP = waitForEvent(
      ownerTab2,
      'typing:update',
      (p) => p.event === 'started' && p.userId === peer.user.id
    );
    peerSocket.emit('typing:start', { roomId: room1.id });
    await ownerTypingStartP;

    const ownerTypingClearP = waitForEvent(
      ownerTab2,
      'typing:update',
      (p) => p.event === 'stopped' && p.userId === peer.user.id
    );
    const ownerPeerLeftP = waitForEvent(
      ownerTab2,
      'room:presence',
      (p) => p.event === 'left' && p.userId === peer.user.id
    );

    // Fetch Peer's current message cursor before network drop
    const beforeDropMsgRes = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/messages`,
      { token: peer.accessToken }
    );
    assert.strictEqual(beforeDropMsgRes.status, 200);
    assert.strictEqual(beforeDropMsgRes.body.messages.length, 0);

    // Simulate abrupt underlying transport drop while reconnection=true handles auto-reconnect
    const peerAutoReconnectedP = waitForEvent(peerSocket, 'connect', undefined, 8000);
    peerSocket.io.engine?.close();

    await Promise.all([ownerTypingClearP, ownerPeerLeftP]);

    // While Peer is temporarily disconnected, Owner sends a message
    const missedMsgOwnerP = waitForEvent(
      ownerTab2,
      'message:new',
      (m) => m.clientMessageId === 'missed-while-offline'
    );
    ownerTab2.emit('message:send', {
      roomId: room1.id,
      content: 'Missed message sent during disconnect',
      clientMessageId: 'missed-while-offline',
    });
    await missedMsgOwnerP;

    // 6, 7, 9, 11, 12: Peer automatically reconnects, rejoins room, restores presence & recovers missed message
    await peerAutoReconnectedP;
    const rejoinP = waitForEvent(peerSocket, 'room:joined', (p) => p.roomId === room1.id);
    peerSocket.emit('room:join', { roomId: room1.id });
    const rejoinedPayload = await rejoinP;
    assert.strictEqual(rejoinedPayload.participants.length, 2);

    const caughtUpMsgs = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/messages`,
      { token: peer.accessToken }
    );
    assert.strictEqual(caughtUpMsgs.status, 200);
    assert.strictEqual(caughtUpMsgs.body.messages.length, 1);
    assert.strictEqual(
      caughtUpMsgs.body.messages[0].content,
      'Missed message sent during disconnect'
    );

    // Check cursor pagination on Room 1 history (limit=2 before / after)
    const histPage1 = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/history?limit=2`,
      { token: owner.accessToken }
    );
    assert.strictEqual(histPage1.status, 200);
    assert.strictEqual(histPage1.body.events.length, 2);
    assert.strictEqual(histPage1.body.hasMoreOlder, true);
    assert(histPage1.body.nextBeforeCursor);

    const histPage2 = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/history?limit=2&before=${encodeURIComponent(
        histPage1.body.nextBeforeCursor
      )}`,
      { token: owner.accessToken }
    );
    assert.strictEqual(histPage2.status, 200);
    assert.strictEqual(histPage2.body.events.length, 2);
    assert.strictEqual(histPage2.body.hasMoreOlder, true);
    assert(histPage2.body.nextBeforeCursor);

    const histPage3 = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/history?limit=2&before=${encodeURIComponent(
        histPage2.body.nextBeforeCursor
      )}`,
      { token: owner.accessToken }
    );
    assert.strictEqual(histPage3.status, 200);
    assert.strictEqual(histPage3.body.events.length, 1);
    assert.strictEqual(histPage3.body.events[0].eventType, 'room_created');
    assert.strictEqual(histPage3.body.hasMoreOlder, false);

    // Room 2 isolation check: Room 2 has only its own room_created event
    const room2Hist = await apiJson(
      baseUrl,
      `/api/rooms/${room2.id}/history`,
      { token: peer.accessToken }
    );
    assert.strictEqual(room2Hist.status, 200);
    assert.strictEqual(room2Hist.body.events.length, 1);
    assert.strictEqual(room2Hist.body.events[0].roomId, room2.id);

    // 8. Revoked DB session cannot reconnect/rejoin
    await pool.query(
      `UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1`,
      [peer.user.id]
    );
    const revokedRejoinErrP = waitForEvent(
      peerSocket,
      'room:error',
      (p) => p.code === 'SESSION_REVOKED'
    );
    peerSocket.emit('room:join', { roomId: room1.id });
    await revokedRejoinErrP;

    // 14 & 15. Viewer cannot close room (403); Owner closes room -> records room_closed & session_ended
    const viewerClose = await apiJson(baseUrl, `/api/rooms/${room1.id}/close`, {
      method: 'POST',
      token: viewer.accessToken,
      headers: {
        Origin: env.corsOrigin,
        Cookie: `${CSRF_COOKIE_NAME}=${viewer.csrfToken}`,
        'X-CSRF-Token': viewer.csrfToken,
      },
    });
    assert.strictEqual(viewerClose.status, 403);

    const closeRes = await apiJson(baseUrl, `/api/rooms/${room1.id}/close`, {
      method: 'POST',
      token: owner.accessToken,
      headers: {
        Origin: env.corsOrigin,
        Cookie: `${CSRF_COOKIE_NAME}=${owner.csrfToken}`,
        'X-CSRF-Token': owner.csrfToken,
      },
    });
    assert.strictEqual(closeRes.status, 200);

    // Closed room rejects subsequent rejoin
    const closedRejoinSocket = track(await connectSocket(baseUrl, owner.accessToken));
    const closedErrP = waitForEvent(
      closedRejoinSocket,
      'room:error',
      (p) => p.roomId === room1.id && p.code === 'ROOM_CLOSED'
    );
    closedRejoinSocket.emit('room:join', { roomId: room1.id });
    await closedErrP;

    // Closed room retains readable history containing room_closed & session_ended
    const finalHistory = await apiJson(
      baseUrl,
      `/api/rooms/${room1.id}/history`,
      { token: owner.accessToken }
    );
    assert.strictEqual(finalHistory.status, 200);
    const eventTypes = finalHistory.body.events.map((e: any) => e.eventType);
    assert(eventTypes.includes('room_created'));
    assert(eventTypes.includes('participant_joined'));
    assert(eventTypes.includes('participant_left'));
    assert(eventTypes.includes('room_closed'));
    assert(eventTypes.includes('session_ended'));

    // Soft-deleted bug hides room history cleanly (404)
    await pool.query(`UPDATE bug_reports SET deleted_at = NOW() WHERE id = $1`, [
      bug2.id,
    ]);
    const deletedBugHist = await apiJson(
      baseUrl,
      `/api/rooms/${room2.id}/history`,
      { token: owner.accessToken }
    );
    assert.strictEqual(deletedBugHist.status, 404);

    console.log('ALL_ROOM_SESSION_HISTORY_AND_RELIABILITY_TESTS_PASSED');
  } finally {
    for (const sock of openSockets) {
      try {
        sock.disconnect();
      } catch {
        // Ignore
      }
    }
    io.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));

    if (createdWorkspaceIds.length > 0) {
      await pool.query('DELETE FROM workspaces WHERE id = ANY($1::uuid[])', [
        createdWorkspaceIds,
      ]);
    }
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
    }
    await closeDbPool();
  }
};

run().catch((err) => {
  console.error('testRoomSessionHistory failed:', err);
  process.exit(1);
});
