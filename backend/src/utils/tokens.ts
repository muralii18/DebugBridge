import crypto from 'crypto';
import jwt, { SignOptions, VerifyOptions } from 'jsonwebtoken';
import { env, getRequiredJwtAccessSecret } from '../config/env';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  type: 'access';
}

export interface VerifiedAccessToken extends AccessTokenClaims {
  iat: number;
  exp: number;
  iss?: string;
  aud?: string | string[];
}

export interface GeneratedRefreshToken {
  rawToken: string;
  tokenHash: string;
  expiresAt: Date;
}

const getJwtIssuer = (): string | undefined =>
  process.env.JWT_ISSUER?.trim() || env.auth.jwtIssuer;

const getJwtAudience = (): string | undefined =>
  process.env.JWT_AUDIENCE?.trim() || env.auth.jwtAudience;

/**
 * Generates a short-lived HS256 JWT access token with minimal claims (sub, sid, type)
 * and optional issuer/audience when configured.
 */
export const generateAccessToken = (params: {
  userId: string;
  sessionId: string;
}): string => {
  const secret = getRequiredJwtAccessSecret();
  const payload: AccessTokenClaims = {
    sub: params.userId,
    sid: params.sessionId,
    type: 'access',
  };

  const options: SignOptions = {
    algorithm: 'HS256',
    expiresIn: env.auth.jwtAccessExpiresIn as SignOptions['expiresIn'],
  };

  const issuer = getJwtIssuer();
  if (issuer) {
    options.issuer = issuer;
  }

  const audience = getJwtAudience();
  if (audience) {
    options.audience = audience;
  }

  return jwt.sign(payload, secret, options);
};

/**
 * Verifies a JWT access token signature, algorithm, expiration, optional issuer/audience,
 * and validates required UUID sub/sid claims.
 */
export const verifyAccessToken = (token: string): VerifiedAccessToken => {
  const secret = getRequiredJwtAccessSecret();
  const verifyOptions: VerifyOptions & { complete?: false } = {
    algorithms: ['HS256'],
    complete: false,
  };

  const issuer = getJwtIssuer();
  if (issuer) {
    verifyOptions.issuer = issuer;
  }

  const audience = getJwtAudience();
  if (audience) {
    verifyOptions.audience = audience;
  }

  const decoded = jwt.verify(token, secret, verifyOptions);

  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    decoded.type !== 'access' ||
    typeof decoded.sub !== 'string' ||
    typeof decoded.sid !== 'string' ||
    !UUID_REGEX.test(decoded.sub) ||
    !UUID_REGEX.test(decoded.sid)
  ) {
    throw new Error('Invalid access token claims.');
  }

  return decoded as VerifiedAccessToken;
};

/**
 * Computes the SHA-256 hex digest of an opaque refresh token for database storage.
 */
export const hashRefreshToken = (rawToken: string): string => {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
};

/**
 * Generates a cryptographically random opaque refresh token and its SHA-256 hash.
 */
export const generateRefreshToken = (): GeneratedRefreshToken => {
  const rawToken = crypto.randomBytes(48).toString('base64url');
  const tokenHash = hashRefreshToken(rawToken);
  const expiresAt = new Date(
    Date.now() + env.auth.jwtRefreshExpiresDays * 24 * 60 * 60 * 1000
  );

  return { rawToken, tokenHash, expiresAt };
};

/**
 * Generates an independent cryptographically random CSRF token for double-submit cookie protection.
 */
export const generateCsrfToken = (): string => {
  return crypto.randomBytes(32).toString('hex');
};
