import { createClient, type RedisClientType } from 'redis';

export interface RateLimitDecision {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/**
 * Sliding-window rate limiter: default 5 messages per 10 seconds per user.
 * - Uses Redis sorted sets when Redis is enabled (shared across 2+ API instances).
 * - Falls back cleanly to in-memory timestamps in single-instance dev/test mode.
 */
export class ChatRateLimiter {
  private readonly memoryBuckets = new Map<string, number[]>();
  private redis: RedisClientType | null = null;

  constructor(
    private readonly maxMessages = 5,
    private readonly windowMs = 10_000
  ) {}

  async connectRedis(redisUrl: string): Promise<void> {
    const client: RedisClientType = createClient({ url: redisUrl });
    client.on('error', (err) => console.error('[redis:ratelimit] error:', err.message));
    await client.connect();
    this.redis = client;
  }

  async check(key: string): Promise<RateLimitDecision> {
    const now = Date.now();
    const cutoff = now - this.windowMs;

    if (this.redis) {
      const redisKey = `rl:chat:${key}`;
      const member = `${now}-${Math.random().toString(36).slice(2, 8)}`;
      await this.redis.zRemRangeByScore(redisKey, 0, cutoff);
      const count = await this.redis.zCard(redisKey);

      if (count >= this.maxMessages) {
        const oldest = await this.redis.zRangeWithScores(redisKey, 0, 0);
        const oldestTs = oldest[0]?.score ?? now;
        const retryMs = Math.max(1000, this.windowMs - (now - oldestTs));
        return { allowed: false, count, retryAfterSeconds: Math.ceil(retryMs / 1000) };
      }

      await this.redis.zAdd(redisKey, { score: now, value: member });
      await this.redis.pExpire(redisKey, this.windowMs);
      return { allowed: true, count: count + 1, retryAfterSeconds: 0 };
    }

    // In-memory sliding window fallback
    const timestamps = (this.memoryBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (timestamps.length >= this.maxMessages) {
      const oldestTs = timestamps[0] ?? now;
      const retryMs = Math.max(1000, this.windowMs - (now - oldestTs));
      this.memoryBuckets.set(key, timestamps);
      return { allowed: false, count: timestamps.length, retryAfterSeconds: Math.ceil(retryMs / 1000) };
    }

    timestamps.push(now);
    this.memoryBuckets.set(key, timestamps);
    return { allowed: true, count: timestamps.length, retryAfterSeconds: 0 };
  }

  async close(): Promise<void> {
    if (this.redis) {
      await this.redis.quit();
      this.redis = null;
    }
    this.memoryBuckets.clear();
  }
}
