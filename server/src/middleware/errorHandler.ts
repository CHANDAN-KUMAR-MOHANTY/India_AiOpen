import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { HttpError } from '../types/index.js';

/**
 * Centralized JSON error handler.
 * Handles Zod validation errors, PostgreSQL constraint errors, and HttpErrors cleanly.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Validation failed',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return;
  }

  const pgErr = err as { code?: string; detail?: string; constraint?: string };
  if (pgErr?.code === '23505') {
    res.status(409).json({
      error: 'Duplicate record violates a uniqueness constraint.',
      code: 'CONFLICT',
    });
    return;
  }
  if (pgErr?.code === '23514') {
    res.status(400).json({
      error: 'Data violates a database CHECK constraint.',
      code: 'CHECK_VIOLATION',
    });
    return;
  }
  if (pgErr?.code === '23503') {
    res.status(400).json({
      error: 'Referenced record does not exist.',
      code: 'FK_VIOLATION',
    });
    return;
  }

  const httpErr = err as Partial<HttpError>;
  const status = typeof httpErr?.statusCode === 'number' ? httpErr.statusCode : 500;
  const message =
    status >= 500 ? 'Internal server error' : httpErr.message ?? 'Request failed';

  if (status >= 500) {
    console.error('[server error]', err);
  }

  res.status(status).json({
    error: message,
    ...(httpErr.code ? { code: httpErr.code } : {}),
  });
}
