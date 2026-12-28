import { z } from 'zod';

export const bugCommentParamsSchema = z.object({
  bugId: z.string().uuid('Invalid bug ID format.'),
  commentId: z.string().uuid('Invalid comment ID format.'),
});

export const bugAttachmentParamsSchema = z.object({
  bugId: z.string().uuid('Invalid bug ID format.'),
  attachmentId: z.string().uuid('Invalid attachment ID format.'),
});

export const bugChecklistParamsSchema = z.object({
  bugId: z.string().uuid('Invalid bug ID format.'),
  itemId: z.string().uuid('Invalid checklist item ID format.'),
});

export const createBugCommentSchema = z.object({
  body: z
    .string('Comment content is required.')
    .trim()
    .min(1, 'Comment content cannot be empty.')
    .max(5000, 'Comment must be at most 5000 characters long.'),
  parentCommentId: z
    .string()
    .uuid('Invalid parent comment ID format.')
    .optional(),
});

export const updateBugCommentSchema = z.object({
  body: z
    .string('Comment content is required.')
    .trim()
    .min(1, 'Comment content cannot be empty.')
    .max(5000, 'Comment must be at most 5000 characters long.'),
});

export const createChecklistItemSchema = z.object({
  title: z
    .string('Checklist item description is required.')
    .trim()
    .min(1, 'Checklist item description cannot be empty.')
    .max(300, 'Checklist item must be at most 300 characters long.'),
});

export const updateChecklistItemSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Checklist item description cannot be empty.')
      .max(300, 'Checklist item must be at most 300 characters long.')
      .optional(),
    isCompleted: z.boolean().optional(),
  })
  .refine(
    (data) => data.title !== undefined || data.isCompleted !== undefined,
    'Provide title and/or isCompleted to update checklist item.'
  );

export type BugCommentParamsInput = z.infer<typeof bugCommentParamsSchema>;
export type BugAttachmentParamsInput = z.infer<typeof bugAttachmentParamsSchema>;
export type BugChecklistParamsInput = z.infer<typeof bugChecklistParamsSchema>;
export type CreateBugCommentInput = z.infer<typeof createBugCommentSchema>;
export type UpdateBugCommentInput = z.infer<typeof updateBugCommentSchema>;
export type CreateChecklistItemInput = z.infer<typeof createChecklistItemSchema>;
export type UpdateChecklistItemInput = z.infer<typeof updateChecklistItemSchema>;
