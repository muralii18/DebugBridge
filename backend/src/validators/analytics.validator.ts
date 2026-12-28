import { z } from 'zod';

export const ANALYTICS_RANGES = ['15m', '1h', '24h'] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

export const analyticsQuerySchema = z
  .object({
    range: z.enum(ANALYTICS_RANGES).optional().default('1h'),
    projectId: z.string().uuid('Invalid project ID format.').optional(),
  })
  .strict();

export const projectAnalyticsQuerySchema = z
  .object({
    range: z.enum(ANALYTICS_RANGES).optional().default('1h'),
  })
  .strict();

export type AnalyticsQueryInput = z.infer<typeof analyticsQuerySchema>;
export type ProjectAnalyticsQueryInput = z.infer<typeof projectAnalyticsQuerySchema>;
