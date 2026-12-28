import { z } from 'zod';
import { PROJECT_ROLES } from '../middleware/authorize';

export const PROJECT_HEALTH_STATUSES = ['healthy', 'attention', 'critical'] as const;
export type ProjectHealthStatus = (typeof PROJECT_HEALTH_STATUSES)[number];

export const ISSUE_PREFIX_REGEX = /^[A-Z][A-Z0-9]{1,9}$/;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ENV_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,39}$/;

const optionalNullableText = (maxLen: number, label: string) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined) {
        return undefined;
      }
      if (val === null) {
        return null;
      }
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : null;
    })
    .refine(
      (val) => val === undefined || val === null || val.length <= maxLen,
      `${label} must be at most ${maxLen} characters long.`
    );

export const projectParamsSchema = z.object({
  projectId: z.string().uuid('Invalid project ID format.'),
});

export const projectMemberParamsSchema = z.object({
  projectId: z.string().uuid('Invalid project ID format.'),
  userId: z.string().uuid('Invalid user ID format.'),
});

export const createProjectSchema = z.object({
  name: z
    .string('Project name is required.')
    .trim()
    .min(2, 'Project name must be at least 2 characters long.')
    .max(100, 'Project name must be at most 100 characters long.')
    .refine(
      (val) => /[a-zA-Z0-9]/.test(val),
      'Project name must contain at least one letter or number.'
    ),
  issuePrefix: z
    .string()
    .trim()
    .toUpperCase()
    .transform((val) => (val.length > 0 ? val : undefined))
    .optional()
    .refine(
      (val) => val === undefined || ISSUE_PREFIX_REGEX.test(val),
      'Issue prefix must be 2-10 uppercase characters starting with a letter (e.g. CORE, API2).'
    ),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .transform((val) => (val.length > 0 ? val : undefined))
    .optional()
    .refine(
      (val) => val === undefined || (val.length >= 2 && val.length <= 64 && SLUG_REGEX.test(val)),
      'Slug must be 2-64 characters of lowercase letters, numbers, and single hyphens.'
    ),
  description: z
    .string()
    .trim()
    .max(500, 'Description must be at most 500 characters long.')
    .transform((val) => (val.length > 0 ? val : undefined))
    .optional(),
  repositorySlug: z
    .string()
    .trim()
    .max(120, 'Repository slug must be at most 120 characters long.')
    .transform((val) => (val.length > 0 ? val : undefined))
    .optional(),
  environment: z
    .string()
    .trim()
    .refine(
      (val) => ENV_REGEX.test(val),
      'Environment must be 2-40 characters of letters, numbers, dots, underscores, or hyphens.'
    )
    .optional()
    .default('production'),
  healthStatus: z.enum(PROJECT_HEALTH_STATUSES).optional().default('healthy'),
});

export const updateProjectSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Project name must be at least 2 characters long.')
      .max(100, 'Project name must be at most 100 characters long.')
      .refine(
        (val) => /[a-zA-Z0-9]/.test(val),
        'Project name must contain at least one letter or number.'
      )
      .optional(),
    issuePrefix: z
      .string()
      .trim()
      .toUpperCase()
      .refine(
        (val) => ISSUE_PREFIX_REGEX.test(val),
        'Issue prefix must be 2-10 uppercase characters starting with a letter (e.g. CORE, API2).'
      )
      .optional(),
    description: optionalNullableText(500, 'Description'),
    repositorySlug: optionalNullableText(120, 'Repository slug'),
    environment: z
      .string()
      .trim()
      .refine(
        (val) => ENV_REGEX.test(val),
        'Environment must be 2-40 characters of letters, numbers, dots, underscores, or hyphens.'
      )
      .optional(),
    healthStatus: z.enum(PROJECT_HEALTH_STATUSES).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.issuePrefix !== undefined ||
      data.description !== undefined ||
      data.repositorySlug !== undefined ||
      data.environment !== undefined ||
      data.healthStatus !== undefined,
    'At least one project field must be provided to update.'
  );

export const addProjectMemberSchema = z.object({
  userId: z.string('User ID is required.').uuid('Invalid user ID format.'),
  role: z.enum(PROJECT_ROLES).optional().default('contributor'),
});

export const updateProjectMemberRoleSchema = z.object({
  role: z.enum(PROJECT_ROLES),
});

export type ProjectParamsInput = z.infer<typeof projectParamsSchema>;
export type ProjectMemberParamsInput = z.infer<typeof projectMemberParamsSchema>;
export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type AddProjectMemberInput = z.infer<typeof addProjectMemberSchema>;
export type UpdateProjectMemberRoleInput = z.infer<typeof updateProjectMemberRoleSchema>;
