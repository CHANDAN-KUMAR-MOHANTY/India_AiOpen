import type { NextFunction, Request, Response } from 'express';
import type { AuthService } from '../services/authService.js';
import { createHttpError, type AuthTokenPayload } from '../types/index.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
    }
  }
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
  return parts[1];
}

/**
 * Requires a valid Authorization: Bearer <token> header.
 */
export function requireAuth(authService: AuthService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req);
    if (!token) {
      next(createHttpError(401, 'Missing Authorization Bearer token.', 'UNAUTHORIZED'));
      return;
    }
    try {
      req.user = authService.verifyToken(token);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Optional auth: attaches req.user when a valid Bearer token is present,
 * without blocking anonymous readers on public endpoints.
 */
export function optionalAuth(authService: AuthService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req);
    if (token) {
      try {
        req.user = authService.verifyToken(token);
      } catch {
        // Ignore invalid optional token on public routes.
      }
    }
    next();
  };
}

/**
 * Enforces admin role on the server (never trusts client-supplied flags).
 */
export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(createHttpError(401, 'Authentication required.', 'UNAUTHORIZED'));
    return;
  }
  if (req.user.role !== 'admin') {
    next(createHttpError(403, 'Admin role required for this action.', 'FORBIDDEN'));
    return;
  }
  next();
}
