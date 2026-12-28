import { NextFunction, Request, Response } from 'express';
import {
  archiveWorkspace,
  createWorkspace,
  getWorkspaceById,
  listUserWorkspaces,
  updateWorkspace,
} from '../services/workspace.service';
import { AppError } from '../utils/AppError';
import {
  CreateWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceParamsInput,
} from '../validators/workspace.validator';

/**
 * POST /api/workspaces
 */
export const create = async (
  req: Request<unknown, unknown, CreateWorkspaceInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const workspace = await createWorkspace(req.auth.userId, req.body);

    res.status(201).json({
      status: 'success',
      workspace,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/workspaces
 */
export const list = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const workspaces = await listUserWorkspaces(req.auth.userId);

    res.status(200).json({
      status: 'success',
      workspaces,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/workspaces/:workspaceId
 */
export const getOne = async (
  req: Request<WorkspaceParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const workspace = await getWorkspaceById(req.params.workspaceId, req.auth.userId);

    res.status(200).json({
      status: 'success',
      workspace,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/workspaces/:workspaceId
 */
export const update = async (
  req: Request<WorkspaceParamsInput, unknown, UpdateWorkspaceInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const workspace = await updateWorkspace(
      req.params.workspaceId,
      req.auth.userId,
      req.body
    );

    res.status(200).json({
      status: 'success',
      workspace,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/workspaces/:workspaceId/archive
 */
export const archive = async (
  req: Request<WorkspaceParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const archivedWorkspace = await archiveWorkspace(req.params.workspaceId);

    res.status(200).json({
      status: 'success',
      archivedWorkspace,
      message: 'Workspace archived successfully.',
    });
  } catch (error) {
    next(error);
  }
};
