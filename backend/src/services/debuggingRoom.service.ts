import { PoolClient } from 'pg';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { ProjectRole, WorkspaceRole } from '../middleware/authorize';
import { roomPresenceManager, RoomParticipant } from '../realtime/roomPresence';
import { AppError } from '../utils/AppError';
import { DebuggingRoomStatus } from '../validators/debuggingRoom.validator';
import { recordRoomEvent } from './roomHistory.service';

export interface DebuggingRoomSummary {
  id: string;
  workspaceId: string;
  projectId: string;
  projectName: string;
  bugReportId: string;
  bugIssueKey: string;
  bugTitle: string;
  bugStatus: string;
  bugSeverity: string;
  status: DebuggingRoomStatus;
  createdBy: string | null;
  createdByName: string | null;
  closedBy: string | null;
  closedAt: string | null;
  participantCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoomWithPresence {
  room: DebuggingRoomSummary;
  participants: RoomParticipant[];
}

export interface SocketRoomAccessResult {
  allowed: boolean;
  code?: 'ROOM_NOT_FOUND' | 'ROOM_CLOSED' | 'FORBIDDEN';
  message?: string;
  room?: DebuggingRoomSummary;
  effectiveRole?: ProjectRole;
}

interface RoomRow {
  id: string;
  workspace_id: string;
  project_id: string;
  project_name: string;
  bug_report_id: string;
  bug_issue_key: string;
  bug_title: string;
  bug_status: string;
  bug_severity: string;
  status: DebuggingRoomStatus;
  created_by: string | null;
  created_by_name: string | null;
  closed_by: string | null;
  closed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

const toIso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const toIsoOrNull = (value: Date | string | null): string | null =>
  value === null ? null : toIso(value);

const getReadyPool = () => {
  if (!isDatabaseConfigured()) {
    throw new AppError('Database is not configured.', 500);
  }
  const pool = getDbPool();
  if (!pool) {
    throw new AppError('Database connection pool unavailable.', 500);
  }
  return pool;
};

const ROOM_SELECT_SQL = `
  SELECT
    dr.id,
    dr.workspace_id,
    dr.project_id,
    p.name AS project_name,
    dr.bug_report_id,
    br.issue_key AS bug_issue_key,
    br.title AS bug_title,
    br.status AS bug_status,
    br.severity AS bug_severity,
    dr.status,
    dr.created_by,
    creator.full_name AS created_by_name,
    dr.closed_by,
    dr.closed_at,
    dr.created_at,
    dr.updated_at
  FROM debugging_rooms dr
  JOIN bug_reports br
    ON br.id = dr.bug_report_id
   AND br.workspace_id = dr.workspace_id
   AND br.project_id = dr.project_id
  JOIN projects p
    ON p.id = dr.project_id
   AND p.workspace_id = dr.workspace_id
  JOIN workspaces w
    ON w.id = dr.workspace_id
  LEFT JOIN users creator
    ON creator.id = dr.created_by
`;

const mapRoomRow = (row: RoomRow): DebuggingRoomSummary => {
  const participants = roomPresenceManager.getParticipants(row.id);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    projectName: row.project_name,
    bugReportId: row.bug_report_id,
    bugIssueKey: row.bug_issue_key,
    bugTitle: row.bug_title,
    bugStatus: row.bug_status,
    bugSeverity: row.bug_severity,
    status: row.status,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    closedBy: row.closed_by,
    closedAt: toIsoOrNull(row.closed_at),
    participantCount: row.status === 'active' ? participants.length : 0,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
};

const fetchRoomWithRunner = async (
  runner: Pick<PoolClient, 'query'>,
  roomId: string,
  workspaceId: string,
  projectId: string
): Promise<DebuggingRoomSummary> => {
  const res = await runner.query<RoomRow>(
    `
    ${ROOM_SELECT_SQL}
    WHERE dr.id = $1
      AND dr.workspace_id = $2
      AND dr.project_id = $3
      AND br.deleted_at IS NULL
      AND p.archived_at IS NULL
      AND w.archived_at IS NULL
    LIMIT 1
    `,
    [roomId, workspaceId, projectId]
  );

  if (res.rows.length === 0) {
    throw new AppError('Debugging room not found.', 404);
  }

  return mapRoomRow(res.rows[0]);
};

/**
 * Creates a single active real-time debugging room for a non-deleted bug report.
 * Rejects duplicate active rooms with HTTP 409 Conflict.
 */
export const createDebuggingRoom = async (
  bugId: string,
  workspaceId: string,
  projectId: string,
  creatorUserId: string
): Promise<RoomWithPresence> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const bugCheck = await client.query<{ id: string }>(
      `
      SELECT br.id
      FROM bug_reports br
      JOIN projects p ON p.id = br.project_id AND p.workspace_id = br.workspace_id
      JOIN workspaces w ON w.id = br.workspace_id
      WHERE br.id = $1
        AND br.workspace_id = $2
        AND br.project_id = $3
        AND br.deleted_at IS NULL
        AND p.archived_at IS NULL
        AND w.archived_at IS NULL
      FOR UPDATE OF br
      `,
      [bugId, workspaceId, projectId]
    );

    if (bugCheck.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    const existingActive = await client.query<{ id: string }>(
      `
      SELECT id
      FROM debugging_rooms
      WHERE bug_report_id = $1
        AND status = 'active'
      FOR UPDATE
      `,
      [bugId]
    );

    if (existingActive.rows.length > 0) {
      throw new AppError(
        'An active debugging room already exists for this bug report.',
        409
      );
    }

    const insertRes = await client.query<{ id: string }>(
      `
      INSERT INTO debugging_rooms (
        workspace_id,
        project_id,
        bug_report_id,
        created_by,
        status
      )
      VALUES ($1, $2, $3, $4, 'active')
      RETURNING id
      `,
      [workspaceId, projectId, bugId, creatorUserId]
    );

    const room = await fetchRoomWithRunner(
      client,
      insertRes.rows[0].id,
      workspaceId,
      projectId
    );

    await recordRoomEvent(
      {
        roomId: room.id,
        actorId: creatorUserId,
        eventType: 'room_created',
        metadata: { bugIssueKey: room.bugIssueKey },
      },
      client
    );

    await client.query('COMMIT');
    return {
      room,
      participants: roomPresenceManager.getParticipants(room.id),
    };
  } catch (error) {
    await client.query('ROLLBACK');
    const pgCode = (error as { code?: string }).code;
    if (pgCode === '23505') {
      throw new AppError(
        'An active debugging room already exists for this bug report.',
        409
      );
    }
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Retrieves the currently active debugging room for a bug report (or null if none active).
 */
export const getActiveBugRoom = async (
  bugId: string,
  workspaceId: string,
  projectId: string
): Promise<{ room: DebuggingRoomSummary | null; participants: RoomParticipant[] }> => {
  const pool = getReadyPool();

  const bugCheck = await pool.query<{ id: string }>(
    `
    SELECT br.id
    FROM bug_reports br
    JOIN projects p ON p.id = br.project_id AND p.workspace_id = br.workspace_id
    JOIN workspaces w ON w.id = br.workspace_id
    WHERE br.id = $1
      AND br.workspace_id = $2
      AND br.project_id = $3
      AND br.deleted_at IS NULL
      AND p.archived_at IS NULL
      AND w.archived_at IS NULL
    LIMIT 1
    `,
    [bugId, workspaceId, projectId]
  );

  if (bugCheck.rows.length === 0) {
    throw new AppError('Bug report not found.', 404);
  }

  const roomRes = await pool.query<RoomRow>(
    `
    ${ROOM_SELECT_SQL}
    WHERE dr.bug_report_id = $1
      AND dr.workspace_id = $2
      AND dr.project_id = $3
      AND dr.status = 'active'
      AND br.deleted_at IS NULL
      AND p.archived_at IS NULL
      AND w.archived_at IS NULL
    LIMIT 1
    `,
    [bugId, workspaceId, projectId]
  );

  if (roomRes.rows.length === 0) {
    return { room: null, participants: [] };
  }

  const room = mapRoomRow(roomRes.rows[0]);
  return {
    room,
    participants: roomPresenceManager.getParticipants(room.id),
  };
};

/**
 * Retrieves debugging room details (active or closed) with live presence list.
 */
export const getDebuggingRoomById = async (
  roomId: string,
  workspaceId: string,
  projectId: string
): Promise<RoomWithPresence> => {
  const pool = getReadyPool();
  const room = await fetchRoomWithRunner(pool, roomId, workspaceId, projectId);
  return {
    room,
    participants:
      room.status === 'active' ? roomPresenceManager.getParticipants(room.id) : [],
  };
};

/**
 * Closes an active debugging room inside a transaction.
 * Only the room creator or an effective project lead may close the room.
 */
export const closeDebuggingRoom = async (
  roomId: string,
  workspaceId: string,
  projectId: string,
  actorUserId: string,
  effectiveRole: ProjectRole
): Promise<DebuggingRoomSummary> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const currentRes = await client.query<{
      id: string;
      status: DebuggingRoomStatus;
      created_by: string | null;
    }>(
      `
      SELECT dr.id, dr.status, dr.created_by
      FROM debugging_rooms dr
      JOIN bug_reports br
        ON br.id = dr.bug_report_id
       AND br.workspace_id = dr.workspace_id
       AND br.project_id = dr.project_id
      JOIN projects p
        ON p.id = dr.project_id
       AND p.workspace_id = dr.workspace_id
      JOIN workspaces w
        ON w.id = dr.workspace_id
      WHERE dr.id = $1
        AND dr.workspace_id = $2
        AND dr.project_id = $3
        AND br.deleted_at IS NULL
        AND p.archived_at IS NULL
        AND w.archived_at IS NULL
      FOR UPDATE OF dr
      `,
      [roomId, workspaceId, projectId]
    );

    if (currentRes.rows.length === 0) {
      throw new AppError('Debugging room not found.', 404);
    }

    const target = currentRes.rows[0];
    if (effectiveRole !== 'lead' && target.created_by !== actorUserId) {
      throw new AppError(
        'Only the room creator or a project lead can close this debugging room.',
        403
      );
    }

    if (target.status === 'closed') {
      throw new AppError('Debugging room is already closed.', 409);
    }

    await client.query(
      `
      UPDATE debugging_rooms
      SET status = 'closed',
          closed_by = $1,
          closed_at = NOW()
      WHERE id = $2
        AND workspace_id = $3
        AND project_id = $4
      `,
      [actorUserId, roomId, workspaceId, projectId]
    );

    const updated = await fetchRoomWithRunner(
      client,
      roomId,
      workspaceId,
      projectId
    );

    await recordRoomEvent(
      {
        roomId,
        actorId: actorUserId,
        eventType: 'room_closed',
        metadata: { closedByRole: effectiveRole },
      },
      client
    );

    await recordRoomEvent(
      {
        roomId,
        actorId: actorUserId,
        eventType: 'session_ended',
        metadata: { reason: 'room_closed' },
      },
      client
    );

    await client.query('COMMIT');
    return updated;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Verifies in PostgreSQL that a room exists, is active, its bug/project/workspace are not
 * deleted/archived, and the authenticated user has active workspace + project access.
 */
export const verifyRoomAccessForSocket = async (
  userId: string,
  roomId: string
): Promise<SocketRoomAccessResult> => {
  if (!isDatabaseConfigured()) {
    return {
      allowed: false,
      code: 'ROOM_NOT_FOUND',
      message: 'Database is not configured.',
    };
  }
  const pool = getDbPool();
  if (!pool) {
    return {
      allowed: false,
      code: 'ROOM_NOT_FOUND',
      message: 'Database connection unavailable.',
    };
  }

  const res = await pool.query<
    RoomRow & {
      ws_role: WorkspaceRole | null;
      ws_status: string | null;
      pm_role: ProjectRole | null;
    }
  >(
    `
    SELECT
      dr.id,
      dr.workspace_id,
      dr.project_id,
      p.name AS project_name,
      dr.bug_report_id,
      br.issue_key AS bug_issue_key,
      br.title AS bug_title,
      br.status AS bug_status,
      br.severity AS bug_severity,
      dr.status,
      dr.created_by,
      creator.full_name AS created_by_name,
      dr.closed_by,
      dr.closed_at,
      dr.created_at,
      dr.updated_at,
      wm.role AS ws_role,
      wm.status AS ws_status,
      pm.role AS pm_role
    FROM debugging_rooms dr
    JOIN bug_reports br
      ON br.id = dr.bug_report_id
     AND br.workspace_id = dr.workspace_id
     AND br.project_id = dr.project_id
    JOIN projects p
      ON p.id = dr.project_id
     AND p.workspace_id = dr.workspace_id
    JOIN workspaces w
      ON w.id = dr.workspace_id
    LEFT JOIN users creator
      ON creator.id = dr.created_by
    LEFT JOIN workspace_members wm
      ON wm.workspace_id = dr.workspace_id
     AND wm.user_id = $2
    LEFT JOIN project_members pm
      ON pm.workspace_id = dr.workspace_id
     AND pm.project_id = dr.project_id
     AND pm.user_id = $2
    WHERE dr.id = $1
      AND br.deleted_at IS NULL
      AND p.archived_at IS NULL
      AND w.archived_at IS NULL
    LIMIT 1
    `,
    [roomId, userId]
  );

  if (res.rows.length === 0) {
    return {
      allowed: false,
      code: 'ROOM_NOT_FOUND',
      message: 'Debugging room not found or its bug report is unavailable.',
    };
  }

  const row = res.rows[0];

  if (row.ws_status !== 'active' || !row.ws_role) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'You do not have active access to this workspace or debugging room.',
    };
  }

  const isWsAdmin = row.ws_role === 'owner' || row.ws_role === 'admin';
  if (!row.pm_role && !isWsAdmin) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'You do not have project access to join this debugging room.',
    };
  }

  if (row.status !== 'active') {
    return {
      allowed: false,
      code: 'ROOM_CLOSED',
      message: 'This debugging room has been closed.',
    };
  }

  const effectiveRole: ProjectRole =
    row.ws_role === 'viewer'
      ? 'viewer'
      : row.pm_role ?? 'lead';

  return {
    allowed: true,
    room: mapRoomRow(row),
    effectiveRole,
  };
};
