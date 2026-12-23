import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config/env.js';
import { createDatabase } from '../src/db/database.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase } from '../src/db/seed.js';
import { AuthService } from '../src/services/authService.js';
import { MatchService } from '../src/services/matchService.js';
import { createPubSubBus } from '../src/services/pubsub.js';
import { SimulatorService } from '../src/services/simulatorService.js';
import { PredictionService, scoreBucketPrediction } from '../src/services/predictionService.js';
import { ChatRateLimiter } from '../src/services/rateLimiter.js';
import { LlmProvider } from '../src/ai/llmProvider.js';
import { ChatService } from '../src/services/chatService.js';
import { AskService } from '../src/services/askService.js';
import { SignatureService } from '../src/services/signatureService.js';
import { registerFullRoutes } from '../src/routes/matchRoutes.js';
import { createApp } from '../src/app.js';

test('Phase 3: prediction locking, duplicate rejection, scoring (10/3/0), leaderboard, cross-loop isolation', async () => {
  // Unit assertions for pure bucket scoring helper
  assert.equal(scoreBucketPrediction('0-5', 4), 10);
  assert.equal(scoreBucketPrediction('6-10', 4), 3);
  assert.equal(scoreBucketPrediction('11+', 4), 0);
  assert.equal(scoreBucketPrediction('6-10', 8), 10);
  assert.equal(scoreBucketPrediction('0-5', 8), 3);
  assert.equal(scoreBucketPrediction('11+', 8), 3);
  assert.equal(scoreBucketPrediction('11+', 15), 10);

  const config = loadConfig({
    nodeEnv: 'test',
    usePglite: true,
    pgliteDir: 'memory://',
    jwtSecret: 'test-jwt-phase-3',
    demoOversPerInnings: 2,
    demoSimulatorEnabled: false,
  });
  const db = await createDatabase({ usePglite: true, pgliteDir: 'memory://' });
  await runMigrations(db);
  await seedDatabase(db, config);

  const pubsub = await createPubSubBus({ redisEnabled: false, redisUrl: '' });
  const authService = new AuthService(db, config);
  const matchService = new MatchService(db);
  const simulator = new SimulatorService(db, pubsub);
  const predictions = new PredictionService(db, pubsub);
  const rateLimiter = new ChatRateLimiter();
  const llm = new LlmProvider(config);
  const chat = new ChatService(db, rateLimiter, llm, pubsub);
  const ask = new AskService(db, llm);
  const signature = new SignatureService(db, pubsub);

  simulator.onBallDelivered(async (ctx) => {
    if (ctx.overCompleted) {
      await predictions.scoreCompletedOver(
        ctx.ball.matchId,
        ctx.ball.loopNumber,
        ctx.ball.innings,
        ctx.ball.overNumber
      );
    }
  });

  const app = createApp({
    db,
    config,
    authService,
    matchService,
    registerRoutes: (expressApp, deps) =>
      registerFullRoutes(expressApp, deps, { simulator, predictions, chat, ask, signature }),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const signup = async (email: string, name: string) => {
      const r = await fetch(`${baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'Password@123', name }),
      });
      return ((await r.json()) as { token: string }).token;
    };

    const tA = await signup('a@test.com', 'Alice');
    const tB = await signup('b@test.com', 'Bob');
    const tC = await signup('c@test.com', 'Cara');

    // 1. Submit predictions for over 1 before it starts
    const pA = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(pA.status, 201);

    // 2. Duplicate prediction for same fan + over MUST be rejected (409)
    const pADup = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' }),
    });
    assert.equal(pADup.status, 409);

    // Fan B predicts adjacent ('0-5'), Fan C predicts miss ('11+')
    assert.equal(
      (
        await fetch(`${baseUrl}/api/matches/demo/predictions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tB}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
        })
      ).status,
      201
    );

    // 3. Deliver 1st ball of over 1 -> over 1 is now LOCKED
    await simulator.deliverBall('demo', { runsBatter: 2, runsExtras: 0, extraType: null });

    // Late prediction MUST be rejected with 409
    const pCLate = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tC}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(pCLate.status, 409);

    // Complete over 1 with total 8 runs (2+1+1+2+1+1 = 8 => bucket '6-10')
    for (const runs of [1, 1, 2, 1, 1]) {
      await simulator.deliverBall('demo', { runsBatter: runs, runsExtras: 0, extraType: null });
    }
    // Wait briefly for async over-end scoring hook
    await new Promise((r) => setTimeout(r, 80));

    // 4. Verify leaderboard: Alice = 10 (exact), Bob = 3 (adjacent)
    const lbRes = await fetch(`${baseUrl}/api/matches/demo/leaderboard`);
    assert.equal(lbRes.status, 200);
    const lbBody = (await lbRes.json()) as {
      leaderboard: Array<{ userName: string; points: number; rank: number; exactHits: number; adjacentHits: number }>;
    };
    assert.equal(lbBody.leaderboard[0].userName, 'Alice');
    assert.equal(lbBody.leaderboard[0].points, 10);
    assert.equal(lbBody.leaderboard[0].exactHits, 1);
    assert.equal(lbBody.leaderboard[0].rank, 1);

    assert.equal(lbBody.leaderboard[1].userName, 'Bob');
    assert.equal(lbBody.leaderboard[1].points, 3);
    assert.equal(lbBody.leaderboard[1].adjacentHits, 1);
    assert.equal(lbBody.leaderboard[1].rank, 2);

    // 5. Cross-loop isolation: finish remaining 18 legal balls to roll into loop 2
    for (let i = 0; i < 18; i++) {
      await simulator.deliverBall('demo', { runsBatter: 1, runsExtras: 0, extraType: null });
    }
    // Now match is in loop 2, over 1 (0 balls bowled in loop 2) -> Alice can predict over 1 AGAIN without collision!
    const pALoop2 = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(pALoop2.status, 201, 'Predictions from different loops must never collide');
  } finally {
    await pubsub.close();
    await rateLimiter.close();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    await db.close();
  }
});
