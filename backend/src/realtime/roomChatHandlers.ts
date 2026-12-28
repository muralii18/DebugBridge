import { Server as SocketIOServer, Socket } from 'socket.io';
import {
  AuthenticatedContext,
  isSessionAndUserStillActive,
} from '../middleware/authenticate';
import { verifyRoomAccessForSocket } from '../services/debuggingRoom.service';
import { createRoomMessage } from '../services/roomChat.service';
import { AppError } from '../utils/AppError';
import { socketMessageSendSchema } from '../validators/debuggingRoom.validator';
import { roomTypingManager } from './roomTyping';

export interface MessageErrorPayload {
  code: string;
  roomId?: string;
  clientMessageId?: string;
  message: string;
}

export interface RoomChatHandlerDeps {
  isSessionAndUserStillActive: typeof isSessionAndUserStillActive;
  verifyRoomAccessForSocket: typeof verifyRoomAccessForSocket;
  createRoomMessage: typeof createRoomMessage;
}

const defaultDeps: RoomChatHandlerDeps = {
  isSessionAndUserStillActive,
  verifyRoomAccessForSocket,
  createRoomMessage,
};

const extractOptionalCorrelationField = (
  payload: unknown,
  key: 'roomId' | 'clientMessageId'
): string | undefined => {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 64
    ? value.trim()
    : undefined;
};

const emitMessageError = (
  socket: Socket,
  code: string,
  message: string,
  roomId?: string,
  clientMessageId?: string
): void => {
  const payload: MessageErrorPayload = {
    code,
    message,
    ...(roomId ? { roomId } : {}),
    ...(clientMessageId ? { clientMessageId } : {}),
  };
  socket.emit('message:error', payload);
};

export const handleSocketMessageSend = async (
  io: SocketIOServer,
  socket: Socket,
  payload: unknown,
  deps: RoomChatHandlerDeps = defaultDeps
): Promise<void> => {
  const rawRoomId = extractOptionalCorrelationField(payload, 'roomId');
  const rawClientMessageId = extractOptionalCorrelationField(payload, 'clientMessageId');

  try {
    const auth = socket.data.auth as AuthenticatedContext | undefined;
    if (!auth) {
      emitMessageError(
        socket,
        'UNAUTHORIZED',
        'Authentication required.',
        rawRoomId,
        rawClientMessageId
      );
      socket.disconnect(true);
      return;
    }

    const parsed = socketMessageSendSchema.safeParse(payload);
    if (!parsed.success) {
      emitMessageError(
        socket,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid message payload.',
        rawRoomId,
        rawClientMessageId
      );
      return;
    }

    const { roomId, content, clientMessageId } = parsed.data;

    const active = await deps.isSessionAndUserStillActive(auth.userId, auth.sessionId);
    if (!active) {
      const typingOutcome = roomTypingManager.stopTyping(roomId, socket.id, auth.userId);
      if (typingOutcome.changed) {
        socket.to(roomId).emit('typing:update', {
          roomId,
          event: 'stopped',
          userId: auth.userId,
          typingUsers: typingOutcome.typingUsers,
        });
      }
      emitMessageError(
        socket,
        'UNAUTHORIZED',
        'Session is no longer active.',
        roomId,
        clientMessageId
      );
      socket.disconnect(true);
      return;
    }

    const access = await deps.verifyRoomAccessForSocket(auth.userId, roomId);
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
        await socket.leave(roomId);
      }
      emitMessageError(
        socket,
        access.code || 'FORBIDDEN',
        access.message || 'You are not allowed to post messages in this debugging room.',
        roomId,
        clientMessageId
      );
      return;
    }

    if (!socket.rooms.has(roomId)) {
      emitMessageError(
        socket,
        'ROOM_NOT_JOINED',
        'Join the debugging room before sending chat messages.',
        roomId,
        clientMessageId
      );
      return;
    }

    const saved = await deps.createRoomMessage({
      roomId,
      senderId: auth.userId,
      content,
      clientMessageId,
    });

    const typingOutcome = roomTypingManager.stopTyping(roomId, socket.id, auth.userId);
    if (typingOutcome.changed) {
      socket.to(roomId).emit('typing:update', {
        roomId,
        event: 'stopped',
        userId: auth.userId,
        typingUsers: typingOutcome.typingUsers,
      });
    }

    if (saved.deduplicated) {
      socket.emit('message:new', saved.message);
      return;
    }

    io.to(roomId).emit('message:new', saved.message);
  } catch (err) {
    if (err instanceof AppError) {
      const code =
        err.statusCode === 409
          ? 'ROOM_CLOSED'
          : err.statusCode === 404
            ? 'ROOM_NOT_FOUND'
            : err.statusCode === 403
              ? 'FORBIDDEN'
              : 'PERSISTENCE_ERROR';
      emitMessageError(socket, code, err.message, rawRoomId, rawClientMessageId);
      return;
    }

    emitMessageError(
      socket,
      'PERSISTENCE_ERROR',
      'Failed to save message. Please try again.',
      rawRoomId,
      rawClientMessageId
    );
  }
};

export const registerRoomChatHandlers = (
  io: SocketIOServer,
  socket: Socket
): void => {
  socket.on('message:send', async (payload: unknown) => {
    await handleSocketMessageSend(io, socket, payload);
  });
};
