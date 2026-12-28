import { NextFunction, Request, Response } from 'express';
import { getHealthReport } from '../services/health.service';

/**
 * GET /api/health
 * Returns server health and database connectivity as separate statuses.
 */
export const getHealth = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const report = await getHealthReport();
    res.status(200).json(report);
  } catch (error) {
    next(error);
  }
};
