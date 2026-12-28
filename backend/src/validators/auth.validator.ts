import { z } from 'zod';

/**
 * Derives 1 to 4 uppercase initials from a user's full name to satisfy users.initials (VARCHAR(4)).
 */
export const deriveInitials = (fullName: string): string => {
  const tokens = fullName
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[^a-zA-Z0-9]/g, ''))
    .filter((part) => part.length > 0);

  if (tokens.length === 0) {
    return 'U';
  }

  if (tokens.length === 1) {
    return tokens[0].slice(0, 2).toUpperCase();
  }

  return tokens
    .slice(0, 4)
    .map((token) => token[0])
    .join('')
    .toUpperCase();
};

const normalizedEmailSchema = z
  .string('Email is required.')
  .trim()
  .toLowerCase()
  .min(1, 'Email is required.')
  .max(254, 'Email must be at most 254 characters.')
  .email('Please provide a valid email address.');

export const registerSchema = z.object({
  email: normalizedEmailSchema,
  password: z
    .string('Password is required.')
    .min(8, 'Password must be at least 8 characters long.')
    .max(128, 'Password must be at most 128 characters long.')
    .refine(
      (value) => /[a-z]/.test(value) && /[A-Z]/.test(value) && /[0-9]/.test(value),
      'Password must contain at least one uppercase letter, one lowercase letter, and one number.'
    ),
  fullName: z
    .string('Full name is required.')
    .trim()
    .min(2, 'Full name must be at least 2 characters long.')
    .max(100, 'Full name must be at most 100 characters long.')
    .refine(
      (value) => /[a-zA-Z0-9]/.test(value),
      'Full name must contain at least one letter or number.'
    ),
  jobTitle: z
    .string()
    .trim()
    .max(100, 'Job title must be at most 100 characters long.')
    .transform((value) => (value.length > 0 ? value : undefined))
    .optional(),
});

export const loginSchema = z.object({
  email: normalizedEmailSchema,
  password: z
    .string('Password is required.')
    .min(1, 'Password is required.')
    .max(128, 'Password must be at most 128 characters long.'),
});

export const sessionParamsSchema = z.object({
  sessionId: z.string().uuid('Invalid session ID format.'),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type SessionParamsInput = z.infer<typeof sessionParamsSchema>;
