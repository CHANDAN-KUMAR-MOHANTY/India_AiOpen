import type { Database } from '../db/database.js';
import type { PubSubBus } from './pubsub.js';
import {
  createHttpError,
  type LeaderboardEntry,
  type PredictionBucket,
  type PredictionRecord,
} from '../types/index.js';

interface PredictionRow {
  [column: string]: unknown;
  id: string | number;
  match_id: string;
  user_id: string | number;
  loop_number: number;
  innings: number;
  over_number: number;
  bucket: PredictionBucket;
  status: 'locked' | 'scored';
  actual_runs: number | null;
  points: number | null;
  created_at: string | Date;
  scored_at: string | Date | null;
}

function mapPrediction(row: PredictionRow): PredictionRecord {
  return {
    id: Number(row.id),
    matchId: row.match_id,
    userId: Number(row.user_id),
    loopNumber: Number(row.loop_number),
    innings: Number(row.innings),
    overNumber: Number(row.over_number),
    bucket: row.bucket,
    status: row.status,
    actualRuns: row.actual_runs === null ? null : Number(row.actual_runs),
    points: row.points === null ? null : Number(row.points),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    scoredAt:
      row.scored_at === null
        ? null
        : row.scored_at instanceof Date
        ? row.scored_at.toISOString()
        : String(row.scored_at),
  };
}

/**
 * Pure bucket helper (mirrored in SQL CASE expression in scoreOver()).
 */
export function getRunsBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scoreBucketPrediction(predicted: PredictionBucket, actualRuns: number): number {
  const actual = getRunsBucket(actualRuns);
  if (predicted === actual) return 10;
  if (
    (predicted === '0-5' && actual === '6-10') ||
    (predicted === '6-10' && (actual === '0-5' || actual === '11+')) ||
    (predicted === '11+' && actual === '6-10')
  ) {
    return 3;
  }
  return 0;
}

/**
 * Prediction Service:
 * - One prediction per fan per (match, loop_number, innings, over_number).
 * - Locks automatically as soon as the target over begins (even 1 ball bowled).
 * - Scores atomically in PostgreSQL using CTE + UPDATE ... FROM:
 *     10 pts = exact bucket, 3 pts = adjacent bucket, 0 pts = miss.
 */
export class PredictionService {
  constructor(
    private readonly db: Database,
    private readonly pubsub: PubSubBus
  ) {}

  async submitPrediction(input: {
    matchId: string;
    userId: number;
    innings: number;
    over: number;
    bucket: PredictionBucket;
  }): Promise<PredictionRecord> {
    return this.db.withTransaction(async (tx) => {
      const matchRes = await tx.query<{
        id: string;
        overs_per_innings: number;
        current_loop: number;
        current_innings: number;
        current_over: number;
        current_legal_ball: number;
      }>(
        `SELECT id, overs_per_innings, current_loop, current_innings, current_over, current_legal_ball
         FROM matches
         WHERE id = $1
         FOR UPDATE`,
        [input.matchId]
      );

      if (matchRes.rows.length === 0) {
        throw createHttpError(404, `Match '${input.matchId}' not found.`, 'MATCH_NOT_FOUND');
      }

      const m = matchRes.rows[0];
      const loopNumber = Number(m.current_loop);
      const currentInnings = Number(m.current_innings);
      const oversPerInnings = Number(m.overs_per_innings);

      if (input.innings < 1 || input.innings > 2) {
        throw createHttpError(400, 'innings must be 1 or 2.', 'INVALID_INNINGS');
      }
      if (input.over < 1 || input.over > oversPerInnings) {
        throw createHttpError(
          400,
          `over must be between 1 and ${oversPerInnings}.`,
          'INVALID_OVER'
        );
      }
      if (input.innings < currentInnings) {
        throw createHttpError(
          409,
          'Predictions are locked because this innings has already ended.',
          'OVER_LOCKED'
        );
      }

      // Check if ANY ball (legal or extra) has already been bowled in the target over of the current loop.
      const startedRes = await tx.query<{ cnt: string | number }>(
        `SELECT COUNT(*)::INTEGER AS cnt
         FROM balls
         WHERE match_id = $1
           AND loop_number = $2
           AND innings = $3
           AND over_number = $4`,
        [input.matchId, loopNumber, input.innings, input.over]
      );

      if (Number(startedRes.rows[0].cnt) > 0) {
        throw createHttpError(
          409,
          `Over ${input.over} (innings ${input.innings}) has already started — predictions are locked.`,
          'OVER_LOCKED'
        );
      }

      // Check duplicate (also enforced by PostgreSQL UNIQUE constraint!)
      const dupRes = await tx.query<{ id: string | number }>(
        `SELECT id FROM predictions
         WHERE match_id = $1 AND user_id = $2 AND loop_number = $3 AND innings = $4 AND over_number = $5`,
        [input.matchId, input.userId, loopNumber, input.innings, input.over]
      );
      if (dupRes.rows.length > 0) {
        throw createHttpError(
          409,
          'You have already submitted a prediction for this over.',
          'DUPLICATE_PREDICTION'
        );
      }

      const inserted = await tx.query<PredictionRow>(
        `INSERT INTO predictions (match_id, user_id, loop_number, innings, over_number, bucket, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'locked')
         RETURNING id, match_id, user_id, loop_number, innings, over_number, bucket, status, actual_runs, points, created_at, scored_at`,
        [input.matchId, input.userId, loopNumber, input.innings, input.over, input.bucket]
      );

      return mapPrediction(inserted.rows[0]);
    });
  }

  /**
   * Scores every locked prediction for a completed over using a single CTE + UPDATE ... FROM query.
   */
  async scoreCompletedOver(
    matchId: string,
    loopNumber: number,
    innings: number,
    overNumber: number
  ): Promise<number> {
    const res = await this.db.query<{ id: string | number }>(
      `WITH over_result AS (
          SELECT
              match_id,
              loop_number,
              innings,
              over_number,
              SUM(runs_batter + runs_extras)::SMALLINT AS actual_runs,
              CASE
                  WHEN SUM(runs_batter + runs_extras) <= 5 THEN '0-5'
                  WHEN SUM(runs_batter + runs_extras) <= 10 THEN '6-10'
                  ELSE '11+'
              END AS actual_bucket
          FROM balls
          WHERE match_id = $1
            AND loop_number = $2
            AND innings = $3
            AND over_number = $4
          GROUP BY match_id, loop_number, innings, over_number
      )
      UPDATE predictions p
      SET
          status = 'scored',
          actual_runs = r.actual_runs,
          points = CASE
              WHEN p.bucket = r.actual_bucket THEN 10
              WHEN (p.bucket = '0-5'  AND r.actual_bucket = '6-10')
                OR (p.bucket = '6-10' AND r.actual_bucket IN ('0-5', '11+'))
                OR (p.bucket = '11+'  AND r.actual_bucket = '6-10') THEN 3
              ELSE 0
          END,
          scored_at = NOW()
      FROM over_result r
      WHERE p.match_id = r.match_id
        AND p.loop_number = r.loop_number
        AND p.innings = r.innings
        AND p.over_number = r.over_number
        AND p.status = 'locked'
      RETURNING p.id`,
      [matchId, loopNumber, innings, overNumber]
    );

    if (res.rows.length > 0) {
      await this.pubsub.publish({
        type: 'prediction_scored',
        matchId,
        loopNumber,
        innings,
        overNumber,
      });
    }

    return res.rows.length;
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const res = await this.db.query<{
      rank: number;
      user_id: string | number;
      user_name: string;
      points: number;
      exact_hits: number;
      adjacent_hits: number;
      scored_predictions: number;
      total_predictions: number;
      exact_accuracy_pct: string | number;
    }>(
      `SELECT rank, user_id, user_name, points, exact_hits, adjacent_hits,
              scored_predictions, total_predictions, exact_accuracy_pct
       FROM v_prediction_leaderboard
       WHERE match_id = $1
       ORDER BY rank ASC, user_name ASC`,
      [matchId]
    );

    return res.rows.map((r) => ({
      rank: Number(r.rank),
      userId: Number(r.user_id),
      userName: r.user_name,
      points: Number(r.points),
      exactHits: Number(r.exact_hits),
      adjacentHits: Number(r.adjacent_hits),
      scoredPredictions: Number(r.scored_predictions),
      totalPredictions: Number(r.total_predictions),
      exactAccuracyPct: Number(r.exact_accuracy_pct),
    }));
  }

  async getUserPredictions(matchId: string, userId: number): Promise<PredictionRecord[]> {
    const res = await this.db.query<PredictionRow>(
      `SELECT id, match_id, user_id, loop_number, innings, over_number,
              bucket, status, actual_runs, points, created_at, scored_at
       FROM predictions
       WHERE match_id = $1 AND user_id = $2
       ORDER BY loop_number DESC, innings DESC, over_number DESC
       LIMIT 30`,
      [matchId, userId]
    );
    return res.rows.map(mapPrediction);
  }
}
