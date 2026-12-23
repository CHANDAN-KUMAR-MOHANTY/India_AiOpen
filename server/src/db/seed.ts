import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import { loadConfig, type AppConfig } from '../config/env.js';
import { createDatabase, type Database } from './database.js';
import { runMigrations } from './migrate.js';

export interface SeedResult {
  adminEmail: string;
  demoMatchId: string;
}

/**
 * Idempotent database seed:
 *   1. Creates the `admin` user using ADMIN_EMAIL / ADMIN_PASSWORD from env.
 *   2. Marks allowlisted accounts with can_upload_photos = true.
 *   3. Creates the looping `demo` match (id = 'demo').
 *
 * Passwords are always bcrypt-hashed before hitting Postgres.
 */
export async function seedDatabase(db: Database, config: AppConfig): Promise<SeedResult> {
  const adminEmail = config.adminEmail.trim().toLowerCase();
  const canUploadAdmin = config.photoUploadAllowlist.includes(adminEmail);
  const passwordHash = await bcrypt.hash(config.adminPassword, 10);

  await db.query(
    `INSERT INTO users (email, password_hash, name, role, can_upload_photos)
     VALUES ($1, $2, $3, 'admin', $4)
     ON CONFLICT (email) DO UPDATE
       SET role = 'admin',
           can_upload_photos = EXCLUDED.can_upload_photos`,
    [adminEmail, passwordHash, config.adminName, canUploadAdmin]
  );

  // Ensure any allowlisted account created later or already present gets upload flag
  for (const email of config.photoUploadAllowlist) {
    if (email !== adminEmail) {
      await db.query(
        `UPDATE users SET can_upload_photos = TRUE WHERE LOWER(email) = $1`,
        [email.toLowerCase()]
      );
    }
  }

  // Create the required demo match (id = 'demo')
  await db.query(
    `INSERT INTO matches (
        id, title, team_a, team_b, overs_per_innings, status,
        current_loop, current_innings, current_over, current_legal_ball, last_seq
     )
     VALUES ('demo', $1, $2, $3, $4, 'live', 1, 1, 0, 0, 0)
     ON CONFLICT (id) DO NOTHING`,
    [
      'Krikbuzz Demo Derby: India XI vs Australia XI',
      'India XI',
      'Australia XI',
      config.demoOversPerInnings,
    ]
  );

  return { adminEmail, demoMatchId: 'demo' };
}

// Allow running directly via `npm run db:seed`
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  (async () => {
    const config = loadConfig();
    const db = await createDatabase({
      databaseUrl: config.databaseUrl,
      usePglite: config.usePglite,
      pgliteDir: config.pgliteDir,
    });
    try {
      await runMigrations(db);
      const res = await seedDatabase(db, config);
      console.log(`[seed] Ready (${db.driver}): admin=${res.adminEmail}, match=${res.demoMatchId}`);
    } finally {
      await db.close();
    }
  })().catch((err) => {
    console.error('[seed] Failed:', err);
    process.exit(1);
  });
}
