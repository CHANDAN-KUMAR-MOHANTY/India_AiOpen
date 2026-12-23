import { EventEmitter } from 'node:events';
import { createClient, type RedisClientType } from 'redis';
import type { BallRecord } from '../types/index.js';

export type MatchEvent =
  | { type: 'ball'; matchId: string; ball: BallRecord }
  | { type: 'commentary'; matchId: string; seq: number; commentary: string }
  | { type: 'chat'; matchId: string; message: Record<string, unknown> }
  | { type: 'debate'; matchId: string; debate: Record<string, unknown> }
  | { type: 'prediction_scored'; matchId: string; innings: number; overNumber: number; loopNumber: number };

export interface PubSubBus {
  mode: 'redis' | 'memory';
  publish(event: MatchEvent): Promise<void>;
  subscribe(handler: (event: MatchEvent) => void): () => void;
  close(): Promise<void>;
}

const CHANNEL = 'krikbuzz:events';

/**
 * Redis Pub/Sub event bus for horizontal scaling across 2+ API/WebSocket instances.
 * Falls back transparently to an in-process EventEmitter when REDIS_ENABLED=false
 * so single-instance development and unit tests run with zero external dependencies.
 */
export async function createPubSubBus(options: {
  redisEnabled: boolean;
  redisUrl: string;
}): Promise<PubSubBus> {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(1000);

  if (!options.redisEnabled) {
    return {
      mode: 'memory',
      async publish(event: MatchEvent): Promise<void> {
        emitter.emit('event', event);
      },
      subscribe(handler: (event: MatchEvent) => void): () => void {
        emitter.on('event', handler);
        return () => emitter.off('event', handler);
      },
      async close(): Promise<void> {
        emitter.removeAllListeners();
      },
    };
  }

  const pubClient: RedisClientType = createClient({ url: options.redisUrl });
  const subClient: RedisClientType = pubClient.duplicate();

  pubClient.on('error', (err) => console.error('[redis:pub] error:', err.message));
  subClient.on('error', (err) => console.error('[redis:sub] error:', err.message));

  await Promise.all([pubClient.connect(), subClient.connect()]);

  await subClient.subscribe(CHANNEL, (raw) => {
    try {
      const event = JSON.parse(raw) as MatchEvent;
      emitter.emit('event', event);
    } catch (err) {
      console.error('[redis:sub] invalid JSON payload:', err);
    }
  });

  return {
    mode: 'redis',
    async publish(event: MatchEvent): Promise<void> {
      await pubClient.publish(CHANNEL, JSON.stringify(event));
    },
    subscribe(handler: (event: MatchEvent) => void): () => void {
      emitter.on('event', handler);
      return () => emitter.off('event', handler);
    },
    async close(): Promise<void> {
      emitter.removeAllListeners();
      await subClient.unsubscribe(CHANNEL);
      await Promise.all([pubClient.quit(), subClient.quit()]);
    },
  };
}
