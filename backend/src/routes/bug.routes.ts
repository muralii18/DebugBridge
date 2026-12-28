import { Router } from 'express';
import {
  changeStatus,
  createStep,
  getOne,
  listSteps,
  remove,
  removeStep,
  reorderSteps,
  runReproduction,
  update,
  updateAssignee,
  updateStep,
} from '../controllers/bug.controller';
import {
  addChecklistItem,
  addComment,
  downloadAttachment,
  editChecklistItem,
  editComment,
  listActivity,
  listAttachments,
  listChecklist,
  listComments,
  removeAttachment,
  removeChecklistItem,
  removeComment,
  uploadAttachment,
} from '../controllers/bugCollaboration.controller';
import {
  createBugRoom,
  getBugRoom,
} from '../controllers/debuggingRoom.controller';
import { authenticate } from '../middleware/authenticate';
import { requireProjectAccess, requireWorkspaceMember } from '../middleware/authorize';
import { attachBugWorkspaceAndProjectContext } from '../middleware/bugContext';
import { verifyCsrfAndOrigin } from '../middleware/csrf';
import { bugRateLimiter } from '../middleware/rateLimit';
import { uploadSingleEvidenceMiddleware } from '../middleware/upload';
import { validateBody, validateParams } from '../middleware/validateRequest';
import {
  assignBugSchema,
  bugParamsSchema,
  bugReproductionRunSchema,
  bugStepParamsSchema,
  createReproStepSchema,
  reorderReproStepsSchema,
  updateBugSchema,
  updateBugStatusSchema,
  updateReproStepSchema,
} from '../validators/bug.validator';
import {
  bugAttachmentParamsSchema,
  bugChecklistParamsSchema,
  bugCommentParamsSchema,
  createBugCommentSchema,
  createChecklistItemSchema,
  updateBugCommentSchema,
  updateChecklistItemSchema,
} from '../validators/bugCollaboration.validator';

const router = Router();

router.use(bugRateLimiter);

const BUG_WRITE_PROJECT_ROLES = ['lead', 'contributor', 'triager'] as const;

router.get(
  '/:bugId',
  authenticate,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  getOne
);

router.patch(
  '/:bugId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(updateBugSchema),
  update
);

router.patch(
  '/:bugId/assignee',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(assignBugSchema),
  updateAssignee
);

router.patch(
  '/:bugId/status',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(updateBugStatusSchema),
  changeStatus
);

router.get(
  '/:bugId/reproduction-steps',
  authenticate,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  listSteps
);

router.post(
  '/:bugId/reproduction-steps',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(createReproStepSchema),
  createStep
);

router.put(
  '/:bugId/reproduction-steps/reorder',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(reorderReproStepsSchema),
  reorderSteps
);

router.patch(
  '/:bugId/reproduction-steps/:stepId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugStepParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(updateReproStepSchema),
  updateStep
);

router.delete(
  '/:bugId/reproduction-steps/:stepId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugStepParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  removeStep
);

router.post(
  '/:bugId/reproduction-runs',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(bugReproductionRunSchema),
  runReproduction
);

router.delete(
  '/:bugId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  remove
);

// Comments & discussions
router.get(
  '/:bugId/comments',
  authenticate,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  listComments
);

router.post(
  '/:bugId/comments',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(createBugCommentSchema),
  addComment
);

router.patch(
  '/:bugId/comments/:commentId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugCommentParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(updateBugCommentSchema),
  editComment
);

router.delete(
  '/:bugId/comments/:commentId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugCommentParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  removeComment
);

// Evidence attachments
router.get(
  '/:bugId/attachments',
  authenticate,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  listAttachments
);

router.post(
  '/:bugId/attachments',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  uploadSingleEvidenceMiddleware,
  uploadAttachment
);

router.get(
  '/:bugId/attachments/:attachmentId',
  authenticate,
  validateParams(bugAttachmentParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  downloadAttachment
);

router.delete(
  '/:bugId/attachments/:attachmentId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugAttachmentParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  removeAttachment
);

// Investigation checklist
router.get(
  '/:bugId/checklist',
  authenticate,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  listChecklist
);

router.post(
  '/:bugId/checklist',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(createChecklistItemSchema),
  addChecklistItem
);

router.patch(
  '/:bugId/checklist/:itemId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugChecklistParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  validateBody(updateChecklistItemSchema),
  editChecklistItem
);

router.delete(
  '/:bugId/checklist/:itemId',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugChecklistParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  removeChecklistItem
);

// Activity timeline
router.get(
  '/:bugId/activity',
  authenticate,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  listActivity
);

// Debugging room
router.get(
  '/:bugId/room',
  authenticate,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  getBugRoom
);

router.post(
  '/:bugId/room',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(bugParamsSchema),
  attachBugWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(BUG_WRITE_PROJECT_ROLES),
  createBugRoom
);

export default router;
