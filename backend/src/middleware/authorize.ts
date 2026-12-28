import { NextFunction, Request, Response } from 'express';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { AppError } from '../utils/AppError';

export const WORKSPACE_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const PROJECT_ROLES = ['lead', 'contributor', 'triager', 'viewer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface WorkspaceAccessContext {
  workspaceId: string;
  workspaceSlug: string;
  workspaceName: string;
  membershipId: string;
  role: WorkspaceRole;
}

export interface ProjectAccessContext {
  projectId: string;
  workspaceId: string;
  projectSlug: string;
  projectName: string;
  issuePrefix: string;
  membershipId: string | null;
  effectiveRole: ProjectRole;
  accessSource: 'project_member' | 'workspace_admin';
}

interface WorkspaceMembershipRow {
  workspace_id: string;
  slug: string;
  name: string;
  archived_at: string | null;
  membership_id: string | null;
  role: WorkspaceRole | null;
  status: 'invited' | 'active' | 'suspended' | null;
}

interface ProjectMembershipRow {
  project_id: string;
  workspace_id: string;
  slug: string;
  name: string;
  issue_prefix: string;
  membership_id: string | null;
  project_role: ProjectRole | null;
}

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

/**
 * Enforces active workspace membership and optional workspace role restrictions
 * (owner, admin, member, viewer) for routes scoped by :workspaceId or X-Workspace-Id.
 */
export const requireWorkspaceMember = (allowedRoles?: readonly WorkspaceRole[]) => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) {
        throw new AppError('Authentication required.', 401);
      }

      const rawWorkspaceId = req.params.workspaceId ?? req.get('x-workspace-id');
      if (typeof rawWorkspaceId !== 'string' || !UUID_REGEX.test(rawWorkspaceId.trim())) {
        throw new AppError('Invalid or missing workspace ID.', 400);
      }
      const workspaceId = rawWorkspaceId.trim();

      const pool = getReadyPool();
      const res = await pool.query<WorkspaceMembershipRow>(
        `SELECT
           w.id AS workspace_id,
           w.slug,
           w.name,
           w.archived_at::text,
           wm.id AS membership_id,
           wm.role,
           wm.status
         FROM workspaces w
         LEFT JOIN workspace_members wm
           ON wm.workspace_id = w.id
          AND wm.user_id = $2
         WHERE w.id = $1`,
        [workspaceId, req.auth.userId]
      );

      const row = res.rows[0];
      if (!row || row.archived_at !== null) {
        throw new AppError('Workspace not found.', 404);
      }

      if (!row.membership_id || row.status !== 'active' || !row.role) {
        throw new AppError('Forbidden: active workspace membership is required.', 403);
      }

      if (allowedRoles && !allowedRoles.includes(row.role)) {
        throw new AppError('Forbidden: insufficient workspace permissions.', 403);
      }

      req.workspace = {
        workspaceId: row.workspace_id,
        workspaceSlug: row.slug,
        workspaceName: row.name,
        membershipId: row.membership_id,
        role: row.role,
      };

      next();
    } catch (error) {
      next(error);
    }
  };
};

/**
 * Enforces project ownership within req.workspace, active project/workspace membership,
 * and optional project role restrictions (lead, contributor, triager, viewer).
 * Workspace owners and admins hold workspace-scoped administrative access ('lead').
 */
export const requireProjectAccess = (allowedProjectRoles?: readonly ProjectRole[]) => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) {
        throw new AppError('Authentication required.', 401);
      }

      if (!req.workspace) {
        throw new AppError('Workspace context is required before project authorization.', 500);
      }

      const rawProjectId = req.params.projectId;
      if (typeof rawProjectId !== 'string' || !UUID_REGEX.test(rawProjectId.trim())) {
        throw new AppError('Invalid or missing project ID.', 400);
      }
      const projectId = rawProjectId.trim();

      const pool = getReadyPool();
      const res = await pool.query<ProjectMembershipRow>(
        `SELECT
           p.id AS project_id,
           p.workspace_id,
           p.slug,
           p.name,
           p.issue_prefix,
           pm.id AS membership_id,
           pm.role AS project_role
         FROM projects p
         LEFT JOIN project_members pm
           ON pm.project_id = p.id
          AND pm.workspace_id = p.workspace_id
          AND pm.user_id = $3
         WHERE p.id = $1
           AND p.workspace_id = $2
           AND p.archived_at IS NULL`,
        [projectId, req.workspace.workspaceId, req.auth.userId]
      );

      const row = res.rows[0];
      if (!row) {
        // Returns 404 for nonexistent, archived, or cross-workspace projects to prevent enumeration
        throw new AppError('Project not found.', 404);
      }

      const isWorkspaceAdmin =
        req.workspace.role === 'owner' || req.workspace.role === 'admin';

      let effectiveRole: ProjectRole;
      let accessSource: ProjectAccessContext['accessSource'];

      if (isWorkspaceAdmin) {
        effectiveRole = 'lead';
        accessSource = 'workspace_admin';
      } else {
        if (!row.membership_id || !row.project_role) {
          throw new AppError('Forbidden: project membership is required.', 403);
        }
        // Workspace viewers are read-only across the workspace regardless of project assignment
        effectiveRole = req.workspace.role === 'viewer' ? 'viewer' : row.project_role;
        accessSource = 'project_member';
      }

      if (allowedProjectRoles && !allowedProjectRoles.includes(effectiveRole)) {
        throw new AppError('Forbidden: insufficient project permissions.', 403);
      }

      req.project = {
        projectId: row.project_id,
        workspaceId: row.workspace_id,
        projectSlug: row.slug,
        projectName: row.name,
        issuePrefix: row.issue_prefix,
        membershipId: row.membership_id,
        effectiveRole,
        accessSource,
      };

      next();
    } catch (error) {
      next(error);
    }
  };
};
