import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database } from './database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Resolves the repo-level `/sql` folder regardless of whether we run from
 * `src/` (tsx) or `dist/` (compiled JS) or Docker (`/app/sql`).
 */
export function resolveSqlDir(): string {
  const candidates = [
    path.resolve(__dirname, '../../../sql'),
    path.resolve(__dirname, '../../sql'),
    path.resolve(process.cwd(), '../sql'),
    path.resolve(process.cwd(), 'sql'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'schema.sql'))) {
      return dir;
    }
  }
  throw new Error(`Could not locate sql/schema.sql. Checked: ${candidates.join(', ')}`);
}

/**
 * Runs schema.sql and views.sql idempotently on startup.
 */
export async function runMigrations(db: Database): Promise<void> {
  const sqlDir = resolveSqlDir();
  const schemaSql = fs.readFileSync(path.join(sqlDir, 'schema.sql'), 'utf-8');
  const viewsSql = fs.readFileSync(path.join(sqlDir, 'views.sql'), 'utf-8');

  await db.exec(schemaSql);
  await db.exec(viewsSql);
}
