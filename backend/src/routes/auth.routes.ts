import { NextFunction, Request, Response, Router } from 'express';
import {
  listSessions,
  login,
  logout,
  logoutAll,
  me,
  refresh,
  register,
  revokeSession,
} from '../controllers/auth.controller';
import { authenticate } from '../middleware/authenticate';
import { verifyCsrfAndOrigin } from '../middleware/csrf';
import {
  loginRateLimiter,
  refreshRateLimiter,
  registerRateLimiter,
  sessionRateLimiter,
} from '../middleware/rateLimit';
import { validateBody, validateParams } from '../middleware/validateRequest';
import {
  loginSchema,
  registerSchema,
  sessionParamsSchema,
} from '../validators/auth.validator';

const router = Router();

const noStoreAuthHeaders = (_req: Request, res: Response, next: NextFunction): void => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  next();
};

router.use(noStoreAuthHeaders);

router.post('/register', registerRateLimiter, validateBody(registerSchema), register);
router.post('/login', loginRateLimiter, validateBody(loginSchema), login);
router.post('/refresh', refreshRateLimiter, verifyCsrfAndOrigin, refresh);

router.post('/logout', sessionRateLimiter, verifyCsrfAndOrigin, logout);
router.post('/logout-all', sessionRateLimiter, verifyCsrfAndOrigin, authenticate, logoutAll);
router.get('/me', sessionRateLimiter, authenticate, me);
router.get('/sessions', sessionRateLimiter, authenticate, listSessions);
router.delete(
  '/sessions/:sessionId',
  sessionRateLimiter,
  verifyCsrfAndOrigin,
  authenticate,
  validateParams(sessionParamsSchema),
  revokeSession
);

export default router;
