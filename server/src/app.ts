import express, { type Express, type Request, type Response } from 'express';
import cors from 'cors';
import { z } from 'zod';
import type { Database } from './db/database.js';
import type { AppConfig } from './config/env.js';
import { AuthService } from './services/authService.js';
import { MatchService } from './services/matchService.js';
import { requireAdmin, requireAuth } from './middleware/auth.js';
import { errorHandler } from './middleware/errorHandler.js';

export interface AppDependencies {
  db: Database;
  config: AppConfig;
  authService: AuthService;
  matchService: MatchService;
  /** Optional hook to register additional phase routers before the error handler. */
  registerRoutes?: (app: Express, deps: AppDependencies) => void;
}

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

/**
 * Builds the Express application with the required Krikbuzz Live API contract.
 */
export function createApp(deps: AppDependencies): Express {
  const { config, authService, matchService } = deps;
  const app = express();

  const allowedOrigins = config.corsOrigin.split(',').map((o) => o.trim());
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(null, true); // Allow preview hosts cleanly in dev
        }
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '1mb' }));

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    next();
  });

  app.get('/', (_req: Request, res: Response) => {
    res.redirect(302, 'https://web-roan-sigma-18.vercel.app');
  });

  // -------------------------------------------------------------------
  // Contract: GET /api/health -> { "status": "ok" }
  // -------------------------------------------------------------------
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok' });
  });

  // -------------------------------------------------------------------
  // Contract: Auth (signup always creates 'fan'; login returns Bearer JWT)
  // -------------------------------------------------------------------
  app.post('/api/auth/signup', async (req, res, next) => {
    try {
      const body = signupSchema.parse(req.body);
      const result = await authService.signup(body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', async (req, res, next) => {
    try {
      const body = loginSchema.parse(req.body);
      const result = await authService.login(body);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Convenience endpoint to verify Bearer token & inspect current user profile
  app.get('/api/auth/me', requireAuth(authService), async (req, res, next) => {
    try {
      const user = await authService.getUserById(Number(req.user!.sub));
      if (!user) {
        res.status(401).json({ error: 'User no longer exists.' });
        return;
      }
      res.json({ user });
    } catch (err) {
      next(err);
    }
  });

  // Admin-only verification hook (extended by Phase 2 simulator route)
  app.get('/api/admin/ping', requireAuth(authService), requireAdmin, (_req, res) => {
    res.json({ ok: true, role: 'admin', instanceId: config.instanceId });
  });

  // -------------------------------------------------------------------
  // Contract: GET /api/matches
  // -------------------------------------------------------------------
  app.get('/api/matches', async (_req, res, next) => {
    try {
      const matches = await matchService.listMatches();
      res.json({ matches });
    } catch (err) {
      next(err);
    }
  });

  // Mount subsequent phase routers (live feed, predictions, chat/AI, signature)
  if (deps.registerRoutes) {
    deps.registerRoutes(app, deps);
  }

  // 404 fallback
  app.use((_req, res) => {
    res.status(404).json({ error: 'Route not found' });
  });

  app.use(errorHandler);
  return app;
}
