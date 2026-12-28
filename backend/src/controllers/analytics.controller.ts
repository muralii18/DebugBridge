import { NextFunction, Request, Response } from 'express';
import { getWorkspaceOrProjectAnalytics } from '../services/analyticsQuery.service';
import { AppError } from '../utils/AppError';
import {
  AnalyticsQueryInput,
  ProjectAnalyticsQueryInput,
} from '../validators/analytics.validator';
import { ProjectParamsInput } from '../validators/project.validator';
import { WorkspaceParamsInput } from '../validators/workspace.validator';

export const getWorkspaceAnalytics = async (
  req: Request<WorkspaceParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace) {
      throw new AppError('Authentication and workspace context required.', 401);
    }

    const query = req.query as unknown as AnalyticsQueryInput;
    const analytics = await getWorkspaceOrProjectAnalytics({
      workspaceId: req.workspace.workspaceId,
      projectId: query.projectId ?? null,
      range: query.range ?? '1h',
    });

    res.status(200).json({
      status: 'success',
      analytics,
    });
  } catch (error) {
    next(error);
  }
};

export const getProjectAnalytics = async (
  req: Request<ProjectParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const query = req.query as unknown as ProjectAnalyticsQueryInput;
    const analytics = await getWorkspaceOrProjectAnalytics({
      workspaceId: req.workspace.workspaceId,
      projectId: req.project.projectId,
      range: query.range ?? '1h',
    });

    res.status(200).json({
      status: 'success',
      analytics,
    });
  } catch (error) {
    next(error);
  }
};
