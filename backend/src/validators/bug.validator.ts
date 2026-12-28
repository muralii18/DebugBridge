import { z } from 'zod';
import {
  automationExecutionOptionsSchema,
  automationStepSchema,
} from '../automation/stepValidator';

export const BUG_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type BugSeverity = (typeof BUG_SEVERITIES)[number];

export const BUG_PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;
export type BugPriority = (typeof BUG_PRIORITIES)[number];

export const BUG_STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
export type BugStatus = (typeof BUG_STATUSES)[number];

const optionalText = (maxLen: number, label: string) =>
  z
    .string()
    .trim()
    .transform((val) => (val.length > 0 ? val : undefined))
    .optional()
    .refine(
      (val) => val === undefined || val.length <= maxLen,
      `${label} must be at most ${maxLen} characters long.`
    );

const optionalNullableText = (maxLen: number, label: string) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : null;
    })
    .refine(
      (val) => val === undefined || val === null || val.length <= maxLen,
      `${label} must be at most ${maxLen} characters long.`
    );

export const bugParamsSchema = z.object({
  bugId: z.string().uuid('Invalid bug ID format.'),
});

export const bugStepParamsSchema = z.object({
  bugId: z.string().uuid('Invalid bug ID format.'),
  stepId: z.string().uuid('Invalid reproduction step ID format.'),
});

const initialReproStepSchema = z.object({
  instruction: z
    .string('Reproduction step instruction is required.')
    .trim()
    .min(1, 'Reproduction step instruction cannot be empty.')
    .max(1000, 'Reproduction step instruction must be at most 1000 characters long.'),
  expectedResult: optionalText(1000, 'Step expected result'),
  actualResult: optionalText(1000, 'Step actual result'),
});

export const createBugSchema = z.object({
  title: z
    .string('Bug title is required.')
    .trim()
    .min(3, 'Bug title must be at least 3 characters long.')
    .max(200, 'Bug title must be at most 200 characters long.'),
  description: optionalText(5000, 'Description'),
  severity: z.enum(BUG_SEVERITIES).optional().default('medium'),
  priority: z.enum(BUG_PRIORITIES).optional().default('medium'),
  expectedResult: optionalText(2000, 'Expected result'),
  actualResult: optionalText(2000, 'Actual result'),
  environment: optionalText(200, 'Environment'),
  moduleName: optionalText(120, 'Module name'),
  reproductionSteps: z
    .array(initialReproStepSchema)
    .max(50, 'At most 50 reproduction steps can be included at creation.')
    .optional()
    .default([]),
});

export const listBugsQuerySchema = z.object({
  page: z.coerce
    .number()
    .int('Page must be a whole number.')
    .min(1, 'Page must be at least 1.')
    .optional()
    .default(1),
  limit: z.coerce
    .number()
    .int('Limit must be a whole number.')
    .min(1, 'Limit must be at least 1.')
    .max(100, 'Limit must be at most 100.')
    .optional()
    .default(20),
  status: z.enum(BUG_STATUSES).optional(),
  severity: z.enum(BUG_SEVERITIES).optional(),
  priority: z.enum(BUG_PRIORITIES).optional(),
  search: z
    .string()
    .trim()
    .max(120, 'Search query must be at most 120 characters long.')
    .transform((val) => (val.length > 0 ? val : undefined))
    .optional(),
  assigneeId: z
    .string()
    .trim()
    .transform((val) => (val.length > 0 ? val : undefined))
    .optional()
    .refine(
      (val) =>
        val === undefined ||
        val === 'unassigned' ||
        z.string().uuid().safeParse(val).success,
      'assigneeId must be a valid UUID or "unassigned".'
    ),
});

export const updateBugSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(3, 'Bug title must be at least 3 characters long.')
      .max(200, 'Bug title must be at most 200 characters long.')
      .optional(),
    description: optionalNullableText(5000, 'Description'),
    severity: z.enum(BUG_SEVERITIES).optional(),
    priority: z.enum(BUG_PRIORITIES).optional(),
    expectedResult: optionalNullableText(2000, 'Expected result'),
    actualResult: optionalNullableText(2000, 'Actual result'),
    environment: optionalNullableText(200, 'Environment'),
    moduleName: optionalNullableText(120, 'Module name'),
  })
  .strict()
  .refine(
    (data) =>
      data.title !== undefined ||
      data.description !== undefined ||
      data.severity !== undefined ||
      data.priority !== undefined ||
      data.expectedResult !== undefined ||
      data.actualResult !== undefined ||
      data.environment !== undefined ||
      data.moduleName !== undefined,
    'At least one editable bug field must be provided to update.'
  );

export const assignBugSchema = z.object({
  assigneeId: z
    .union([z.string().uuid('Invalid assignee user ID format.'), z.null()]),
});

export const updateBugStatusSchema = z.object({
  status: z.enum(BUG_STATUSES),
});

export const createReproStepSchema = z.object({
  instruction: z
    .string('Reproduction step instruction is required.')
    .trim()
    .min(1, 'Reproduction step instruction cannot be empty.')
    .max(1000, 'Reproduction step instruction must be at most 1000 characters long.'),
  expectedResult: optionalText(1000, 'Expected result'),
  actualResult: optionalText(1000, 'Actual result'),
  stepOrder: z.coerce
    .number()
    .int('Step order must be an integer.')
    .min(1, 'Step order must be at least 1.')
    .optional(),
});

export const updateReproStepSchema = z
  .object({
    instruction: z
      .string()
      .trim()
      .min(1, 'Reproduction step instruction cannot be empty.')
      .max(1000, 'Reproduction step instruction must be at most 1000 characters long.')
      .optional(),
    expectedResult: optionalNullableText(1000, 'Expected result'),
    actualResult: optionalNullableText(1000, 'Actual result'),
    stepOrder: z.coerce
      .number()
      .int('Step order must be an integer.')
      .min(1, 'Step order must be at least 1.')
      .optional(),
  })
  .refine(
    (data) =>
      data.instruction !== undefined ||
      data.expectedResult !== undefined ||
      data.actualResult !== undefined ||
      data.stepOrder !== undefined,
    'At least one reproduction step field must be provided to update.'
  );

export const reorderReproStepsSchema = z.object({
  stepIds: z
    .array(z.string().uuid('Invalid reproduction step ID format.'))
    .min(1, 'At least one step ID is required for reordering.'),
});

export const bugSimilaritySearchSchema = z
  .object({
    title: optionalText(200, 'Bug title'),
    description: optionalText(5000, 'Description'),
    expectedResult: optionalText(2000, 'Expected result'),
    actualResult: optionalText(2000, 'Actual result'),
    moduleName: optionalText(120, 'Module name'),
    excludeBugId: z
      .string()
      .uuid('Invalid excludeBugId format.')
      .optional(),
    topK: z.coerce
      .number()
      .int('topK must be an integer.')
      .min(1, 'topK must be at least 1.')
      .max(20, 'topK cannot exceed 20.')
      .optional()
      .default(5),
    minSimilarity: z.coerce
      .number()
      .min(0, 'minSimilarity must be at least 0.')
      .max(1, 'minSimilarity cannot exceed 1.')
      .optional()
      .default(0),
  })
  .strict()
  .refine(
    (data) => {
      const combined = [
        data.title ?? '',
        data.description ?? '',
        data.expectedResult ?? '',
        data.actualResult ?? '',
        data.moduleName ?? '',
      ]
        .join(' ')
        .trim();
      return combined.length >= 3;
    },
    'Provide at least 3 characters of bug title or description text for similarity search.'
  );

export const BUG_CLASSIFICATION_CATEGORIES = [
  'authentication_authorization',
  'api_backend_errors',
  'database_issues',
  'ui_frontend_issues',
  'performance_issues',
  'security_issues',
  'file_upload_storage',
  'realtime_communication',
  'other_unclassified',
] as const;

export type BugClassificationCategory = (typeof BUG_CLASSIFICATION_CATEGORIES)[number];

export const bugClassificationSchema = z
  .object({
    title: z
      .string({ error: 'Bug title is required.' })
      .trim()
      .min(1, 'Bug title cannot be empty.')
      .max(500, 'Bug title must be at most 500 characters long.'),
    description: z
      .string({ error: 'Bug description is required.' })
      .trim()
      .min(1, 'Bug description cannot be empty.')
      .max(10000, 'Bug description must be at most 10000 characters long.'),
    expected_result: optionalText(10000, 'Expected result'),
    actual_result: optionalText(10000, 'Actual result'),
    top_k: z
      .number({ error: 'top_k must be an integer.' })
      .int('top_k must be an integer.')
      .min(1, 'top_k must be at least 1.')
      .max(BUG_CLASSIFICATION_CATEGORIES.length, `top_k cannot exceed ${BUG_CLASSIFICATION_CATEGORIES.length}.`)
      .optional()
      .default(3),
  })
  .strict();

export const bugReproductionRunSchema = z
  .object({
    targetUrl: z
      .string({ error: 'targetUrl is required.' })
      .trim()
      .min(1, 'targetUrl cannot be empty.')
      .max(2048, 'targetUrl must be at most 2048 characters long.'),
    steps: z
      .array(automationStepSchema, {
        error: 'steps must be an array of valid browser actions.',
      })
      .min(1, 'At least one reproduction step is required.')
      .max(25, 'Reproduction run cannot exceed 25 steps.'),
    options: automationExecutionOptionsSchema,
  })
  .strict();

export type BugParamsInput = z.infer<typeof bugParamsSchema>;
export type BugStepParamsInput = z.infer<typeof bugStepParamsSchema>;
export type CreateBugInput = z.infer<typeof createBugSchema>;
export type ListBugsQueryInput = z.infer<typeof listBugsQuerySchema>;
export type UpdateBugInput = z.infer<typeof updateBugSchema>;
export type AssignBugInput = z.infer<typeof assignBugSchema>;
export type UpdateBugStatusInput = z.infer<typeof updateBugStatusSchema>;
export type CreateReproStepInput = z.infer<typeof createReproStepSchema>;
export type UpdateReproStepInput = z.infer<typeof updateReproStepSchema>;
export type ReorderReproStepsInput = z.infer<typeof reorderReproStepsSchema>;
export type BugSimilaritySearchInput = z.infer<typeof bugSimilaritySearchSchema>;
export type BugClassificationInput = z.infer<typeof bugClassificationSchema>;
export type BugReproductionRunInput = z.infer<typeof bugReproductionRunSchema>;
