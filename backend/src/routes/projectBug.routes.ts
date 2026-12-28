import { Router } from 'express';
import {
  classifyBug,
  create,
  listByProject,
  searchSimilar,
} from '../controllers/bug.controller';
import { authenticate } from '../middleware/authenticate';
import { requireProjectAccess, requireWorkspaceMember } from '../middleware/authorize';
import { verifyCsrfAndOrigin } from '../middleware/csrf';
import { attachProjectWorkspaceContext } from '../middleware/projectContext';
import { bugRateLimiter } from '../middleware/rateLimit';
import { validateBody, validateParams, validateQuery } from '../middleware/validateRequest';
import {
  bugClassificationSchema,
  bugSimilaritySearchSchema,
  createBugSchema,
  listBugsQuerySchema,
} from '../validators/bug.validator';
import { projectParamsSchema } from '../validators/project.validator';

const router = Router({ mergeParams: true });

router.use(bugRateLimiter);

router.post(
  '/similarity',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(projectParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  validateBody(bugSimilaritySearchSchema),
  searchSimilar
);

router.post(
  '/classification',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(projectParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  validateBody(bugClassificationSchema),
  classifyBug
);

router.post(
  '/',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(projectParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(['lead', 'contributor', 'triager']),
  validateBody(createBugSchema),
  create
);

router.get(
  '/',
  authenticate,
  validateParams(projectParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  validateQuery(listBugsQuerySchema),
  listByProject
);

export default router;
