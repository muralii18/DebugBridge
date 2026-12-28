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

const ensureNoEvent = async (
  socket: TestSocket,
  eventName: string,
  predicate?: (payload: any) => boolean,
  waitMs = 280
): Promise<void> => {
  await new Promise<void>((resolve, reject) => {
    const handler = (payload: any) => {
      if (!predicate || predicate(payload)) {
        clearTimeout(timer);
        socket.off(eventName, handler);
        reject(
          new Error(`Unexpected socket event "${eventName}": ${JSON.stringify(payload)}`)
        );
      }
    };

    const timer = setTimeout(() => {
      socket.off(eventName, handler);
      resolve();
    }, waitMs);

    socket.on(eventName, handler);
  });
};

const connectSocket = (
  baseUrl: string,
  token?: string
): Promise<TestSocket> =>
  new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl, {
      transports: ['websocket'],
      autoConnect: true,
      reconnection: false,
      ...(token ? { auth: { token } } : {}),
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

const run = async (): Promise<void> => {
  const originalTypingTimeout = process.env.ROOM_TYPING_TIMEOUT_MS;
  process.env.ROOM_TYPING_TIMEOUT_MS = '800';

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

  const track = (s: TestSocket): TestSocket => {
    openSockets.push(s);
    return s;
  };

  try {
    const owner = await registerUser(
      {
        email: `typing-owner-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'Typing Owner',
      },
      {},
      pool
    );
    const peer = await registerUser(
      {
        email: `typing-peer-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'Typing Peer',
      },
      {},
      pool
    );
    const viewer = await registerUser(
      {
        email: `typing-viewer-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'Typing Viewer',
      },
      {},
      pool
    );
    const outsider = await registerUser(
      {
        email: `typing-outsider-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'Typing Outsider',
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
      { name: `Typing WS ${suffix}`, region: 'us-east-1' },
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
      name: `Typing Project ${suffix}`,
      issuePrefix: `T${suffix.slice(0, 3).toUpperCase()}`,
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
      title: 'Typing indicators bug 1',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });
    const bug2 = await createBugReport(project.id, ws.id, owner.user.id, {
      title: 'Isolated typing bug 2',
      severity: 'medium',
      priority: 'medium',
      reproductionSteps: [],
    });

    const room1 = (await createDebuggingRoom(bug1.id, ws.id, project.id, owner.user.id))
      .room;
    const room2 = (await createDebuggingRoom(bug2.id, ws.id, project.id, owner.user.id))
      .room;

    // Unauthenticated connection rejected
    await assert.rejects(() => connectSocket(baseUrl), /Authentication required/);

    const ownerTab1 = track(await connectSocket(baseUrl, owner.accessToken));
    const ownerTab2 = track(await connectSocket(baseUrl, owner.accessToken));
    const peerSocket = track(await connectSocket(baseUrl, peer.accessToken));
    const viewerSocket = track(await connectSocket(baseUrl, viewer.accessToken));
    const peerRoom2Socket = track(await connectSocket(baseUrl, peer.accessToken));
    const outsiderSocket = track(await connectSocket(baseUrl, outsider.accessToken));

    // Sending typing before joining room must fail with ROOM_NOT_JOINED
    const notJoinedTypingErr = waitForEvent(
      ownerTab1,
      'room:error',
      (p) => p.roomId === room1.id && p.code === 'ROOM_NOT_JOINED'
    );
    ownerTab1.emit('typing:start', { roomId: room1.id });
    await notJoinedTypingErr;

    // Join rooms + verify unique multi-tab presence count (ownerTab1 + ownerTab2 = 1 unique user)
    const joinPromises = [
      waitForEvent(ownerTab1, 'room:joined', (p) => p.roomId === room1.id),
      waitForEvent(peerSocket, 'room:joined', (p) => p.roomId === room1.id),
      waitForEvent(viewerSocket, 'room:joined', (p) => p.roomId === room1.id),
      waitForEvent(peerRoom2Socket, 'room:joined', (p) => p.roomId === room2.id),
    ];
    ownerTab1.emit('room:join', { roomId: room1.id });
    peerSocket.emit('room:join', { roomId: room1.id });
    viewerSocket.emit('room:join', { roomId: room1.id });
    peerRoom2Socket.emit('room:join', { roomId: room2.id });
    await Promise.all(joinPromises);

    const ownerTab2JoinedP = waitForEvent(
      ownerTab2,
      'room:joined',
      (p) => p.roomId === room1.id
    );
    const syncPresenceP = waitForEvent(
      peerSocket,
      'room:presence',
      (p) => p.event === 'sync' && p.userId === owner.user.id
    );
    ownerTab2.emit('room:join', { roomId: room1.id });
    const [ownerTab2Joined, syncPresence] = await Promise.all([
      ownerTab2JoinedP,
      syncPresenceP,
    ]);

    // 10, 11, 12: Multi-tab unique users count (owner + peer + viewer = 3 unique users, owner connectionCount = 2)
    assert.strictEqual(ownerTab2Joined.participants.length, 3);
    assert.strictEqual(syncPresence.participants.length, 3);
    const ownerEntry = syncPresence.participants.find(
      (p: any) => p.userId === owner.user.id
    );
    assert.strictEqual(ownerEntry.connectionCount, 2);

    // 1, 2, 3, 6: Typing start broadcasts to peers ONLY (not sender, not room2), ignoring spoofed sender
    const peerStartP = waitForEvent(
      peerSocket,
      'typing:update',
      (p) => p.roomId === room1.id && p.event === 'started'
    );
    const ownerNoEchoP = ensureNoEvent(ownerTab1, 'typing:update');
    const room2NoLeakP = ensureNoEvent(peerRoom2Socket, 'typing:update');

    ownerTab1.emit('typing:start', {
      roomId: room1.id,
      userId: outsider.user.id,
      fullName: 'Spoofed Attacker',
    });

    const [startedPayload] = await Promise.all([
      peerStartP,
      ownerNoEchoP,
      room2NoLeakP,
    ]);
    assert.strictEqual(startedPayload.userId, owner.user.id);
    assert.strictEqual(startedPayload.typingUsers.length, 1);
    assert.strictEqual(startedPayload.typingUsers[0].userId, owner.user.id);
    assert.strictEqual(startedPayload.typingUsers[0].fullName, 'Typing Owner');

    // Duplicate typing:start on already-typing user must NOT send duplicate notifications
    const noDupStartP = ensureNoEvent(peerSocket, 'typing:update', undefined, 150);
    ownerTab1.emit('typing:start', { roomId: room1.id });
    ownerTab2.emit('typing:start', { roomId: room1.id });
    await noDupStartP;

    // 9 (multi-tab typing): Stopping Tab 1 keeps user typing because Tab 2 is still typing!
    const stillTypingNoStopP = ensureNoEvent(peerSocket, 'typing:update', undefined, 150);
    ownerTab1.emit('typing:stop', { roomId: room1.id });
    await stillTypingNoStopP;

    // Now stopping Tab 2 completes typing stop for owner
    const peerStopP = waitForEvent(
      peerSocket,
      'typing:update',
      (p) => p.roomId === room1.id && p.event === 'stopped'
    );
    ownerTab2.emit('typing:stop', { roomId: room1.id });
    const stoppedPayload = await peerStopP;
    assert.strictEqual(stoppedPayload.userId, owner.user.id);
    assert.deepStrictEqual(stoppedPayload.typingUsers, []);

    // 7: Typing inactivity timeout (800ms) automatically broadcasts timeout -> stopped
    const timeoutStartP = waitForEvent(
      ownerTab1,
      'typing:update',
      (p) => p.event === 'started' && p.userId === peer.user.id
    );
    const timeoutStopP = waitForEvent(
      ownerTab1,
      'typing:update',
      (p) => p.event === 'timeout' && p.userId === peer.user.id,
      3000
    );
    peerSocket.emit('typing:start', { roomId: room1.id });
    await timeoutStartP;
    const timedOutPayload = await timeoutStopP;
    assert.deepStrictEqual(timedOutPayload.typingUsers, []);

    // 8: Leaving room clears typing state & updates presence
    const peerTypingForLeaveP = waitForEvent(
      ownerTab1,
      'typing:update',
      (p) => p.event === 'started' && p.userId === peer.user.id
    );
    peerSocket.emit('typing:start', { roomId: room1.id });
    await peerTypingForLeaveP;

    const leaveClearTypingP = waitForEvent(
      ownerTab1,
      'typing:update',
      (p) => p.event === 'stopped' && p.userId === peer.user.id
    );
    const leavePresenceP = waitForEvent(
      ownerTab1,
      'room:presence',
      (p) => p.event === 'left' && p.userId === peer.user.id
    );
    peerSocket.emit('room:leave', { roomId: room1.id });
    const [leaveTypingPayload, leavePresencePayload] = await Promise.all([
      leaveClearTypingP,
      leavePresenceP,
    ]);
    assert.deepStrictEqual(leaveTypingPayload.typingUsers, []);
    assert.strictEqual(leavePresencePayload.participants.length, 2);

    // 11 & 9: Multi-tab disconnect: disconnecting ownerTab1 keeps owner online & keeps ownerTab2 typing!
    const tab2StartForDcP = waitForEvent(
      viewerSocket,
      'typing:update',
      (p) => p.event === 'started' && p.userId === owner.user.id
    );
    ownerTab1.emit('typing:start', { roomId: room1.id });
    ownerTab2.emit('typing:start', { roomId: room1.id });
    await tab2StartForDcP;

    const ownerTab1DcSyncP = waitForEvent(
      viewerSocket,
      'room:presence',
      (p) => p.event === 'sync' && p.userId === owner.user.id
    );
    const noFalseTypingStopP = ensureNoEvent(viewerSocket, 'typing:update', undefined, 150);
    ownerTab1.disconnect();
    const [dcSync] = await Promise.all([ownerTab1DcSyncP, noFalseTypingStopP]);
    assert.strictEqual(dcSync.participants.length, 2);
    assert.strictEqual(
      dcSync.participants.find((p: any) => p.userId === owner.user.id).connectionCount,
      1
    );

    // Disconnecting remaining ownerTab2 clears owner typing AND marks owner left
    const dcFinalTypingStopP = waitForEvent(
      viewerSocket,
      'typing:update',
      (p) => p.event === 'stopped' && p.userId === owner.user.id
    );
    const dcFinalPresenceLeftP = waitForEvent(
      viewerSocket,
      'room:presence',
      (p) => p.event === 'left' && p.userId === owner.user.id
    );
    ownerTab2.disconnect();
    await Promise.all([dcFinalTypingStopP, dcFinalPresenceLeftP]);

    // Rejoin ownerTab3 and verify sending message clears active typing indicator + chat works
    const ownerTab3 = track(await connectSocket(baseUrl, owner.accessToken));
    const reJoinP = waitForEvent(ownerTab3, 'room:joined', (p) => p.roomId === room1.id);
    ownerTab3.emit('room:join', { roomId: room1.id });
    await reJoinP;

    const peerRejoinP = waitForEvent(peerSocket, 'room:joined', (p) => p.roomId === room1.id);
    peerSocket.emit('room:join', { roomId: room1.id });
    await peerRejoinP;

    const startBeforeMsgP = waitForEvent(
      ownerTab3,
      'typing:update',
      (p) => p.event === 'started' && p.userId === peer.user.id
    );
    peerSocket.emit('typing:start', { roomId: room1.id });
    await startBeforeMsgP;

    const stopFromMsgP = waitForEvent(
      ownerTab3,
      'typing:update',
      (p) => p.event === 'stopped' && p.userId === peer.user.id
    );
    const chatNewP = waitForEvent(
      ownerTab3,
      'message:new',
      (m) => m.clientMessageId === 'typing-msg-1'
    );
    peerSocket.emit('message:send', {
      roomId: room1.id,
      content: 'Message clears typing state',
      clientMessageId: 'typing-msg-1',
    });
    const [stopFromMsg, chatMsg] = await Promise.all([stopFromMsgP, chatNewP]);
    assert.deepStrictEqual(stopFromMsg.typingUsers, []);
    assert.strictEqual(chatMsg.content, 'Message clears typing state');

    // 6 (cross-room unauthorized): outsider cannot send typing to room1
    const outsiderTypingErrP = waitForEvent(
      outsiderSocket,
      'room:error',
      (p) => p.roomId === room1.id && p.code === 'FORBIDDEN'
    );
    outsiderSocket.emit('typing:start', { roomId: room1.id });
    await outsiderTypingErrP;

    // 13: Viewer cannot close room (403)
    const viewerCloseRes = await fetch(`${baseUrl}/api/rooms/${room1.id}/close`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${viewer.accessToken}`,
        Origin: env.corsOrigin,
        Cookie: `${CSRF_COOKIE_NAME}=${viewer.csrfToken}`,
        'X-CSRF-Token': viewer.csrfToken,
      },
    });
    assert.strictEqual(viewerCloseRes.status, 403);

    // Owner closes room -> clears active typers & rejects subsequent typing
    const peerTypingBeforeCloseP = waitForEvent(
      ownerTab3,
      'typing:update',
      (p) => p.event === 'started' && p.userId === peer.user.id
    );
    peerSocket.emit('typing:start', { roomId: room1.id });
    await peerTypingBeforeCloseP;

    const closeTypingClearP = waitForEvent(
      ownerTab3,
      'typing:update',
      (p) => p.roomId === room1.id && p.event === 'stopped' && p.typingUsers.length === 0
    );
    const ownerCloseRes = await fetch(`${baseUrl}/api/rooms/${room1.id}/close`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.accessToken}`,
        Origin: env.corsOrigin,
        Cookie: `${CSRF_COOKIE_NAME}=${owner.csrfToken}`,
        'X-CSRF-Token': owner.csrfToken,
      },
    });
    assert.strictEqual(ownerCloseRes.status, 200);
    await closeTypingClearP;

    console.log('ALL_ROOM_TYPING_AND_PRESENCE_TESTS_PASSED');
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

    if (originalTypingTimeout === undefined) {
      delete process.env.ROOM_TYPING_TIMEOUT_MS;
    } else {
      process.env.ROOM_TYPING_TIMEOUT_MS = originalTypingTimeout;
    }
  }
};

run().catch((err) => {
  console.error('testRoomTypingAndPresence failed:', err);
  process.exit(1);
});
