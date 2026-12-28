import { PoolClient } from 'pg';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { AppError } from '../utils/AppError';
import {
  decodeRoomMessageCursor,
  DEFAULT_ROOM_MESSAGES_LIMIT,
  encodeRoomMessageCursor,
  ListRoomMessagesQueryInput,
} from '../validators/debuggingRoom.validator';

export const ROOM_HISTORY_EVENT_TYPES = [
  'room_created',
  'participant_joined',
  'participant_left',
  'room_closed',
  'session_ended',
] as const;

export type RoomHistoryEventType = (typeof ROOM_HISTORY_EVENT_TYPES)[number];

export interface RoomHistoryEvent {
  id: string;
  roomId: string;
  actorId: string | null;
  actorName: string;
  actorInitials: string;
  actorAvatarColor: string | null;
  eventType: RoomHistoryEventType;
  metadata: Record<string, unknown>;
  createdAt: string;
  cursor: string;
}

export interface RoomHistoryPage {
  events: RoomHistoryEvent[];
  nextBeforeCursor: string | null;
  latestCursor: string | null;
  hasMoreOlder: boolean;
}

interface RoomHistoryRow {
  id: string;
  room_id: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_initials: string | null;
  actor_avatar_color: string | null;
  event_type: RoomHistoryEventType;
  metadata: Record<string, unknown> | null;
  created_at: Date | string;
  created_at_cursor: string;
}

const SINGLETON_EVENT_TYPES = new Set<RoomHistoryEventType>([
  'room_created',
  'room_closed',
  'session_ended',
]);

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

const toIso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const mapHistoryRow = (row: RoomHistoryRow): RoomHistoryEvent => ({
  id: row.id,
  roomId: row.room_id,
  actorId: row.actor_id,
  actorName: row.actor_name || (row.actor_id ? 'Unknown User' : 'System'),
  actorInitials: row.actor_initials || (row.actor_id ? 'UU' : 'SY'),
  actorAvatarColor: row.actor_avatar_color ?? null,
  eventType: row.event_type,
  metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
  createdAt: toIso(row.created_at),
  cursor: encodeRoomMessageCursor(row.created_at_cursor, row.id),
});

export interface RecordRoomEventInput {
  roomId: string;
  actorId: string | null;
  eventType: RoomHistoryEventType;
  metadata?: Record<string, unknown>;
  dedupKey?: string;
}

/**
 * Durably records a debugging room lifecycle event while preventing duplicate
 * entries from concurrent socket retries, reconnection bursts, or singleton repeats.
 */
export const recordRoomEvent = async (
  input: RecordRoomEventInput,
  clientOverride?: PoolClient
): Promise<{ recorded: boolean; event: RoomHistoryEvent | null }> => {
  const pool = clientOverride ? null : requirePool();
  const client = clientOverride ?? (await pool!.connect());
  const manageTx = !clientOverride;

  try {
    if (manageTx) {
      await client.query('BEGIN');
    }

    const metadataJson = JSON.stringify(input.metadata ?? {});
    const isSingleton = SINGLETON_EVENT_TYPES.has(input.eventType);

    if (
      (input.eventType === 'participant_joined' ||
        input.eventType === 'participant_left') &&
      input.actorId
    ) {
      // Serialize consecutive join/leave transitions per (room, user) without blocking unrelated users
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [
        input.roomId,
        input.actorId,
      ]);

      const lastLifecycle = await client.query<{ event_type: RoomHistoryEventType }>(
        `SELECT event_type
         FROM debugging_room_events
         WHERE room_id = $1
           AND actor_id = $2
           AND event_type IN ('participant_joined', 'participant_left')
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [input.roomId, input.actorId]
      );

      const previousType = lastLifecycle.rows[0]?.event_type ?? null;
      if (input.eventType === 'participant_joined' && previousType === 'participant_joined') {
        if (manageTx) {
          await client.query('COMMIT');
        }
        return { recorded: false, event: null };
      }

      if (
        input.eventType === 'participant_left' &&
        (previousType === null || previousType === 'participant_left')
      ) {
        if (manageTx) {
          await client.query('COMMIT');
        }
        return { recorded: false, event: null };
      }
    }

    let insertRes: { rows: Array<{ id: string }> };

    if (input.dedupKey) {
      insertRes = await client.query<{ id: string }>(
        `INSERT INTO debugging_room_events (
           room_id,
           actor_id,
           event_type,
           metadata,
           dedup_key
         )
         VALUES ($1, $2, $3, $4::jsonb, $5)
         ON CONFLICT (room_id, dedup_key)
         WHERE dedup_key IS NOT NULL
         DO NOTHING
         RETURNING id`,
        [input.roomId, input.actorId, input.eventType, metadataJson, input.dedupKey]
      );
    } else if (isSingleton) {
      insertRes = await client.query<{ id: string }>(
        `INSERT INTO debugging_room_events (
           room_id,
           actor_id,
           event_type,
           metadata
         )
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (room_id, event_type)
         WHERE event_type IN ('room_created', 'room_closed', 'session_ended')
         DO NOTHING
         RETURNING id`,
        [input.roomId, input.actorId, input.eventType, metadataJson]
      );
    } else {
      insertRes = await client.query<{ id: string }>(
        `INSERT INTO debugging_room_events (
           room_id,
           actor_id,
           event_type,
           metadata
         )
         VALUES ($1, $2, $3, $4::jsonb)
         RETURNING id`,
        [input.roomId, input.actorId, input.eventType, metadataJson]
      );
    }

    if (insertRes.rows.length === 0) {
      if (manageTx) {
        await client.query('COMMIT');
      }
      return { recorded: false, event: null };
    }

    const loaded = await client.query<RoomHistoryRow>(
      `SELECT
         e.id,
         e.room_id,
         e.actor_id,
         u.full_name AS actor_name,
         u.initials AS actor_initials,
         u.avatar_color AS actor_avatar_color,
         e.event_type,
         e.metadata,
         e.created_at,
         TO_CHAR(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
       FROM debugging_room_events e
       LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.id = $1
       LIMIT 1`,
      [insertRes.rows[0].id]
    );

    if (manageTx) {
      await client.query('COMMIT');
    }

    return {
      recorded: true,
      event: loaded.rows[0] ? mapHistoryRow(loaded.rows[0]) : null,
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

/**
 * Lists chronological debugging room lifecycle events with opaque microsecond cursor pagination.
 */
export const listRoomHistory = async (
  roomId: string,
  query: Partial<ListRoomMessagesQueryInput>
): Promise<RoomHistoryPage> => {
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

    const result = await pool.query<RoomHistoryRow>(
      `SELECT
         e.id,
         e.room_id,
         e.actor_id,
         u.full_name AS actor_name,
         u.initials AS actor_initials,
         u.avatar_color AS actor_avatar_color,
         e.event_type,
         e.metadata,
         e.created_at,
         TO_CHAR(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
       FROM debugging_room_events e
       LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.room_id = $1
         AND (e.created_at, e.id) > ($2::timestamptz, $3::uuid)
       ORDER BY e.created_at ASC, e.id ASC
       LIMIT $4`,
      [roomId, afterCursor.createdAt, afterCursor.id, limit]
    );

    const events = result.rows.map(mapHistoryRow);
    const latestRow = result.rows.length > 0 ? result.rows[result.rows.length - 1] : null;

    return {
      events,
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

    const result = await pool.query<RoomHistoryRow>(
      `SELECT
         e.id,
         e.room_id,
         e.actor_id,
         u.full_name AS actor_name,
         u.initials AS actor_initials,
         u.avatar_color AS actor_avatar_color,
         e.event_type,
         e.metadata,
         e.created_at,
         TO_CHAR(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
       FROM debugging_room_events e
       LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.room_id = $1
         AND (e.created_at, e.id) < ($2::timestamptz, $3::uuid)
       ORDER BY e.created_at DESC, e.id DESC
       LIMIT $4`,
      [roomId, beforeCursor.createdAt, beforeCursor.id, limit + 1]
    );

    const hasMoreOlder = result.rows.length > limit;
    const slicedRows = (hasMoreOlder ? result.rows.slice(0, limit) : result.rows).reverse();
    const events = slicedRows.map(mapHistoryRow);
    const oldestRow = slicedRows.length > 0 ? slicedRows[0] : null;
    const latestRow =
      slicedRows.length > 0 ? slicedRows[slicedRows.length - 1] : null;

    return {
      events,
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

  const result = await pool.query<RoomHistoryRow>(
    `SELECT
       e.id,
       e.room_id,
       e.actor_id,
       u.full_name AS actor_name,
       u.initials AS actor_initials,
       u.avatar_color AS actor_avatar_color,
       e.event_type,
       e.metadata,
       e.created_at,
       TO_CHAR(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
     FROM debugging_room_events e
     LEFT JOIN users u ON u.id = e.actor_id
     WHERE e.room_id = $1
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT $2`,
    [roomId, limit + 1]
  );

  const hasMoreOlder = result.rows.length > limit;
  const slicedRows = (hasMoreOlder ? result.rows.slice(0, limit) : result.rows).reverse();
  const events = slicedRows.map(mapHistoryRow);
  const oldestRow = slicedRows.length > 0 ? slicedRows[0] : null;
  const latestRow =
    slicedRows.length > 0 ? slicedRows[slicedRows.length - 1] : null;

  return {
    events,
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
