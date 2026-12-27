import http from 'node:http';
import type { Duplex } from 'node:stream';
import type { Express } from 'express';
import { loadConfig } from './config/env.js';
import { createDatabase, type Database } from './db/database.js';
import { runMigrations } from './db/migrate.js';
import { seedDatabase } from './db/seed.js';
import { AuthService } from './services/authService.js';
import { MatchService } from './services/matchService.js';
import { createPubSubBus, type PubSubBus } from './services/pubsub.js';
import { SimulatorService } from './services/simulatorService.js';
import { PredictionService } from './services/predictionService.js';
import { ChatRateLimiter } from './services/rateLimiter.js';
import { LlmProvider } from './ai/llmProvider.js';
import { ChatService } from './services/chatService.js';
import { AskService } from './services/askService.js';
import { SignatureService } from './services/signatureService.js';
import { SportmonksService } from './services/sportmonksService.js';
import { LivePoller } from './services/livePoller.js';
import { registerFullRoutes } from './routes/matchRoutes.js';
import { WsHub } from './ws/wsHub.js';
import { createApp } from './app.js';

interface RuntimeState {
  app: Express;
  wsHub: WsHub;
  db: Database;
  pubsub: PubSubBus;
  rateLimiter: ChatRateLimiter;
}

let runtimePromise: Promise<RuntimeState> | null = null;
let runtimeInstance: RuntimeState | null = null;
console.log('[vercel] module loaded: src/vercel.ts');

async function bootstrapRuntime(): Promise<RuntimeState> {
  const config = loadConfig();
  const db = await createDatabase({
    databaseUrl: config.databaseUrl,
    usePglite: config.usePglite,
    pgliteDir: config.pgliteDir,
  });

  await runMigrations(db);
  await seedDatabase(db, config);

  const pubsub = await createPubSubBus({
    redisEnabled: config.redisEnabled,
    redisUrl: config.redisUrl,
  });

  const rateLimiter = new ChatRateLimiter(5, 10_000);
  if (config.redisEnabled) {
    await rateLimiter.connectRedis(config.redisUrl);
  }

  const llm = new LlmProvider(config);
  const authService = new AuthService(db, config);
  const matchService = new MatchService(db);
  const simulator = new SimulatorService(db, pubsub, config.demoBallIntervalMs);
  const predictions = new PredictionService(db, pubsub);
  const chat = new ChatService(db, rateLimiter, llm, pubsub);
  const ask = new AskService(db, llm);
  const signature = new SignatureService(db, pubsub, llm);
  const sportmonks = new SportmonksService(
    config.sportmonksApiToken,
    config.sportmonksBaseUrl
  );
  const livePoller = new LivePoller(
    db,
    pubsub,
    sportmonks,
    config.sportmonksPollIntervalMs,
    predictions
  );

  // Wire asynchronous post-ball hooks (ball is always broadcast before these run)
  simulator.onBallDelivered(async (ctx) => {
    const { ball, overCompleted } = ctx;

    if (overCompleted) {
      await predictions.scoreCompletedOver(
        ball.matchId,
        ball.loopNumber,
        ball.innings,
        ball.overNumber
      );
      await signature.closeDebatesForCompletedOver(
        ball.matchId,
        ball.loopNumber,
        ball.innings,
        ball.overNumber
      );
    }

    const { text } = await llm.generateCommentary(ball);
    await db.query(
      `UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2`,
      [ball.matchId, ball.seq, text]
    );
    await pubsub.publish({
      type: 'commentary',
      matchId: ball.matchId,
      seq: ball.seq,
      commentary: text,
    });
  });

  // Seed one opening over on a brand-new serverless database so The Thread isn't empty
  const matchSeqRes = await db.query<{ last_seq: number }>(
    `SELECT last_seq FROM matches WHERE id = 'demo'`
  );
  if (Number(matchSeqRes.rows[0]?.last_seq ?? 0) === 0) {
    for (let i = 0; i < 6; i++) {
      await simulator.deliverBall('demo');
    }
  }

  const app = createApp({
    db,
    config,
    authService,
    matchService,
    registerRoutes: (expressApp, deps) =>
      registerFullRoutes(expressApp, deps, {
        simulator,
        predictions,
        chat,
        ask,
        signature,
        livePoller,
      }),
  });

  const wsHub = new WsHub(null, matchService, pubsub);
  const state: RuntimeState = { app, wsHub, db, pubsub, rateLimiter };
  runtimeInstance = state;
  return state;
}

function ensureRuntime(): Promise<RuntimeState> {
  if (!runtimePromise) {
    runtimePromise = bootstrapRuntime().catch((err) => {
      runtimePromise = null;
      runtimeInstance = null;
      throw err;
    });
  }
  return runtimePromise;
}

function sendJson(res: http.ServerResponse, status: number, body: Record<string, unknown>): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const rawUrl = req.url ?? '/';
  const pathname = new URL(rawUrl, 'http://localhost').pathname;

  // Lightweight health endpoint that works even before DB provisioning
  if (pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
    const dbConfigured = Boolean(
      process.env.DATABASE_URL_POOLED || process.env.DATABASE_URL || process.env.POSTGRES_URL
    );
    sendJson(res, 200, {
      status: 'ok',
      runtime: 'vercel',
      dbConfigured,
      blobConfigured: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
      redisConfigured: process.env.REDIS_ENABLED === 'true' && Boolean(process.env.REDIS_URL),
    });
    return;
  }

  ensureRuntime()
    .then(({ app }) => {
      app(req, res);
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : 'Server initialization failed.';
      const isDbMissing = message.includes('Database is not configured');
      console.error('[vercel] bootstrap error:', err);
      sendJson(res, isDbMissing ? 503 : 500, {
        error: message,
        code: isDbMissing ? 'DATABASE_NOT_CONFIGURED' : 'SERVER_INIT_ERROR',
      });
    });
});

server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (pathname !== '/ws') {
    socket.destroy();
    return;
  }

  ensureRuntime()
    .then(({ wsHub }) => {
      wsHub.handleUpgrade(req, socket, head);
    })
    .catch((err) => {
      console.error('[vercel:ws] upgrade bootstrap error:', err);
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
    });
});

process.on('SIGTERM', () => {
  if (!runtimeInstance) return;
  const active = runtimeInstance;
  runtimeInstance = null;
  runtimePromise = null;
  void (async () => {
    await active.wsHub.close();
    await active.rateLimiter.close();
    await active.pubsub.close();
    await active.db.close();
  })();
});

export default server;
