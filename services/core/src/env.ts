import { randomBytes } from 'node:crypto';
import type { AIProviderConfig } from '@mirro/shared';

export interface MirroConfig {
  nodeEnv: string;
  port: number;
  realtimePort: number;
  corsOrigin: string;
  publicAppUrl: string;
  embeddedRealtime: boolean;
  embeddedWorker: boolean;
  jwtSecret: string;
  tokenTtlSeconds: number;
  evalMode: boolean;
  databaseUrl: string;
  redisUrl: string;
  compactEveryUpdates: number;
  compactIntervalMs: number;
  ai: AIProviderConfig;
  instanceId: string;
}

function parseBool(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value === '') return defaultValue;
  return value.toLowerCase() === 'true' || value === '1';
}

function parseIntSafe(value: string | undefined, defaultValue: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : defaultValue;
}

let generatedDevSecret: string | null = null;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): MirroConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  let jwtSecret = env.JWT_SECRET ?? '';
  if (!jwtSecret) {
    if (nodeEnv === 'production') {
      throw new Error('JWT_SECRET must be set in production.');
    }
    generatedDevSecret ??= randomBytes(32).toString('hex');
    jwtSecret = generatedDevSecret;
  }

  const rawProvider = (env.AI_PROVIDER ?? 'auto').toLowerCase();
  const provider: AIProviderConfig['provider'] =
    rawProvider === 'gemini' || rawProvider === 'openai' || rawProvider === 'mock'
      ? rawProvider
      : 'auto';

  return {
    nodeEnv,
    port: parseIntSafe(env.PORT, 3001),
    realtimePort: parseIntSafe(env.REALTIME_PORT, 3002),
    corsOrigin: env.CORS_ORIGIN ?? '*',
    publicAppUrl: env.PUBLIC_APP_URL ?? 'http://localhost:5173',
    embeddedRealtime: parseBool(env.EMBEDDED_REALTIME, true),
    embeddedWorker: parseBool(env.EMBEDDED_WORKER, true),
    jwtSecret,
    tokenTtlSeconds: parseIntSafe(env.TOKEN_TTL_SECONDS, 60 * 60 * 24 * 7),
    // Explicitly disabled by default unless EVAL_MODE=true
    evalMode: parseBool(env.EVAL_MODE, false),
    databaseUrl: env.DATABASE_URL ?? '',
    redisUrl: env.REDIS_URL ?? '',
    compactEveryUpdates: parseIntSafe(env.COMPACT_EVERY_UPDATES, 50),
    compactIntervalMs: parseIntSafe(env.COMPACT_INTERVAL_MS, 60000),
    ai: {
      provider,
      geminiApiKey: env.GEMINI_API_KEY || undefined,
      openaiApiKey: env.OPENAI_API_KEY || undefined,
      model: env.AI_MODEL || undefined,
    },
    instanceId: env.INSTANCE_ID || `inst-${randomBytes(4).toString('hex')}`,
  };
}
