import type { Database } from '../db/database.js';
import type { BallRecord, ExtraType, WicketType } from '../types/index.js';
import { createHttpError } from '../types/index.js';
import { mapBallRow } from './matchService.js';
import type { PubSubBus } from './pubsub.js';

const TEAM_LINEUPS: Record<string, string[]> = {
  'India XI': [
    'R. Sharma',
    'V. Kohli',
    'S. Gill',
    'S. Yadav',
    'H. Pandya',
    'R. Jadeja',
    'J. Bumrah',
    'M. Siraj',
  ],
  'Australia XI': [
    'T. Head',
    'M. Marsh',
    'S. Smith',
    'G. Maxwell',
    'M. Stoinis',
    'P. Cummins',
    'M. Starc',
    'A. Zampa',
  ],
};

export interface SimulateBallInput {
  runsBatter?: number;
  runsExtras?: number;
  extraType?: ExtraType;
  isWicket?: boolean;
  wicketType?: WicketType;
  batter?: string;
  bowler?: string;
}

export interface BallDeliveredContext {
  ball: BallRecord;
  overCompleted: boolean;
  inningsCompleted: boolean;
  loopRolledOver: boolean;
}

/**
 * Generates realistic cricket deliveries and persists them inside a
 * PostgreSQL transaction so `seq` strictly increases and never resets.
 *
 * Rules guaranteed:
 * - Wides & no-balls add runs, have is_legal = false, legal_ball_number = null.
 * - `loop_number` increments when the demo match restarts after innings 2.
 * - Ball event is published FIRST before any slow LLM commentary runs.
 */
export class SimulatorService {
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private readonly listeners: Array<(ctx: BallDeliveredContext) => Promise<void> | void> = [];

  constructor(
    private readonly db: Database,
    private readonly pubsub: PubSubBus,
    private readonly defaultIntervalMs = 2500
  ) {}

  onBallDelivered(handler: (ctx: BallDeliveredContext) => Promise<void> | void): void {
    this.listeners.push(handler);
  }

  private pickLineup(team: string): string[] {
    return TEAM_LINEUPS[team] ?? ['Batter 1', 'Batter 2', 'Batter 3', 'Batter 4', 'Batter 5'];
  }

  private generateRandomOutcome(): Required<
    Pick<SimulateBallInput, 'runsBatter' | 'runsExtras' | 'extraType' | 'isWicket' | 'wicketType'>
  > {
    const r = Math.random();
    if (r < 0.08) {
      const types: NonNullable<WicketType>[] = ['bowled', 'caught', 'lbw', 'run_out', 'stumped'];
      return {
        runsBatter: 0,
        runsExtras: 0,
        extraType: null,
        isWicket: true,
        wicketType: types[Math.floor(Math.random() * types.length)],
      };
    }
    if (r < 0.14) {
      return { runsBatter: 0, runsExtras: 1, extraType: 'wide', isWicket: false, wicketType: null };
    }
    if (r < 0.17) {
      return { runsBatter: 1, runsExtras: 1, extraType: 'no_ball', isWicket: false, wicketType: null };
    }
    if (r < 0.42) {
      return { runsBatter: 0, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    }
    if (r < 0.68) {
      return { runsBatter: 1, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    }
    if (r < 0.79) {
      return { runsBatter: 2, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    }
    if (r < 0.82) {
      return { runsBatter: 3, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    }
    if (r < 0.93) {
      return { runsBatter: 4, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
    }
    return { runsBatter: 6, runsExtras: 0, extraType: null, isWicket: false, wicketType: null };
  }

  /**
   * Generates deterministic, crisp ball-only fallback commentary immediately.
   * Never hallucinates unstored stats.
   */
  buildTemplateCommentary(ball: BallRecord): string {
    const overLabel = `${ball.overNumber - 1}.${ball.legalBallNumber ?? ball.ballInOver}`;
    if (ball.isWicket) {
      return `WICKET! (${overLabel}) ${ball.batter} dismissed (${ball.wicketType ?? 'out'}) by ${ball.bowler}!`;
    }
    if (ball.extraType === 'wide') {
      return `Wide ball from ${ball.bowler}. +${ball.runsExtras} extra to ${ball.battingTeam}.`;
    }
    if (ball.extraType === 'no_ball') {
      const total = ball.runsBatter + ball.runsExtras;
      return `No-ball by ${ball.bowler}! ${total} run${total === 1 ? '' : 's'} added; free ball coming up.`;
    }
    if (ball.runsBatter === 6) {
      return `SIX! ${ball.batter} launches ${ball.bowler} cleanly over the ropes!`;
    }
    if (ball.runsBatter === 4) {
      return `FOUR! Crisp boundary by ${ball.batter} off ${ball.bowler}.`;
    }
    if (ball.runsBatter === 0) {
      return `Dot ball. Tight line from ${ball.bowler} to ${ball.batter}.`;
    }
    return `${ball.runsBatter} run${ball.runsBatter === 1 ? '' : 's'} taken by ${ball.batter} off ${ball.bowler}.`;
  }

  async deliverBall(matchId: string, override?: SimulateBallInput): Promise<BallDeliveredContext> {
    const baseOutcome =
      override && override.runsBatter !== undefined
        ? {
            runsBatter: override.runsBatter,
            runsExtras: override.runsExtras ?? 0,
            extraType: override.extraType ?? null,
            isWicket: override.isWicket ?? false,
            wicketType: override.wicketType ?? null,
          }
        : this.generateRandomOutcome();
    const outcome = {
      ...baseOutcome,
      ...(override ?? {}),
    };

    const extraType = outcome.extraType ?? null;
    const isLegal = extraType !== 'wide' && extraType !== 'no_ball';
    const runsBatter = Math.max(0, Math.min(6, Math.trunc(outcome.runsBatter ?? 0)));
    const runsExtras = Math.max(0, Math.min(7, Math.trunc(outcome.runsExtras ?? 0)));
    const isWicket = Boolean(outcome.isWicket);
    const wicketType = isWicket ? outcome.wicketType ?? 'caught' : null;

    const ctx = await this.db.withTransaction(async (tx) => {
      const matchRes = await tx.query<{
        id: string;
        team_a: string;
        team_b: string;
        overs_per_innings: number;
        current_loop: number;
        current_innings: number;
        current_over: number;
        current_legal_ball: number;
        last_seq: number;
      }>(
        `SELECT id, team_a, team_b, overs_per_innings, current_loop,
                current_innings, current_over, current_legal_ball, last_seq
         FROM matches
         WHERE id = $1
         FOR UPDATE`,
        [matchId]
      );

      if (matchRes.rows.length === 0) {
        throw createHttpError(404, `Match '${matchId}' not found.`, 'MATCH_NOT_FOUND');
      }

      const m = matchRes.rows[0];
      const nextSeq = Number(m.last_seq) + 1;
      const loopNumber = Number(m.current_loop);
      const innings = Number(m.current_innings);
      const oversPerInnings = Number(m.overs_per_innings);
      const currentLegalInOver = Number(m.current_legal_ball);

      // Determine which over this ball belongs to (1-indexed)
      const overNumber = Math.max(1, Number(m.current_over) === 0 ? 1 : Number(m.current_over));

      // Count balls already delivered in this exact (loop, innings, over)
      const countRes = await tx.query<{ cnt: string | number }>(
        `SELECT COUNT(*)::INTEGER AS cnt
         FROM balls
         WHERE match_id = $1 AND loop_number = $2 AND innings = $3 AND over_number = $4`,
        [matchId, loopNumber, innings, overNumber]
      );
      const ballInOver = Number(countRes.rows[0].cnt) + 1;
      const legalBallNumber = isLegal ? currentLegalInOver + 1 : null;

      const battingTeam = innings === 1 ? m.team_a : m.team_b;
      const bowlingTeam = innings === 1 ? m.team_b : m.team_a;
      const batters = this.pickLineup(battingTeam);
      const bowlers = this.pickLineup(bowlingTeam);
      const batter = override?.batter ?? batters[(overNumber + Math.floor(ballInOver / 3)) % 5];
      const bowler = override?.bowler ?? bowlers[Math.max(4, (bowlers.length - 1 - (overNumber % 4)))];

      const insertRes = await tx.query(
        `INSERT INTO balls (
            match_id, seq, loop_number, innings, over_number, ball_in_over, legal_ball_number,
            batting_team, bowling_team, batter, bowler, runs_batter, runs_extras,
            extra_type, is_legal, is_wicket, wicket_type, commentary
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, NULL)
         RETURNING seq, match_id, loop_number, innings, over_number, ball_in_over, legal_ball_number,
                   batting_team, bowling_team, batter, bowler, runs_batter, runs_extras,
                   extra_type, is_legal, is_wicket, wicket_type, commentary, created_at`,
        [
          matchId,
          nextSeq,
          loopNumber,
          innings,
          overNumber,
          ballInOver,
          legalBallNumber,
          battingTeam,
          bowlingTeam,
          batter,
          bowler,
          runsBatter,
          runsExtras,
          extraType,
          isLegal,
          isWicket,
          wicketType,
        ]
      );

      const ball = mapBallRow(insertRes.rows[0] as never);

      // Advance match cursor accurately
      let nextLoop = loopNumber;
      let nextInnings = innings;
      let nextOver = overNumber;
      let nextLegal = isLegal ? currentLegalInOver + 1 : currentLegalInOver;
      let overCompleted = false;
      let inningsCompleted = false;
      let loopRolledOver = false;

      if (nextLegal >= 6) {
        overCompleted = true;
        nextLegal = 0;

        if (overNumber >= oversPerInnings) {
          inningsCompleted = true;
          if (innings === 1) {
            nextInnings = 2;
            nextOver = 1;
          } else {
            // Loop forever for demo match — `seq` NEVER resets!
            loopRolledOver = true;
            nextLoop = loopNumber + 1;
            nextInnings = 1;
            nextOver = 1;
          }
        } else {
          nextOver = overNumber + 1;
        }
      }

      await tx.query(
        `UPDATE matches
         SET current_loop = $2,
             current_innings = $3,
             current_over = $4,
             current_legal_ball = $5,
             last_seq = $6,
             updated_at = NOW()
         WHERE id = $1`,
        [matchId, nextLoop, nextInnings, nextOver, nextLegal, nextSeq]
      );

      return { ball, overCompleted, inningsCompleted, loopRolledOver };
    });

    // Rule: Broadcast the ball FIRST (fast, zero LLM latency)
    await this.pubsub.publish({ type: 'ball', matchId, ball: ctx.ball });

    // Notify post-ball hooks asynchronously (prediction scoring, AI commentary, debates)
    for (const listener of this.listeners) {
      Promise.resolve(listener(ctx)).catch((err) => {
        console.error('[simulator] post-ball listener error:', err);
      });
    }

    return ctx;
  }

  startDemoLoop(matchId = 'demo', intervalMs = this.defaultIntervalMs): void {
    if (this.timer) return;
    const safeInterval = Math.max(500, Math.min(intervalMs, 3000));
    this.timer = setInterval(async () => {
      if (this.isTicking) return;
      this.isTicking = true;
      try {
        await this.deliverBall(matchId);
      } catch (err) {
        console.error('[simulator] demo tick failed:', err);
      } finally {
        this.isTicking = false;
      }
    }, safeInterval);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
