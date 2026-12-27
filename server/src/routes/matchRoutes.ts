import type { Express } from 'express';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { put } from '@vercel/blob';
import { z } from 'zod';
import type { AppDependencies } from '../app.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import type { SimulatorService } from '../services/simulatorService.js';
import type { PredictionService } from '../services/predictionService.js';
import type { ChatService } from '../services/chatService.js';
import type { AskService } from '../services/askService.js';
import type { SignatureService } from '../services/signatureService.js';
import type { LivePoller } from '../services/livePoller.js';

export interface FullServices {
  simulator: SimulatorService;
  predictions: PredictionService;
  chat: ChatService;
  ask: AskService;
  signature: SignatureService;
  livePoller?: LivePoller;
}

const predictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1).max(50),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const chatSchema = z.object({
  text: z.string().trim().min(1).max(500),
  ballSeq: z.coerce.number().int().positive().optional(),
  replyToId: z.coerce.number().int().positive().optional(),
});

const askSchema = z.object({
  question: z.string().trim().min(2).max(300),
});

const reactionSchema = z.object({
  emoji: z.enum(['fire', 'wow', 'clap', 'sad', 'wicket', 'six']),
});

const debateCreateSchema = z.object({
  topicQuestion: z.string().trim().min(5).max(200),
  sideALabel: z.string().trim().min(2).max(80),
  sideBLabel: z.string().trim().min(2).max(80),
  sourceMessageId: z.coerce.number().int().positive().optional(),
  overNumber: z.coerce.number().int().positive().optional(),
});

const debateVoteSchema = z.object({
  side: z.enum(['A', 'B']),
  reason: z.string().trim().max(240).optional(),
  persuadedByVoteId: z.coerce.number().int().positive().optional(),
});

/**
 * Registers all Phase 2, 3, 4, and 6 routes while keeping the required
 * API contract exact and unchanged.
 */
export function registerFullRoutes(
  app: Express,
  deps: AppDependencies,
  services: FullServices
): void {
  const { authService, matchService, config } = deps;

  const isVercel = Boolean(process.env.VERCEL);
  const useBlobStorage = Boolean(process.env.BLOB_READ_WRITE_TOKEN) || isVercel;

  if (!isVercel) {
    // Serve uploaded photos cleanly in local/single-node deployments
    fs.mkdirSync(config.uploadDir, { recursive: true });
    app.use('/uploads', express.static(config.uploadDir));
  }

  const storage = useBlobStorage
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, config.uploadDir),
        filename: (_req, file, cb) => {
          const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
          const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
          cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${safeExt}`);
        },
      });
  const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

  app.get('/api/cron/live', async (req, res) => {
    const authorization = req.headers.authorization;
    const bearer = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : null;
    if (!req.headers['x-vercel-cron'] && (!bearer || authorization !== bearer)) {
      res.status(401).json({ error: 'Unauthorized scheduled task.' });
      return;
    }
    if (!services.livePoller) {
      res.status(503).json({ error: 'Live poller is unavailable.' });
      return;
    }
    try {
      const result = await services.livePoller.refreshAll();
      res.json({ status: 'ok', ...result });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Live refresh failed.',
      });
    }
  });

  app.get('/api/cron/simulator', async (req, res) => {
    const authorization = req.headers.authorization;
    const bearer = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : null;
    if (!req.headers['x-vercel-cron'] && (!bearer || authorization !== bearer)) {
      res.status(401).json({ error: 'Unauthorized scheduled task.' });
      return;
    }
    try {
      const result = await services.simulator.deliverBall('demo', {});
      res.json({ status: 'ok', seq: result.ball.seq });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Simulator failed.',
      });
    }
  });

  app.get('/api/live-matches', async (_req, res, next) => {
    try {
      const fixtures = await services.livePoller?.fetchFixtures() ?? [];
      res.json({
        configured: services.livePoller?.configured ?? false,
        matches: fixtures,
      });
    } catch (error) {
      next(error);
    }
  });

  app.post(
    '/api/matches/:id/sync',
    requireAuth(authService),
    async (req, res, next) => {
      try {
        const body = z.object({ fixtureId: z.union([z.string(), z.number()]) }).parse(req.body);
        if (!services.livePoller) {
          res.status(503).json({
            error: 'Sportmonks live sync is unavailable.',
            code: 'SPORTMONKS_NOT_CONFIGURED',
          });
          return;
        }
        const result = await services.livePoller.attach(req.params.id, String(body.fixtureId));
        res.status(202).json(result);
      } catch (error) {
        next(error);
      }
    }
  );

  app.get('/api/matches/:id/scorecard', async (req, res, next) => {
    try {
      const scorecard = services.livePoller
        ? await services.livePoller.getScorecard(req.params.id)
        : null;
      if (!scorecard) {
        res.status(404).json({
          error: 'Scorecard is unavailable.',
          code: 'SCORECARD_NOT_FOUND',
        });
        return;
      }
      res.json({ scorecard });
    } catch (error) {
      next(error);
    }
  });

  // ================= PHASE 2: LIVE FEED =================
  // Contract: GET /api/matches/:id/balls?since=<seq> -> { "balls": [...] }
  app.get('/api/matches/:id/balls', async (req, res, next) => {
    try {
      const rawSince = Number(req.query.since ?? 0);
      const sinceSeq = Number.isFinite(rawSince) && rawSince >= 0 ? Math.trunc(rawSince) : 0;
      const balls = await matchService.getBallsSince(req.params.id, sinceSeq);
      res.json({ balls });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/matches/:id/overs', async (req, res, next) => {
    try {
      const overs = await matchService.getOverSummaries(req.params.id);
      res.json({ overs });
    } catch (err) {
      next(err);
    }
  });

  // Contract: POST /api/matches/:id/simulate (admin only)
  app.post(
    '/api/matches/:id/simulate',
    requireAuth(authService),
    requireAdmin,
    async (req, res, next) => {
      try {
        const ctx = await services.simulator.deliverBall(req.params.id, req.body ?? {});
        res.status(201).json(ctx);
      } catch (err) {
        next(err);
      }
    }
  );

  // ================= PHASE 3: PREDICTIONS =================
  // Contract: POST /api/matches/:id/predictions {innings, over, bucket}
  app.post(
    '/api/matches/:id/predictions',
    requireAuth(authService),
    async (req, res, next) => {
      try {
        const body = predictionSchema.parse(req.body);
        const prediction = await services.predictions.submitPrediction({
          matchId: req.params.id,
          userId: Number(req.user!.sub),
          innings: body.innings,
          over: body.over,
          bucket: body.bucket,
        });
        res.status(201).json({ prediction });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/matches/:id/predictions/me',
    requireAuth(authService),
    async (req, res, next) => {
      try {
        const predictions = await services.predictions.getUserPredictions(
          req.params.id,
          Number(req.user!.sub)
        );
        res.json({ predictions });
      } catch (err) {
        next(err);
      }
    }
  );

  // Contract: GET /api/matches/:id/leaderboard
  app.get('/api/matches/:id/leaderboard', async (req, res, next) => {
    try {
      const leaderboard = await services.predictions.getLeaderboard(req.params.id);
      res.json({ leaderboard });
    } catch (err) {
      next(err);
    }
  });

  // ================= PHASE 4: CHAT & AI =================
  app.get('/api/matches/:id/chat', async (req, res, next) => {
    try {
      const ballSeq = req.query.ballSeq ? Number(req.query.ballSeq) : undefined;
      const messages = await services.chat.listMessages(req.params.id, {
        ballSeq: ballSeq && Number.isFinite(ballSeq) ? ballSeq : undefined,
      });
      res.json({ messages });
    } catch (err) {
      next(err);
    }
  });

  // Contract: POST /api/matches/:id/chat {text}
  app.post(
    '/api/matches/:id/chat',
    requireAuth(authService),
    async (req, res, next) => {
      try {
        const body = chatSchema.parse(req.body);
        const message = await services.chat.postMessage({
          matchId: req.params.id,
          userId: Number(req.user!.sub),
          userName: req.user!.name || req.user!.email,
          text: body.text,
          ballSeq: body.ballSeq ?? null,
          replyToId: body.replyToId ?? null,
        });
        res.status(201).json({ message });
      } catch (err) {
        next(err);
      }
    }
  );

  // Contract: POST /api/matches/:id/ask {question} -> { "answer": "..." }
  app.post('/api/matches/:id/ask', async (req, res, next) => {
    try {
      const body = askSchema.parse(req.body);
      const result = await services.ask.answerQuestion(req.params.id, body.question);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // ================= PHASE 6: SIGNATURE FEATURES =================
  app.get('/api/matches/:id/balls/:seq/moment', async (req, res, next) => {
    try {
      const moment = await services.signature.getBallMomentDetails(
        req.params.id,
        Number(req.params.seq)
      );
      res.json(moment);
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/matches/:id/balls/:seq/reactions',
    requireAuth(authService),
    async (req, res, next) => {
      try {
        const body = reactionSchema.parse(req.body);
        const result = await services.signature.toggleReaction({
          matchId: req.params.id,
          ballSeq: Number(req.params.seq),
          userId: Number(req.user!.sub),
          emoji: body.emoji,
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/matches/:id/balls/:seq/photos',
    requireAuth(authService),
    upload.single('photo'),
    async (req, res, next) => {
      try {
        let url = '';
        if (req.file) {
          if (useBlobStorage) {
            if (!process.env.BLOB_READ_WRITE_TOKEN) {
              res.status(503).json({
                error:
                  'File uploads require Vercel Blob (BLOB_READ_WRITE_TOKEN). Connect a Blob store or submit an image URL instead.',
                code: 'BLOB_NOT_CONFIGURED',
              });
              return;
            }
            const ext = path.extname(req.file.originalname).toLowerCase() || '.jpg';
            const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
            const pathname = `moments/${req.params.id}/${req.params.seq}-${Date.now()}${safeExt}`;
            const blob = await put(pathname, req.file.buffer, {
              access: 'public',
              contentType: req.file.mimetype || 'image/jpeg',
              addRandomSuffix: true,
            });
            url = blob.url;
          } else {
            url = `/uploads/${req.file.filename}`;
          }
        } else if (typeof req.body?.url === 'string' && req.body.url.trim()) {
          url = req.body.url.trim();
        }
        if (!url) {
          res.status(400).json({ error: 'Provide a photo file or url.' });
          return;
        }
        const photo = await services.signature.addPhoto({
          matchId: req.params.id,
          ballSeq: Number(req.params.seq),
          userId: Number(req.user!.sub),
          url,
          caption: typeof req.body?.caption === 'string' ? req.body.caption : null,
        });
        res.status(201).json({ photo });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get('/api/matches/:id/trending', async (req, res, next) => {
    try {
      const trending = await services.signature.getTrending(req.params.id);
      res.json({ trending });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/matches/:id/debates', async (req, res, next) => {
    try {
      const debates = await services.signature.listDebates(req.params.id);
      res.json({ debates });
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/matches/:id/debates',
    requireAuth(authService),
    async (req, res, next) => {
      try {
        const body = debateCreateSchema.parse(req.body);
        const debate = await services.signature.createDebateForOver({
          matchId: req.params.id,
          ...body,
        });
        res.status(201).json({ debate });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/matches/:id/debates/:debateId/vote',
    requireAuth(authService),
    async (req, res, next) => {
      try {
        const body = debateVoteSchema.parse(req.body);
        const debate = await services.signature.voteDebate({
          debateId: Number(req.params.debateId),
          userId: Number(req.user!.sub),
          side: body.side,
          reason: body.reason ?? null,
          persuadedByVoteId: body.persuadedByVoteId ?? null,
        });
        res.json({ debate });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get('/api/matches/:id/persuasion-leaderboard', async (req, res, next) => {
    try {
      const leaderboard = await services.signature.getPersuasionLeaderboard(req.params.id);
      res.json({ leaderboard });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/matches/:id/summary', async (req, res, next) => {
    try {
      const innings = req.query.innings ? Number(req.query.innings) : undefined;
      const summary = await services.signature.getInningsSummary(
        req.params.id,
        innings && Number.isFinite(innings) ? innings : undefined
      );
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });
}
