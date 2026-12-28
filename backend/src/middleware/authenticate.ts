import { NextFunction, Request, Response } from 'express';
import { getDbPool, isDatabaseConfigured } from '../config/database';
import { AppError } from '../utils/AppError';
import { verifyAccessToken } from '../utils/tokens';
import type { ProjectAccessContext, WorkspaceAccessContext } from './authorize';

export interface AuthenticatedContext {
  userId: string;
  sessionId: string;
  email: string;
  fullName: string;
  initials: string;
  avatarColor?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedContext;
      workspace?: WorkspaceAccessContext;
      project?: ProjectAccessContext;
    }
  }
}

interface SessionValidityRow {
  session_id: string;
  user_id: string;
  revoked_at: string | null;
  expires_at: string;
  email: string;
  full_name: string;
  initials: string;
  avatar_color: string | null;
  is_active: boolean;
  deleted_at: string | null;
}

/**
 * Verifies a JWT access token (signature, algorithm, expiry, optional issuer/audience,
 * type, UUID sub & sid) and confirms in PostgreSQL that both the session and user remain active.
 * Shared cleanly by both HTTP middleware and Socket.IO connection/event auth.
 */
export const verifyAuthenticatedAccessToken = async (
  token: string
): Promise<AuthenticatedContext> => {
  let claims;
  try {
    claims = verifyAccessToken(token);
  } catch {
    throw new AppError('Invalid or expired access token.', 401);
  }

  if (!isDatabaseConfigured()) {
    throw new AppError('Database is not configured.', 500);
  }

  const pool = getDbPool();
  if (!pool) {
    throw new AppError('Database connection pool unavailable.', 500);
  }

  const res = await pool.query<SessionValidityRow>(
    `SELECT
       s.id AS session_id,
       s.user_id,
       s.revoked_at::text,
       s.expires_at::text,
       u.email,
       u.full_name,
       u.initials,
       u.avatar_color,
       u.is_active,
       u.deleted_at::text
     FROM user_sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.id = $1
       AND s.user_id = $2`,
    [claims.sid, claims.sub]
  );

  const row = res.rows[0];
  if (
    !row ||
    row.revoked_at !== null ||
    new Date(row.expires_at).getTime() <= Date.now() ||
    !row.is_active ||
    row.deleted_at !== null
  ) {
    throw new AppError('Session is invalid or has been revoked.', 401);
  }

  return {
    userId: row.user_id,
    sessionId: row.session_id,
    email: row.email,
    fullName: row.full_name,
    initials: row.initials,
    avatarColor: row.avatar_color,
  };
};

/**
 * Verifies whether an already-authenticated (userId, sessionId) pair still maps to an active
 * database session and active user account.
 */
export const isSessionAndUserStillActive = async (
  userId: string,
  sessionId: string
): Promise<boolean> => {
  if (!isDatabaseConfigured()) {
    return false;
  }
  const pool = getDbPool();
  if (!pool) {
    return false;
  }

  const res = await pool.query<{ ok: number }>(
    `SELECT 1 AS ok
     FROM user_sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.id = $1
       AND s.user_id = $2
       AND s.revoked_at IS NULL
       AND s.expires_at > NOW()
       AND u.is_active = TRUE
       AND u.deleted_at IS NULL
     LIMIT 1`,
    [sessionId, userId]
  );

  return res.rows.length > 0;
};

/**
 * Express middleware verifying the Bearer access JWT and active database session/user.
 */
export const authenticate = async (
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.get('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError('Authentication required.', 401);
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new AppError('Authentication required.', 401);
    }

    req.auth = await verifyAuthenticatedAccessToken(token);
    next();
  } catch (error) {
    next(error);
  }
};
