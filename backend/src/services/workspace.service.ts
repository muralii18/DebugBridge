import crypto from 'crypto';
import { Pool } from 'pg';
import { requireConfiguredPool } from '../database/migrator';
import { WorkspaceRole } from '../middleware/authorize';
import { AppError } from '../utils/AppError';
import { CreateWorkspaceInput, UpdateWorkspaceInput } from '../validators/workspace.validator';

export interface WorkspaceDetails {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  organizationName: string | null;
  region: string;
  planTier: string;
  role: WorkspaceRole;
  joinedAt: string | null;
  memberCount: number;
  projectCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ArchivedWorkspaceResult {
  id: string;
  name: string;
  slug: string;
  archivedAt: string;
}

interface WorkspaceQueryRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  organization_name: string | null;
  region: string;
  plan_tier: string;
  role: WorkspaceRole;
  joined_at: string | null;
  member_count: number;
  project_count: number;
  created_at: string;
  updated_at: string;
}

const mapWorkspaceRow = (row: WorkspaceQueryRow): WorkspaceDetails => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  description: row.description,
  organizationName: row.organization_name,
  region: row.region,
  planTier: row.plan_tier,
  role: row.role,
  joinedAt: row.joined_at,
  memberCount: Number(row.member_count),
  projectCount: Number(row.project_count),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const slugifyWorkspaceName = (name: string): string => {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');

  return base.length >= 2 ? base : 'workspace';
};

const isPgUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: string }).code === '23505';

const resolveUniqueWorkspaceSlug = async (
  pool: Pool,
  name: string,
  explicitSlug?: string
): Promise<string> => {
  if (explicitSlug) {
    return explicitSlug;
  }

  const base = slugifyWorkspaceName(name);
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM workspaces WHERE slug = $1`,
    [base]
  );

  if (existing.rows.length === 0) {
    return base;
  }

  return `${base}-${crypto.randomBytes(3).toString('hex')}`;
};

/**
 * Creates a workspace and assigns the authenticated creator as 'owner' in one transaction.
 */
export const createWorkspace = async (
  creatorUserId: string,
  input: CreateWorkspaceInput,
  pool: Pool = requireConfiguredPool()
): Promise<WorkspaceDetails> => {
  const slug = await resolveUniqueWorkspaceSlug(pool, input.name, input.slug);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const wsRes = await client.query<{
      id: string;
      name: string;
      slug: string;
      description: string | null;
      organization_name: string | null;
      region: string;
      plan_tier: string;
      created_at: string;
      updated_at: string;
    }>(
      `INSERT INTO workspaces (
         name,
         slug,
         description,
         organization_name,
         region,
         created_by
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING
         id,
         name,
         slug,
         description,
         organization_name,
         region,
         plan_tier,
         created_at::text,
         updated_at::text`,
      [
        input.name.trim(),
        slug,
        input.description ?? null,
        input.organizationName ?? null,
        input.region,
        creatorUserId,
      ]
    );

    const ws = wsRes.rows[0];
    if (!ws) {
      throw new AppError('Failed to create workspace.', 500);
    }

    const memberRes = await client.query<{ role: WorkspaceRole; joined_at: string | null }>(
      `INSERT INTO workspace_members (
         workspace_id,
         user_id,
         role,
         status
       )
       VALUES ($1, $2, 'owner', 'active')
       RETURNING role, joined_at::text`,
      [ws.id, creatorUserId]
    );

    const membership = memberRes.rows[0];
    if (!membership) {
      throw new AppError('Failed to create workspace owner membership.', 500);
    }

    await client.query('COMMIT');

    return {
      id: ws.id,
      name: ws.name,
      slug: ws.slug,
      description: ws.description,
      organizationName: ws.organization_name,
      region: ws.region,
      planTier: ws.plan_tier,
      role: membership.role,
      joinedAt: membership.joined_at,
      memberCount: 1,
      projectCount: 0,
      createdAt: ws.created_at,
      updatedAt: ws.updated_at,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});

    if (isPgUniqueViolation(error)) {
      throw new AppError('A workspace with this slug already exists.', 409);
    }

    throw error;
  } finally {
    client.release();
  }
};

/**
 * Lists all active (non-archived) workspaces where the authenticated user is an active member.
 */
export const listUserWorkspaces = async (
  userId: string,
  pool: Pool = requireConfiguredPool()
): Promise<WorkspaceDetails[]> => {
  const res = await pool.query<WorkspaceQueryRow>(
    `SELECT
       w.id,
       w.name,
       w.slug,
       w.description,
       w.organization_name,
       w.region,
       w.plan_tier,
       wm.role,
       wm.joined_at::text,
       (
         SELECT COUNT(*)::int
         FROM workspace_members m
         WHERE m.workspace_id = w.id
           AND m.status = 'active'
       ) AS member_count,
       (
         SELECT COUNT(*)::int
         FROM projects p
         WHERE p.workspace_id = w.id
           AND p.archived_at IS NULL
       ) AS project_count,
       w.created_at::text,
       w.updated_at::text
     FROM workspace_members wm
     INNER JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id = $1
       AND wm.status = 'active'
       AND w.archived_at IS NULL
     ORDER BY w.created_at DESC`,
    [userId]
  );

  return res.rows.map(mapWorkspaceRow);
};

/**
 * Fetches details for a specific active workspace for an active member.
 */
export const getWorkspaceById = async (
  workspaceId: string,
  userId: string,
  pool: Pool = requireConfiguredPool()
): Promise<WorkspaceDetails> => {
  const res = await pool.query<WorkspaceQueryRow>(
    `SELECT
       w.id,
       w.name,
       w.slug,
       w.description,
       w.organization_name,
       w.region,
       w.plan_tier,
       wm.role,
       wm.joined_at::text,
       (
         SELECT COUNT(*)::int
         FROM workspace_members m
         WHERE m.workspace_id = w.id
           AND m.status = 'active'
       ) AS member_count,
       (
         SELECT COUNT(*)::int
         FROM projects p
         WHERE p.workspace_id = w.id
           AND p.archived_at IS NULL
       ) AS project_count,
       w.created_at::text,
       w.updated_at::text
     FROM workspaces w
     INNER JOIN workspace_members wm
       ON wm.workspace_id = w.id
      AND wm.user_id = $2
     WHERE w.id = $1
       AND wm.status = 'active'
       AND w.archived_at IS NULL`,
    [workspaceId, userId]
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError('Workspace not found.', 404);
  }

  return mapWorkspaceRow(row);
};

/**
 * Updates permitted workspace metadata fields inside a transaction.
 */
export const updateWorkspace = async (
  workspaceId: string,
  userId: string,
  input: UpdateWorkspaceInput,
  pool: Pool = requireConfiguredPool()
): Promise<WorkspaceDetails> => {
  const assignments: string[] = [];
  const params: unknown[] = [];

  if (input.name !== undefined) {
    params.push(input.name);
    assignments.push(`name = $${params.length}`);
  }
  if (input.description !== undefined) {
    params.push(input.description);
    assignments.push(`description = $${params.length}`);
  }
  if (input.organizationName !== undefined) {
    params.push(input.organizationName);
    assignments.push(`organization_name = $${params.length}`);
  }
  if (input.region !== undefined) {
    params.push(input.region);
    assignments.push(`region = $${params.length}`);
  }

  if (assignments.length === 0) {
    throw new AppError('At least one workspace field must be provided to update.', 400);
  }

  params.push(workspaceId);
  const workspaceIdIdx = params.length;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const updateRes = await client.query<{ id: string }>(
      `UPDATE workspaces
       SET ${assignments.join(', ')}
       WHERE id = $${workspaceIdIdx}
         AND archived_at IS NULL
       RETURNING id`,
      params
    );

    if (updateRes.rows.length === 0) {
      throw new AppError('Workspace not found.', 404);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  return getWorkspaceById(workspaceId, userId, pool);
};

/**
 * Soft-archives a workspace by setting archived_at without deleting any relational rows.
 */
export const archiveWorkspace = async (
  workspaceId: string,
  pool: Pool = requireConfiguredPool()
): Promise<ArchivedWorkspaceResult> => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const res = await client.query<{
      id: string;
      name: string;
      slug: string;
      archived_at: string;
    }>(
      `UPDATE workspaces
       SET archived_at = NOW()
       WHERE id = $1
         AND archived_at IS NULL
       RETURNING id, name, slug, archived_at::text`,
      [workspaceId]
    );

    const row = res.rows[0];
    if (!row) {
      throw new AppError('Workspace not found.', 404);
    }

    await client.query('COMMIT');

    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      archivedAt: row.archived_at,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};
