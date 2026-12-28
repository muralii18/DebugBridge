import { Router } from 'express';
import { getProjectAnalytics } from '../controllers/analytics.controller';
import {
  addMember,
  archive,
  getOne,
  listMembers,
  removeMember,
  update,
  updateMemberRole,
} from '../controllers/project.controller';
import { authenticate } from '../middleware/authenticate';
import { requireProjectAccess, requireWorkspaceMember } from '../middleware/authorize';
import { verifyCsrfAndOrigin } from '../middleware/csrf';
import { attachProjectWorkspaceContext } from '../middleware/projectContext';
import { projectRateLimiter } from '../middleware/rateLimit';
import { validateBody, validateParams, validateQuery } from '../middleware/validateRequest';
import { projectAnalyticsQuerySchema } from '../validators/analytics.validator';
import {
  addProjectMemberSchema,
  projectMemberParamsSchema,
  projectParamsSchema,
  updateProjectMemberRoleSchema,
  updateProjectSchema,
} from '../validators/project.validator';

const router = Router();

router.use(projectRateLimiter);

router.get(
  '/:projectId',
  authenticate,
  validateParams(projectParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  getOne
);

router.get(
  '/:projectId/analytics',
  authenticate,
  validateParams(projectParamsSchema),
  validateQuery(projectAnalyticsQuerySchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  getProjectAnalytics
);

router.patch(
  '/:projectId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(projectParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(['lead']),
  validateBody(updateProjectSchema),
  update
);

router.post(
  '/:projectId/archive',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(projectParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(['lead']),
  archive
);

router.get(
  '/:projectId/members',
  authenticate,
  validateParams(projectParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  listMembers
);

router.post(
  '/:projectId/members',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(projectParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(['lead']),
  validateBody(addProjectMemberSchema),
  addMember
);

router.patch(
  '/:projectId/members/:userId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(projectMemberParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(['lead']),
  validateBody(updateProjectMemberRoleSchema),
  updateMemberRole
);

router.delete(
  '/:projectId/members/:userId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(projectMemberParamsSchema),
  attachProjectWorkspaceContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(['lead']),
  removeMember
);

export default router;
