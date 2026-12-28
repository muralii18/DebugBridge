import { NextFunction, Request, Response } from 'express';
import {
  acceptWorkspaceInvitation,
  createWorkspaceInvitation,
  listPendingWorkspaceInvitations,
  listWorkspaceMembersDetailed,
  removeWorkspaceMember,
  revokeWorkspaceInvitation,
  updateWorkspaceMemberRole,
} from '../services/workspaceMember.service';
import { AppError } from '../utils/AppError';
import { WorkspaceParamsInput } from '../validators/workspace.validator';
import {
  AcceptWorkspaceInvitationInput,
  CreateWorkspaceInvitationInput,
  UpdateWorkspaceMemberRoleInput,
  WorkspaceInvitationParamsInput,
  WorkspaceMemberParamsInput,
} from '../validators/workspaceMember.validator';

/**
 * GET /api/workspaces/:workspaceId/members
 */
export const listMembers = async (
  req: Request<WorkspaceParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const members = await listWorkspaceMembersDetailed(req.workspace.workspaceId);

    res.status(200).json({
      status: 'success',
      members,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/workspaces/:workspaceId/invitations
 */
export const inviteMember = async (
  req: Request<WorkspaceParamsInput, unknown, CreateWorkspaceInvitationInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const result = await createWorkspaceInvitation(
      req.workspace.workspaceId,
      req.auth.userId,
      req.body
    );

    res.status(201).json({
      status: 'success',
      invitation: result.invitation,
      delivery: result.delivery,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/workspaces/:workspaceId/invitations
 */
export const listInvitations = async (
  req: Request<WorkspaceParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const invitations = await listPendingWorkspaceInvitations(
      req.workspace.workspaceId
    );

    res.status(200).json({
      status: 'success',
      invitations,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/workspaces/:workspaceId/invitations/:invitationId
 */
export const revokeInvitation = async (
  req: Request<WorkspaceInvitationParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const result = await revokeWorkspaceInvitation(
      req.workspace.workspaceId,
      req.params.invitationId
    );

    res.status(200).json({
      status: 'success',
      revokedInvitationId: result.revokedInvitationId,
      message: 'Workspace invitation revoked successfully.',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/workspace-invitations/accept
 */
export const acceptInvitation = async (
  req: Request<unknown, unknown, AcceptWorkspaceInvitationInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const result = await acceptWorkspaceInvitation(
      req.auth.userId,
      req.body.token
    );

    res.status(200).json({
      status: 'success',
      workspace: result.workspace,
      member: result.member,
      message: `Joined ${result.workspace.name} as ${result.workspace.role}.`,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/workspaces/:workspaceId/members/:userId
 */
export const updateMemberRole = async (
  req: Request<WorkspaceMemberParamsInput, unknown, UpdateWorkspaceMemberRoleInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const member = await updateWorkspaceMemberRole(
      req.workspace.workspaceId,
      req.workspace.role,
      req.params.userId,
      req.body
    );

    res.status(200).json({
      status: 'success',
      member,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/workspaces/:workspaceId/members/:userId
 */
export const removeMember = async (
  req: Request<WorkspaceMemberParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const result = await removeWorkspaceMember(
      req.workspace.workspaceId,
      req.workspace.role,
      req.params.userId
    );

    res.status(200).json({
      status: 'success',
      removedUserId: result.removedUserId,
      message: 'Workspace member removed successfully.',
    });
  } catch (error) {
    next(error);
  }
};
