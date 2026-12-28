import { rateLimit } from 'express-rate-limit';
import { env } from '../config/env';

interface AuthRateLimiterOptions {
  prodLimit: number;
  devLimit: number;
  message: string;
}

export const createAuthRateLimiter = (options: AuthRateLimiterOptions) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: env.nodeEnv === 'production' ? options.prodLimit : options.devLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        status: 'error',
        statusCode: 429,
        message: options.message,
      });
    },
  });

/**
 * Rate limiter for user registration to mitigate automated abuse while keeping local dev smooth.
 */
export const registerRateLimiter = createAuthRateLimiter({
  prodLimit: 20,
  devLimit: 100,
  message: 'Too many registration attempts from this IP. Please try again later.',
});

/**
 * Rate limiter for user login to mitigate brute-force and credential-stuffing attacks.
 */
export const loginRateLimiter = createAuthRateLimiter({
  prodLimit: 15,
  devLimit: 50,
  message: 'Too many login attempts from this IP. Please try again later.',
});

/**
 * Rate limiter for refresh token rotation requests.
 */
export const refreshRateLimiter = createAuthRateLimiter({
  prodLimit: 60,
  devLimit: 200,
  message: 'Too many token refresh attempts from this IP. Please try again later.',
});

/**
 * Rate limiter for logout and session management endpoints.
 */
export const sessionRateLimiter = createAuthRateLimiter({
  prodLimit: 60,
  devLimit: 200,
  message: 'Too many session requests from this IP. Please try again later.',
});

/**
 * Rate limiter for workspace management endpoints.
 */
export const workspaceRateLimiter = createAuthRateLimiter({
  prodLimit: 120,
  devLimit: 300,
  message: 'Too many workspace requests from this IP. Please try again later.',
});

/**
 * Rate limiter for project and project-membership management endpoints.
 */
export const projectRateLimiter = createAuthRateLimiter({
  prodLimit: 150,
  devLimit: 400,
  message: 'Too many project requests from this IP. Please try again later.',
});

/**
 * Rate limiter for bug report and reproduction step endpoints.
 */
export const bugRateLimiter = createAuthRateLimiter({
  prodLimit: 200,
  devLimit: 500,
  message: 'Too many bug report requests from this IP. Please try again later.',
});

/**
 * Rate limiter for real-time debugging room REST endpoints.
 */
export const roomRateLimiter = createAuthRateLimiter({
  prodLimit: 150,
  devLimit: 400,
  message: 'Too many debugging room requests from this IP. Please try again later.',
});
