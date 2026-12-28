import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';

export const CSRF_COOKIE_NAME = 'db_csrf_token';
export const CSRF_HEADER_NAME = 'x-csrf-token';

const normalizeOrigin = (origin: string): string => origin.trim().replace(/\/+$/, '');

const timingSafeEqualStrings = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
};

/**
 * Validates request Origin/Referer against the configured CORS_ORIGIN and enforces
 * double-submit CSRF cookie + X-CSRF-Token header verification for cookie-auth routes.
 */
export const verifyCsrfAndOrigin = (
  req: Request,
  _res: Response,
  next: NextFunction
): void => {
  const expectedOrigin = normalizeOrigin(env.corsOrigin);
  const originHeader = req.get('origin');
  const refererHeader = req.get('referer');

  let requestOrigin: string | null = null;
  if (originHeader) {
    requestOrigin = normalizeOrigin(originHeader);
  } else if (refererHeader) {
    try {
      requestOrigin = normalizeOrigin(new URL(refererHeader).origin);
    } catch {
      requestOrigin = null;
    }
  }

  if (!requestOrigin || requestOrigin !== expectedOrigin) {
    next(new AppError('Forbidden: invalid request origin.', 403));
    return;
  }

  const csrfCookie = req.cookies?.[CSRF_COOKIE_NAME];
  const csrfHeader = req.get(CSRF_HEADER_NAME);

  if (
    typeof csrfCookie !== 'string' ||
    typeof csrfHeader !== 'string' ||
    !timingSafeEqualStrings(csrfCookie.trim(), csrfHeader.trim())
  ) {
    next(new AppError('Forbidden: invalid or missing CSRF token.', 403));
    return;
  }

  next();
};
