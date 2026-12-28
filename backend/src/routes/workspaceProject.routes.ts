import { Router } from 'express';
import { create, listByWorkspace } from '../controllers/project.controller';
import { authenticate } from '../middleware/authenticate';
import { requireWorkspaceMember } from '../middleware/authorize';
import { verifyCsrfAndOrigin } from '../middleware/csrf';
import { projectRateLimiter } from '../middleware/rateLimit';
import { validateBody, validateParams } from '../middleware/validateRequest';
import { createProjectSchema } from '../validators/project.validator';
import { workspaceParamsSchema } from '../validators/workspace.validator';

const router = Router({ mergeParams: true });

router.use(projectRateLimiter);

router.post(
  '/',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(workspaceParamsSchema),
  requireWorkspaceMember(['owner', 'admin']),
  validateBody(createProjectSchema),
  create
);

router.get(
  '/',
  authenticate,
  validateParams(workspaceParamsSchema),
  requireWorkspaceMember(),
  listByWorkspace
);

export default router;
