import { NextFunction, Request, Response } from 'express';
import {
  addProjectMember,
  archiveProject,
  createProject,
  getProjectById,
  listActiveWorkspaceMembers,
  listProjectMembers,
  listWorkspaceProjects,
  removeProjectMember,
  updateProject,
  updateProjectMemberRole,
} from '../services/project.service';
import { AppError } from '../utils/AppError';
import {
  AddProjectMemberInput,
  CreateProjectInput,
  ProjectMemberParamsInput,
  ProjectParamsInput,
  UpdateProjectInput,
  UpdateProjectMemberRoleInput,
} from '../validators/project.validator';
import { WorkspaceParamsInput } from '../validators/workspace.validator';

/**
 * POST /api/workspaces/:workspaceId/projects
 */
export const create = async (
  req: Request<WorkspaceParamsInput, unknown, CreateProjectInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const project = await createProject(
      req.workspace.workspaceId,
      req.auth.userId,
      req.workspace.role,
      req.body
    );

    res.status(201).json({
      status: 'success',
      project,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/workspaces/:workspaceId/projects
 */
export const listByWorkspace = async (
  req: Request<WorkspaceParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const projects = await listWorkspaceProjects(
      req.workspace.workspaceId,
      req.auth.userId,
      req.workspace.role
    );

    res.status(200).json({
      status: 'success',
      projects,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/workspaces/:workspaceId/members
 */
export const listWorkspaceMembers = async (
  req: Request<WorkspaceParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const members = await listActiveWorkspaceMembers(req.workspace.workspaceId);

    res.status(200).json({
      status: 'success',
      members,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/projects/:projectId
 */
export const getOne = async (
  req: Request<ProjectParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const project = await getProjectById(
      req.project.projectId,
      req.workspace.workspaceId,
      req.auth.userId,
      req.workspace.role,
      req.project.effectiveRole
    );

    res.status(200).json({
      status: 'success',
      project,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/projects/:projectId
 */
export const update = async (
  req: Request<ProjectParamsInput, unknown, UpdateProjectInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const project = await updateProject(
      req.project.projectId,
      req.workspace.workspaceId,
      req.auth.userId,
      req.workspace.role,
      req.project.effectiveRole,
      req.body
    );

    res.status(200).json({
      status: 'success',
      project,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/projects/:projectId/archive
 */
export const archive = async (
  req: Request<ProjectParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const archivedProject = await archiveProject(
      req.project.projectId,
      req.workspace.workspaceId
    );

    res.status(200).json({
      status: 'success',
      archivedProject,
      message: 'Project archived successfully.',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/projects/:projectId/members
 */
export const listMembers = async (
  req: Request<ProjectParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const members = await listProjectMembers(
      req.project.projectId,
      req.workspace.workspaceId
    );

    res.status(200).json({
      status: 'success',
      members,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/projects/:projectId/members
 */
export const addMember = async (
  req: Request<ProjectParamsInput, unknown, AddProjectMemberInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const member = await addProjectMember(
      req.project.projectId,
      req.workspace.workspaceId,
      req.body
    );

    res.status(201).json({
      status: 'success',
      member,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/projects/:projectId/members/:userId
 */
export const updateMemberRole = async (
  req: Request<ProjectMemberParamsInput, unknown, UpdateProjectMemberRoleInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const member = await updateProjectMemberRole(
      req.project.projectId,
      req.workspace.workspaceId,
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
 * DELETE /api/projects/:projectId/members/:userId
 */
export const removeMember = async (
  req: Request<ProjectMemberParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const result = await removeProjectMember(
      req.project.projectId,
      req.workspace.workspaceId,
      req.params.userId
    );

    res.status(200).json({
      status: 'success',
      removedUserId: result.removedUserId,
      message: 'Project member removed successfully.',
    });
  } catch (error) {
    next(error);
  }
};
