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
import { handleSocketMessageSend } from '../realtime/roomChatHandlers';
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
  predicate: (payload: any) => boolean,
  waitMs = 300
): Promise<void> => {
  await new Promise<void>((resolve, reject) => {
    const handler = (payload: any) => {
      if (predicate(payload)) {
        clearTimeout(timer);
        socket.off(eventName, handler);
        reject(new Error(`Unexpected socket event "${eventName}": ${JSON.stringify(payload)}`));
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
  token: string
): Promise<TestSocket> =>
  new Promise((resolve, reject) => {
    const extraHeaders = { Origin: env.corsOrigin };
    const socket = ioClient(baseUrl, {
      transports: ['websocket'],
      autoConnect: true,
      reconnection: false,
      auth: { token },
      extraHeaders,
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
  options: RequestInit & { token?: string }
): Promise<{ status: number; body: any }> => {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...options,
    headers,
  });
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

  try {
    // Register Owner, Peer Member, and Outsider
    const owner = await registerUser(
      {
        email: `chat-owner-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'Chat Owner',
      },
      {},
      pool
    );
    createdUserIds.push(owner.user.id);

    const peer = await registerUser(
      {
        email: `chat-peer-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'Chat Peer',
      },
      {},
      pool
    );
    createdUserIds.push(peer.user.id);

    const outsider = await registerUser(
      {
        email: `chat-outsider-${suffix}@example.com`,
        password: 'StrongPassword!123',
        fullName: 'Chat Outsider',
      },
      {},
      pool
    );
    createdUserIds.push(outsider.user.id);

    // Create Workspace, Project, Two Bugs, and Two Debugging Rooms
    const workspace = await createWorkspace(
      owner.user.id,
      {
        name: `Chat WS ${suffix}`,
        region: 'us-east-1',
      },
      pool
    );
    createdWorkspaceIds.push(workspace.id);

    await pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'member', 'active', NOW())`,
      [workspace.id, peer.user.id]
    );

    const project = await createProject(workspace.id, owner.user.id, 'owner', {
      name: `Chat Project ${suffix}`,
      issuePrefix: `C${suffix.slice(0, 3).toUpperCase()}`,
      environment: 'production',
      healthStatus: 'healthy',
    });

    await pool.query(
      `INSERT INTO project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, 'contributor')`,
      [workspace.id, project.id, peer.user.id]
    );

    const bug1 = await createBugReport(project.id, workspace.id, owner.user.id, {
      title: 'Bug 1 realtime chat target',
      description: 'First room bug',
      severity: 'high',
      priority: 'high',
      reproductionSteps: [],
    });

    const bug2 = await createBugReport(project.id, workspace.id, owner.user.id, {
      title: 'Bug 2 isolated room target',
      description: 'Second room bug',
      severity: 'medium',
      priority: 'medium',
      reproductionSteps: [],
    });

    const room1 = await createDebuggingRoom(bug1.id, workspace.id, project.id, owner.user.id);
    const room2 = await createDebuggingRoom(bug2.id, workspace.id, project.id, owner.user.id);

    // 1. Empty message history check
    const emptyHistory = await apiJson(
      baseUrl,
      `/api/rooms/${room1.room.id}/messages`,
      { method: 'GET', token: owner.accessToken }
    );
    assert.strictEqual(emptyHistory.status, 200);
    assert.deepStrictEqual(emptyHistory.body.messages, []);
    assert.strictEqual(emptyHistory.body.hasMoreOlder, false);
    assert.strictEqual(emptyHistory.body.nextBeforeCursor, null);

    // 2. Connect sockets for owner, peer, and outsider
    const ownerSocket = await connectSocket(baseUrl, owner.accessToken);
    const peerSocket = await connectSocket(baseUrl, peer.accessToken);
    const peerRoom2Socket = await connectSocket(baseUrl, peer.accessToken);
    const outsiderSocket = await connectSocket(baseUrl, outsider.accessToken);
    openSockets.push(ownerSocket, peerSocket, peerRoom2Socket, outsiderSocket);

    // Sending before joining room must be rejected with ROOM_NOT_JOINED
    const notJoinedErrPromise = waitForEvent(
      ownerSocket,
      'message:error',
      (p) => p.roomId === room1.room.id && p.code === 'ROOM_NOT_JOINED'
    );
    ownerSocket.emit('message:send', {
      roomId: room1.room.id,
      content: 'Should not send before joining',
      clientMessageId: 'pre-join-1',
    });
    const notJoinedErr = await notJoinedErrPromise;
    assert.strictEqual(notJoinedErr.clientMessageId, 'pre-join-1');

    // Join rooms
    const ownerJoined = waitForEvent(ownerSocket, 'room:joined', (p) => p.roomId === room1.room.id);
    const peerJoined = waitForEvent(peerSocket, 'room:joined', (p) => p.roomId === room1.room.id);
    const peer2Joined = waitForEvent(peerRoom2Socket, 'room:joined', (p) => p.roomId === room2.room.id);
    ownerSocket.emit('room:join', { roomId: room1.room.id });
    peerSocket.emit('room:join', { roomId: room1.room.id });
    peerRoom2Socket.emit('room:join', { roomId: room2.room.id });
    await Promise.all([ownerJoined, peerJoined, peer2Joined]);

    // 3. Send message from owner & verify delivery to BOTH owner and peer, NOT room2, ignoring spoofed senderId
    const ownerMsgPromise = waitForEvent(
      ownerSocket,
      'message:new',
      (m) => m.clientMessageId === 'msg-1'
    );
    const peerMsgPromise = waitForEvent(
      peerSocket,
      'message:new',
      (m) => m.clientMessageId === 'msg-1'
    );
    const room2IsolationPromise = ensureNoEvent(
      peerRoom2Socket,
      'message:new',
      (m) => m.roomId === room1.room.id || m.clientMessageId === 'msg-1'
    );

    ownerSocket.emit('message:send', {
      roomId: room1.room.id,
      content: '  First message from owner  ',
      clientMessageId: 'msg-1',
      senderId: outsider.user.id,
      senderName: 'Spoofed Name',
    });

    const [ownerMsg, peerMsg] = await Promise.all([
      ownerMsgPromise,
      peerMsgPromise,
      room2IsolationPromise,
    ]);
    assert.strictEqual(ownerMsg.senderId, owner.user.id);
    assert.strictEqual(ownerMsg.senderName, 'Chat Owner');
    assert.strictEqual(ownerMsg.content, 'First message from owner');
    assert.strictEqual(peerMsg.id, ownerMsg.id);

    // 4. Duplicate clientMessageId retry must NOT create a second DB row or spam peers
    const ownerDupAck = waitForEvent(
      ownerSocket,
      'message:new',
      (m) => m.clientMessageId === 'msg-1'
    );
    const peerNoDupBroadcast = ensureNoEvent(
      peerSocket,
      'message:new',
      (m) => m.clientMessageId === 'msg-1'
    );
    ownerSocket.emit('message:send', {
      roomId: room1.room.id,
      content: 'First message from owner',
      clientMessageId: 'msg-1',
    });
    const dupMsg = await ownerDupAck;
    await peerNoDupBroadcast;
    assert.strictEqual(dupMsg.id, ownerMsg.id);

    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
       FROM debugging_room_messages
       WHERE room_id = $1`,
      [room1.room.id]
    );
    assert.strictEqual(Number(countRes.rows[0].total), 1);

    // 5. Validation checks: empty, whitespace-only, oversized (>2000 chars)
    for (const invalidCase of [
      { content: '', id: 'empty-1' },
      { content: '    \n\t   ', id: 'ws-1' },
      { content: 'x'.repeat(2001), id: 'max-1' },
    ]) {
      const valErrPromise = waitForEvent(
        peerSocket,
        'message:error',
        (e) => e.clientMessageId === invalidCase.id && e.code === 'VALIDATION_ERROR'
      );
      peerSocket.emit('message:send', {
        roomId: room1.room.id,
        content: invalidCase.content,
        clientMessageId: invalidCase.id,
      });
      await valErrPromise;
    }

    // Direct PostgreSQL constraint must reject empty / oversized inserts too
    await assert.rejects(
      () =>
        pool.query(
          `INSERT INTO debugging_room_messages (room_id, sender_id, content)
           VALUES ($1, $2, '   ')`,
          [room1.room.id, owner.user.id]
        ),
      /chk_debugging_room_messages_content/
    );

    // 6. Send additional messages from peer & owner for chronological cursor pagination tests
    const seqContents = ['Second message', 'Third message', 'Fourth message'];
    const sentMessages: any[] = [ownerMsg];
    for (let i = 0; i < seqContents.length; i += 1) {
      const senderSock = i % 2 === 0 ? peerSocket : ownerSocket;
      const cid = `seq-${i + 2}`;
      const p = waitForEvent(ownerSocket, 'message:new', (m) => m.clientMessageId === cid);
      senderSock.emit('message:send', {
        roomId: room1.room.id,
        content: seqContents[i],
        clientMessageId: cid,
      });
      sentMessages.push(await p);
    }

    // Initial page (limit=2 -> latest 2 messages in chronological order)
    const page1 = await apiJson(
      baseUrl,
      `/api/rooms/${room1.room.id}/messages?limit=2`,
      { method: 'GET', token: peer.accessToken }
    );
    assert.strictEqual(page1.status, 200);
    assert.strictEqual(page1.body.messages.length, 2);
    assert.strictEqual(page1.body.messages[0].content, 'Third message');
    assert.strictEqual(page1.body.messages[1].content, 'Fourth message');
    assert.strictEqual(page1.body.hasMoreOlder, true);
    assert(page1.body.nextBeforeCursor);
    assert(page1.body.latestCursor);

    // Older page via before cursor -> first 2 messages chronologically
    const page2 = await apiJson(
      baseUrl,
      `/api/rooms/${room1.room.id}/messages?limit=2&before=${encodeURIComponent(page1.body.nextBeforeCursor)}`,
      { method: 'GET', token: peer.accessToken }
    );
    assert.strictEqual(page2.status, 200);
    assert.strictEqual(page2.body.messages.length, 2);
    assert.strictEqual(page2.body.messages[0].content, 'First message from owner');
    assert.strictEqual(page2.body.messages[1].content, 'Second message');
    assert.strictEqual(page2.body.hasMoreOlder, false);

    // Incremental catch-up via after cursor from page2's latest (Third & Fourth)
    const catchup = await apiJson(
      baseUrl,
      `/api/rooms/${room1.room.id}/messages?after=${encodeURIComponent(page2.body.latestCursor)}`,
      { method: 'GET', token: peer.accessToken }
    );
    assert.strictEqual(catchup.status, 200);
    assert.strictEqual(catchup.body.messages.length, 2);
    assert.strictEqual(catchup.body.messages[0].content, 'Third message');
    assert.strictEqual(catchup.body.messages[1].content, 'Fourth message');

    // 7. DB failure during send must emit message:error and NOT broadcast unsaved message
    const peerNoUnsavedBroadcast = ensureNoEvent(
      peerSocket,
      'message:new',
      (m) => m.clientMessageId === 'db-fail-1'
    );
    const ownerDbErrPromise = waitForEvent(
      ownerSocket,
      'message:error',
      (e) => e.clientMessageId === 'db-fail-1' && e.code === 'PERSISTENCE_ERROR'
    );
    const serverOwnerSocket = io.sockets.sockets.get(ownerSocket.id!);
    assert(serverOwnerSocket, 'Server socket for owner should exist');
    await handleSocketMessageSend(
      io,
      serverOwnerSocket,
      {
        roomId: room1.room.id,
        content: 'This must fail DB persistence',
        clientMessageId: 'db-fail-1',
      },
      {
        isSessionAndUserStillActive: async () => true,
        verifyRoomAccessForSocket: async () => ({
          allowed: true,
          room: room1.room as any,
          effectiveRole: 'lead',
        }),
        createRoomMessage: async () => {
          throw new Error('Simulated PostgreSQL failure');
        },
      }
    );
    await Promise.all([ownerDbErrPromise, peerNoUnsavedBroadcast]);

    // 8. Unauthorized REST & Socket access checks
    const outsiderRest = await apiJson(
      baseUrl,
      `/api/rooms/${room1.room.id}/messages`,
      { method: 'GET', token: outsider.accessToken }
    );
    assert(outsiderRest.status === 403 || outsiderRest.status === 404);

    const outsiderJoinErr = waitForEvent(
      outsiderSocket,
      'room:error',
      (e) => e.roomId === room1.room.id
    );
    outsiderSocket.emit('room:join', { roomId: room1.room.id });
    await outsiderJoinErr;

    const outsiderSendErr = waitForEvent(
      outsiderSocket,
      'message:error',
      (e) => e.roomId === room1.room.id && e.code === 'FORBIDDEN'
    );
    outsiderSocket.emit('message:send', {
      roomId: room1.room.id,
      content: 'Unauthorized injection attempt',
    });
    await outsiderSendErr;

    // 9. Membership revocation mid-session rejects message:send immediately
    await pool.query(
      `DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`,
      [project.id, peer.user.id]
    );
    const revokedMemberErr = waitForEvent(
      peerSocket,
      'message:error',
      (e) => e.roomId === room1.room.id && e.code === 'FORBIDDEN'
    );
    peerSocket.emit('message:send', {
      roomId: room1.room.id,
      content: 'Sent after project access revoked',
      clientMessageId: 'revoked-member-1',
    });
    await revokedMemberErr;

    // 10. Closed room check (REST close + Socket reject + DB trigger reject)
    const closeRes = await apiJson(
      baseUrl,
      `/api/rooms/${room1.room.id}/close`,
      {
        method: 'POST',
        token: owner.accessToken,
        headers: {
          Origin: env.corsOrigin,
          Cookie: `${CSRF_COOKIE_NAME}=${owner.csrfToken}`,
          'X-CSRF-Token': owner.csrfToken,
        },
      }
    );
    assert.strictEqual(closeRes.status, 200);

    const closedSendErr = waitForEvent(
      ownerSocket,
      'message:error',
      (e) => e.roomId === room1.room.id && e.code === 'ROOM_CLOSED'
    );
    ownerSocket.emit('message:send', {
      roomId: room1.room.id,
      content: 'Cannot post into closed room',
      clientMessageId: 'closed-1',
    });
    await closedSendErr;

    await assert.rejects(
      () =>
        pool.query(
          `INSERT INTO debugging_room_messages (room_id, sender_id, content)
           VALUES ($1, $2, 'Direct insert into closed room')`,
          [room1.room.id, owner.user.id]
        ),
      /closed debugging room/i
    );

    // 11. Soft-deleted bug check: Room 2 becomes inaccessible
    await pool.query(
      `UPDATE bug_reports SET deleted_at = NOW() WHERE id = $1`,
      [bug2.id]
    );
    const deletedBugHistory = await apiJson(
      baseUrl,
      `/api/rooms/${room2.room.id}/messages`,
      { method: 'GET', token: peer.accessToken }
    );
    assert.strictEqual(deletedBugHistory.status, 404);

    const deletedBugSendErr = waitForEvent(
      peerRoom2Socket,
      'message:error',
      (e) => e.roomId === room2.room.id && e.code === 'ROOM_NOT_FOUND'
    );
    peerRoom2Socket.emit('message:send', {
      roomId: room2.room.id,
      content: 'Cannot post to soft-deleted bug room',
    });
    await deletedBugSendErr;

    console.log('All debugging room chat integration tests passed.');
  } finally {
    for (const sock of openSockets) {
      sock.disconnect();
    }
    io.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));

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
  }
};

run().catch((err) => {
  console.error('testRoomChat failed:', err);
  process.exit(1);
});
