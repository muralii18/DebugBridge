import { z } from 'zod';

export const ROOM_STATUSES = ['active', 'closed'] as const;
export type DebuggingRoomStatus = (typeof ROOM_STATUSES)[number];

export const MAX_ROOM_MESSAGE_LENGTH = 2000;
export const DEFAULT_ROOM_MESSAGES_LIMIT = 50;
export const MAX_ROOM_MESSAGES_LIMIT = 100;

export const roomParamsSchema = z.object({
  roomId: z.string().uuid('Invalid debugging room ID format.'),
});

export const socketRoomJoinSchema = z.object({
  roomId: z.string().uuid('Invalid debugging room ID format.'),
});

export const socketTypingSchema = socketRoomJoinSchema;

const CURSOR_PATTERN = /^[A-Za-z0-9_-]{8,180}$/;
const CURSOR_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

export interface RoomMessageCursor {
  createdAt: string;
  id: string;
}

export const encodeRoomMessageCursor = (createdAt: Date | string, id: string): string => {
  const iso =
    typeof createdAt === 'string' && CURSOR_ISO_PATTERN.test(createdAt)
      ? createdAt
      : (createdAt instanceof Date ? createdAt : new Date(createdAt)).toISOString();
  return Buffer.from(`${iso}|${id}`, 'utf8').toString('base64url');
};

export const decodeRoomMessageCursor = (cursor: string): RoomMessageCursor | null => {
  if (!CURSOR_PATTERN.test(cursor)) {
    return null;
  }

  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    const separatorIdx = decoded.lastIndexOf('|');
    if (separatorIdx <= 0) {
      return null;
    }

    const createdAtRaw = decoded.slice(0, separatorIdx);
    const idRaw = decoded.slice(separatorIdx + 1);
    if (!CURSOR_ISO_PATTERN.test(createdAtRaw) || Number.isNaN(Date.parse(createdAtRaw))) {
      return null;
    }

    const uuidResult = z.string().uuid().safeParse(idRaw);
    if (!uuidResult.success) {
      return null;
    }

    return {
      createdAt: createdAtRaw,
      id: uuidResult.data,
    };
  } catch {
    return null;
  }
};

export const listRoomMessagesQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1, 'limit must be at least 1.')
      .max(MAX_ROOM_MESSAGES_LIMIT, `limit cannot exceed ${MAX_ROOM_MESSAGES_LIMIT}.`)
      .default(DEFAULT_ROOM_MESSAGES_LIMIT),
    before: z
      .string()
      .trim()
      .refine((val) => decodeRoomMessageCursor(val) !== null, 'Invalid before cursor.')
      .optional(),
    after: z
      .string()
      .trim()
      .refine((val) => decodeRoomMessageCursor(val) !== null, 'Invalid after cursor.')
      .optional(),
  })
  .refine((data) => !(data.before && data.after), {
    message: 'Cannot specify both before and after cursors.',
    path: ['before'],
  });

export const socketMessageSendSchema = z.object({
  roomId: z.string().uuid('Invalid debugging room ID format.'),
  content: z
    .string('Message content is required.')
    .transform((val) => val.trim())
    .pipe(
      z
        .string()
        .min(1, 'Message content cannot be empty.')
        .max(MAX_ROOM_MESSAGE_LENGTH, `Message content cannot exceed ${MAX_ROOM_MESSAGE_LENGTH} characters.`)
    ),
  clientMessageId: z
    .string()
    .trim()
    .min(1, 'clientMessageId cannot be empty.')
    .max(64, 'clientMessageId cannot exceed 64 characters.')
    .optional(),
});

export type RoomParamsInput = z.infer<typeof roomParamsSchema>;
export type SocketRoomJoinInput = z.infer<typeof socketRoomJoinSchema>;
export type ListRoomMessagesQueryInput = z.infer<typeof listRoomMessagesQuerySchema>;
export const listRoomHistoryQuerySchema = listRoomMessagesQuerySchema;
export type ListRoomHistoryQueryInput = ListRoomMessagesQueryInput;
export type SocketMessageSendInput = z.infer<typeof socketMessageSendSchema>;
