import { NextFunction, Request, Response } from 'express';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { AppError } from '../utils/AppError';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Resolves the owning workspace and project for standalone /api/rooms/:roomId*
 * routes before requireWorkspaceMember() and requireProjectAccess() run.
 * Rejects soft-deleted bugs, archived projects/workspaces, and mismatched scope headers as 404.
 */
export const attachRoomWorkspaceAndProjectContext = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const roomId = req.params.roomId;
    if (!roomId || !UUID_REGEX.test(roomId)) {
      throw new AppError('Invalid room ID format.', 400);
    }

    const explicitWorkspaceId = req.get('x-workspace-id')?.trim();
    if (explicitWorkspaceId && !UUID_REGEX.test(explicitWorkspaceId)) {
      throw new AppError('Invalid workspace ID format.', 400);
    }

    const explicitProjectId = req.get('x-project-id')?.trim();
    if (explicitProjectId && !UUID_REGEX.test(explicitProjectId)) {
      throw new AppError('Invalid project ID format.', 400);
    }

    if (!isDatabaseConfigured()) {
      throw new AppError('Database is not configured.', 500);
    }

    const pool = getDbPool();
    if (!pool) {
      throw new AppError('Database connection pool unavailable.', 500);
    }

    const result = await pool.query<{ workspace_id: string; project_id: string }>(
      `
      SELECT dr.workspace_id, dr.project_id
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
        AND br.deleted_at IS NULL
        AND p.archived_at IS NULL
        AND w.archived_at IS NULL
      LIMIT 1
      `,
      [roomId]
    );

    if (result.rows.length === 0) {
      throw new AppError('Debugging room not found.', 404);
    }

    const { workspace_id: workspaceId, project_id: projectId } = result.rows[0];

    if (explicitWorkspaceId && explicitWorkspaceId !== workspaceId) {
      throw new AppError('Debugging room not found.', 404);
    }

    if (explicitProjectId && explicitProjectId !== projectId) {
      throw new AppError('Debugging room not found.', 404);
    }

    if (!explicitWorkspaceId) {
      req.headers['x-workspace-id'] = workspaceId;
    }

    req.params.projectId = projectId;
    next();
  } catch (error) {
    next(error);
  }
};
