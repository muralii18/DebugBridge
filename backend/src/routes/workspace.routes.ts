import { Router } from 'express';
import { getWorkspaceAnalytics } from '../controllers/analytics.controller';
import {
  archive,
  create,
  getOne,
  list,
  update,
} from '../controllers/workspace.controller';
import {
  inviteMember,
  listInvitations,
  listMembers,
  removeMember,
  revokeInvitation,
  updateMemberRole,
} from '../controllers/workspaceMember.controller';
import { authenticate } from '../middleware/authenticate';
import { requireWorkspaceMember } from '../middleware/authorize';
import { verifyCsrfAndOrigin } from '../middleware/csrf';
import { workspaceRateLimiter } from '../middleware/rateLimit';
import { validateBody, validateParams, validateQuery } from '../middleware/validateRequest';
import { analyticsQuerySchema } from '../validators/analytics.validator';
import {
  createWorkspaceSchema,
  updateWorkspaceSchema,
  workspaceParamsSchema,
} from '../validators/workspace.validator';
import {
  createWorkspaceInvitationSchema,
  updateWorkspaceMemberRoleSchema,
  workspaceInvitationParamsSchema,
  workspaceMemberParamsSchema,
} from '../validators/workspaceMember.validator';

const router = Router();

router.use(workspaceRateLimiter);

router.post(
  '/',
  authenticate,
  verifyCsrfAndOrigin,
  validateBody(createWorkspaceSchema),
  create
);

router.get('/', authenticate, list);

router.get(
  '/:workspaceId',
  authenticate,
  validateParams(workspaceParamsSchema),
  requireWorkspaceMember(),
  getOne
);

router.get(
  '/:workspaceId/analytics',
  authenticate,
  validateParams(workspaceParamsSchema),
  validateQuery(analyticsQuerySchema),
  requireWorkspaceMember(),
  getWorkspaceAnalytics
);

router.get(
  '/:workspaceId/members',
  authenticate,
  validateParams(workspaceParamsSchema),
  requireWorkspaceMember(),
  listMembers
);

router.patch(
  '/:workspaceId/members/:userId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(workspaceMemberParamsSchema),
  requireWorkspaceMember(['owner', 'admin']),
  validateBody(updateWorkspaceMemberRoleSchema),
  updateMemberRole
);

router.delete(
  '/:workspaceId/members/:userId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(workspaceMemberParamsSchema),
  requireWorkspaceMember(['owner', 'admin']),
  removeMember
);

router.post(
  '/:workspaceId/invitations',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(workspaceParamsSchema),
  requireWorkspaceMember(['owner', 'admin']),
  validateBody(createWorkspaceInvitationSchema),
  inviteMember
);

router.get(
  '/:workspaceId/invitations',
  authenticate,
  validateParams(workspaceParamsSchema),
  requireWorkspaceMember(['owner', 'admin']),
  listInvitations
);

router.delete(
  '/:workspaceId/invitations/:invitationId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(workspaceInvitationParamsSchema),
  requireWorkspaceMember(['owner', 'admin']),
  revokeInvitation
);

router.patch(
  '/:workspaceId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(workspaceParamsSchema),
  requireWorkspaceMember(['owner', 'admin']),
  validateBody(updateWorkspaceSchema),
  update
);

router.post(
  '/:workspaceId/archive',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(workspaceParamsSchema),
  requireWorkspaceMember(['owner']),
  archive
);

export default router;
