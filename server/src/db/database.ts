import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { attachDatabasePool } from '@vercel/functions';

const { Pool } = pg;

export interface QueryResultRow {
  [column: string]: unknown;
}

export interface QueryResult<T extends QueryResultRow = QueryResultRow> {
  rows: T[];
  rowCount: number;
}

export interface Queryable {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
}

/**
 * Unified PostgreSQL database interface.
 * Works identically against:
 *   1. Real PostgreSQL server via `pg` Pool (Docker / Neon / Supabase / Prisma / AWS RDS)
 *   2. Embedded real PostgreSQL via PGlite (zero-Docker tests & local dev)
 */
export interface Database extends Queryable {
  driver: 'pg' | 'pglite';
  exec(sql: string): Promise<void>;
  withTransaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface CreateDatabaseOptions {
  databaseUrl?: string;
  usePglite?: boolean;
  pgliteDir?: string; // Pass 'memory://' for isolated unit/integration tests
}

export async function createDatabase(options: CreateDatabaseOptions): Promise<Database> {
  const isVercel = Boolean(process.env.VERCEL);
  if (isVercel && !options.databaseUrl) {
    throw new Error(
      'Database is not configured. Connect a PostgreSQL database (DATABASE_URL) in Vercel project settings.'
    );
  }

  const usePglite = options.usePglite || !options.databaseUrl;

  if (!usePglite && options.databaseUrl) {
    const pool = new Pool({
      connectionString: options.databaseUrl,
      max: isVercel ? 5 : 20,
      idleTimeoutMillis: isVercel ? 10_000 : 30_000,
      connectionTimeoutMillis: 5_000,
    });

    if (isVercel) {
      attachDatabasePool(pool);
    }

    // Verify connectivity early with a clear error message.
    await pool.query('SELECT 1');

    return {
      driver: 'pg',
      async query<T extends QueryResultRow = QueryResultRow>(
        text: string,
        params: unknown[] = []
      ): Promise<QueryResult<T>> {
        const res = await pool.query<T>(text, params);
        return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
      },
      async exec(sql: string): Promise<void> {
        await pool.query(sql);
      },
      async withTransaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const tx: Queryable = {
            async query<R extends QueryResultRow = QueryResultRow>(
              text: string,
              params: unknown[] = []
            ) {
              const res = await client.query<R>(text, params);
              return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
            },
          };
          const result = await fn(tx);
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
      },
      async close(): Promise<void> {
        await pool.end();
      },
    };
  }

  // Embedded PostgreSQL (WASM) — full SQL dialect including CTEs, window functions,
  // CHECK/UNIQUE/FK constraints, FILTER aggregates, and views.
  const target = options.pgliteDir ?? 'memory://';
  if (target !== 'memory://') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }
  const pglite = target === 'memory://' ? new PGlite() : new PGlite(target);
  await pglite.waitReady;

  return {
    driver: 'pglite',
    async query<T extends QueryResultRow = QueryResultRow>(
      text: string,
      params: unknown[] = []
    ): Promise<QueryResult<T>> {
      const res = await pglite.query<T>(text, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
    async exec(sql: string): Promise<void> {
      await pglite.exec(sql);
    },
    async withTransaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      return pglite.transaction(async (rawTx) => {
        const tx: Queryable = {
          async query<R extends QueryResultRow = QueryResultRow>(
            text: string,
            params: unknown[] = []
          ) {
            const res = await rawTx.query<R>(text, params);
            return {
              rows: res.rows,
              rowCount: res.affectedRows ?? res.rows.length,
            };
          },
        };
        return fn(tx);
      });
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };
}
