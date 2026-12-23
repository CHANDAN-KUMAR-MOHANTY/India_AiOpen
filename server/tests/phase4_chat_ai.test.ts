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
import { PredictionService } from '../src/services/predictionService.js';
import { ChatRateLimiter } from '../src/services/rateLimiter.js';
import { LlmProvider } from '../src/ai/llmProvider.js';
import { ChatService } from '../src/services/chatService.js';
import { AskService } from '../src/services/askService.js';
import { SignatureService } from '../src/services/signatureService.js';
import { registerFullRoutes } from '../src/routes/matchRoutes.js';
import { createApp } from '../src/app.js';

test('Phase 4: chat rate limit (429), word-filter moderation (422), commentary & Ask work with LLM OFF', async () => {
  const config = loadConfig({
    nodeEnv: 'test',
    usePglite: true,
    pgliteDir: 'memory://',
    jwtSecret: 'test-jwt-phase-4',
    llmEnabled: false, // Explicitly switched OFF!
    llmProvider: 'mock',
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
  const rateLimiter = new ChatRateLimiter(5, 10_000);
  const llm = new LlmProvider(config);
  const chat = new ChatService(db, rateLimiter, llm, pubsub);
  const ask = new AskService(db, llm);
  const signature = new SignatureService(db, pubsub);

  const commentaryEvents: Array<{ seq: number; commentary: string }> = [];
  pubsub.subscribe((e) => {
    if (e.type === 'commentary') commentaryEvents.push({ seq: e.seq, commentary: e.commentary });
  });

  simulator.onBallDelivered(async (ctx) => {
    const { text } = await llm.generateCommentary(ctx.ball);
    await db.query(`UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2`, [
      ctx.ball.matchId,
      ctx.ball.seq,
      text,
    ]);
    await pubsub.publish({
      type: 'commentary',
      matchId: ctx.ball.matchId,
      seq: ctx.ball.seq,
      commentary: text,
    });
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
    const signup = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'chatter@test.com', password: 'Password@123', name: 'Chatter' }),
    });
    const { token } = (await signup.json()) as { token: string };

    // 1. Live feed + fallback commentary work cleanly with LLM switched OFF
    await simulator.deliverBall('demo', { batter: 'V. Kohli', bowler: 'M. Starc', runsBatter: 4, runsExtras: 0, extraType: null });
    await simulator.deliverBall('demo', { batter: 'V. Kohli', bowler: 'M. Starc', runsBatter: 6, runsExtras: 0, extraType: null });
    await simulator.deliverBall('demo', { batter: 'V. Kohli', bowler: 'M. Starc', runsBatter: 0, runsExtras: 0, extraType: null, isWicket: true, wicketType: 'bowled' });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(commentaryEvents.length, 3, 'Template commentary must emit for every ball when LLM is off');
    assert.match(commentaryEvents[0].commentary, /FOUR/i);
    assert.match(commentaryEvents[2].commentary, /WICKET/i);

    // 2. Ask the match returns DB-computed facts & proofSeqs
    const askKohli = await fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How many runs has Kohli scored?' }),
    });
    assert.equal(askKohli.status, 200);
    const kohliBody = (await askKohli.json()) as { answer: string; refused: boolean; proofSeqs: number[] };
    assert.equal(kohliBody.refused, false);
    assert.match(kohliBody.answer, /10 runs/);
    assert.deepEqual(kohliBody.proofSeqs, [1, 2, 3]);

    // 3. Ask refuses unanswerable questions (no hallucination!)
    const askFuture = await fetch(`${baseUrl}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Who will win the match tomorrow?' }),
    });
    const futureBody = (await askFuture.json()) as { answer: string; refused: boolean; proofSeqs: number[] };
    assert.equal(futureBody.refused, true);
    assert.deepEqual(futureBody.proofSeqs, []);

    // 4. Moderation blocks abuse with HTTP 422 (word-filter fallback when LLM is off)
    const abuseRes = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'That umpire is an idiot!' }),
    });
    assert.equal(abuseRes.status, 422);

    // 5. Rate limit: 5 messages per 10 seconds -> 6th message gets HTTP 429!
    // (Note: blocked message counts toward window, so 4 more clean messages succeed = 5 total)
    for (let i = 1; i <= 4; i++) {
      const ok = await fetch(`${baseUrl}/api/matches/demo/chat`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `Great shot #${i}!` }),
      });
      assert.equal(ok.status, 201, `Message #${i + 1} within limit should succeed`);
    }
    const sixth = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Message 6 should be rate limited' }),
    });
    assert.equal(sixth.status, 429);
  } finally {
    await pubsub.close();
    await rateLimiter.close();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    await db.close();
  }
});
