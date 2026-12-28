import http from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { env } from '../config/env';
import {
  AuthenticatedContext,
  isSessionAndUserStillActive,
  verifyAuthenticatedAccessToken,
} from '../middleware/authenticate';
import { verifyRoomAccessForSocket } from '../services/debuggingRoom.service';
import { recordRoomEvent } from '../services/roomHistory.service';
import { socketRoomJoinSchema } from '../validators/debuggingRoom.validator';
import { roomPresenceManager } from './roomPresence';
import { roomTypingManager } from './roomTyping';
import { registerRoomChatHandlers } from './roomChatHandlers';
import { registerRoomTypingHandlers } from './roomTypingHandlers';

interface AuthenticatedSocketData {
  auth: AuthenticatedContext;
}

type AuthenticatedSocket = Socket<
  Record<string, (...args: any[]) => void>,
  Record<string, (...args: any[]) => void>,
  Record<string, never>,
  AuthenticatedSocketData
>;

let ioInstance: SocketIOServer | null = null;

const getAllowedCorsOrigin = (): string =>
  (process.env.CORS_ORIGIN?.trim() || env.corsOrigin).replace(/\/+$/, '');

const extractSocketToken = (socket: Socket): string | null => {
  // Never permit tokens in URL query parameters to avoid access log / history exposure
  if (socket.handshake.query && socket.handshake.query.token !== undefined) {
    return null;
  }

  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim().length > 0) {
    return authToken.trim();
  }

  const authHeader = socket.handshake.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    return token.length > 0 ? token : null;
  }

  return null;
};

/**
 * Attaches a JWT-authenticated, RBAC-enforced Socket.IO server to an existing HTTP server.
 */
export const attachSocketServer = (httpServer: http.Server): SocketIOServer => {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        const allowedOrigin = getAllowedCorsOrigin();
        if (!origin) {
          callback(null, true);
          return;
        }
        const normalized = origin.trim().replace(/\/+$/, '');
        if (normalized === allowedOrigin) {
          callback(null, true);
          return;
        }
        callback(new Error('Origin not allowed for Socket.IO connection.'));
      },
      credentials: true,
      methods: ['GET', 'POST'],
    },
  });

  io.use(async (socket, next) => {
    try {
      if (socket.handshake.query && socket.handshake.query.token !== undefined) {
        next(new Error('Access tokens must not be passed in URL query strings.'));
        return;
      }

      const token = extractSocketToken(socket);
      if (!token) {
        next(new Error('Authentication required.'));
        return;
      }

      const auth = await verifyAuthenticatedAccessToken(token);
      (socket as AuthenticatedSocket).data.auth = auth;
      next();
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Invalid or expired access token.';
      next(new Error(msg));
    }
  });

  io.on('connection', (rawSocket) => {
    const socket = rawSocket as AuthenticatedSocket;
    const auth = socket.data.auth;

    socket.on('room:join', async (rawPayload: unknown) => {
      try {
        const parsed = socketRoomJoinSchema.safeParse(rawPayload);
        if (!parsed.success) {
          socket.emit('room:error', {
            code: 'INVALID_PAYLOAD',
            message: parsed.error.issues[0]?.message ?? 'Invalid room join payload.',
          });
          return;
        }

        const { roomId } = parsed.data;
        const stillActive = await isSessionAndUserStillActive(
          auth.userId,
          auth.sessionId
        );
        if (!stillActive) {
          socket.emit('room:error', {
            code: 'SESSION_REVOKED',
            roomId,
            message: 'Session is invalid or has been revoked.',
          });
          socket.disconnect(true);
          return;
        }

        const access = await verifyRoomAccessForSocket(auth.userId, roomId);
        if (!access.allowed || !access.room || !access.effectiveRole) {
          socket.emit('room:error', {
            code: access.code ?? 'FORBIDDEN',
            roomId,
            message: access.message ?? 'You cannot join this debugging room.',
          });
          return;
        }

        const result = roomPresenceManager.addConnection(roomId, socket.id, {
          userId: auth.userId,
          fullName: auth.fullName,
          email: auth.email,
          initials: auth.initials,
          avatarColor: auth.avatarColor ?? null,
          role: access.effectiveRole,
        });

        await socket.join(roomId);

        let recordedJoinEvent = null;
        if (result.userAdded) {
          try {
            const historyRes = await recordRoomEvent({
              roomId,
              actorId: auth.userId,
              eventType: 'participant_joined',
              metadata: { role: access.effectiveRole },
            });
            if (historyRes.recorded) {
              recordedJoinEvent = historyRes.event;
            }
          } catch {
            // Do not fail socket join if audit history write fails transiently
          }
        }

        socket.emit('room:joined', {
          roomId,
          room: access.room,
          participant: result.participant,
          participants: result.participants,
          typingUsers: roomTypingManager
            .getTypingUsers(roomId)
            .filter((u) => u.userId !== auth.userId),
        });

        if (recordedJoinEvent) {
          io.to(roomId).emit('room:history', {
            roomId,
            event: recordedJoinEvent,
          });
        }

        if (result.userAdded) {
          io.to(roomId).emit('room:presence', {
            roomId,
            event: 'joined',
            userId: auth.userId,
            participant: result.participant,
            participants: result.participants,
          });
        } else if (!result.alreadyConnectedOnSocket) {
          io.to(roomId).emit('room:presence', {
            roomId,
            event: 'sync',
            userId: auth.userId,
            participant: result.participant,
            participants: result.participants,
          });
        }
      } catch {
        socket.emit('room:error', {
          code: 'INTERNAL_ERROR',
          message: 'Unable to join debugging room.',
        });
      }
    });

    socket.on('room:leave', async (rawPayload: unknown) => {
      try {
        const parsed = socketRoomJoinSchema.safeParse(rawPayload);
        if (!parsed.success) {
          socket.emit('room:error', {
            code: 'INVALID_PAYLOAD',
            message: parsed.error.issues[0]?.message ?? 'Invalid room leave payload.',
          });
          return;
        }

        const { roomId } = parsed.data;
        const typingOutcome = roomTypingManager.stopTyping(
          roomId,
          socket.id,
          auth.userId
        );
        const outcome = roomPresenceManager.removeConnectionFromRoom(
          roomId,
          socket.id,
          auth.userId
        );

        await socket.leave(roomId);

        let recordedLeaveEvent = null;
        if (outcome.userRemoved) {
          try {
            const historyRes = await recordRoomEvent({
              roomId,
              actorId: auth.userId,
              eventType: 'participant_left',
              metadata: { reason: 'leave' },
            });
            if (historyRes.recorded) {
              recordedLeaveEvent = historyRes.event;
            }
          } catch {
            // Ignore transient history error
          }
        }

        socket.emit('room:left', {
          roomId,
          wasInRoom: outcome.wasInRoom,
        });

        if (typingOutcome.changed) {
          socket.to(roomId).emit('typing:update', {
            roomId,
            event: 'stopped',
            userId: auth.userId,
            typingUsers: typingOutcome.typingUsers,
          });
        }

        if (outcome.wasInRoom) {
          io.to(roomId).emit('room:presence', {
            roomId,
            event: outcome.userRemoved ? 'left' : 'sync',
            userId: auth.userId,
            participants: outcome.participants,
          });
        }

        if (recordedLeaveEvent) {
          io.to(roomId).emit('room:history', {
            roomId,
            event: recordedLeaveEvent,
          });
        }
      } catch {
        socket.emit('room:error', {
          code: 'INTERNAL_ERROR',
          message: 'Unable to leave debugging room.',
        });
      }
    });

    registerRoomChatHandlers(io, socket);
    registerRoomTypingHandlers(io, socket);

    socket.on('disconnect', () => {
      const typingUpdates = roomTypingManager.removeSocketEverywhere(
        socket.id,
        auth.userId
      );
      for (const typingUpdate of typingUpdates) {
        io.to(typingUpdate.roomId).except(socket.id).emit('typing:update', {
          roomId: typingUpdate.roomId,
          event: 'stopped',
          userId: auth.userId,
          typingUsers: typingUpdate.typingUsers,
        });
      }

      const updates = roomPresenceManager.removeSocketEverywhere(
        socket.id,
        auth.userId
      );

      for (const update of updates) {
        io.to(update.roomId).emit('room:presence', {
          roomId: update.roomId,
          event: update.userRemoved ? 'left' : 'sync',
          userId: auth.userId,
          participants: update.participants,
        });

        if (update.userRemoved) {
          void recordRoomEvent({
            roomId: update.roomId,
            actorId: auth.userId,
            eventType: 'participant_left',
            metadata: { reason: 'disconnect' },
          })
            .then((historyRes) => {
              if (historyRes.recorded && historyRes.event) {
                io.to(update.roomId).emit('room:history', {
                  roomId: update.roomId,
                  event: historyRes.event,
                });
              }
            })
            .catch(() => {});
        }
      }
    });
  });

  ioInstance = io;
  return io;
};

/**
 * Broadcasts room closure to all connected sockets in that room, clears live presence,
 * and unsubscribes all sockets cleanly from the room channel.
 */
export const notifyRoomClosed = (roomId: string, closedByUserId: string): void => {
  roomPresenceManager.clearRoom(roomId);
  roomTypingManager.clearRoom(roomId);

  if (!ioInstance) {
    return;
  }

  ioInstance.to(roomId).emit('typing:update', {
    roomId,
    event: 'stopped',
    userId: closedByUserId,
    typingUsers: [],
  });

  ioInstance.to(roomId).emit('room:presence', {
    roomId,
    event: 'closed',
    userId: closedByUserId,
    participants: [],
  });

  ioInstance.to(roomId).emit('room:error', {
    code: 'ROOM_CLOSED',
    roomId,
    message: 'This debugging room has been closed.',
  });

  ioInstance.in(roomId).socketsLeave(roomId);
};
