import net from 'net';
import { Pool, PoolClient } from 'pg';
import { requireConfiguredPool } from '../database/migrator';
import { AppError } from '../utils/AppError';
import { hashPassword, verifyPassword } from '../utils/password';
import {
  generateAccessToken,
  generateCsrfToken,
  generateRefreshToken,
  hashRefreshToken,
  verifyAccessToken,
} from '../utils/tokens';
import { deriveInitials, LoginInput, RegisterInput } from '../validators/auth.validator';

const AVATAR_COLORS = [
  'bg-[#8B5CF6]',
  'bg-[#3B82F6]',
  'bg-cyan-600',
  'bg-indigo-600',
] as const;

const REFRESH_TOKEN_FORMAT_REGEX = /^[A-Za-z0-9_-]{32,256}$/;

let cachedDummyHashPromise: Promise<string> | null = null;

const getDummyHash = (): Promise<string> => {
  if (!cachedDummyHashPromise) {
    cachedDummyHashPromise = hashPassword('DebugBridge_Timing_Guard_Value_01');
  }
  return cachedDummyHashPromise;
};

export interface SafeUserProfile {
  id: string;
  email: string;
  fullName: string;
  initials: string;
  avatarUrl: string | null;
  avatarColor: string | null;
  jobTitle: string | null;
  availability: string;
  emailVerifiedAt: string | null;
  createdAt: string;
}

export interface AuthRequestMeta {
  userAgent?: string;
  ipAddress?: string;
}

export type RegisterRequestMeta = AuthRequestMeta;

export interface AuthResult {
  user: SafeUserProfile;
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  csrfToken: string;
}

export type RegisterResult = AuthResult;

export interface SafeSessionInfo {
  id: string;
  isCurrent: boolean;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface UserWorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  organizationName: string | null;
  region: string;
  planTier: string;
  role: 'owner' | 'admin' | 'member' | 'viewer';
  joinedAt: string | null;
}

export interface CurrentUserResult {
  user: SafeUserProfile;
  workspaces: UserWorkspaceSummary[];
}

interface UserProfileRow {
  id: string;
  email: string;
  full_name: string;
  initials: string;
  avatar_url: string | null;
  avatar_color: string | null;
  job_title: string | null;
  availability: string;
  email_verified_at: string | null;
  created_at: string;
}

interface LoginUserRow extends UserProfileRow {
  password_hash: string;
  is_active: boolean;
  deleted_at: string | null;
}

interface RefreshSessionRow extends UserProfileRow {
  session_id: string;
  user_id: string;
  expires_at: string;
  revoked_at: string | null;
  is_active: boolean;
  deleted_at: string | null;
}

interface ActiveSessionRow {
  id: string;
  user_agent: string | null;
  ip_address: string | null;
  created_at: string;
  expires_at: string;
}

const pickAvatarColor = (email: string): string => {
  let sum = 0;
  for (let i = 0; i < email.length; i += 1) {
    sum += email.charCodeAt(i);
  }
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
};

const normalizeIpAddress = (ip?: string): string | null => {
  if (!ip) {
    return null;
  }
  const trimmed = ip.trim();
  return net.isIP(trimmed) !== 0 ? trimmed : null;
};

const normalizeUserAgent = (userAgent?: string): string | null => {
  if (!userAgent) {
    return null;
  }
  const trimmed = userAgent.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 512) : null;
};

const isPgUniqueViolation = (error: unknown): boolean => {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === '23505'
  );
};

const mapUserRowToProfile = (row: UserProfileRow): SafeUserProfile => ({
  id: row.id,
  email: row.email,
  fullName: row.full_name,
  initials: row.initials,
  avatarUrl: row.avatar_url,
  avatarColor: row.avatar_color,
  jobTitle: row.job_title,
  availability: row.availability,
  emailVerifiedAt: row.email_verified_at,
  createdAt: row.created_at,
});

/**
 * Inserts a new session row inside an active transaction and mints access/refresh/CSRF tokens.
 */
const createSessionAndTokens = async (
  client: PoolClient,
  userId: string,
  meta: AuthRequestMeta
): Promise<Omit<AuthResult, 'user'>> => {
  const { rawToken, tokenHash, expiresAt } = generateRefreshToken();
  const csrfToken = generateCsrfToken();

  const sessionRes = await client.query<{ id: string; expires_at: string }>(
    `INSERT INTO user_sessions (
       user_id,
       refresh_token_hash,
       user_agent,
       ip_address,
       expires_at
     )
     VALUES ($1, $2, $3, $4::inet, $5)
     RETURNING id, expires_at::text`,
    [
      userId,
      tokenHash,
      normalizeUserAgent(meta.userAgent),
      normalizeIpAddress(meta.ipAddress),
      expiresAt.toISOString(),
    ]
  );

  const sessionRow = sessionRes.rows[0];
  if (!sessionRow) {
    throw new AppError('Failed to create user session.', 500);
  }

  const accessToken = generateAccessToken({
    userId,
    sessionId: sessionRow.id,
  });

  return {
    accessToken,
    refreshToken: rawToken,
    refreshExpiresAt: expiresAt,
    csrfToken,
  };
};

/**
 * Registers a new DebugBridge user, creates an initial session row inside a transaction,
 * and returns a safe profile plus access, refresh, and CSRF tokens.
 */
export const registerUser = async (
  input: RegisterInput,
  meta: AuthRequestMeta = {},
  pool: Pool = requireConfiguredPool()
): Promise<AuthResult> => {
  const normalizedEmail = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();
  const initials = deriveInitials(fullName);
  const avatarColor = pickAvatarColor(normalizedEmail);

  // Fast-path duplicate check prior to Argon2id hashing
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM users WHERE LOWER(email) = LOWER($1)`,
    [normalizedEmail]
  );
  if (existing.rows.length > 0) {
    throw new AppError('An account with this email already exists.', 409);
  }

  // Hash password outside the database transaction to avoid holding DB locks during CPU/RAM work
  const passwordHash = await hashPassword(input.password);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const userRes = await client.query<UserProfileRow>(
      `INSERT INTO users (
         email,
         password_hash,
         full_name,
         initials,
         avatar_color,
         job_title
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING
         id,
         email,
         full_name,
         initials,
         avatar_url,
         avatar_color,
         job_title,
         availability,
         email_verified_at::text,
         created_at::text`,
      [
        normalizedEmail,
        passwordHash,
        fullName,
        initials,
        avatarColor,
        input.jobTitle ?? null,
      ]
    );

    const row = userRes.rows[0];
    if (!row) {
      throw new AppError('Failed to create user record.', 500);
    }

    const tokens = await createSessionAndTokens(client, row.id, meta);

    await client.query('COMMIT');

    return {
      user: mapUserRowToProfile(row),
      ...tokens,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});

    if (isPgUniqueViolation(error)) {
      throw new AppError('An account with this email already exists.', 409);
    }

    throw error;
  } finally {
    client.release();
  }
};

/**
 * Authenticates an existing active user, updates last_login_at, creates a session
 * inside a PostgreSQL transaction, and returns tokens plus safe user profile.
 */
export const loginUser = async (
  input: LoginInput,
  meta: AuthRequestMeta = {},
  pool: Pool = requireConfiguredPool()
): Promise<AuthResult> => {
  const normalizedEmail = input.email.trim().toLowerCase();

  const userRes = await pool.query<LoginUserRow>(
    `SELECT
       id,
       email,
       password_hash,
       full_name,
       initials,
       avatar_url,
       avatar_color,
       job_title,
       availability,
       email_verified_at::text,
       is_active,
       deleted_at::text,
       created_at::text
     FROM users
     WHERE LOWER(email) = LOWER($1)`,
    [normalizedEmail]
  );

  const userRow = userRes.rows[0];
  if (!userRow) {
    // Perform dummy verification to keep response timing consistent with invalid passwords
    const dummyHash = await getDummyHash();
    await verifyPassword(dummyHash, input.password);
    throw new AppError('Invalid email or password.', 401);
  }

  const passwordValid = await verifyPassword(userRow.password_hash, input.password);
  if (!passwordValid || !userRow.is_active || userRow.deleted_at !== null) {
    throw new AppError('Invalid email or password.', 401);
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const updatedUserRes = await client.query<UserProfileRow>(
      `UPDATE users
       SET last_login_at = NOW()
       WHERE id = $1
         AND is_active = TRUE
         AND deleted_at IS NULL
       RETURNING
         id,
         email,
         full_name,
         initials,
         avatar_url,
         avatar_color,
         job_title,
         availability,
         email_verified_at::text,
         created_at::text`,
      [userRow.id]
    );

    const updatedRow = updatedUserRes.rows[0];
    if (!updatedRow) {
      throw new AppError('Invalid email or password.', 401);
    }

    const tokens = await createSessionAndTokens(client, updatedRow.id, meta);

    await client.query('COMMIT');

    return {
      user: mapUserRowToProfile(updatedRow),
      ...tokens,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Validates and rotates an opaque refresh token using SELECT ... FOR UPDATE row locking.
 * Implements strict reuse detection: presenting a revoked token atomically revokes
 * all active sessions belonging to that user (without affecting unrelated users).
 */
export const refreshUserSession = async (
  rawRefreshToken: unknown,
  meta: AuthRequestMeta = {},
  pool: Pool = requireConfiguredPool()
): Promise<AuthResult> => {
  if (
    typeof rawRefreshToken !== 'string' ||
    !REFRESH_TOKEN_FORMAT_REGEX.test(rawRefreshToken.trim())
  ) {
    throw new AppError('Invalid or missing refresh token.', 401);
  }

  const tokenHash = hashRefreshToken(rawRefreshToken.trim());
  const client = await pool.connect();
  let transactionFinalized = false;

  try {
    await client.query('BEGIN');

    const sessionRes = await client.query<RefreshSessionRow>(
      `SELECT
         s.id AS session_id,
         s.user_id,
         s.expires_at::text,
         s.revoked_at::text,
         u.id,
         u.email,
         u.full_name,
         u.initials,
         u.avatar_url,
         u.avatar_color,
         u.job_title,
         u.availability,
         u.email_verified_at::text,
         u.is_active,
         u.deleted_at::text,
         u.created_at::text
       FROM user_sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.refresh_token_hash = $1
       FOR UPDATE OF s`,
      [tokenHash]
    );

    const row = sessionRes.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      transactionFinalized = true;
      throw new AppError('Invalid refresh token.', 401);
    }

    // Reuse detection: token was already rotated or explicitly revoked
    if (row.revoked_at !== null) {
      await client.query(
        `UPDATE user_sessions
         SET revoked_at = NOW()
         WHERE user_id = $1
           AND revoked_at IS NULL`,
        [row.user_id]
      );
      await client.query('COMMIT');
      transactionFinalized = true;
      throw new AppError('Refresh token reuse detected. Please sign in again.', 401);
    }

    // Expired session (revokes only this expired session)
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await client.query(
        `UPDATE user_sessions
         SET revoked_at = NOW()
         WHERE id = $1
           AND revoked_at IS NULL`,
        [row.session_id]
      );
      await client.query('COMMIT');
      transactionFinalized = true;
      throw new AppError('Refresh token has expired. Please sign in again.', 401);
    }

    // Inactive or soft-deleted user: revoke all active sessions for that user
    if (!row.is_active || row.deleted_at !== null) {
      await client.query(
        `UPDATE user_sessions
         SET revoked_at = NOW()
         WHERE user_id = $1
           AND revoked_at IS NULL`,
        [row.user_id]
      );
      await client.query('COMMIT');
      transactionFinalized = true;
      throw new AppError('Account is inactive. Please sign in again.', 401);
    }

    // Rotate: revoke current session row and issue a fresh replacement session + tokens
    const revokeRes = await client.query<{ id: string }>(
      `UPDATE user_sessions
       SET revoked_at = NOW()
       WHERE id = $1
         AND revoked_at IS NULL
       RETURNING id`,
      [row.session_id]
    );

    if (revokeRes.rows.length !== 1) {
      throw new AppError('Failed to rotate refresh session.', 401);
    }

    const tokens = await createSessionAndTokens(client, row.user_id, meta);

    await client.query('COMMIT');
    transactionFinalized = true;

    return {
      user: mapUserRowToProfile(row),
      ...tokens,
    };
  } catch (error) {
    if (!transactionFinalized) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Idempotently revokes the current authenticated session using either the verified
 * Bearer access token (sid/sub) and/or the HTTP-only refresh cookie.
 * Repeated logout calls on already-revoked sessions succeed safely without triggering reuse detection.
 */
export const logoutCurrentSession = async (
  params: { authorizationHeader?: string; rawRefreshToken?: unknown },
  pool: Pool = requireConfiguredPool()
): Promise<{ revokedCount: number }> => {
  let tokenClaims: { userId: string; sessionId: string } | null = null;
  let bearerExpired = false;

  if (params.authorizationHeader !== undefined) {
    if (!params.authorizationHeader.startsWith('Bearer ')) {
      throw new AppError('Invalid authorization header.', 401);
    }
    const rawJwt = params.authorizationHeader.slice(7).trim();
    if (!rawJwt) {
      throw new AppError('Invalid authorization header.', 401);
    }
    try {
      const decoded = verifyAccessToken(rawJwt);
      tokenClaims = { userId: decoded.sub, sessionId: decoded.sid };
    } catch (error) {
      if (error instanceof Error && error.name === 'TokenExpiredError') {
        bearerExpired = true;
      } else {
        throw new AppError('Invalid access token.', 401);
      }
    }
  }

  let validRefreshHash: string | null = null;
  if (
    typeof params.rawRefreshToken === 'string' &&
    params.rawRefreshToken.trim().length > 0
  ) {
    const trimmed = params.rawRefreshToken.trim();
    if (!REFRESH_TOKEN_FORMAT_REGEX.test(trimmed)) {
      throw new AppError('Invalid refresh token.', 401);
    }
    validRefreshHash = hashRefreshToken(trimmed);
  }

  if (bearerExpired && !validRefreshHash) {
    throw new AppError('Expired access token.', 401);
  }

  if (!tokenClaims && !validRefreshHash) {
    return { revokedCount: 0 };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let revokedCount = 0;

    if (tokenClaims) {
      const res = await client.query<{ id: string }>(
        `UPDATE user_sessions
         SET revoked_at = NOW()
         WHERE id = $1
           AND user_id = $2
           AND revoked_at IS NULL
         RETURNING id`,
        [tokenClaims.sessionId, tokenClaims.userId]
      );
      revokedCount += res.rows.length;
    }

    if (validRefreshHash) {
      const res = await client.query<{ id: string }>(
        tokenClaims
          ? `UPDATE user_sessions
             SET revoked_at = NOW()
             WHERE refresh_token_hash = $1
               AND user_id = $2
               AND revoked_at IS NULL
             RETURNING id`
          : `UPDATE user_sessions
             SET revoked_at = NOW()
             WHERE refresh_token_hash = $1
               AND revoked_at IS NULL
             RETURNING id`,
        tokenClaims ? [validRefreshHash, tokenClaims.userId] : [validRefreshHash]
      );
      revokedCount += res.rows.length;
    }

    await client.query('COMMIT');
    return { revokedCount };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Atomically revokes all active sessions belonging to the authenticated user.
 */
export const logoutAllUserSessions = async (
  userId: string,
  pool: Pool = requireConfiguredPool()
): Promise<{ revokedCount: number }> => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const res = await client.query<{ id: string }>(
      `UPDATE user_sessions
       SET revoked_at = NOW()
       WHERE user_id = $1
         AND revoked_at IS NULL
       RETURNING id`,
      [userId]
    );

    await client.query('COMMIT');
    return { revokedCount: res.rows.length };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Lists active (non-revoked, non-expired) session chains for the authenticated user.
 * Because refresh rotation revokes predecessor rows, filtering active rows represents
 * one entry per active device session without exposing rotated token-generation history.
 */
export const listUserSessions = async (
  userId: string,
  currentSessionId: string,
  pool: Pool = requireConfiguredPool()
): Promise<SafeSessionInfo[]> => {
  const res = await pool.query<ActiveSessionRow>(
    `SELECT
       id,
       user_agent,
       host(ip_address) AS ip_address,
       created_at::text,
       expires_at::text
     FROM user_sessions
     WHERE user_id = $1
       AND revoked_at IS NULL
       AND expires_at > NOW()
     ORDER BY created_at DESC`,
    [userId]
  );

  return res.rows.map((row) => ({
    id: row.id,
    isCurrent: row.id === currentSessionId,
    userAgent: row.user_agent,
    ipAddress: row.ip_address,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }));
};

/**
 * Revokes a specific session owned by the authenticated user inside a transaction.
 * Rejects attempts to access or revoke another user's session with 404.
 */
export const revokeUserSessionById = async (
  userId: string,
  targetSessionId: string,
  pool: Pool = requireConfiguredPool()
): Promise<{ revoked: boolean }> => {
  const client = await pool.connect();
  let transactionFinalized = false;

  try {
    await client.query('BEGIN');

    const existing = await client.query<{
      id: string;
      user_id: string;
      revoked_at: string | null;
    }>(
      `SELECT id, user_id, revoked_at::text
       FROM user_sessions
       WHERE id = $1
       FOR UPDATE`,
      [targetSessionId]
    );

    const row = existing.rows[0];
    if (!row || row.user_id !== userId) {
      await client.query('ROLLBACK');
      transactionFinalized = true;
      throw new AppError('Session not found.', 404);
    }

    if (row.revoked_at !== null) {
      await client.query('COMMIT');
      transactionFinalized = true;
      return { revoked: false };
    }

    await client.query(
      `UPDATE user_sessions
       SET revoked_at = NOW()
       WHERE id = $1
         AND user_id = $2
         AND revoked_at IS NULL`,
      [targetSessionId, userId]
    );

    await client.query('COMMIT');
    transactionFinalized = true;
    return { revoked: true };
  } catch (error) {
    if (!transactionFinalized) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Fetches the authenticated user's safe profile and active workspace memberships.
 */
export const getCurrentUserProfile = async (
  userId: string,
  pool: Pool = requireConfiguredPool()
): Promise<CurrentUserResult> => {
  const userRes = await pool.query<UserProfileRow>(
    `SELECT
       id,
       email,
       full_name,
       initials,
       avatar_url,
       avatar_color,
       job_title,
       availability,
       email_verified_at::text,
       created_at::text
     FROM users
     WHERE id = $1
       AND is_active = TRUE
       AND deleted_at IS NULL`,
    [userId]
  );

  const userRow = userRes.rows[0];
  if (!userRow) {
    throw new AppError('User account not found or inactive.', 401);
  }

  const workspacesRes = await pool.query<{
    id: string;
    name: string;
    slug: string;
    description: string | null;
    organization_name: string | null;
    region: string;
    plan_tier: string;
    role: 'owner' | 'admin' | 'member' | 'viewer';
    joined_at: string | null;
  }>(
    `SELECT
       w.id,
       w.name,
       w.slug,
       w.description,
       w.organization_name,
       w.region,
       w.plan_tier,
       wm.role,
       wm.joined_at::text
     FROM workspace_members wm
     INNER JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id = $1
       AND wm.status = 'active'
       AND w.archived_at IS NULL
     ORDER BY w.created_at DESC`,
    [userId]
  );

  return {
    user: mapUserRowToProfile(userRow),
    workspaces: workspacesRes.rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      description: row.description,
      organizationName: row.organization_name,
      region: row.region,
      planTier: row.plan_tier,
      role: row.role,
      joinedAt: row.joined_at,
    })),
  };
};
