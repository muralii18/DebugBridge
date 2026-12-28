import { z } from 'zod';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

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

export const workspaceParamsSchema = z.object({
  workspaceId: z.string().uuid('Invalid workspace ID format.'),
});

export const createWorkspaceSchema = z.object({
  name: z
    .string('Workspace name is required.')
    .trim()
    .min(2, 'Workspace name must be at least 2 characters long.')
    .max(80, 'Workspace name must be at most 80 characters long.')
    .refine(
      (val) => /[a-zA-Z0-9]/.test(val),
      'Workspace name must contain at least one letter or number.'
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
  organizationName: z
    .string()
    .trim()
    .max(100, 'Organization name must be at most 100 characters long.')
    .transform((val) => (val.length > 0 ? val : undefined))
    .optional(),
  region: z
    .string()
    .trim()
    .min(2, 'Region must be at least 2 characters long.')
    .max(40, 'Region must be at most 40 characters long.')
    .optional()
    .default('us-east-1'),
});

export const updateWorkspaceSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Workspace name must be at least 2 characters long.')
      .max(80, 'Workspace name must be at most 80 characters long.')
      .refine(
        (val) => /[a-zA-Z0-9]/.test(val),
        'Workspace name must contain at least one letter or number.'
      )
      .optional(),
    description: optionalNullableText(500, 'Description'),
    organizationName: optionalNullableText(100, 'Organization name'),
    region: z
      .string()
      .trim()
      .min(2, 'Region must be at least 2 characters long.')
      .max(40, 'Region must be at most 40 characters long.')
      .optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.organizationName !== undefined ||
      data.region !== undefined,
    'At least one workspace field must be provided to update.'
  );

export type WorkspaceParamsInput = z.infer<typeof workspaceParamsSchema>;
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;
