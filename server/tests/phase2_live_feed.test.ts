import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/config/env.js';
import { createDatabase } from '../src/db/database.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase } from '../src/db/seed.js';
import { AuthService } from '../src/services/authService.js';
import { MatchService } from '../src/services/matchService.js';
import { createPubSubBus } from '../src/services/pubsub.js';
import { SimulatorService } from '../src/services/simulatorService.js';
import { WsHub } from '../src/ws/wsHub.js';
import { createApp } from '../src/app.js';
import { requireAdmin, requireAuth } from '../src/middleware/auth.js';

interface BallMessage {
  type: string;
  seq: number;
  replayed?: boolean;
  runsBatter: number;
  runsExtras: number;
  extraType: string | null;
  isLegal: boolean;
  loopNumber: number;
}

async function waitForWsOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) return;
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

test('Phase 2: 50 clients <1s fanout, zero-loss reconnect replay, loop rollover, wides/no-balls, admin simulate', async () => {
  const config = loadConfig({
    nodeEnv: 'test',
    usePglite: true,
    pgliteDir: 'memory://',
    jwtSecret: 'test-jwt-secret-key-for-phase-2',
    demoOversPerInnings: 1, // 1 over per innings so we can easily verify loop rollover!
    demoSimulatorEnabled: false,
  });

  const db = await createDatabase({ usePglite: true, pgliteDir: 'memory://' });
  await runMigrations(db);
  await seedDatabase(db, config);

  const pubsub = await createPubSubBus({ redisEnabled: false, redisUrl: '' });
  const authService = new AuthService(db, config);
  const matchService = new MatchService(db);
  const simulator = new SimulatorService(db, pubsub, 1000);

  const app = createApp({
    db,
    config,
    authService,
    matchService,
    registerRoutes: (expressApp) => {
      expressApp.get('/api/matches/:id/balls', async (req, res, next) => {
        try {
          const since = Number(req.query.since ?? 0);
          const balls = await matchService.getBallsSince(req.params.id, Number.isFinite(since) ? since : 0);
          res.json({ balls });
        } catch (err) {
          next(err);
        }
      });
      expressApp.post('/api/matches/:id/simulate', requireAuth(authService), requireAdmin, async (req, res, next) => {
        try {
          const ctx = await simulator.deliverBall(req.params.id, req.body);
          res.status(201).json(ctx);
        } catch (err) {
          next(err);
        }
      });
    },
  });

  const server = http.createServer(app);
  const wsHub = new WsHub(server, matchService, pubsub);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  try {
    // Login as admin and signup a fan
    const adminRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
    });
    const { token: adminToken } = (await adminRes.json()) as { token: string };

    const fanRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'fan@test.com', password: 'Password@123', name: 'Fan' }),
    });
    const { token: fanToken } = (await fanRes.json()) as { token: string };

    // 1. Fan is blocked from /simulate (403)
    const forbidden = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ runsBatter: 4 }),
    });
    assert.equal(forbidden.status, 403);

    // 2. Connect 50 concurrent WebSocket clients
    const receivedByClient: BallMessage[][] = Array.from({ length: 50 }, () => []);
    const clients: WebSocket[] = [];
    for (let i = 0; i < 50; i++) {
      const ws = new WebSocket(`${wsUrl}?matchId=demo&since=0`);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as BallMessage;
        if (msg.type === 'ball') receivedByClient[i].push(msg);
      });
      clients.push(ws);
    }
    await Promise.all(clients.map(waitForWsOpen));

    // 3. Deliver a ball (wide) and verify all 50 receive it within 1 second
    const t0 = Date.now();
    const wideRes = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ runsBatter: 0, runsExtras: 1, extraType: 'wide' }),
    });
    assert.equal(wideRes.status, 201);

    // Wait up to 1000ms for all 50 clients to receive seq=1
    while (receivedByClient.some((arr) => arr.length < 1)) {
      if (Date.now() - t0 > 1000) {
        assert.fail('Not all 50 clients received the ball within 1 second');
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs < 1000, `Expected <1000ms fanout, got ${elapsedMs}ms`);
    assert.equal(receivedByClient[0][0].extraType, 'wide');
    assert.equal(receivedByClient[0][0].isLegal, false);

    // 4. Disconnect client #0 after seq=1, deliver 3 more balls, reconnect with since=1
    clients[0].close();
    await simulator.deliverBall('demo', { runsBatter: 1, runsExtras: 1, extraType: 'no_ball' }); // seq 2 (not legal)
    await simulator.deliverBall('demo', { runsBatter: 4, runsExtras: 0, extraType: null }); // seq 3 (legal 1)
    await simulator.deliverBall('demo', { runsBatter: 6, runsExtras: 0, extraType: null }); // seq 4 (legal 2)

    // Verify GET /api/matches/:id/balls?since=1 returns exactly [2,3,4]
    const sinceRes = await fetch(`${baseUrl}/api/matches/demo/balls?since=1`);
    const sinceBody = (await sinceRes.json()) as { balls: BallMessage[] };
    assert.deepEqual(sinceBody.balls.map((b) => b.seq), [2, 3, 4]);

    // Verify scoreboard: runs = 1(wd)+2(nb+1)+4+6 = 13, legalBalls = 2 -> oversDisplay = "0.2"
    const matchInfo = await matchService.getMatchById('demo');
    assert.equal(matchInfo?.scoreboard[0].runs, 13);
    assert.equal(matchInfo?.scoreboard[0].legalBalls, 2);
    assert.equal(matchInfo?.scoreboard[0].oversDisplay, '0.2');
    assert.equal(matchInfo?.scoreboard[0].wides, 1);
    assert.equal(matchInfo?.scoreboard[0].noBalls, 1);

    // Reconnect client #0 with since=1 and verify ordered replay with zero duplicates
    const replayWs = new WebSocket(`${wsUrl}?matchId=demo&since=1`);
    const replayed: BallMessage[] = [];
    let replayDone = false;
    replayWs.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as BallMessage;
      if (msg.type === 'ball') replayed.push(msg);
      if (msg.type === 'replay_complete') replayDone = true;
    });
    await waitForWsOpen(replayWs);
    while (!replayDone) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(replayed.map((b) => b.seq), [2, 3, 4]);
    replayWs.close();

    // 5. Complete remaining 4 legal balls of innings 1 + 6 legal balls of innings 2 => loop rollover!
    for (let i = 0; i < 10; i++) {
      await simulator.deliverBall('demo', { runsBatter: 1, runsExtras: 0, extraType: null });
    }
    const rolled = await simulator.deliverBall('demo', { runsBatter: 2, runsExtras: 0, extraType: null });
    assert.equal(rolled.ball.loopNumber, 2, 'Loop number must increment on rollover');
    assert.equal(rolled.ball.seq, 15, 'seq must NEVER reset across loops');

    for (const ws of clients) ws.close();
  } finally {
    await wsHub.close();
    await pubsub.close();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    await db.close();
  }
});
