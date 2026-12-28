import { Router } from 'express';
import { acceptInvitation } from '../controllers/workspaceMember.controller';
import { authenticate } from '../middleware/authenticate';
import { verifyCsrfAndOrigin } from '../middleware/csrf';
import { workspaceRateLimiter } from '../middleware/rateLimit';
import { validateBody } from '../middleware/validateRequest';
import { acceptWorkspaceInvitationSchema } from '../validators/workspaceMember.validator';

const router = Router();

router.use(workspaceRateLimiter);

router.post(
  '/accept',
  authenticate,
  verifyCsrfAndOrigin,
  validateBody(acceptWorkspaceInvitationSchema),
  acceptInvitation
);

export default router;
