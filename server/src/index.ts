import http from 'node:http';
import { loadConfig } from './config/env.js';
import { createDatabase } from './db/database.js';
import { runMigrations } from './db/migrate.js';
import { seedDatabase } from './db/seed.js';
import { AuthService } from './services/authService.js';
import { MatchService } from './services/matchService.js';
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

  const authService = new AuthService(db, config);
  const matchService = new MatchService(db);

  const app = createApp({ db, config, authService, matchService });
  const server = http.createServer(app);

  server.listen(config.port, config.host, () => {
    console.log(
      `[krikbuzz-server:${config.instanceId}] listening on http://${config.host}:${config.port} (db=${db.driver}, llm=${config.llmEnabled ? config.llmProvider : 'off'})`
    );
  });

  const shutdown = async () => {
    console.log(`[krikbuzz-server:${config.instanceId}] shutting down...`);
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
