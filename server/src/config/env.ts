import 'dotenv/config';
import path from 'node:path';

/**
 * Centralized environment configuration.
 * All secrets live in environment variables (never hardcoded in source).
 */
export interface AppConfig {
  nodeEnv: string;
  port: number;
  host: string;
  corsOrigin: string;
  instanceId: string;
  databaseUrl: string;
  usePglite: boolean;
  pgliteDir: string;
  redisUrl: string;
  redisEnabled: boolean;
  jwtSecret: string;
  jwtExpiresIn: string;
  adminEmail: string;
  adminPassword: string;
  adminName: string;
  demoSimulatorEnabled: boolean;
  demoBallIntervalMs: number;
  demoOversPerInnings: number;
  photoUploadAllowlist: string[];
  uploadDir: string;
  llmEnabled: boolean;
  llmProvider: 'mock' | 'gemini' | 'openai';
  llmApiKey: string;
  llmModel: string;
  llmTimeoutMs: number;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const isVercel = Boolean(process.env.VERCEL);
  const nodeEnv = overrides.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const jwtSecret = overrides.jwtSecret ?? process.env.JWT_SECRET ?? '';

  if (!jwtSecret && nodeEnv === 'production') {
    throw new Error('JWT_SECRET environment variable must be set in production.');
  }

  const databaseUrl =
    overrides.databaseUrl ??
    process.env.DATABASE_URL_POOLED ??
    process.env.DATABASE_URL ??
    process.env.POSTGRES_URL ??
    '';

  const allowlistRaw = process.env.PHOTO_UPLOAD_ALLOWLIST ?? 'admin@krikbuzz.local,photographer@krikbuzz.local';
  const llmProviderRaw = (overrides.llmProvider ?? process.env.LLM_PROVIDER ?? 'mock').toLowerCase();
  const llmProvider =
    llmProviderRaw === 'gemini' || llmProviderRaw === 'openai' ? llmProviderRaw : 'mock';

  return {
    nodeEnv,
    port: Number(overrides.port ?? process.env.PORT ?? 4000),
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    corsOrigin: overrides.corsOrigin ?? process.env.CORS_ORIGIN ?? 'http://localhost:3000',
    instanceId: overrides.instanceId ?? process.env.INSTANCE_ID ?? (isVercel ? 'vercel-fn' : 'api-1'),
    databaseUrl,
    usePglite:
      overrides.usePglite ??
      (isVercel ? false : process.env.USE_PGLITE === 'true' || !databaseUrl),
    pgliteDir: overrides.pgliteDir ?? process.env.PGLITE_DIR ?? path.resolve(process.cwd(), 'data', 'pglite'),
    redisUrl: overrides.redisUrl ?? process.env.REDIS_URL ?? 'redis://localhost:6379',
    redisEnabled: overrides.redisEnabled ?? process.env.REDIS_ENABLED === 'true',
    // Development-only fallback so `npm run test` works cleanly without leaking prod secrets.
    jwtSecret: jwtSecret || 'dev-only-insecure-secret-set-JWT_SECRET-in-env',
    jwtExpiresIn: overrides.jwtExpiresIn ?? process.env.JWT_EXPIRES_IN ?? '7d',
    adminEmail: overrides.adminEmail ?? process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.local',
    adminPassword: overrides.adminPassword ?? process.env.ADMIN_PASSWORD ?? 'Admin@ChangeMe123',
    adminName: overrides.adminName ?? process.env.ADMIN_NAME ?? 'Match Admin',
    demoSimulatorEnabled:
      overrides.demoSimulatorEnabled ??
      (isVercel
        ? process.env.DEMO_SIMULATOR_ENABLED === 'true'
        : process.env.DEMO_SIMULATOR_ENABLED !== 'false'),
    demoBallIntervalMs: Number(
      overrides.demoBallIntervalMs ?? process.env.DEMO_BALL_INTERVAL_MS ?? 2500
    ),
    demoOversPerInnings: Number(
      overrides.demoOversPerInnings ?? process.env.DEMO_OVERS_PER_INNINGS ?? 5
    ),
    photoUploadAllowlist:
      overrides.photoUploadAllowlist ??
      allowlistRaw
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    uploadDir:
      overrides.uploadDir ??
      process.env.UPLOAD_DIR ??
      (isVercel ? '/tmp/uploads' : path.resolve(process.cwd(), 'uploads')),
    llmEnabled: overrides.llmEnabled ?? process.env.LLM_ENABLED === 'true',
    llmProvider,
    llmApiKey: overrides.llmApiKey ?? process.env.LLM_API_KEY ?? '',
    llmModel: overrides.llmModel ?? process.env.LLM_MODEL ?? 'gemini-2.0-flash',
    llmTimeoutMs: Number(overrides.llmTimeoutMs ?? process.env.LLM_TIMEOUT_MS ?? 4000),
  };
}
