import { NextFunction, Request, Response } from 'express';
import { ZodSchema } from 'zod';
import { AppError } from '../utils/AppError';

const formatZodError = (
  schema: ZodSchema<unknown>,
  data: unknown,
  fallbackField: string
): { success: true; data: unknown } | { success: false; error: AppError } => {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.length > 0 ? issue.path.join('.') : fallbackField,
      message: issue.message,
    }));
    return {
      success: false,
      error: new AppError('Validation failed.', 400, true, details),
    };
  }
  return { success: true, data: result.data };
};

/**
 * Express middleware that validates req.body against a Zod schema and normalizes validated fields.
 */
export const validateBody = <T>(schema: ZodSchema<T>) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = formatZodError(schema, req.body, 'body');
    if (!parsed.success) {
      next(parsed.error);
      return;
    }

    req.body = parsed.data as T;
    next();
  };
};

/**
 * Express middleware that validates req.params against a Zod schema.
 */
export const validateParams = <T>(schema: ZodSchema<T>) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = formatZodError(schema, req.params, 'params');
    if (!parsed.success) {
      next(parsed.error);
      return;
    }

    req.params = parsed.data as unknown as Request['params'];
    next();
  };
};

/**
 * Express middleware that validates req.query against a Zod schema.
 */
export const validateQuery = <T>(schema: ZodSchema<T>) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const parsed = formatZodError(schema, req.query, 'query');
    if (!parsed.success) {
      next(parsed.error);
      return;
    }

    req.query = parsed.data as unknown as Request['query'];
    next();
  };
};
