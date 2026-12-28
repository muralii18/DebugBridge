import { NextFunction, Request, Response } from 'express';
import { notifyRoomClosed } from '../realtime/socketServer';
import {
  closeDebuggingRoom,
  createDebuggingRoom,
  getActiveBugRoom,
  getDebuggingRoomById,
} from '../services/debuggingRoom.service';
import { listRoomHistory } from '../services/roomHistory.service';
import { AppError } from '../utils/AppError';
import { BugParamsInput } from '../validators/bug.validator';
import {
  ListRoomHistoryQueryInput,
  RoomParamsInput,
} from '../validators/debuggingRoom.validator';

/**
 * POST /api/bugs/:bugId/room
 */
export const createBugRoom = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const result = await createDebuggingRoom(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId
    );

    res.status(201).json({
      status: 'success',
      room: result.room,
      participants: result.participants,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/bugs/:bugId/room
 */
export const getBugRoom = async (
  req: Request<BugParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const result = await getActiveBugRoom(
      req.params.bugId,
      req.workspace.workspaceId,
      req.project.projectId
    );

    res.status(200).json({
      status: 'success',
      room: result.room,
      participants: result.participants,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/rooms/:roomId
 */
export const getRoom = async (
  req: Request<RoomParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const result = await getDebuggingRoomById(
      req.params.roomId,
      req.workspace.workspaceId,
      req.project.projectId
    );

    res.status(200).json({
      status: 'success',
      room: result.room,
      participants: result.participants,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/rooms/:roomId/close
 */
export const closeRoom = async (
  req: Request<RoomParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const room = await closeDebuggingRoom(
      req.params.roomId,
      req.workspace.workspaceId,
      req.project.projectId,
      req.auth.userId,
      req.project.effectiveRole
    );

    notifyRoomClosed(room.id, req.auth.userId);

    res.status(200).json({
      status: 'success',
      room,
      message: 'Debugging room closed successfully.',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/rooms/:roomId/history
 */
export const getRoomHistory = async (
  req: Request<RoomParamsInput>,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth || !req.workspace || !req.project) {
      throw new AppError('Authentication and project context required.', 401);
    }

    const query = req.query as unknown as ListRoomHistoryQueryInput;
    const result = await listRoomHistory(req.params.roomId, {
      limit: query.limit,
      before: query.before,
      after: query.after,
    });

    res.status(200).json({
      status: 'success',
      events: result.events,
      nextBeforeCursor: result.nextBeforeCursor,
      latestCursor: result.latestCursor,
      hasMoreOlder: result.hasMoreOlder,
    });
  } catch (error) {
    next(error);
  }
};
