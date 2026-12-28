import { Server as SocketIOServer, Socket } from 'socket.io';
import {
  AuthenticatedContext,
  isSessionAndUserStillActive,
} from '../middleware/authenticate';
import { verifyRoomAccessForSocket } from '../services/debuggingRoom.service';
import { recordRoomEvent } from '../services/roomHistory.service';
import { socketTypingSchema } from '../validators/debuggingRoom.validator';
import { roomPresenceManager } from './roomPresence';
import { roomTypingManager } from './roomTyping';

const emitTypingRoomError = (
  socket: Socket,
  code: string,
  message: string,
  roomId?: string
): void => {
  socket.emit('room:error', {
    code,
    ...(roomId ? { roomId } : {}),
    message,
  });
};

const extractOptionalRoomId = (payload: unknown): string | undefined => {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const value = (payload as Record<string, unknown>).roomId;
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 64
    ? value.trim()
    : undefined;
};

const validateTypingSocketContext = async (
  io: SocketIOServer,
  socket: Socket,
  rawPayload: unknown
): Promise<{ auth: AuthenticatedContext; roomId: string } | null> => {
  const rawRoomId = extractOptionalRoomId(rawPayload);
  const auth = socket.data.auth as AuthenticatedContext | undefined;
  if (!auth) {
    emitTypingRoomError(socket, 'UNAUTHORIZED', 'Authentication required.', rawRoomId);
    socket.disconnect(true);
    return null;
  }

  const parsed = socketTypingSchema.safeParse(rawPayload);
  if (!parsed.success) {
    emitTypingRoomError(
      socket,
      'INVALID_PAYLOAD',
      parsed.error.issues[0]?.message ?? 'Invalid typing event payload.',
      rawRoomId
    );
    return null;
  }

  const { roomId } = parsed.data;

  const stillActive = await isSessionAndUserStillActive(auth.userId, auth.sessionId);
  if (!stillActive) {
    const typingOutcome = roomTypingManager.stopTyping(roomId, socket.id, auth.userId);
    if (typingOutcome.changed) {
      socket.to(roomId).emit('typing:update', {
        roomId,
        event: 'stopped',
        userId: auth.userId,
        typingUsers: typingOutcome.typingUsers,
      });
    }

    const presenceOutcome = roomPresenceManager.removeConnectionFromRoom(
      roomId,
      socket.id,
      auth.userId
    );
    await socket.leave(roomId);
    if (presenceOutcome.wasInRoom) {
      io.to(roomId).emit('room:presence', {
        roomId,
        event: presenceOutcome.userRemoved ? 'left' : 'sync',
        userId: auth.userId,
        participants: presenceOutcome.participants,
      });
      if (presenceOutcome.userRemoved) {
        void recordRoomEvent({
          roomId,
          actorId: auth.userId,
          eventType: 'participant_left',
          metadata: { reason: 'session_revoked' },
        }).catch(() => {});
      }
    }

    emitTypingRoomError(
      socket,
      'SESSION_REVOKED',
      'Session is invalid or has been revoked.',
      roomId
    );
    socket.disconnect(true);
    return null;
  }

  const access = await verifyRoomAccessForSocket(auth.userId, roomId);
  if (!access.allowed || !access.room) {
    const typingOutcome = roomTypingManager.stopTyping(roomId, socket.id, auth.userId);
    if (typingOutcome.changed) {
      socket.to(roomId).emit('typing:update', {
        roomId,
        event: 'stopped',
        userId: auth.userId,
        typingUsers: typingOutcome.typingUsers,
      });
    }

    if (access.code === 'FORBIDDEN' || access.code === 'ROOM_NOT_FOUND') {
      const presenceOutcome = roomPresenceManager.removeConnectionFromRoom(
        roomId,
        socket.id,
        auth.userId
      );
      await socket.leave(roomId);
      if (presenceOutcome.wasInRoom) {
        io.to(roomId).emit('room:presence', {
          roomId,
          event: presenceOutcome.userRemoved ? 'left' : 'sync',
          userId: auth.userId,
          participants: presenceOutcome.participants,
        });
        if (presenceOutcome.userRemoved) {
          void recordRoomEvent({
            roomId,
            actorId: auth.userId,
            eventType: 'participant_left',
            metadata: { reason: 'access_revoked' },
          }).catch(() => {});
        }
      }
    }

    emitTypingRoomError(
      socket,
      access.code ?? 'FORBIDDEN',
      access.message ?? 'You do not have access to this debugging room.',
      roomId
    );
    return null;
  }

  if (!socket.rooms.has(roomId)) {
    emitTypingRoomError(
      socket,
      'ROOM_NOT_JOINED',
      'Join the debugging room before sending typing indicators.',
      roomId
    );
    return null;
  }

  return { auth, roomId };
};

export const registerRoomTypingHandlers = (
  io: SocketIOServer,
  socket: Socket
): void => {
  socket.on('typing:start', async (rawPayload: unknown) => {
    try {
      const context = await validateTypingSocketContext(io, socket, rawPayload);
      if (!context) {
        return;
      }

      const { auth, roomId } = context;
      const outcome = roomTypingManager.startTyping(
        roomId,
        socket.id,
        {
          userId: auth.userId,
          fullName: auth.fullName,
          initials: auth.initials,
        },
        (typingUsers) => {
          io.to(roomId).except(socket.id).emit('typing:update', {
            roomId,
            event: 'timeout',
            userId: auth.userId,
            typingUsers,
          });
        }
      );

      if (outcome.changed) {
        socket.to(roomId).emit('typing:update', {
          roomId,
          event: 'started',
          userId: auth.userId,
          typingUsers: outcome.typingUsers,
        });
      }
    } catch {
      emitTypingRoomError(socket, 'INTERNAL_ERROR', 'Unable to update typing status.');
    }
  });

  socket.on('typing:stop', async (rawPayload: unknown) => {
    try {
      const context = await validateTypingSocketContext(io, socket, rawPayload);
      if (!context) {
        return;
      }

      const { auth, roomId } = context;
      const outcome = roomTypingManager.stopTyping(roomId, socket.id, auth.userId);
      if (outcome.changed) {
        socket.to(roomId).emit('typing:update', {
          roomId,
          event: 'stopped',
          userId: auth.userId,
          typingUsers: outcome.typingUsers,
        });
      }
    } catch {
      emitTypingRoomError(socket, 'INTERNAL_ERROR', 'Unable to update typing status.');
    }
  });
};
