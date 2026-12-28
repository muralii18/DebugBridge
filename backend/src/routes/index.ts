import { Router } from 'express';
import authRoutes from './auth.routes';
import bugRoutes from './bug.routes';
import healthRoutes from './health.routes';
import projectBugRoutes from './projectBug.routes';
import projectRoutes from './project.routes';
import roomRoutes from './room.routes';
import workspaceInvitationRoutes from './workspaceInvitation.routes';
import workspaceProjectRoutes from './workspaceProject.routes';
import workspaceRoutes from './workspace.routes';

const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/workspaces/:workspaceId/projects', workspaceProjectRoutes);
router.use('/workspaces', workspaceRoutes);
router.use('/workspace-invitations', workspaceInvitationRoutes);
router.use('/projects/:projectId/bugs', projectBugRoutes);
router.use('/projects', projectRoutes);
router.use('/bugs', bugRoutes);
router.use('/rooms', roomRoutes);

export default router;
