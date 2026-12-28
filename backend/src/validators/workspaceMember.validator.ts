import { z } from 'zod';
import { WORKSPACE_ROLES } from '../middleware/authorize';

export const INVITATION_ROLES = ['admin', 'member', 'viewer'] as const;
export type InvitationRole = (typeof INVITATION_ROLES)[number];

export const workspaceMemberParamsSchema = z.object({
  workspaceId: z.string().uuid('Invalid workspace ID format.'),
  userId: z.string().uuid('Invalid user ID format.'),
});

export const workspaceInvitationParamsSchema = z.object({
  workspaceId: z.string().uuid('Invalid workspace ID format.'),
  invitationId: z.string().uuid('Invalid invitation ID format.'),
});

export const createWorkspaceInvitationSchema = z.object({
  email: z
    .string('Email is required.')
    .trim()
    .toLowerCase()
    .min(1, 'Email is required.')
    .max(254, 'Email must be at most 254 characters.')
    .email('Please provide a valid email address.'),
  role: z.enum(INVITATION_ROLES).optional().default('member'),
});

export const acceptWorkspaceInvitationSchema = z.object({
  token: z
    .string('Invitation token is required.')
    .trim()
    .min(16, 'Invalid invitation token.')
    .max(256, 'Invalid invitation token.'),
});

export const updateWorkspaceMemberRoleSchema = z.object({
  role: z.enum(WORKSPACE_ROLES),
});

export type WorkspaceMemberParamsInput = z.infer<typeof workspaceMemberParamsSchema>;
export type WorkspaceInvitationParamsInput = z.infer<
  typeof workspaceInvitationParamsSchema
>;
export type CreateWorkspaceInvitationInput = z.infer<
  typeof createWorkspaceInvitationSchema
>;
export type AcceptWorkspaceInvitationInput = z.infer<
  typeof acceptWorkspaceInvitationSchema
>;
export type UpdateWorkspaceMemberRoleInput = z.infer<
  typeof updateWorkspaceMemberRoleSchema
>;
