import type { Database } from '../db/database.js';
import type { LlmProvider } from '../ai/llmProvider.js';
import type { ChatRateLimiter } from './rateLimiter.js';
import type { PubSubBus } from './pubsub.js';
import { createHttpError } from '../types/index.js';

export interface ChatMessageRecord {
  id: number;
  matchId: string;
  userId: number;
  userName: string;
  ballSeq: number | null;
  replyToId: number | null;
  text: string;
  topicKey: string | null;
  loopNumber: number | null;
  overNumber: number | null;
  createdAt: string;
}

/**
 * Lightweight deterministic topic normalizer so Trending groups similar fan questions
 * once an over without requiring an external LLM call.
 */
export function extractTopicKey(text: string): string | null {
  const cleaned = text.toLowerCase().replace(/[^a-z0-9\s?]/g, ' ').trim();
  const isQuestion =
    cleaned.includes('?') ||
    /^(who|what|why|should|will|how|is|are|can)\b/.test(cleaned);
  if (!isQuestion) return null;

  const stopWords = new Set([
    'the', 'a', 'an', 'is', 'are', 'to', 'of', 'in', 'for', 'on', 'with',
    'this', 'that', 'it', 'be', 'do', 'we', 'you', 'they', 'should', 'now',
    'next', 'over', 'ball', 'bowl', 'bat', 'very', 'much', 'can', 'will',
  ]);
  const tokens = cleaned
    .replace(/\?/g, '')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !stopWords.has(t))
    .slice(0, 3)
    .sort();

  return tokens.length > 0 ? tokens.join('-') : null;
}

/**
 * Chat Service:
 * - Rate limit: 5 messages / 10 seconds (HTTP 429 beyond)
 * - Moderation: AI moderation with word-filter fallback (HTTP 422 on abuse)
 * - Stores ball_seq & reply_to_id for thread moments and deep links (?msg=<id>)
 */
export class ChatService {
  constructor(
    private readonly db: Database,
    private readonly rateLimiter: ChatRateLimiter,
    private readonly llm: LlmProvider,
    private readonly pubsub: PubSubBus
  ) {}

  async postMessage(input: {
    matchId: string;
    userId: number;
    userName: string;
    text: string;
    ballSeq?: number | null;
    replyToId?: number | null;
  }): Promise<ChatMessageRecord> {
    // 1. Check rate limit FIRST (5 messages / 10s -> HTTP 429)
    const rl = await this.rateLimiter.check(`${input.matchId}:${input.userId}`);
    if (!rl.allowed) {
      throw createHttpError(
        429,
        `Rate limit exceeded (max 5 messages per 10 seconds). Retry in ${rl.retryAfterSeconds}s.`,
        'RATE_LIMITED'
      );
    }

    // 2. Verify match exists and fetch current loop/over for trending grouping
    const matchRes = await this.db.query<{ current_loop: number; current_over: number }>(
      `SELECT current_loop, current_over FROM matches WHERE id = $1`,
      [input.matchId]
    );
    if (matchRes.rows.length === 0) {
      throw createHttpError(404, `Match '${input.matchId}' not found.`, 'MATCH_NOT_FOUND');
    }
    const loopNumber = Number(matchRes.rows[0].current_loop);
    const overNumber = Math.max(1, Number(matchRes.rows[0].current_over || 1));

    // 3. Moderate text (AI moderation -> word filter fallback -> HTTP 422)
    const moderation = await this.llm.moderateMessage(input.text);
    const topicKey = extractTopicKey(input.text);

    if (!moderation.allowed) {
      await this.db.query(
        `INSERT INTO chat_messages (
            match_id, user_id, ball_seq, reply_to_id, text,
            moderation_status, moderation_reason, topic_key, loop_number, over_number
         )
         VALUES ($1, $2, $3, $4, $5, 'blocked', $6, NULL, $7, $8)`,
        [
          input.matchId,
          input.userId,
          input.ballSeq ?? null,
          input.replyToId ?? null,
          input.text.trim(),
          moderation.reason ?? 'Blocked by moderation',
          loopNumber,
          overNumber,
        ]
      );
      throw createHttpError(
        422,
        moderation.reason ?? 'Message blocked by moderation.',
        'MODERATION_BLOCKED'
      );
    }

    // 4. Persist approved message
    const inserted = await this.db.query<{
      id: string | number;
      match_id: string;
      user_id: string | number;
      ball_seq: number | null;
      reply_to_id: string | number | null;
      text: string;
      topic_key: string | null;
      loop_number: number | null;
      over_number: number | null;
      created_at: string | Date;
    }>(
      `INSERT INTO chat_messages (
          match_id, user_id, ball_seq, reply_to_id, text,
          moderation_status, topic_key, loop_number, over_number
       )
       VALUES ($1, $2, $3, $4, $5, 'approved', $6, $7, $8)
       RETURNING id, match_id, user_id, ball_seq, reply_to_id, text,
                 topic_key, loop_number, over_number, created_at`,
      [
        input.matchId,
        input.userId,
        input.ballSeq ?? null,
        input.replyToId ?? null,
        input.text.trim(),
        topicKey,
        loopNumber,
        overNumber,
      ]
    );

    const row = inserted.rows[0];
    const message: ChatMessageRecord = {
      id: Number(row.id),
      matchId: row.match_id,
      userId: Number(row.user_id),
      userName: input.userName,
      ballSeq: row.ball_seq === null ? null : Number(row.ball_seq),
      replyToId: row.reply_to_id === null ? null : Number(row.reply_to_id),
      text: row.text,
      topicKey: row.topic_key,
      loopNumber: row.loop_number === null ? null : Number(row.loop_number),
      overNumber: row.over_number === null ? null : Number(row.over_number),
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };

    await this.pubsub.publish({
      type: 'chat',
      matchId: input.matchId,
      message: message as unknown as Record<string, unknown>,
    });

    return message;
  }

  async listMessages(matchId: string, opts: { ballSeq?: number; limit?: number } = {}): Promise<ChatMessageRecord[]> {
    const limit = Math.max(1, Math.min(opts.limit ?? 80, 200));
    const params: unknown[] = [matchId];
    let sql = `
      SELECT c.id, c.match_id, c.user_id, u.name AS user_name, c.ball_seq, c.reply_to_id,
             c.text, c.topic_key, c.loop_number, c.over_number, c.created_at
      FROM chat_messages c
      INNER JOIN users u ON u.id = c.user_id
      WHERE c.match_id = $1
        AND c.moderation_status = 'approved'
    `;
    if (opts.ballSeq !== undefined) {
      params.push(opts.ballSeq);
      sql += ` AND c.ball_seq = $${params.length}`;
    }
    params.push(limit);
    sql += ` ORDER BY c.created_at DESC, c.id DESC LIMIT $${params.length}`;

    const res = await this.db.query<{
      id: string | number;
      match_id: string;
      user_id: string | number;
      user_name: string;
      ball_seq: number | null;
      reply_to_id: string | number | null;
      text: string;
      topic_key: string | null;
      loop_number: number | null;
      over_number: number | null;
      created_at: string | Date;
    }>(sql, params);

    return res.rows.reverse().map((row) => ({
      id: Number(row.id),
      matchId: row.match_id,
      userId: Number(row.user_id),
      userName: row.user_name,
      ballSeq: row.ball_seq === null ? null : Number(row.ball_seq),
      replyToId: row.reply_to_id === null ? null : Number(row.reply_to_id),
      text: row.text,
      topicKey: row.topic_key,
      loopNumber: row.loop_number === null ? null : Number(row.loop_number),
      overNumber: row.over_number === null ? null : Number(row.over_number),
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    }));
  }
}
