import { NextFunction, Request, Response } from 'express';
import {
  addReproStep,
  assignBugReport,
  createBugReport,
  deleteReproStep,
  getBugById,
  listProjectBugs,
  listReproSteps,
  reorderReproSteps,
  softDeleteBugReport,
  updateBugReport,
  updateBugStatus,
  updateReproStep,
} from '../services/bug.service';
import { classifyBugForProject } from '../services/bugClassification.service';
import { executeBugReproductionRun } from '../services/bugReproduction.service';
import { findSimilarBugsInProject } from '../services/bugSimilarity.service';
import { AttachmentStorageProvider } from '../storage/attachmentStorage';
import { AppError } from '../utils/AppError';
import {
  AssignBugInput,
  BugClassificationInput,
  BugParamsInput,
  BugReproductionRunInput,
  BugSimilaritySearchInput,
  BugStepParamsInput,
  CreateBugInput,
  CreateReproStepInput,
  ListBugsQueryInput,
  ReorderReproStepsInput,
  UpdateBugInput,
  UpdateBugStatusInput,
  UpdateReproStepInput,
} from '../validators/bug.validator';
import { ProjectParamsInput } from '../validators/project.validator';

/**
 * POST /api/projects/:projectId/bugs
 */
export const create = async (
  req: Request<ProjectParamsInput, unknown, CreateBugInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const bug = await createBugReport(
      req.project.projectId,
      req.workspace.workspaceId,
      req.auth.userId,
      req.body
    );

    res.status(201).json({
      status: 'success',
      bug,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/projects/:projectId/bugs
 */
export const listByProject = async (
  req: Request<ProjectParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const query = req.query as unknown as ListBugsQueryInput;
    const result = await listProjectBugs(
      req.project.projectId,
      req.workspace.workspaceId,
      query
    );

    res.status(200).json({
      status: 'success',
      bugs: result.bugs,
      pagination: result.pagination,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/bugs/:bugId
 */
export const getOne = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const bug = await getBugById(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId
    );

    res.status(200).json({
      status: 'success',
      bug,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/bugs/:bugId
 */
export const update = async (
  req: Request<BugParamsInput, unknown, UpdateBugInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const bug = await updateBugReport(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.body
    );

    res.status(200).json({
      status: 'success',
      bug,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/bugs/:bugId/assignee
 */
export const updateAssignee = async (
  req: Request<BugParamsInput, unknown, AssignBugInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const bug = await assignBugReport(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.body.assigneeId
    );

    res.status(200).json({
      status: 'success',
      bug,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/bugs/:bugId/status
 */
export const changeStatus = async (
  req: Request<BugParamsInput, unknown, UpdateBugStatusInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const bug = await updateBugStatus(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.body.status
    );

    res.status(200).json({
      status: 'success',
      bug,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/bugs/:bugId/reproduction-steps
 */
export const listSteps = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const steps = await listReproSteps(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId
    );

    res.status(200).json({
      status: 'success',
      steps,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/bugs/:bugId/reproduction-steps
 */
export const createStep = async (
  req: Request<BugParamsInput, unknown, CreateReproStepInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const steps = await addReproStep(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.body
    );

    res.status(201).json({
      status: 'success',
      steps,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/bugs/:bugId/reproduction-steps/:stepId
 */
export const updateStep = async (
  req: Request<BugStepParamsInput, unknown, UpdateReproStepInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const steps = await updateReproStep(
      req.params.bugId,
      req.params.stepId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.body
    );

    res.status(200).json({
      status: 'success',
      steps,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/bugs/:bugId/reproduction-steps/reorder
 */
export const reorderSteps = async (
  req: Request<BugParamsInput, unknown, ReorderReproStepsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const steps = await reorderReproSteps(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.body
    );

    res.status(200).json({
      status: 'success',
      steps,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/bugs/:bugId/reproduction-steps/:stepId
 */
export const removeStep = async (
  req: Request<BugStepParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const steps = await deleteReproStep(
      req.params.bugId,
      req.params.stepId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId
    );

    res.status(200).json({
      status: 'success',
      steps,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/bugs/:bugId
 */
export const remove = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const result = await softDeleteBugReport(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.project.effectiveRole
    );

    res.status(200).json({
      status: 'success',
      deletedBugId: result.deletedBugId,
      issueKey: result.issueKey,
      message: `Bug report ${result.issueKey} deleted successfully.`,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/projects/:projectId/bugs/similarity
 */
export const searchSimilar = async (
  req: Request<ProjectParamsInput, unknown, BugSimilaritySearchInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const result = await findSimilarBugsInProject({
      projectId: req.project.projectId,
      workspaceId: req.workspace.workspaceId,
      input: req.body,
    });

    res.status(200).json({
      status: 'success',
      matches: result.matches,
      evaluatedCandidates: result.evaluatedCandidates,
      totalMatches: result.totalMatches,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/projects/:projectId/bugs/classification
 */
export const classifyBug = async (
  req: Request<ProjectParamsInput, unknown, BugClassificationInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const result = await classifyBugForProject({
      projectId: req.project.projectId,
      workspaceId: req.workspace.workspaceId,
      input: req.body,
    });

    res.status(200).json({
      status: 'success',
      classification: result,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/bugs/:bugId/reproduction-runs
 */
export const runReproduction = async (
  req: Request<BugParamsInput, unknown, BugReproductionRunInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const abortController = new AbortController();
  const handleResponseClose = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  res.on('close', handleResponseClose);

  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const automationConfigProvider = req.app.locals
      ?.automationConfigProvider as
      | (() => ReturnType<typeof import('../automation').getProductionAutomationConfig>)
      | undefined;

    const attachmentStorageProvider = req.app.locals
      ?.attachmentStorageProvider as AttachmentStorageProvider | undefined;

    const run = await executeBugReproductionRun(
      {
        bugId: req.params.bugId,
        projectId: req.project.projectId,
        workspaceId: req.workspace.workspaceId,
        userId: req.auth.userId,
        input: req.body,
        signal: abortController.signal,
      },
      automationConfigProvider || attachmentStorageProvider
        ? {
            getConfig: automationConfigProvider,
            storageProvider: attachmentStorageProvider,
          }
        : undefined
    );

    if (res.writableEnded || abortController.signal.aborted) {
      return;
    }

    res.status(200).json({
      status: 'success',
      run,
    });
  } catch (error) {
    if (res.writableEnded || abortController.signal.aborted) {
      return;
    }
    next(error);
  } finally {
    res.removeListener('close', handleResponseClose);
  }
};
