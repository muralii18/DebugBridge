import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';

/**
 * Handles requests to undefined API routes.
 */
export const notFoundHandler = (req: Request, _res: Response, next: NextFunction): void => {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
};

/**
 * Centralized Express error handler returning structured JSON error payloads.
 */
export const errorHandler = (
  err: Error | AppError,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  if (err instanceof multer.MulterError) {
    const statusCode = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Uploaded file exceeds the maximum allowed size limit.'
        : `Upload error: ${err.message}`;

    res.status(statusCode).json({
      status: 'error',
      statusCode,
      message,
    });
    return;
  }

  const bodyParserError = err as { type?: string; status?: number };
  if (bodyParserError.type === 'entity.parse.failed') {
    res.status(400).json({
      status: 'error',
      statusCode: 400,
      message: 'Malformed JSON request payload.',
    });
    return;
  }

  if (bodyParserError.type === 'entity.too.large' || bodyParserError.status === 413) {
    res.status(413).json({
      status: 'error',
      statusCode: 413,
      message: 'Request payload exceeds maximum allowed size.',
    });
    return;
  }

  const statusCode = err instanceof AppError ? err.statusCode : 500;
  const message =
    err instanceof AppError || env.nodeEnv !== 'production'
      ? err.message
      : 'Internal server error';

  if (statusCode >= 500) {
    console.error('[Server Error]', err.message);
  }

  res.status(statusCode).json({
    status: 'error',
    statusCode,
    message,
    ...(err instanceof AppError && err.details ? { errors: err.details } : {}),
    ...(env.nodeEnv === 'development' && err.stack ? { stack: err.stack } : {}),
  });
};
