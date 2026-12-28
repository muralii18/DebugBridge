import { NextFunction, Request, Response } from 'express';
import { listRoomMessages } from '../services/roomChat.service';
import { AppError } from '../utils/AppError';
import { ListRoomMessagesQueryInput } from '../validators/debuggingRoom.validator';

export const getRoomMessages = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.auth) {
      throw new AppError('Authentication required.', 401);
    }

    const query = req.query as unknown as ListRoomMessagesQueryInput;
    const result = await listRoomMessages(req.params.roomId, {
      limit: query.limit,
      before: query.before,
      after: query.after,
    });

    res.status(200).json({
      status: 'success',
      messages: result.messages,
      nextBeforeCursor: result.nextBeforeCursor,
      latestCursor: result.latestCursor,
      hasMoreOlder: result.hasMoreOlder,
    });
  } catch (err) {
    next(err);
  }
};
