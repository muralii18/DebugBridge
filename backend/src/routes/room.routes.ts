import { Router } from 'express';
import { closeRoom, getRoom, getRoomHistory } from '../controllers/debuggingRoom.controller';
import { getRoomMessages } from '../controllers/roomChat.controller';
import { authenticate } from '../middleware/authenticate';
import { requireProjectAccess, requireWorkspaceMember } from '../middleware/authorize';
import { verifyCsrfAndOrigin } from '../middleware/csrf';
import { roomRateLimiter } from '../middleware/rateLimit';
import { attachRoomWorkspaceAndProjectContext } from '../middleware/roomContext';
import { validateParams, validateQuery } from '../middleware/validateRequest';
import {
  listRoomHistoryQuerySchema,
  listRoomMessagesQuerySchema,
  roomParamsSchema,
} from '../validators/debuggingRoom.validator';

const router = Router();

router.use(roomRateLimiter);

router.get(
  '/:roomId/history',
  authenticate,
  validateParams(roomParamsSchema),
  validateQuery(listRoomHistoryQuerySchema),
  attachRoomWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  getRoomHistory
);

router.get(
  '/:roomId/messages',
  authenticate,
  validateParams(roomParamsSchema),
  validateQuery(listRoomMessagesQuerySchema),
  attachRoomWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  getRoomMessages
);

router.get(
  '/:roomId',
  authenticate,
  validateParams(roomParamsSchema),
  attachRoomWorkspaceAndProjectContext,
  requireWorkspaceMember(),
  requireProjectAccess(),
  getRoom
);

router.post(
  '/:roomId/close',
  authenticate,
  verifyCsrfAndOrigin,
  validateParams(roomParamsSchema),
  attachRoomWorkspaceAndProjectContext,
  requireWorkspaceMember(['owner', 'admin', 'member']),
  requireProjectAccess(['lead', 'contributor', 'triager']),
  closeRoom
);

export default router;
