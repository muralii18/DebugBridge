import crypto from 'crypto';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { env } from '../config/env';
import { WorkspaceRole } from '../middleware/authorize';
import { AppError } from '../utils/AppError';
import { hashRefreshToken } from '../utils/tokens';
import {
  CreateWorkspaceInvitationInput,
  InvitationRole,
  UpdateWorkspaceMemberRoleInput,
} from '../validators/workspaceMember.validator';

const INVITATION_EXPIRES_DAYS = 7;

export type WorkspaceMembershipStatus = 'invited' | 'active' | 'suspended';

export interface WorkspaceMemberDetail {
  userId: string;
  email: string;
  fullName: string;
  initials: string;
  avatarUrl: string | null;
  avatarColor: string | null;
  jobTitle: string | null;
  role: WorkspaceRole;
  status: WorkspaceMembershipStatus;
  joinedAt: string | null;
  createdAt: string;
}

export interface WorkspaceInvitationSummary {
  id: string;
  workspaceId: string;
  email: string;
  role: InvitationRole;
  status: 'pending';
  invitedBy: string | null;
  invitedByName: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface CreatedWorkspaceInvitationResult {
  invitation: WorkspaceInvitationSummary;
  delivery: {
    mode: 'development_link' | 'disabled';
    inviteLink?: string;
    note: string;
  };
}

export interface AcceptedInvitationResult {
  workspace: {
    id: string;
    name: string;
    slug: string;
    role: WorkspaceRole;
  };
  member: WorkspaceMemberDetail;
}

interface WorkspaceMemberRow {
  user_id: string;
  email: string;
  full_name: string;
  initials: string;
  avatar_url: string | null;
  avatar_color: string | null;
  job_title: string | null;
  role: WorkspaceRole;
  status: WorkspaceMembershipStatus;
  joined_at: Date | string | null;
  created_at: Date | string;
}

interface InvitationRow {
  id: string;
  workspace_id: string;
  email: string;
  role: InvitationRole;
  invited_by: string | null;
  invited_by_name: string | null;
  expires_at: Date | string;
  accepted_at: Date | string | null;
  revoked_at: Date | string | null;
  created_at: Date | string;
}

const toIso = (value: Date | string): string =>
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

const getEffectiveFrontendOrigin = (): string =>
  (process.env.CORS_ORIGIN?.trim() || env.corsOrigin).replace(/\/+$/, '');

const mapMemberRow = (row: WorkspaceMemberRow): WorkspaceMemberDetail => ({
  userId: row.user_id,
  email: row.email,
  fullName: row.full_name,
  initials: row.initials,
  avatarUrl: row.avatar_url,
  avatarColor: row.avatar_color,
  jobTitle: row.job_title,
  role: row.role,
  status: row.status,
  joinedAt: row.joined_at ? toIso(row.joined_at) : null,
  createdAt: toIso(row.created_at),
});

const mapInvitationRow = (row: InvitationRow): WorkspaceInvitationSummary => ({
  id: row.id,
  workspaceId: row.workspace_id,
  email: row.email,
  role: row.role,
  status: 'pending',
  invitedBy: row.invited_by,
  invitedByName: row.invited_by_name,
  expiresAt: toIso(row.expires_at),
  createdAt: toIso(row.created_at),
});

/**
 * Lists active members of an active workspace with role, status, and join timestamp.
 */
export const listWorkspaceMembersDetailed = async (
  workspaceId: string
): Promise<WorkspaceMemberDetail[]> => {
  const pool = getReadyPool();
  const result = await pool.query<WorkspaceMemberRow>(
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
      wm.status,
      wm.joined_at,
      wm.created_at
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

  return result.rows.map(mapMemberRow);
};

/**
 * Creates a cryptographically random workspace invitation storing only its SHA-256 hash.
 * In development, returns an acceptance link directly to the authorized inviter since no
 * transactional email provider is configured yet.
 */
export const createWorkspaceInvitation = async (
  workspaceId: string,
  inviterUserId: string,
  input: CreateWorkspaceInvitationInput
): Promise<CreatedWorkspaceInvitationResult> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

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

    const activeMemberCheck = await client.query<{ id: string }>(
      `
      SELECT wm.id
      FROM workspace_members wm
      JOIN users u ON u.id = wm.user_id
      WHERE wm.workspace_id = $1
        AND LOWER(u.email) = $2
        AND wm.status = 'active'
        AND u.is_active = TRUE
        AND u.deleted_at IS NULL
      LIMIT 1
      `,
      [workspaceId, input.email]
    );
    if (activeMemberCheck.rows.length > 0) {
      throw new AppError(
        'This user is already an active member of the workspace.',
        409
      );
    }

    const pendingCheck = await client.query<{ id: string; expires_at: Date | string }>(
      `
      SELECT id, expires_at
      FROM workspace_invitations
      WHERE workspace_id = $1
        AND email = $2
        AND accepted_at IS NULL
        AND revoked_at IS NULL
      FOR UPDATE
      `,
      [workspaceId, input.email]
    );

    if (pendingCheck.rows.length > 0) {
      const existing = pendingCheck.rows[0];
      if (new Date(existing.expires_at) > new Date()) {
        throw new AppError(
          'A pending invitation already exists for this email address.',
          409
        );
      }

      // Close stale expired invitation cleanly so a fresh invitation can be issued
      await client.query(
        `
        UPDATE workspace_invitations
        SET revoked_at = NOW()
        WHERE id = $1
        `,
        [existing.id]
      );
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashRefreshToken(rawToken);
    const expiresAt = new Date(
      Date.now() + INVITATION_EXPIRES_DAYS * 24 * 60 * 60 * 1000
    );

    const insertRes = await client.query<{ id: string }>(
      `
      INSERT INTO workspace_invitations (
        workspace_id,
        email,
        role,
        token_hash,
        invited_by,
        expires_at
      )
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id
      `,
      [
        workspaceId,
        input.email,
        input.role,
        tokenHash,
        inviterUserId,
        expiresAt,
      ]
    );

    const rowRes = await client.query<InvitationRow>(
      `
      SELECT
        wi.id,
        wi.workspace_id,
        wi.email,
        wi.role,
        wi.invited_by,
        u.full_name AS invited_by_name,
        wi.expires_at,
        wi.accepted_at,
        wi.revoked_at,
        wi.created_at
      FROM workspace_invitations wi
      LEFT JOIN users u ON u.id = wi.invited_by
      WHERE wi.id = $1
      `,
      [insertRes.rows[0].id]
    );

    await client.query('COMMIT');

    const invitation = mapInvitationRow(rowRes.rows[0]);
    const isProduction = (process.env.NODE_ENV || env.nodeEnv) === 'production';

    return {
      invitation,
      delivery: isProduction
        ? {
            mode: 'disabled',
            note: 'No transactional email provider is configured for this environment.',
          }
        : {
            mode: 'development_link',
            inviteLink: `${getEffectiveFrontendOrigin()}/invitations/accept?token=${encodeURIComponent(rawToken)}`,
            note: 'Development mode: no email provider is configured. Share this one-time link directly with the invitee.',
          },
    };
  } catch (error) {
    await client.query('ROLLBACK');
    const pgCode = (error as { code?: string }).code;
    if (pgCode === '23505') {
      throw new AppError(
        'A pending invitation already exists for this email address.',
        409
      );
    }
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Lists non-expired, unaccepted, unrevoked workspace invitations without token secrets.
 */
export const listPendingWorkspaceInvitations = async (
  workspaceId: string
): Promise<WorkspaceInvitationSummary[]> => {
  const pool = getReadyPool();
  const result = await pool.query<InvitationRow>(
    `
    SELECT
      wi.id,
      wi.workspace_id,
      wi.email,
      wi.role,
      wi.invited_by,
      u.full_name AS invited_by_name,
      wi.expires_at,
      wi.accepted_at,
      wi.revoked_at,
      wi.created_at
    FROM workspace_invitations wi
    LEFT JOIN users u ON u.id = wi.invited_by
    WHERE wi.workspace_id = $1
      AND wi.accepted_at IS NULL
      AND wi.revoked_at IS NULL
      AND wi.expires_at > NOW()
    ORDER BY wi.created_at DESC
    `,
    [workspaceId]
  );

  return result.rows.map(mapInvitationRow);
};

/**
 * Revokes an unaccepted pending invitation in the specified workspace.
 */
export const revokeWorkspaceInvitation = async (
  workspaceId: string,
  invitationId: string
): Promise<{ revokedInvitationId: string }> => {
  const pool = getReadyPool();
  const result = await pool.query<{ id: string }>(
    `
    UPDATE workspace_invitations
    SET revoked_at = NOW()
    WHERE id = $1
      AND workspace_id = $2
      AND accepted_at IS NULL
      AND revoked_at IS NULL
    RETURNING id
    `,
    [invitationId, workspaceId]
  );

  if (result.rows.length === 0) {
    throw new AppError(
      'Pending invitation not found or already accepted/revoked.',
      404
    );
  }

  return { revokedInvitationId: result.rows[0].id };
};

/**
 * Atomically verifies an invitation token, validates email ownership, creates or activates
 * workspace membership, and marks the invitation accepted inside one locked transaction.
 */
export const acceptWorkspaceInvitation = async (
  authenticatedUserId: string,
  rawToken: string
): Promise<AcceptedInvitationResult> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const tokenHash = hashRefreshToken(rawToken);
    const invRes = await client.query<{
      id: string;
      workspace_id: string;
      email: string;
      role: InvitationRole;
      invited_by: string | null;
      expires_at: Date | string;
      accepted_at: Date | string | null;
      revoked_at: Date | string | null;
      workspace_name: string;
      workspace_slug: string;
      workspace_archived_at: Date | string | null;
    }>(
      `
      SELECT
        wi.id,
        wi.workspace_id,
        wi.email,
        wi.role,
        wi.invited_by,
        wi.expires_at,
        wi.accepted_at,
        wi.revoked_at,
        w.name AS workspace_name,
        w.slug AS workspace_slug,
        w.archived_at AS workspace_archived_at
      FROM workspace_invitations wi
      JOIN workspaces w ON w.id = wi.workspace_id
      WHERE wi.token_hash = $1
      FOR UPDATE OF wi
      `,
      [tokenHash]
    );

    if (invRes.rows.length === 0 || invRes.rows[0].workspace_archived_at !== null) {
      throw new AppError('Invitation not found or workspace is unavailable.', 404);
    }

    const inv = invRes.rows[0];
    if (inv.accepted_at !== null) {
      throw new AppError('Invitation has already been accepted.', 409);
    }
    if (inv.revoked_at !== null) {
      throw new AppError('Invitation has been revoked.', 410);
    }
    if (new Date(inv.expires_at) <= new Date()) {
      throw new AppError('Invitation has expired.', 410);
    }

    const userRes = await client.query<{
      id: string;
      email: string;
      full_name: string;
      initials: string;
      avatar_url: string | null;
      avatar_color: string | null;
      job_title: string | null;
      is_active: boolean;
      deleted_at: Date | string | null;
    }>(
      `
      SELECT
        id,
        email,
        full_name,
        initials,
        avatar_url,
        avatar_color,
        job_title,
        is_active,
        deleted_at
      FROM users
      WHERE id = $1
      LIMIT 1
      `,
      [authenticatedUserId]
    );

    if (
      userRes.rows.length === 0 ||
      !userRes.rows[0].is_active ||
      userRes.rows[0].deleted_at !== null
    ) {
      throw new AppError('Authenticated account is unavailable.', 401);
    }

    const user = userRes.rows[0];
    if (user.email.trim().toLowerCase() !== inv.email.trim().toLowerCase()) {
      throw new AppError(
        'This invitation was issued to a different email address.',
        403
      );
    }

    const existingMemberRes = await client.query<{
      id: string;
      status: WorkspaceMembershipStatus;
      joined_at: Date | string | null;
      created_at: Date | string;
    }>(
      `
      SELECT id, status, joined_at, created_at
      FROM workspace_members
      WHERE workspace_id = $1 AND user_id = $2
      FOR UPDATE
      `,
      [inv.workspace_id, user.id]
    );

    let memberRow: {
      joined_at: Date | string | null;
      created_at: Date | string;
    };

    if (existingMemberRes.rows.length > 0) {
      const existingMember = existingMemberRes.rows[0];
      if (existingMember.status === 'active') {
        throw new AppError(
          'You are already an active member of this workspace.',
          409
        );
      }

      const updatedMem = await client.query<{
        joined_at: Date | string | null;
        created_at: Date | string;
      }>(
        `
        UPDATE workspace_members
        SET status = 'active',
            role = $1,
            invited_by = COALESCE(invited_by, $2),
            joined_at = COALESCE(joined_at, NOW())
        WHERE id = $3
        RETURNING joined_at, created_at
        `,
        [inv.role, inv.invited_by, existingMember.id]
      );
      memberRow = updatedMem.rows[0];
    } else {
      const insertedMem = await client.query<{
        joined_at: Date | string | null;
        created_at: Date | string;
      }>(
        `
        INSERT INTO workspace_members (
          workspace_id,
          user_id,
          role,
          status,
          invited_by,
          joined_at
        )
        VALUES ($1, $2, $3, 'active', $4, NOW())
        RETURNING joined_at, created_at
        `,
        [inv.workspace_id, user.id, inv.role, inv.invited_by]
      );
      memberRow = insertedMem.rows[0];
    }

    await client.query(
      `
      UPDATE workspace_invitations
      SET accepted_at = NOW()
      WHERE id = $1
      `,
      [inv.id]
    );

    await client.query('COMMIT');

    return {
      workspace: {
        id: inv.workspace_id,
        name: inv.workspace_name,
        slug: inv.workspace_slug,
        role: inv.role,
      },
      member: {
        userId: user.id,
        email: user.email,
        fullName: user.full_name,
        initials: user.initials,
        avatarUrl: user.avatar_url,
        avatarColor: user.avatar_color,
        jobTitle: user.job_title,
        role: inv.role,
        status: 'active',
        joinedAt: memberRow.joined_at ? toIso(memberRow.joined_at) : null,
        createdAt: toIso(memberRow.created_at),
      },
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Updates a workspace member's role with privilege-escalation and final-owner protections.
 */
export const updateWorkspaceMemberRole = async (
  workspaceId: string,
  callerRole: WorkspaceRole,
  targetUserId: string,
  input: UpdateWorkspaceMemberRoleInput
): Promise<WorkspaceMemberDetail> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const membersRes = await client.query<{
      id: string;
      user_id: string;
      role: WorkspaceRole;
      status: WorkspaceMembershipStatus;
    }>(
      `
      SELECT wm.id, wm.user_id, wm.role, wm.status
      FROM workspace_members wm
      JOIN users u ON u.id = wm.user_id
      WHERE wm.workspace_id = $1
        AND wm.status = 'active'
        AND u.is_active = TRUE
        AND u.deleted_at IS NULL
      FOR UPDATE OF wm
      `,
      [workspaceId]
    );

    const target = membersRes.rows.find((row) => row.user_id === targetUserId);
    if (!target) {
      throw new AppError('Workspace member not found.', 404);
    }

    if (callerRole !== 'owner') {
      if (target.role === 'owner') {
        throw new AppError(
          'Workspace admins cannot modify a workspace owner.',
          403
        );
      }
      if (input.role === 'owner') {
        throw new AppError(
          'Only workspace owners can promote a member to owner.',
          403
        );
      }
    }

    if (target.role === 'owner' && input.role !== 'owner') {
      const ownerCount = membersRes.rows.filter((row) => row.role === 'owner').length;
      if (ownerCount <= 1) {
        throw new AppError(
          'Cannot demote the final workspace owner. Assign another owner first.',
          409
        );
      }
    }

    if (target.role !== input.role) {
      await client.query(
        `
        UPDATE workspace_members
        SET role = $1
        WHERE id = $2
        `,
        [input.role, target.id]
      );
    }

    const updatedRes = await client.query<WorkspaceMemberRow>(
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
        wm.status,
        wm.joined_at,
        wm.created_at
      FROM workspace_members wm
      JOIN users u ON u.id = wm.user_id
      WHERE wm.id = $1
      `,
      [target.id]
    );

    await client.query('COMMIT');
    return mapMemberRow(updatedRes.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Removes a member from a workspace while protecting the final owner and keeping the user account intact.
 * PostgreSQL ON DELETE CASCADE/SET NULL constraints remove project memberships and clear bug assignees safely.
 */
export const removeWorkspaceMember = async (
  workspaceId: string,
  callerRole: WorkspaceRole,
  targetUserId: string
): Promise<{ removedUserId: string }> => {
  const pool = getReadyPool();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const membersRes = await client.query<{
      id: string;
      user_id: string;
      role: WorkspaceRole;
    }>(
      `
      SELECT wm.id, wm.user_id, wm.role
      FROM workspace_members wm
      JOIN users u ON u.id = wm.user_id
      WHERE wm.workspace_id = $1
        AND wm.status = 'active'
        AND u.is_active = TRUE
        AND u.deleted_at IS NULL
      FOR UPDATE OF wm
      `,
      [workspaceId]
    );

    const target = membersRes.rows.find((row) => row.user_id === targetUserId);
    if (!target) {
      throw new AppError('Workspace member not found.', 404);
    }

    if (callerRole !== 'owner' && target.role === 'owner') {
      throw new AppError(
        'Workspace admins cannot remove a workspace owner.',
        403
      );
    }

    if (target.role === 'owner') {
      const ownerCount = membersRes.rows.filter((row) => row.role === 'owner').length;
      if (ownerCount <= 1) {
        throw new AppError(
          'Cannot remove the final workspace owner. Transfer ownership before leaving or removing.',
          409
        );
      }
    }

    await client.query(
      `
      DELETE FROM workspace_members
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
