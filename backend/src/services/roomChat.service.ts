import { PoolClient } from 'pg';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { AppError } from '../utils/AppError';
import {
  decodeRoomMessageCursor,
  DEFAULT_ROOM_MESSAGES_LIMIT,
  encodeRoomMessageCursor,
  ListRoomMessagesQueryInput,
} from '../validators/debuggingRoom.validator';

export interface RoomChatMessage {
  id: string;
  roomId: string;
  senderId: string | null;
  senderName: string;
  senderInitials: string;
  senderAvatarColor: string | null;
  content: string;
  clientMessageId: string | null;
  createdAt: string;
  cursor: string;
}

export interface RoomMessagesPage {
  messages: RoomChatMessage[];
  nextBeforeCursor: string | null;
  latestCursor: string | null;
  hasMoreOlder: boolean;
}

interface RoomMessageRow {
  id: string;
  room_id: string;
  sender_id: string | null;
  sender_name: string | null;
  sender_initials: string | null;
  sender_avatar_color: string | null;
  content: string;
  client_message_id: string | null;
  created_at: Date | string;
  created_at_cursor: string;
}

interface LockedRoomRow {
  id: string;
  status: string;
  deleted_at: Date | string | null;
  project_archived_at: Date | string | null;
  workspace_archived_at: Date | string | null;
}

const requirePool = () => {
  if (!isDatabaseConfigured()) {
    throw new AppError('Database is not configured.', 500);
  }
  const pool = getDbPool();
  if (!pool) {
    throw new AppError('Database connection pool unavailable.', 500);
  }
  return pool;
};

const toIsoString = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const mapMessageRow = (row: RoomMessageRow): RoomChatMessage => ({
  id: row.id,
  roomId: row.room_id,
  senderId: row.sender_id,
  senderName: row.sender_name || 'Deleted User',
  senderInitials: row.sender_initials || 'DU',
  senderAvatarColor: row.sender_avatar_color ?? null,
  content: row.content,
  clientMessageId: row.client_message_id ?? null,
  createdAt: toIsoString(row.created_at),
  cursor: encodeRoomMessageCursor(row.created_at_cursor, row.id),
});

export const listRoomMessages = async (
  roomId: string,
  query: Partial<ListRoomMessagesQueryInput>
): Promise<RoomMessagesPage> => {
  const pool = requirePool();
  const limit = query.limit ?? DEFAULT_ROOM_MESSAGES_LIMIT;

  const roomCheck = await pool.query<{ id: string }>(
    `SELECT r.id
     FROM debugging_rooms r
     JOIN bug_reports b ON b.id = r.bug_report_id
     JOIN projects p ON p.id = r.project_id
     JOIN workspaces w ON w.id = r.workspace_id
     WHERE r.id = $1
       AND b.deleted_at IS NULL
       AND p.archived_at IS NULL
       AND w.archived_at IS NULL
     LIMIT 1`,
    [roomId]
  );

  if (roomCheck.rows.length === 0) {
    throw new AppError('Debugging room not found.', 404);
  }

  if (query.after) {
    const afterCursor = decodeRoomMessageCursor(query.after);
    if (!afterCursor) {
      throw new AppError('Invalid after cursor.', 400);
    }

    const result = await pool.query<RoomMessageRow>(
      `SELECT
         m.id,
         m.room_id,
         m.sender_id,
         u.full_name AS sender_name,
         u.initials AS sender_initials,
         u.avatar_color AS sender_avatar_color,
         m.content,
         m.client_message_id,
         m.created_at,
         TO_CHAR(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
       FROM debugging_room_messages m
       LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.room_id = $1
         AND (m.created_at, m.id) > ($2::timestamptz, $3::uuid)
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT $4`,
      [roomId, afterCursor.createdAt, afterCursor.id, limit]
    );

    const messages = result.rows.map(mapMessageRow);
    const latestRow =
      result.rows.length > 0 ? result.rows[result.rows.length - 1] : null;

    return {
      messages,
      nextBeforeCursor: null,
      latestCursor: latestRow
        ? encodeRoomMessageCursor(latestRow.created_at_cursor, latestRow.id)
        : null,
      hasMoreOlder: false,
    };
  }

  if (query.before) {
    const beforeCursor = decodeRoomMessageCursor(query.before);
    if (!beforeCursor) {
      throw new AppError('Invalid before cursor.', 400);
    }

    const result = await pool.query<RoomMessageRow>(
      `SELECT
         m.id,
         m.room_id,
         m.sender_id,
         u.full_name AS sender_name,
         u.initials AS sender_initials,
         u.avatar_color AS sender_avatar_color,
         m.content,
         m.client_message_id,
         m.created_at,
         TO_CHAR(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
       FROM debugging_room_messages m
       LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.room_id = $1
         AND (m.created_at, m.id) < ($2::timestamptz, $3::uuid)
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $4`,
      [roomId, beforeCursor.createdAt, beforeCursor.id, limit + 1]
    );

    const hasMoreOlder = result.rows.length > limit;
    const slicedRows = (hasMoreOlder ? result.rows.slice(0, limit) : result.rows).reverse();
    const messages = slicedRows.map(mapMessageRow);
    const oldestRow = slicedRows.length > 0 ? slicedRows[0] : null;
    const latestRow =
      slicedRows.length > 0 ? slicedRows[slicedRows.length - 1] : null;

    return {
      messages,
      nextBeforeCursor:
        hasMoreOlder && oldestRow
          ? encodeRoomMessageCursor(oldestRow.created_at_cursor, oldestRow.id)
          : null,
      latestCursor: latestRow
        ? encodeRoomMessageCursor(latestRow.created_at_cursor, latestRow.id)
        : null,
      hasMoreOlder,
    };
  }

  const result = await pool.query<RoomMessageRow>(
    `SELECT
       m.id,
       m.room_id,
       m.sender_id,
       u.full_name AS sender_name,
       u.initials AS sender_initials,
       u.avatar_color AS sender_avatar_color,
       m.content,
       m.client_message_id,
       m.created_at,
       TO_CHAR(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
     FROM debugging_room_messages m
     LEFT JOIN users u ON u.id = m.sender_id
     WHERE m.room_id = $1
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT $2`,
    [roomId, limit + 1]
  );

  const hasMoreOlder = result.rows.length > limit;
  const slicedRows = (hasMoreOlder ? result.rows.slice(0, limit) : result.rows).reverse();
  const messages = slicedRows.map(mapMessageRow);
  const oldestRow = slicedRows.length > 0 ? slicedRows[0] : null;
  const latestRow =
    slicedRows.length > 0 ? slicedRows[slicedRows.length - 1] : null;

  return {
    messages,
    nextBeforeCursor:
      hasMoreOlder && oldestRow
        ? encodeRoomMessageCursor(oldestRow.created_at_cursor, oldestRow.id)
        : null,
    latestCursor: latestRow
      ? encodeRoomMessageCursor(latestRow.created_at_cursor, latestRow.id)
      : null,
    hasMoreOlder,
  };
};

export interface CreateRoomMessageInput {
  roomId: string;
  senderId: string;
  content: string;
  clientMessageId?: string;
}

export interface CreateRoomMessageResult {
  message: RoomChatMessage;
  deduplicated: boolean;
}

export const createRoomMessage = async (
  input: CreateRoomMessageInput,
  clientOverride?: PoolClient
): Promise<CreateRoomMessageResult> => {
  const pool = clientOverride ? null : requirePool();
  const client = clientOverride ?? (await pool!.connect());
  const manageTx = !clientOverride;

  try {
    if (manageTx) {
      await client.query('BEGIN');
    }

    const roomLock = await client.query<LockedRoomRow>(
      `SELECT
         r.id,
         r.status,
         b.deleted_at,
         p.archived_at AS project_archived_at,
         w.archived_at AS workspace_archived_at
       FROM debugging_rooms r
       JOIN bug_reports b ON b.id = r.bug_report_id
       JOIN projects p ON p.id = r.project_id
       JOIN workspaces w ON w.id = r.workspace_id
       WHERE r.id = $1
       FOR SHARE OF r`,
      [input.roomId]
    );

    if (roomLock.rows.length === 0) {
      throw new AppError('Debugging room not found.', 404);
    }

    const roomRow = roomLock.rows[0];
    if (
      roomRow.deleted_at ||
      roomRow.project_archived_at ||
      roomRow.workspace_archived_at
    ) {
      throw new AppError('Debugging room is no longer accessible.', 404);
    }

    if (roomRow.status !== 'active') {
      throw new AppError('Cannot send messages to a closed debugging room.', 409);
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO debugging_room_messages (
         room_id,
         sender_id,
         content,
         client_message_id
       )
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (room_id, sender_id, client_message_id)
       WHERE client_message_id IS NOT NULL AND sender_id IS NOT NULL
       DO NOTHING
       RETURNING id`,
      [input.roomId, input.senderId, input.content, input.clientMessageId ?? null]
    );

    let messageId: string;
    let deduplicated = false;

    if (inserted.rows.length > 0) {
      messageId = inserted.rows[0].id;
    } else if (input.clientMessageId) {
      const existing = await client.query<{ id: string }>(
        `SELECT id
         FROM debugging_room_messages
         WHERE room_id = $1
           AND sender_id = $2
           AND client_message_id = $3
         LIMIT 1`,
        [input.roomId, input.senderId, input.clientMessageId]
      );

      if (existing.rows.length === 0) {
        throw new AppError('Failed to persist room chat message.', 500);
      }

      messageId = existing.rows[0].id;
      deduplicated = true;
    } else {
      throw new AppError('Failed to persist room chat message.', 500);
    }

    const messageResult = await client.query<RoomMessageRow>(
      `SELECT
         m.id,
         m.room_id,
         m.sender_id,
         u.full_name AS sender_name,
         u.initials AS sender_initials,
         u.avatar_color AS sender_avatar_color,
         m.content,
         m.client_message_id,
         m.created_at,
         TO_CHAR(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
       FROM debugging_room_messages m
       LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.id = $1
       LIMIT 1`,
      [messageId]
    );

    if (messageResult.rows.length === 0) {
      throw new AppError('Failed to load saved message.', 500);
    }

    if (manageTx) {
      await client.query('COMMIT');
    }

    return {
      message: mapMessageRow(messageResult.rows[0]),
      deduplicated,
    };
  } catch (err) {
    if (manageTx) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw err;
  } finally {
    if (manageTx) {
      client.release();
    }
  }
};
