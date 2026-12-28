import { PoolClient } from 'pg';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { ProjectRole, WorkspaceRole } from '../middleware/authorize';
import { AppError } from '../utils/AppError';
import {
  AddProjectMemberInput,
  CreateProjectInput,
  ISSUE_PREFIX_REGEX,
  ProjectHealthStatus,
  UpdateProjectInput,
  UpdateProjectMemberRoleInput,
} from '../validators/project.validator';

export interface ProjectBugCounts {
  total: number;
  open: number;
  inProgress: number;
  resolved: number;
  critical: number;
}

export interface ProjectSummary {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  issuePrefix: string;
  nextIssueNumber: number;
  description: string | null;
  repositorySlug: string | null;
  environment: string;
  healthStatus: ProjectHealthStatus;
  createdBy: string | null;
  createdByName: string | null;
  effectiveRole: ProjectRole;
  memberCount: number;
  bugCounts: ProjectBugCounts;
  createdAt: string;
  updatedAt: string;
}

export interface ArchivedProjectSummary {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  issuePrefix: string;
  archivedAt: string;
}

export interface ProjectMemberSummary {
  id: string;
  projectId: string;
  workspaceId: string;
  userId: string;
  email: string;
  fullName: string;
  initials: string;
  avatarUrl: string | null;
  avatarColor: string | null;
  jobTitle: string | null;
  role: ProjectRole;
  workspaceRole: WorkspaceRole;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMemberOption {
  userId: string;
  email: string;
  fullName: string;
  initials: string;
  avatarUrl: string | null;
  avatarColor: string | null;
  jobTitle: string | null;
  role: WorkspaceRole;
  joinedAt: string | null;
}

interface ProjectRow {
  id: string;
  workspace_id: string;
  name: string;
  slug: string;
  issue_prefix: string;
  next_issue_number: number;
  description: string | null;
  repository_slug: string | null;
  environment: string;
  health_status: ProjectHealthStatus;
  created_by: string | null;
  created_by_name: string | null;
  explicit_role: ProjectRole | null;
  member_count: string;
  total_bugs: string;
  open_bugs: string;
  in_progress_bugs: string;
  resolved_bugs: string;
  critical_bugs: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ProjectMemberRow {
  id: string;
  project_id: string;
  workspace_id: string;
  user_id: string;
  email: string;
  full_name: string;
  initials: string;
  avatar_url: string | null;
  avatar_color: string | null;
  job_title: string | null;
  role: ProjectRole;
  workspace_role: WorkspaceRole;
  created_at: Date | string;
  updated_at: Date | string;
}

interface WorkspaceMemberOptionRow {
  user_id: string;
  email: string;
  full_name: string;
  initials: string;
  avatar_url: string | null;
  avatar_color: string | null;
  job_title: string | null;
  role: WorkspaceRole;
  joined_at: Date | string | null;
}

const toIsoString = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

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

const computeEffectiveProjectRole = (
  workspaceRole: WorkspaceRole,
  explicitRole: ProjectRole | null
): ProjectRole => {
  if (workspaceRole === 'viewer') {
    return 'viewer';
  }
  if (explicitRole) {
    return explicitRole;
  }
  return 'lead';
};

const mapProjectRow = (
  row: ProjectRow,
  workspaceRole: WorkspaceRole,
  forcedEffectiveRole?: ProjectRole
): ProjectSummary => ({
  id: row.id,
  workspaceId: row.workspace_id,
  name: row.name,
  slug: row.slug,
  issuePrefix: row.issue_prefix,
  nextIssueNumber: Number(row.next_issue_number),
  description: row.description,
  repositorySlug: row.repository_slug,
  environment: row.environment,
  healthStatus: row.health_status,
  createdBy: row.created_by,
  createdByName: row.created_by_name,
  effectiveRole:
    forcedEffectiveRole ?? computeEffectiveProjectRole(workspaceRole, row.explicit_role),
  memberCount: Number(row.member_count),
  bugCounts: {
    total: Number(row.total_bugs),
    open: Number(row.open_bugs),
    inProgress: Number(row.in_progress_bugs),
    resolved: Number(row.resolved_bugs),
    critical: Number(row.critical_bugs),
  },
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const mapProjectMemberRow = (row: ProjectMemberRow): ProjectMemberSummary => ({
  id: row.id,
  projectId: row.project_id,
  workspaceId: row.workspace_id,
  userId: row.user_id,
  email: row.email,
  fullName: row.full_name,
  initials: row.initials,
  avatarUrl: row.avatar_url,
  avatarColor: row.avatar_color,
  jobTitle: row.job_title,
  role: row.role,
  workspaceRole: row.workspace_role,
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const slugifyProjectName = (name: string): string => {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  return base.length >= 2 ? base : 'project';
};

const deriveBaseIssuePrefix = (name: string): string => {
  const words = name
    .trim()
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((word) => word.length > 0);

  let candidate = '';
  if (words.length >= 2) {
    candidate = words
      .map((w) => w[0])
      .join('')
      .slice(0, 5);
  }
  if (candidate.length < 2) {
    const letters = name.toUpperCase().replace(/[^A-Z0-9]/g, '');
    candidate = letters.slice(0, 4);
  }
  if (!/^[A-Z]/.test(candidate)) {
    candidate = `P${candidate.replace(/[^A-Z0-9]/g, '')}`;
  }
  if (candidate.length < 2) {
    candidate = 'PRJ';
  }
  candidate = candidate.slice(0, 8);
  return ISSUE_PREFIX_REGEX.test(candidate) ? candidate : 'PRJ';
};

const resolveUniqueProjectSlug = async (
  client: PoolClient,
  workspaceId: string,
  requestedSlug: string | undefined,
  projectName: string
): Promise<string> => {
  if (requestedSlug) {
    const existing = await client.query<{ id: string }>(
      `
      SELECT id FROM projects
      WHERE workspace_id = $1 AND slug = $2
      LIMIT 1
      `,
      [workspaceId, requestedSlug]
    );
    if (existing.rows.length > 0) {
      throw new AppError(
        'A project with this slug already exists in the workspace.',
        409
      );
    }
    return requestedSlug;
  }

  const base = slugifyProjectName(projectName);
  for (let suffix = 0; suffix < 50; suffix += 1) {
    const candidate = suffix === 0 ? base : `${base.slice(0, 58)}-${suffix + 1}`;
    const existing = await client.query<{ id: string }>(
      `
      SELECT id FROM projects
      WHERE workspace_id = $1 AND slug = $2
      LIMIT 1
      `,
      [workspaceId, candidate]
    );
    if (existing.rows.length === 0) {
      return candidate;
    }
  }

  throw new AppError(
    'Unable to generate a unique project slug. Please specify one manually.',
    409
  );
};

const resolveUniqueIssuePrefix = async (
  client: PoolClient,
  workspaceId: string,
  requestedPrefix: string | undefined,
  projectName: string
): Promise<string> => {
  if (requestedPrefix) {
    const existing = await client.query<{ id: string }>(
      `
      SELECT id FROM projects
      WHERE workspace_id = $1 AND issue_prefix = $2
      LIMIT 1
      `,
      [workspaceId, requestedPrefix]
    );
    if (existing.rows.length > 0) {
      throw new AppError(
        `Issue prefix "${requestedPrefix}" is already used by another project in this workspace.`,
        409
      );
    }
    return requestedPrefix;
  }

  const base = deriveBaseIssuePrefix(projectName);
  for (let suffix = 0; suffix < 100; suffix += 1) {
    const suffixText = suffix === 0 ? '' : String(suffix + 1);
    const maxBaseLen = Math.max(1, 10 - suffixText.length);
    const candidate = `${base.slice(0, maxBaseLen)}${suffixText}`;
    if (!ISSUE_PREFIX_REGEX.test(candidate)) {
      continue;
    }

    const existing = await client.query<{ id: string }>(
      `
      SELECT id FROM projects
      WHERE workspace_id = $1 AND issue_prefix = $2
      LIMIT 1
      `,
      [workspaceId, candidate]
    );
    if (existing.rows.length === 0) {
      return candidate;
    }
  }

  throw new AppError(
    'Unable to generate a unique issue prefix. Please specify one manually.',
    409
  );
};

const PROJECT_SELECT_SQL = `
  SELECT
    p.id,
    p.workspace_id,
    p.name,
    p.slug,
    p.issue_prefix,
    p.next_issue_number,
    p.description,
    p.repository_slug,
    p.environment,
    p.health_status,
    p.created_by,
    creator.full_name AS created_by_name,
    pm.role AS explicit_role,
    COUNT(DISTINCT CASE
      WHEN u_mem.id IS NOT NULL AND wm_mem.status = 'active' THEN pm_all.id
    END) AS member_count,
    COUNT(DISTINCT br.id) AS total_bugs,
    COUNT(DISTINCT CASE WHEN br.status = 'open' THEN br.id END) AS open_bugs,
    COUNT(DISTINCT CASE WHEN br.status = 'in_progress' THEN br.id END) AS in_progress_bugs,
    COUNT(DISTINCT CASE WHEN br.status IN ('resolved', 'closed') THEN br.id END) AS resolved_bugs,
    COUNT(DISTINCT CASE
      WHEN br.severity = 'critical' AND br.status NOT IN ('resolved', 'closed') THEN br.id
    END) AS critical_bugs,
    p.created_at,
    p.updated_at
  FROM projects p
  LEFT JOIN users creator
    ON creator.id = p.created_by
  LEFT JOIN project_members pm
    ON pm.project_id = p.id
   AND pm.workspace_id = p.workspace_id
   AND pm.user_id = $2
  LEFT JOIN project_members pm_all
    ON pm_all.project_id = p.id
   AND pm_all.workspace_id = p.workspace_id
  LEFT JOIN workspace_members wm_mem
    ON wm_mem.workspace_id = pm_all.workspace_id
   AND wm_mem.user_id = pm_all.user_id
  LEFT JOIN users u_mem
    ON u_mem.id = pm_all.user_id
   AND u_mem.is_active = TRUE
   AND u_mem.deleted_at IS NULL
  LEFT JOIN bug_reports br
    ON br.project_id = p.id
   AND br.deleted_at IS NULL
`;

const fetchProjectByIdWithRunner = async (
  runner: Pick<PoolClient, 'query'>,
  projectId: string,
  workspaceId: string,
  userId: string,
  workspaceRole: WorkspaceRole,
  forcedEffectiveRole?: ProjectRole
): Promise<ProjectSummary> => {
  const result = await runner.query<ProjectRow>(
    `
    ${PROJECT_SELECT_SQL}
    WHERE p.id = $1
      AND p.workspace_id = $3
      AND p.archived_at IS NULL
    GROUP BY p.id, creator.full_name, pm.role
    `,
    [projectId, userId, workspaceId]
  );

  if (result.rows.length === 0) {
    throw new AppError('Project not found.', 404);
  }

  return mapProjectRow(result.rows[0], workspaceRole, forcedEffectiveRole);
};

/**
 * Creates a project and adds the authenticated creator as its initial project lead
 * inside a single atomic PostgreSQL transaction.
 */
export const createProject = async (
  workspaceId: string,
  creatorUserId: string,
  workspaceRole: WorkspaceRole,
  input: CreateProjectInput
): Promise<ProjectSummary> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Lock workspace row so concurrent project creation serializes prefix/slug checks cleanly
    const wsCheck = await client.query<{ id: string }>(
      `
      SELECT id FROM workspaces
      WHERE id = $1 AND archived_at IS NULL
      FOR UPDATE
      `,
      [workspaceId]
    );
    if (wsCheck.rows.length === 0) {
      throw new AppError('Workspace not found or archived.', 404);
    }

    const slug = await resolveUniqueProjectSlug(
      client,
      workspaceId,
      input.slug,
      input.name
    );
    const issuePrefix = await resolveUniqueIssuePrefix(
      client,
      workspaceId,
      input.issuePrefix,
      input.name
    );

    const projectInsert = await client.query<{ id: string }>(
      `
      INSERT INTO projects (
        workspace_id,
        name,
        slug,
        issue_prefix,
        description,
        repository_slug,
        environment,
        health_status,
        created_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING id
      `,
      [
        workspaceId,
        input.name,
        slug,
        issuePrefix,
        input.description ?? null,
        input.repositorySlug ?? null,
        input.environment,
        input.healthStatus,
        creatorUserId,
      ]
    );

    const projectId = projectInsert.rows[0].id;

    await client.query(
      `
      INSERT INTO project_members (workspace_id, project_id, user_id, role)
      VALUES ($1, $2, $3, 'lead')
      `,
      [workspaceId, projectId, creatorUserId]
    );

    const project = await fetchProjectByIdWithRunner(
      client,
      projectId,
      workspaceId,
      creatorUserId,
      workspaceRole,
      'lead'
    );

    await client.query('COMMIT');
    return project;
  } catch (error) {
    await client.query('ROLLBACK');
    const pgCode = (error as { code?: string }).code;
    const pgConstraint = (error as { constraint?: string }).constraint;
    if (pgCode === '23505') {
      if (pgConstraint === 'projects_ws_prefix_uq') {
        throw new AppError(
          'Issue prefix is already in use in this workspace.',
          409
        );
      }
      if (pgConstraint === 'projects_ws_slug_uq') {
        throw new AppError(
          'Project slug is already in use in this workspace.',
          409
        );
      }
      throw new AppError('Project conflicts with an existing record.', 409);
    }
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Lists active non-archived projects in a workspace visible to the caller.
 * Workspace owners/admins see all active projects; members/viewers see assigned projects.
 */
export const listWorkspaceProjects = async (
  workspaceId: string,
  userId: string,
  workspaceRole: WorkspaceRole
): Promise<ProjectSummary[]> => {
  const pool = getReadyPool();
  const isWorkspaceAdmin = workspaceRole === 'owner' || workspaceRole === 'admin';

  const result = await pool.query<ProjectRow>(
    `
    ${PROJECT_SELECT_SQL}
    WHERE p.workspace_id = $1
      AND p.archived_at IS NULL
      AND ($3::boolean = TRUE OR pm.id IS NOT NULL)
    GROUP BY p.id, creator.full_name, pm.role
    ORDER BY p.created_at DESC
    `,
    [workspaceId, userId, isWorkspaceAdmin]
  );

  return result.rows.map((row) => mapProjectRow(row, workspaceRole));
};

/**
 * Returns individual project details for an authorized active project/workspace member.
 */
export const getProjectById = async (
  projectId: string,
  workspaceId: string,
  userId: string,
  workspaceRole: WorkspaceRole,
  effectiveRole: ProjectRole
): Promise<ProjectSummary> => {
  const pool = getReadyPool();
  return fetchProjectByIdWithRunner(
    pool,
    projectId,
    workspaceId,
    userId,
    workspaceRole,
    effectiveRole
  );
};

/**
 * Updates editable project fields while respecting issue_prefix immutability once bugs exist.
 */
export const updateProject = async (
  projectId: string,
  workspaceId: string,
  userId: string,
  workspaceRole: WorkspaceRole,
  effectiveRole: ProjectRole,
  input: UpdateProjectInput
): Promise<ProjectSummary> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const currentRes = await client.query<{ id: string; issue_prefix: string }>(
      `
      SELECT id, issue_prefix
      FROM projects
      WHERE id = $1 AND workspace_id = $2 AND archived_at IS NULL
      FOR UPDATE
      `,
      [projectId, workspaceId]
    );

    if (currentRes.rows.length === 0) {
      throw new AppError('Project not found.', 404);
    }

    const currentPrefix = currentRes.rows[0].issue_prefix;
    if (input.issuePrefix !== undefined && input.issuePrefix !== currentPrefix) {
      const bugExists = await client.query<{ id: string }>(
        `
        SELECT id FROM bug_reports
        WHERE project_id = $1
        LIMIT 1
        `,
        [projectId]
      );
      if (bugExists.rows.length > 0) {
        throw new AppError(
          'Issue prefix cannot be changed once bug reports exist for this project.',
          409
        );
      }
    }

    const fields: string[] = [];
    const values: unknown[] = [];

    if (input.name !== undefined) {
      values.push(input.name);
      fields.push(`name = $${values.length}`);
    }
    if (input.issuePrefix !== undefined) {
      values.push(input.issuePrefix);
      fields.push(`issue_prefix = $${values.length}`);
    }
    if (input.description !== undefined) {
      values.push(input.description);
      fields.push(`description = $${values.length}`);
    }
    if (input.repositorySlug !== undefined) {
      values.push(input.repositorySlug);
      fields.push(`repository_slug = $${values.length}`);
    }
    if (input.environment !== undefined) {
      values.push(input.environment);
      fields.push(`environment = $${values.length}`);
    }
    if (input.healthStatus !== undefined) {
      values.push(input.healthStatus);
      fields.push(`health_status = $${values.length}`);
    }

    values.push(projectId, workspaceId);
    const idParamIdx = values.length - 1;
    const wsParamIdx = values.length;

    await client.query(
      `
      UPDATE projects
      SET ${fields.join(', ')}
      WHERE id = $${idParamIdx}
        AND workspace_id = $${wsParamIdx}
        AND archived_at IS NULL
      `,
      values
    );

    const updated = await fetchProjectByIdWithRunner(
      client,
      projectId,
      workspaceId,
      userId,
      workspaceRole,
      effectiveRole
    );

    await client.query('COMMIT');
    return updated;
  } catch (error) {
    await client.query('ROLLBACK');
    const pgCode = (error as { code?: string }).code;
    const pgMessage = (error as { message?: string }).message ?? '';
    if (pgCode === '23505') {
      throw new AppError(
        'Issue prefix is already in use by another project in this workspace.',
        409
      );
    }
    if (pgCode === 'P0001' || pgMessage.includes('issue_prefix')) {
      throw new AppError(
        'Issue prefix cannot be modified once bug reports exist for this project.',
        409
      );
    }
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Soft-archives a project by setting archived_at = NOW(), preserving bug history.
 */
export const archiveProject = async (
  projectId: string,
  workspaceId: string
): Promise<ArchivedProjectSummary> => {
  const pool = getReadyPool();

  const result = await pool.query<{
    id: string;
    workspace_id: string;
    name: string;
    slug: string;
    issue_prefix: string;
    archived_at: Date | string;
  }>(
    `
    UPDATE projects
    SET archived_at = NOW()
    WHERE id = $1
      AND workspace_id = $2
      AND archived_at IS NULL
    RETURNING id, workspace_id, name, slug, issue_prefix, archived_at
    `,
    [projectId, workspaceId]
  );

  if (result.rows.length === 0) {
    throw new AppError('Project not found or already archived.', 404);
  }

  const row = result.rows[0];
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    slug: row.slug,
    issuePrefix: row.issue_prefix,
    archivedAt: toIsoString(row.archived_at),
  };
};

/**
 * Lists active members of an active workspace for project assignment.
 */
export const listActiveWorkspaceMembers = async (
  workspaceId: string
): Promise<WorkspaceMemberOption[]> => {
  const pool = getReadyPool();
  const result = await pool.query<WorkspaceMemberOptionRow>(
    `
    SELECT
      u.id AS user_id,
      u.email,
      u.full_name,
      u.initials,
      u.avatar_url,
      u.avatar_color,
      u.job_title,
      wm.role,
      wm.joined_at
    FROM workspace_members wm
    JOIN users u
      ON u.id = wm.user_id
    WHERE wm.workspace_id = $1
      AND wm.status = 'active'
      AND u.is_active = TRUE
      AND u.deleted_at IS NULL
    ORDER BY
      CASE wm.role
        WHEN 'owner' THEN 1
        WHEN 'admin' THEN 2
        WHEN 'member' THEN 3
        ELSE 4
      END,
      u.full_name ASC
    `,
    [workspaceId]
  );

  return result.rows.map((row) => ({
    userId: row.user_id,
    email: row.email,
    fullName: row.full_name,
    initials: row.initials,
    avatarUrl: row.avatar_url,
    avatarColor: row.avatar_color,
    jobTitle: row.job_title,
    role: row.role,
    joinedAt: row.joined_at ? toIsoString(row.joined_at) : null,
  }));
};

/**
 * Lists active project members along with their project and workspace roles.
 */
export const listProjectMembers = async (
  projectId: string,
  workspaceId: string
): Promise<ProjectMemberSummary[]> => {
  const pool = getReadyPool();
  const result = await pool.query<ProjectMemberRow>(
    `
    SELECT
      pm.id,
      pm.project_id,
      pm.workspace_id,
      pm.user_id,
      u.email,
      u.full_name,
      u.initials,
      u.avatar_url,
      u.avatar_color,
      u.job_title,
      pm.role,
      wm.role AS workspace_role,
      pm.created_at,
      pm.updated_at
    FROM project_members pm
    JOIN projects p
      ON p.id = pm.project_id
     AND p.workspace_id = pm.workspace_id
    JOIN workspace_members wm
      ON wm.workspace_id = pm.workspace_id
     AND wm.user_id = pm.user_id
    JOIN users u
      ON u.id = pm.user_id
    WHERE pm.project_id = $1
      AND pm.workspace_id = $2
      AND p.archived_at IS NULL
      AND wm.status = 'active'
      AND u.is_active = TRUE
      AND u.deleted_at IS NULL
    ORDER BY
      CASE pm.role
        WHEN 'lead' THEN 1
        WHEN 'contributor' THEN 2
        WHEN 'triager' THEN 3
        ELSE 4
      END,
      pm.created_at ASC
    `,
    [projectId, workspaceId]
  );

  return result.rows.map(mapProjectMemberRow);
};

const fetchSingleProjectMember = async (
  runner: Pick<PoolClient, 'query'>,
  projectId: string,
  workspaceId: string,
  userId: string
): Promise<ProjectMemberSummary> => {
  const result = await runner.query<ProjectMemberRow>(
    `
    SELECT
      pm.id,
      pm.project_id,
      pm.workspace_id,
      pm.user_id,
      u.email,
      u.full_name,
      u.initials,
      u.avatar_url,
      u.avatar_color,
      u.job_title,
      pm.role,
      wm.role AS workspace_role,
      pm.created_at,
      pm.updated_at
    FROM project_members pm
    JOIN workspace_members wm
      ON wm.workspace_id = pm.workspace_id
     AND wm.user_id = pm.user_id
    JOIN users u
      ON u.id = pm.user_id
    WHERE pm.project_id = $1
      AND pm.workspace_id = $2
      AND pm.user_id = $3
      AND wm.status = 'active'
      AND u.is_active = TRUE
      AND u.deleted_at IS NULL
    LIMIT 1
    `,
    [projectId, workspaceId, userId]
  );

  if (result.rows.length === 0) {
    throw new AppError('Project member not found.', 404);
  }

  return mapProjectMemberRow(result.rows[0]);
};

/**
 * Adds an existing active workspace member to a project.
 */
export const addProjectMember = async (
  projectId: string,
  workspaceId: string,
  input: AddProjectMemberInput
): Promise<ProjectMemberSummary> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const projectCheck = await client.query<{ id: string }>(
      `
      SELECT id FROM projects
      WHERE id = $1 AND workspace_id = $2 AND archived_at IS NULL
      FOR UPDATE
      `,
      [projectId, workspaceId]
    );
    if (projectCheck.rows.length === 0) {
      throw new AppError('Project not found.', 404);
    }

    const wsMemberCheck = await client.query<{ role: WorkspaceRole }>(
      `
      SELECT wm.role
      FROM workspace_members wm
      JOIN users u ON u.id = wm.user_id
      WHERE wm.workspace_id = $1
        AND wm.user_id = $2
        AND wm.status = 'active'
        AND u.is_active = TRUE
        AND u.deleted_at IS NULL
      LIMIT 1
      `,
      [workspaceId, input.userId]
    );
    if (wsMemberCheck.rows.length === 0) {
      throw new AppError(
        'Target user must be an active member of this workspace before joining a project.',
        400
      );
    }

    const targetWorkspaceRole = wsMemberCheck.rows[0].role;
    if (targetWorkspaceRole === 'viewer' && input.role !== 'viewer') {
      throw new AppError(
        'Workspace viewers cannot be granted elevated project roles.',
        400
      );
    }

    const existingMember = await client.query<{ id: string }>(
      `
      SELECT id FROM project_members
      WHERE project_id = $1 AND user_id = $2
      LIMIT 1
      `,
      [projectId, input.userId]
    );
    if (existingMember.rows.length > 0) {
      throw new AppError('User is already a member of this project.', 409);
    }

    await client.query(
      `
      INSERT INTO project_members (workspace_id, project_id, user_id, role)
      VALUES ($1, $2, $3, $4)
      `,
      [workspaceId, projectId, input.userId, input.role]
    );

    const member = await fetchSingleProjectMember(
      client,
      projectId,
      workspaceId,
      input.userId
    );

    await client.query('COMMIT');
    return member;
  } catch (error) {
    await client.query('ROLLBACK');
    const pgCode = (error as { code?: string }).code;
    if (pgCode === '23505') {
      throw new AppError('User is already a member of this project.', 409);
    }
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Updates an existing project member's role while preventing viewer escalation
 * and protecting the final project lead from demotion.
 */
export const updateProjectMemberRole = async (
  projectId: string,
  workspaceId: string,
  targetUserId: string,
  input: UpdateProjectMemberRoleInput
): Promise<ProjectMemberSummary> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const projectCheck = await client.query<{ id: string }>(
      `
      SELECT id FROM projects
      WHERE id = $1 AND workspace_id = $2 AND archived_at IS NULL
      LIMIT 1
      `,
      [projectId, workspaceId]
    );
    if (projectCheck.rows.length === 0) {
      throw new AppError('Project not found.', 404);
    }

    const membersRes = await client.query<{
      id: string;
      user_id: string;
      role: ProjectRole;
      workspace_role: WorkspaceRole;
    }>(
      `
      SELECT pm.id, pm.user_id, pm.role, wm.role AS workspace_role
      FROM project_members pm
      JOIN workspace_members wm
        ON wm.workspace_id = pm.workspace_id
       AND wm.user_id = pm.user_id
      WHERE pm.project_id = $1
        AND pm.workspace_id = $2
        AND wm.status = 'active'
      FOR UPDATE OF pm
      `,
      [projectId, workspaceId]
    );

    const target = membersRes.rows.find((row) => row.user_id === targetUserId);
    if (!target) {
      throw new AppError('Project member not found.', 404);
    }

    if (target.workspace_role === 'viewer' && input.role !== 'viewer') {
      throw new AppError(
        'Workspace viewers cannot be granted elevated project roles.',
        400
      );
    }

    if (target.role === 'lead' && input.role !== 'lead') {
      const leadCount = membersRes.rows.filter((row) => row.role === 'lead').length;
      if (leadCount <= 1) {
        throw new AppError(
          'Cannot demote the final project lead. Assign another lead first.',
          409
        );
      }
    }

    await client.query(
      `
      UPDATE project_members
      SET role = $1
      WHERE id = $2
      `,
      [input.role, target.id]
    );

    const updatedMember = await fetchSingleProjectMember(
      client,
      projectId,
      workspaceId,
      targetUserId
    );

    await client.query('COMMIT');
    return updatedMember;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Removes a user from a project while preserving their workspace membership and
 * protecting against removing the final project lead.
 */
export const removeProjectMember = async (
  projectId: string,
  workspaceId: string,
  targetUserId: string
): Promise<{ removedUserId: string }> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const projectCheck = await client.query<{ id: string }>(
      `
      SELECT id FROM projects
      WHERE id = $1 AND workspace_id = $2 AND archived_at IS NULL
      LIMIT 1
      `,
      [projectId, workspaceId]
    );
    if (projectCheck.rows.length === 0) {
      throw new AppError('Project not found.', 404);
    }

    const membersRes = await client.query<{
      id: string;
      user_id: string;
      role: ProjectRole;
    }>(
      `
      SELECT id, user_id, role
      FROM project_members
      WHERE project_id = $1 AND workspace_id = $2
      FOR UPDATE
      `,
      [projectId, workspaceId]
    );

    const target = membersRes.rows.find((row) => row.user_id === targetUserId);
    if (!target) {
      throw new AppError('Project member not found.', 404);
    }

    if (target.role === 'lead') {
      const leadCount = membersRes.rows.filter((row) => row.role === 'lead').length;
      if (leadCount <= 1) {
        throw new AppError(
          'Cannot remove the final project lead. Assign another lead first.',
          409
        );
      }
    }

    await client.query(
      `
      DELETE FROM project_members
      WHERE id = $1 AND workspace_id = $2
      `,
      [target.id, workspaceId]
    );

    await client.query('COMMIT');
    return { removedUserId: targetUserId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};
