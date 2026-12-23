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
import { createApp } from '../src/app.js';

async function startTestServer() {
  const config = loadConfig({
    nodeEnv: 'test',
    usePglite: true,
    pgliteDir: 'memory://',
    jwtSecret: 'test-jwt-secret-key-for-phase-1-foundation',
    adminEmail: 'admin@krikbuzz.local',
    adminPassword: 'AdminStrongPassword123!',
    demoSimulatorEnabled: false,
  });

  const db = await createDatabase({ usePglite: true, pgliteDir: 'memory://' });
  await runMigrations(db);
  await seedDatabase(db, config);

  const authService = new AuthService(db, config);
  const matchService = new MatchService(db);
  const app = createApp({ db, config, authService, matchService });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    db,
    config,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      await db.close();
    },
  };
}

test('Phase 1: health, auth contract, role enforcement, matches, and SQL constraints', async () => {
  const ctx = await startTestServer();
  try {
    // 1. GET /api/health returns exact contract { "status": "ok" }
    const healthRes = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { status: 'ok' });

    // 2. POST /api/auth/signup always creates a fan (even if client sends role: 'admin')
    const signupRes = await fetch(`${ctx.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'fan1@example.com',
        password: 'Password@123',
        name: 'Virat Fan',
        role: 'admin', // Must be ignored!
      }),
    });
    assert.equal(signupRes.status, 201);
    const signupData = (await signupRes.json()) as {
      token: string;
      user: { email: string; name: string; role: string; password_hash?: string };
    };
    assert.ok(signupData.token, 'Signup must return JWT token');
    assert.equal(signupData.user.role, 'fan', 'Signup must always assign fan role');
    assert.equal(signupData.user.password_hash, undefined, 'Never leak password hash');

    // Verify password is hashed in PostgreSQL (never stored plaintext)
    const dbUser = await ctx.db.query<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE email = $1`,
      ['fan1@example.com']
    );
    assert.notEqual(dbUser.rows[0].password_hash, 'Password@123');
    assert.ok(dbUser.rows[0].password_hash.startsWith('$2'));

    // 3. Duplicate email rejected with 409
    const dupRes = await fetch(`${ctx.baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'FAN1@example.com',
        password: 'Password@123',
        name: 'Duplicate',
      }),
    });
    assert.equal(dupRes.status, 409);

    // 4. Wrong password rejected with 401
    const badLogin = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'fan1@example.com', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    // 5. Valid fan login returns Bearer token
    const fanLogin = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'fan1@example.com', password: 'Password@123' }),
    });
    assert.equal(fanLogin.status, 200);
    const fanData = (await fanLogin.json()) as { token: string; user: { role: string } };
    assert.ok(fanData.token);
    assert.equal(fanData.user.role, 'fan');

    // 6. Bearer auth works on /api/auth/me; missing/bad token fails with 401
    const noTok = await fetch(`${ctx.baseUrl}/api/auth/me`);
    assert.equal(noTok.status, 401);
    const badTok = await fetch(`${ctx.baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer not-a-real-jwt' },
    });
    assert.equal(badTok.status, 401);
    const meOk = await fetch(`${ctx.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${fanData.token}` },
    });
    assert.equal(meOk.status, 200);

    // 7. Fan cannot access admin route (403)
    const fanAdmin = await fetch(`${ctx.baseUrl}/api/admin/ping`, {
      headers: { Authorization: `Bearer ${fanData.token}` },
    });
    assert.equal(fanAdmin.status, 403);

    // 8. Seeded admin can log in and access admin route (200)
    const adminLogin = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: ctx.config.adminEmail,
        password: ctx.config.adminPassword,
      }),
    });
    assert.equal(adminLogin.status, 200);
    const adminData = (await adminLogin.json()) as { token: string; user: { role: string } };
    assert.equal(adminData.user.role, 'admin');

    const adminPing = await fetch(`${ctx.baseUrl}/api/admin/ping`, {
      headers: { Authorization: `Bearer ${adminData.token}` },
    });
    assert.equal(adminPing.status, 200);

    // 9. GET /api/matches includes seeded 'demo' match
    const matchesRes = await fetch(`${ctx.baseUrl}/api/matches`);
    assert.equal(matchesRes.status, 200);
    const matchesBody = (await matchesRes.json()) as { matches: Array<{ id: string }> };
    assert.ok(matchesBody.matches.some((m) => m.id === 'demo'));

    // 10. Database-level CHECK constraints enforce data integrity
    await assert.rejects(
      () =>
        ctx.db.query(
          `INSERT INTO users (email, password_hash, name, role) VALUES ('x@x.com', 'h', 'Bad', 'superadmin')`
        ),
      'Invalid role must be rejected by SQL CHECK constraint'
    );
    await assert.rejects(
      () =>
        ctx.db.query(
          `INSERT INTO balls (match_id, seq, loop_number, innings, over_number, ball_in_over, legal_ball_number, batting_team, bowling_team, batter, bowler, runs_batter, runs_extras, extra_type, is_legal)
           VALUES ('demo', 1, 1, 1, 1, 1, 1, 'A', 'B', 'Bat', 'Bowl', 0, 1, 'wide', TRUE)`
        ),
      'Wide ball marked as legal must be rejected by SQL CHECK constraint'
    );
  } finally {
    await ctx.close();
  }
});
