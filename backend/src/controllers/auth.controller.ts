import { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { CSRF_COOKIE_NAME } from '../middleware/csrf';
import {
  AuthResult,
  getCurrentUserProfile,
  listUserSessions,
  loginUser,
  logoutAllUserSessions,
  logoutCurrentSession,
  refreshUserSession,
  registerUser,
  revokeUserSessionById,
} from '../services/auth.service';
import { AppError } from '../utils/AppError';
import {
  LoginInput,
  RegisterInput,
  SessionParamsInput,
} from '../validators/auth.validator';

export const REFRESH_COOKIE_NAME = 'db_refresh_token';
export { CSRF_COOKIE_NAME };

const setAuthCookies = (
  res: Response,
  tokens: Pick<AuthResult, 'refreshToken' | 'refreshExpiresAt' | 'csrfToken'>
): void => {
  res.cookie(REFRESH_COOKIE_NAME, tokens.refreshToken, {
    httpOnly: true,
    secure: env.auth.cookieSecure,
    sameSite: env.auth.cookieSameSite,
    path: '/api/auth',
    expires: tokens.refreshExpiresAt,
  });

  res.cookie(CSRF_COOKIE_NAME, tokens.csrfToken, {
    httpOnly: false,
    secure: env.auth.cookieSecure,
    sameSite: env.auth.cookieSameSite,
    path: '/',
    expires: tokens.refreshExpiresAt,
  });
};

const clearAuthCookies = (res: Response): void => {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.auth.cookieSecure,
    sameSite: env.auth.cookieSameSite,
    path: '/api/auth',
  });

  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    secure: env.auth.cookieSecure,
    sameSite: env.auth.cookieSameSite,
    path: '/',
  });
};

/**
 * POST /api/auth/register
 */
export const register = async (
  req: Request<unknown, unknown, RegisterInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await registerUser(req.body, {
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });

    setAuthCookies(res, result);

    res.status(201).json({
      status: 'success',
      accessToken: result.accessToken,
      csrfToken: result.csrfToken,
      user: result.user,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/login
 */
export const login = async (
  req: Request<unknown, unknown, LoginInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await loginUser(req.body, {
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });

    setAuthCookies(res, result);

    res.status(200).json({
      status: 'success',
      accessToken: result.accessToken,
      csrfToken: result.csrfToken,
      user: result.user,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/refresh
 */
export const refresh = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const rawRefreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    const result = await refreshUserSession(rawRefreshToken, {
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });

    setAuthCookies(res, result);

    res.status(200).json({
      status: 'success',
      accessToken: result.accessToken,
      csrfToken: result.csrfToken,
      user: result.user,
    });
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 401) {
      clearAuthCookies(res);
    }
    next(error);
  }
};

/**
 * POST /api/auth/logout
 * Idempotently revokes the current authenticated session and clears auth cookies.
 */
export const logout = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    await logoutCurrentSession({
      authorizationHeader: req.get('authorization'),
      rawRefreshToken: req.cookies?.[REFRESH_COOKIE_NAME],
    });

    clearAuthCookies(res);

    res.status(200).json({
      status: 'success',
      message: 'Logged out successfully.',
    });
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 401) {
      clearAuthCookies(res);
    }
    next(error);
  }
};

/**
 * POST /api/auth/logout-all
 * Revokes all active sessions belonging to the authenticated user and clears cookies.
 */
export const logoutAll = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const result = await logoutAllUserSessions(req.auth.userId);
    clearAuthCookies(res);

    res.status(200).json({
      status: 'success',
      revokedCount: result.revokedCount,
      message: 'All active sessions have been revoked.',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/auth/sessions
 * Returns active session metadata for the authenticated user without sensitive token data.
 */
export const listSessions = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const sessions = await listUserSessions(req.auth.userId, req.auth.sessionId);

    res.status(200).json({
      status: 'success',
      sessions,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/auth/sessions/:sessionId
 * Revokes a specific session owned by the authenticated user.
 */
export const revokeSession = async (
  req: Request<SessionParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const { sessionId } = req.params;
    const result = await revokeUserSessionById(req.auth.userId, sessionId);

    if (sessionId === req.auth.sessionId) {
      clearAuthCookies(res);
    }

    res.status(200).json({
      status: 'success',
      revoked: result.revoked,
      message: 'Session revoked.',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/auth/me
 * Returns the authenticated user's safe profile and active workspace memberships.
 */
export const me = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const result = await getCurrentUserProfile(req.auth.userId);

    res.status(200).json({
      status: 'success',
      user: result.user,
      workspaces: result.workspaces,
    });
  } catch (error) {
    next(error);
  }
};
