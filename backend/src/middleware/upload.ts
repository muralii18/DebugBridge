import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { env } from '../config/env';

const getMaxUploadBytes = (): number => {
  const override = Number(process.env.UPLOAD_MAX_BYTES);
  if (Number.isInteger(override) && override > 0) {
    return override;
  }
  return env.upload.maxBytes;
};

/**
 * Multipart single-file upload middleware using bounded memory storage so
 * magic-byte validation runs before anything is persisted to storage or PostgreSQL.
 */
export const uploadSingleEvidenceMiddleware = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const uploader = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: getMaxUploadBytes(),
      files: 1,
    },
  }).single('file');

  uploader(req, res, next);
};
