import argon2 from 'argon2';

/**
 * OWASP-aligned Argon2id hashing parameters (64 MiB memory, 3 iterations, 1 lane).
 */
const ARGON2_HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
} as const;

/**
 * Hashes a plain-text password using Argon2id with a cryptographically random salt.
 */
export const hashPassword = async (plainPassword: string): Promise<string> => {
  if (!plainPassword || plainPassword.length === 0) {
    throw new Error('Password must not be empty.');
  }
  return argon2.hash(plainPassword, ARGON2_HASH_OPTIONS);
};

/**
 * Verifies a plain-text password against a stored Argon2id hash.
 */
export const verifyPassword = async (
  passwordHash: string,
  plainPassword: string
): Promise<boolean> => {
  if (!passwordHash || !plainPassword) {
    return false;
  }
  try {
    return await argon2.verify(passwordHash, plainPassword);
  } catch {
    return false;
  }
};
