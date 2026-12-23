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

test('Phase 6: trending, debates (no self-points, 1 switch, separate leaderboard), allowlisted photos, G2 summary', async () => {
  const config = loadConfig({
    nodeEnv: 'test',
    usePglite: true,
    pgliteDir: 'memory://',
    jwtSecret: 'test-jwt-phase-6',
    photoUploadAllowlist: ['admin@krikbuzz.local', 'photo@test.com'],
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
  const rateLimiter = new ChatRateLimiter(20, 10_000);
  const llm = new LlmProvider(config);
  const chat = new ChatService(db, rateLimiter, llm, pubsub);
  const ask = new AskService(db, llm);
  const signature = new SignatureService(db, pubsub);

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

    const fanToken = await signup('fan@test.com', 'Rohan');
    const photoToken = await signup('photo@test.com', 'Lens');

    // Deliver 4 balls for G2 highlights + photo target
    await simulator.deliverBall('demo', { runsBatter: 1, runsExtras: 0 });
    await simulator.deliverBall('demo', { runsBatter: 4, runsExtras: 0 });
    await simulator.deliverBall('demo', { runsBatter: 6, runsExtras: 0 });
    await simulator.deliverBall('demo', { runsBatter: 0, runsExtras: 0, isWicket: true, wicketType: 'caught' });

    // 1. Photos: regular fan blocked (403); allowlisted account allowed (201)
    const deniedPhoto = await fetch(`${baseUrl}/api/matches/demo/balls/3/photos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/six.jpg', caption: 'Huge six!' }),
    });
    assert.equal(deniedPhoto.status, 403);

    const allowedPhoto = await fetch(`${baseUrl}/api/matches/demo/balls/3/photos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${photoToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/six.jpg', caption: 'Huge six!' }),
    });
    assert.equal(allowedPhoto.status, 201);

    // 2. Trending groups similar questions by distinct fans & provides ?msg=<id> deepLink
    await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Should Bumrah bowl yorkers?' }),
    });
    await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${photoToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Should Bumrah bowl yorkers next?' }),
    });
    const trendRes = await fetch(`${baseUrl}/api/matches/demo/trending`);
    const trendBody = (await trendRes.json()) as {
      trending: Array<{ distinctFans: number; deepLink: string }>;
    };
    assert.ok(trendBody.trending.length >= 1);
    assert.equal(trendBody.trending[0].distinctFans, 2);
    assert.match(trendBody.trending[0].deepLink, /^\?msg=\d+$/);

    // 3. Dressing Room Debates: vote, 1 switch, persuasion point (no self-points), separate leaderboard
    const debCreate = await fetch(`${baseUrl}/api/matches/demo/debates`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        topicQuestion: 'Bowl Bumrah or bring spin?',
        sideALabel: 'Pace attack',
        sideBLabel: 'Spin trap',
      }),
    });
    assert.equal(debCreate.status, 201);
    const { debate } = (await debCreate.json()) as { debate: { id: number } };

    // Lens votes B with a strong reason
    const vLens = await fetch(`${baseUrl}/api/matches/demo/debates/${debate.id}/vote`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${photoToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ side: 'B', reason: 'Ball is gripping on this pitch!' }),
    });
    const lensVoteId = ((await vLens.json()) as { debate: { reasons: Array<{ id: number }> } }).debate.reasons[0].id;

    // Rohan votes A, then switches to B persuaded by Lens
    await fetch(`${baseUrl}/api/matches/demo/debates/${debate.id}/vote`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ side: 'A', reason: 'Pace scares tailenders.' }),
    });
    const sw1 = await fetch(`${baseUrl}/api/matches/demo/debates/${debate.id}/vote`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ side: 'B', persuadedByVoteId: lensVoteId }),
    });
    assert.equal(sw1.status, 200);

    // Second switch MUST be rejected (409)
    const sw2 = await fetch(`${baseUrl}/api/matches/demo/debates/${debate.id}/vote`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ side: 'A' }),
    });
    assert.equal(sw2.status, 409);

    // Persuasion leaderboard awards Lens 1 point (separate from prediction leaderboard!)
    const pLb = (await (await fetch(`${baseUrl}/api/matches/demo/persuasion-leaderboard`)).json()) as {
      leaderboard: Array<{ userName: string; persuasionPoints: number }>;
    };
    assert.equal(pLb.leaderboard[0].userName, 'Lens');
    assert.equal(pLb.leaderboard[0].persuasionPoints, 1);

    // 4. Close debate neutrally (never declares a tactic right)
    await signature.closeDebatesForCompletedOver('demo', 1, 1, 1);
    const closed = await signature.getDebateById(debate.id);
    assert.equal(closed.status, 'closed');
    assert.match(closed.outcomeSummary ?? '', /Split:/);

    // 5. G2 innings summary returns structured 4-part narrative + top 3 categorized highlights
    const summaryRes = await fetch(`${baseUrl}/api/matches/demo/summary`);
    const summaryBody = (await summaryRes.json()) as {
      narrative: { tempo: string; headline: string; storyline: string; takeaway: string };
      metrics: { dotBallPct: number; boundaryPct: number; topBatter: { runs: number } | null };
      highlights: Array<{ isWicket: boolean; runsBatter: number; category: string; overStamp: string; headline: string }>;
    };
    assert.ok(summaryBody.narrative.headline.length > 5);
    assert.ok(summaryBody.narrative.storyline.length > 10);
    assert.ok(summaryBody.narrative.takeaway.length > 5);
    assert.ok(summaryBody.metrics.topBatter !== null);
    assert.equal(summaryBody.highlights.length, 3);
    assert.equal(summaryBody.highlights[0].isWicket, true);
    assert.equal(summaryBody.highlights[0].category, 'BREAKTHROUGH');
    assert.equal(summaryBody.highlights[1].runsBatter, 6);
    assert.equal(summaryBody.highlights[1].category, 'MAXIMUM');
    assert.equal(summaryBody.highlights[2].runsBatter, 4);
    assert.equal(summaryBody.highlights[2].category, 'BOUNDARY');
    // Ensure headlines are distinct (zero copy-paste redundancy)
    assert.equal(new Set(summaryBody.highlights.map((h) => h.headline)).size, 3);
  } finally {
    await pubsub.close();
    await rateLimiter.close();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    await db.close();
  }
});
