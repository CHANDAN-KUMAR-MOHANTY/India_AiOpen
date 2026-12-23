import http from 'node:http';
import { loadConfig } from './config/env.js';
import { createDatabase } from './db/database.js';
import { runMigrations } from './db/migrate.js';
import { seedDatabase } from './db/seed.js';
import { AuthService } from './services/authService.js';
import { MatchService } from './services/matchService.js';
import { createPubSubBus } from './services/pubsub.js';
import { SimulatorService } from './services/simulatorService.js';
import { PredictionService } from './services/predictionService.js';
import { ChatRateLimiter } from './services/rateLimiter.js';
import { LlmProvider } from './ai/llmProvider.js';
import { ChatService } from './services/chatService.js';
import { AskService } from './services/askService.js';
import { SignatureService } from './services/signatureService.js';
import { registerFullRoutes } from './routes/matchRoutes.js';
import { WsHub } from './ws/wsHub.js';
import { createApp } from './app.js';

async function main(): Promise<void> {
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

  // Wire asynchronous post-ball hooks (ball is ALWAYS broadcast BEFORE these run!)
  simulator.onBallDelivered(async (ctx) => {
    const { ball, overCompleted } = ctx;

    // 1. Score predictions & close debates when an over finishes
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

    // 2. Generate commentary (LLM if enabled, deterministic template fallback if off/slow)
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
      }),
  });

  const server = http.createServer(app);
  const wsHub = new WsHub(server, matchService, pubsub);

  server.listen(config.port, config.host, () => {
    console.log(
      `[krikbuzz-server:${config.instanceId}] http://${config.host}:${config.port} | ws=/ws | db=${db.driver} | bus=${pubsub.mode} | llm=${config.llmEnabled ? config.llmProvider : 'off'}`
    );
    if (config.demoSimulatorEnabled) {
      simulator.startDemoLoop('demo', config.demoBallIntervalMs);
      console.log(
        `[simulator] Demo match 'demo' active (${config.demoBallIntervalMs}ms/ball, ${config.demoOversPerInnings} overs/innings)`
      );
    }
  });

  const shutdown = async () => {
    console.log(`[krikbuzz-server:${config.instanceId}] shutting down...`);
    simulator.stop();
    await wsHub.close();
    await rateLimiter.close();
    await pubsub.close();
    server.close();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[fatal] Failed to start server:', err);
  process.exit(1);
});
