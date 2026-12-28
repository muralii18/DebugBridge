import { NextFunction, Request, Response } from 'express';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { AppError } from '../utils/AppError';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Resolves the owning workspace and project for standalone /api/bugs/:bugId*
 * routes before requireWorkspaceMember() and requireProjectAccess() run.
 *
 * Preserves optional X-Workspace-Id and X-Project-Id headers when sent by the
 * caller so cross-workspace or cross-project lookups are strictly rejected as 404.
 */
export const attachBugWorkspaceAndProjectContext = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const bugId = req.params.bugId;
    if (!bugId || !UUID_REGEX.test(bugId)) {
      throw new AppError('Invalid bug ID format.', 400);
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
      SELECT br.workspace_id, br.project_id
      FROM bug_reports br
      JOIN projects p
        ON p.id = br.project_id
       AND p.workspace_id = br.workspace_id
      JOIN workspaces w
        ON w.id = br.workspace_id
      WHERE br.id = $1
        AND br.deleted_at IS NULL
        AND p.archived_at IS NULL
        AND w.archived_at IS NULL
      LIMIT 1
      `,
      [bugId]
    );

    if (result.rows.length === 0) {
      throw new AppError('Bug report not found.', 404);
    }

    const { workspace_id: workspaceId, project_id: projectId } = result.rows[0];

    if (explicitWorkspaceId && explicitWorkspaceId !== workspaceId) {
      throw new AppError('Bug report not found.', 404);
    }

    if (explicitProjectId && explicitProjectId !== projectId) {
      throw new AppError('Bug report not found.', 404);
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
