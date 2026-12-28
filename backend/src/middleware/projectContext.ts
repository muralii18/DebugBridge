import { NextFunction, Request, Response } from 'express';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { AppError } from '../utils/AppError';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Resolves the owning workspace for standalone /api/projects/:projectId* routes
 * before requireWorkspaceMember() and requireProjectAccess() run.
 *
 * If the caller already supplies X-Workspace-Id, it is preserved untouched so
 * cross-workspace project lookups are strictly rejected as not found.
 */
export const attachProjectWorkspaceContext = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const explicitWorkspaceId = req.get('x-workspace-id')?.trim();
    if (explicitWorkspaceId) {
      next();
      return;
    }

    const projectId = req.params.projectId;
    if (!projectId || !UUID_REGEX.test(projectId)) {
      throw new AppError('Invalid project ID format.', 400);
    }

    if (!isDatabaseConfigured()) {
      throw new AppError('Database is not configured.', 500);
    }

    const pool = getDbPool();
    if (!pool) {
      throw new AppError('Database connection pool unavailable.', 500);
    }

    const result = await pool.query<{ workspace_id: string }>(
      `
      SELECT p.workspace_id
      FROM projects p
      JOIN workspaces w ON w.id = p.workspace_id
      WHERE p.id = $1
        AND p.archived_at IS NULL
        AND w.archived_at IS NULL
      LIMIT 1
      `,
      [projectId]
    );

    if (result.rows.length === 0) {
      throw new AppError('Project not found.', 404);
    }

    req.headers['x-workspace-id'] = result.rows[0].workspace_id;
    next();
  } catch (error) {
    next(error);
  }
};
