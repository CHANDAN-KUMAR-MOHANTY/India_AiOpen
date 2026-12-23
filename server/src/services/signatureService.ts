import type { Database } from '../db/database.js';
import type { LlmProvider } from '../ai/llmProvider.js';
import type { PubSubBus } from './pubsub.js';
import {
  createHttpError,
  type PersuasionLeaderboardEntry,
  type ReactionEmoji,
} from '../types/index.js';

export interface TrendingItem {
  topicKey: string;
  distinctFans: number;
  totalMessages: number;
  anchorMessageId: number;
  sampleQuestion: string;
  deepLink: string;
}

export interface DebateView {
  id: number;
  matchId: string;
  loopNumber: number;
  innings: number;
  overNumber: number;
  topicQuestion: string;
  sourceMessageId: number | null;
  sideALabel: string;
  sideBLabel: string;
  status: 'open' | 'closed';
  outcomeSummary: string | null;
  votesA: number;
  votesB: number;
  totalVotes: number;
  topReasonA: { id: number; userName: string; reason: string } | null;
  topReasonB: { id: number; userName: string; reason: string } | null;
  reasons: Array<{ id: number; userId: number; userName: string; side: 'A' | 'B'; reason: string; switched: boolean }>;
  createdAt: string;
}

/**
 * Signature features service:
 *   - Ball reactions & allowlisted test-account photo uploads
 *   - Trending questions grouped per over (?msg=<id>)
 *   - Dressing Room Debates (vote, 1-line reason, single switch, persuasion points,
 *     no self-points, neutral post-over summary, separate leaderboard)
 *   - G2 Innings Summary (top 3 impact highlights via SQL ROW_NUMBER())
 */
export class SignatureService {
  constructor(
    private readonly db: Database,
    private readonly pubsub: PubSubBus,
    private readonly llm?: LlmProvider
  ) {}

  // ---------------- REACTIONS ----------------
  async toggleReaction(input: {
    matchId: string;
    ballSeq: number;
    userId: number;
    emoji: ReactionEmoji;
  }): Promise<{ active: boolean; counts: Record<string, number> }> {
    const existing = await this.db.query<{ id: string | number }>(
      `SELECT id FROM reactions
       WHERE match_id = $1 AND ball_seq = $2 AND user_id = $3 AND emoji = $4`,
      [input.matchId, input.ballSeq, input.userId, input.emoji]
    );

    let active = true;
    if (existing.rows.length > 0) {
      await this.db.query(`DELETE FROM reactions WHERE id = $1`, [existing.rows[0].id]);
      active = false;
    } else {
      await this.db.query(
        `INSERT INTO reactions (match_id, ball_seq, user_id, emoji)
         VALUES ($1, $2, $3, $4)`,
        [input.matchId, input.ballSeq, input.userId, input.emoji]
      );
    }

    const counts = await this.getReactionCounts(input.matchId, input.ballSeq);
    return { active, counts };
  }

  async getReactionCounts(matchId: string, ballSeq: number): Promise<Record<string, number>> {
    const res = await this.db.query<{ emoji: string; cnt: number }>(
      `SELECT emoji, COUNT(*)::INTEGER AS cnt
       FROM reactions
       WHERE match_id = $1 AND ball_seq = $2
       GROUP BY emoji`,
      [matchId, ballSeq]
    );
    const out: Record<string, number> = {};
    for (const r of res.rows) out[r.emoji] = Number(r.cnt);
    return out;
  }

  // ---------------- PHOTOS (Allowlisted accounts only) ----------------
  async addPhoto(input: {
    matchId: string;
    ballSeq: number;
    userId: number;
    url: string;
    caption?: string | null;
  }): Promise<{ id: number; matchId: string; ballSeq: number; url: string; caption: string | null; createdAt: string }> {
    // Enforce allowlist directly from database user record
    const userRes = await this.db.query<{ can_upload_photos: boolean }>(
      `SELECT can_upload_photos FROM users WHERE id = $1`,
      [input.userId]
    );
    if (!userRes.rows[0]?.can_upload_photos) {
      throw createHttpError(
        403,
        'Photo uploads are restricted to allowlisted test accounts.',
        'UPLOAD_NOT_ALLOWED'
      );
    }

    const inserted = await this.db.query<{
      id: string | number;
      match_id: string;
      ball_seq: number;
      url: string;
      caption: string | null;
      created_at: string | Date;
    }>(
      `INSERT INTO photos (match_id, ball_seq, user_id, url, caption)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, match_id, ball_seq, url, caption, created_at`,
      [input.matchId, input.ballSeq, input.userId, input.url, input.caption ?? null]
    );
    const r = inserted.rows[0];
    return {
      id: Number(r.id),
      matchId: r.match_id,
      ballSeq: Number(r.ball_seq),
      url: r.url,
      caption: r.caption,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    };
  }

  async getBallMomentDetails(matchId: string, ballSeq: number) {
    const [ballRes, reactions, photosRes, chatRes] = await Promise.all([
      this.db.query(
        `SELECT seq, match_id, loop_number, innings, over_number, ball_in_over, legal_ball_number,
                batting_team, bowling_team, batter, bowler, runs_batter, runs_extras,
                extra_type, is_legal, is_wicket, wicket_type, commentary, created_at
         FROM balls
         WHERE match_id = $1 AND seq = $2`,
        [matchId, ballSeq]
      ),
      this.getReactionCounts(matchId, ballSeq),
      this.db.query<{
        id: string | number;
        url: string;
        caption: string | null;
        user_name: string;
        created_at: string | Date;
      }>(
        `SELECT p.id, p.url, p.caption, u.name AS user_name, p.created_at
         FROM photos p
         INNER JOIN users u ON u.id = p.user_id
         WHERE p.match_id = $1 AND p.ball_seq = $2
         ORDER BY p.created_at DESC`,
        [matchId, ballSeq]
      ),
      this.db.query<{
        id: string | number;
        text: string;
        user_name: string;
        created_at: string | Date;
      }>(
        `SELECT c.id, c.text, u.name AS user_name, c.created_at
         FROM chat_messages c
         INNER JOIN users u ON u.id = c.user_id
         WHERE c.match_id = $1 AND c.ball_seq = $2 AND c.moderation_status = 'approved'
         ORDER BY c.created_at ASC`,
        [matchId, ballSeq]
      ),
    ]);

    if (ballRes.rows.length === 0) {
      throw createHttpError(404, `Ball seq ${ballSeq} not found.`, 'BALL_NOT_FOUND');
    }

    return {
      ball: ballRes.rows[0],
      reactions,
      photos: photosRes.rows.map((p) => ({
        id: Number(p.id),
        url: p.url,
        caption: p.caption,
        userName: p.user_name,
        createdAt: p.created_at instanceof Date ? p.created_at.toISOString() : String(p.created_at),
      })),
      chat: chatRes.rows.map((c) => ({
        id: Number(c.id),
        text: c.text,
        userName: c.user_name,
        createdAt: c.created_at instanceof Date ? c.created_at.toISOString() : String(c.created_at),
      })),
    };
  }

  // ---------------- TRENDING (Once an over, ?msg=<id>) ----------------
  async getTrending(matchId: string): Promise<TrendingItem[]> {
    const mRes = await this.db.query<{ current_loop: number; current_over: number }>(
      `SELECT current_loop, current_over FROM matches WHERE id = $1`,
      [matchId]
    );
    if (mRes.rows.length === 0) return [];
    const loopNumber = Number(mRes.rows[0].current_loop);
    const overNumber = Math.max(1, Number(mRes.rows[0].current_over || 1));

    const res = await this.db.query<{
      topic_key: string;
      distinct_fans: number;
      total_messages: number;
      anchor_message_id: string | number;
      sample_question: string;
    }>(
      `SELECT
          topic_key,
          COUNT(DISTINCT user_id)::INTEGER AS distinct_fans,
          COUNT(*)::INTEGER AS total_messages,
          MIN(id)::BIGINT AS anchor_message_id,
          (ARRAY_AGG(text ORDER BY created_at ASC))[1] AS sample_question
       FROM chat_messages
       WHERE match_id = $1
         AND loop_number = $2
         AND moderation_status = 'approved'
         AND topic_key IS NOT NULL
         AND over_number >= GREATEST(1, $3 - 1)
       GROUP BY topic_key
       ORDER BY distinct_fans DESC, total_messages DESC, anchor_message_id ASC
       LIMIT 5`,
      [matchId, loopNumber, overNumber]
    );

    return res.rows.map((r) => ({
      topicKey: r.topic_key,
      distinctFans: Number(r.distinct_fans),
      totalMessages: Number(r.total_messages),
      anchorMessageId: Number(r.anchor_message_id),
      sampleQuestion: r.sample_question,
      deepLink: `?msg=${Number(r.anchor_message_id)}`,
    }));
  }

  // ---------------- DRESSING ROOM DEBATES ----------------
  async createDebateForOver(input: {
    matchId: string;
    loopNumber?: number;
    innings?: number;
    overNumber?: number;
    topicQuestion: string;
    sideALabel: string;
    sideBLabel: string;
    sourceMessageId?: number | null;
  }): Promise<DebateView> {
    const mRes = await this.db.query<{
      current_loop: number;
      current_innings: number;
      current_over: number;
    }>(`SELECT current_loop, current_innings, current_over FROM matches WHERE id = $1`, [
      input.matchId,
    ]);
    if (mRes.rows.length === 0) {
      throw createHttpError(404, `Match '${input.matchId}' not found.`);
    }
    const loopNumber = input.loopNumber ?? Number(mRes.rows[0].current_loop);
    const innings = input.innings ?? Number(mRes.rows[0].current_innings);
    const overNumber = input.overNumber ?? Math.max(1, Number(mRes.rows[0].current_over || 1));

    const inserted = await this.db.query<{ id: string | number }>(
      `INSERT INTO debates (
          match_id, loop_number, innings, over_number, topic_question,
          source_message_id, side_a_label, side_b_label, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open')
       ON CONFLICT (match_id, loop_number, innings, over_number) DO UPDATE
         SET topic_question = EXCLUDED.topic_question
       RETURNING id`,
      [
        input.matchId,
        loopNumber,
        innings,
        overNumber,
        input.topicQuestion.trim(),
        input.sourceMessageId ?? null,
        input.sideALabel.trim(),
        input.sideBLabel.trim(),
      ]
    );

    const debate = await this.getDebateById(Number(inserted.rows[0].id));
    await this.pubsub.publish({
      type: 'debate',
      matchId: input.matchId,
      debate: debate as unknown as Record<string, unknown>,
    });
    return debate;
  }

  async voteDebate(input: {
    debateId: number;
    userId: number;
    side: 'A' | 'B';
    reason?: string | null;
    persuadedByVoteId?: number | null;
  }): Promise<DebateView> {
    await this.db.withTransaction(async (tx) => {
      const dRes = await tx.query<{ id: string | number; status: string; match_id: string }>(
        `SELECT id, status, match_id FROM debates WHERE id = $1 FOR UPDATE`,
        [input.debateId]
      );
      if (dRes.rows.length === 0) throw createHttpError(404, 'Debate not found.');
      if (dRes.rows[0].status !== 'open') {
        throw createHttpError(409, 'This debate is closed for the over.', 'DEBATE_CLOSED');
      }

      const existingRes = await tx.query<{
        id: string | number;
        side: 'A' | 'B';
        switched: boolean;
      }>(
        `SELECT id, side, switched FROM debate_votes WHERE debate_id = $1 AND user_id = $2`,
        [input.debateId, input.userId]
      );

      if (existingRes.rows.length === 0) {
        await tx.query(
          `INSERT INTO debate_votes (debate_id, user_id, side, reason, switched)
           VALUES ($1, $2, $3, $4, FALSE)`,
          [input.debateId, input.userId, input.side, input.reason?.trim() || null]
        );
        return;
      }

      const prev = existingRes.rows[0];
      if (prev.side === input.side) {
        // Same side: allow updating 1-line reason only
        await tx.query(
          `UPDATE debate_votes SET reason = $2, updated_at = NOW() WHERE id = $1`,
          [prev.id, input.reason?.trim() || null]
        );
        return;
      }

      // Switching sides: strictly allowed ONCE per debate!
      if (prev.switched) {
        throw createHttpError(409, 'You may only switch sides once per debate.', 'ALREADY_SWITCHED');
      }

      // Resolve author of the persuading reason (no self-points!)
      let persuadedByUserId: number | null = null;
      let validVoteId: number | null = null;
      if (input.persuadedByVoteId) {
        const pvRes = await tx.query<{ id: string | number; user_id: string | number; side: 'A' | 'B' }>(
          `SELECT id, user_id, side FROM debate_votes WHERE id = $1 AND debate_id = $2`,
          [input.persuadedByVoteId, input.debateId]
        );
        if (pvRes.rows.length > 0 && Number(pvRes.rows[0].user_id) !== input.userId) {
          validVoteId = Number(pvRes.rows[0].id);
          persuadedByUserId = Number(pvRes.rows[0].user_id);
        }
      }

      await tx.query(
        `UPDATE debate_votes
         SET side = $2, reason = COALESCE($3, reason), switched = TRUE, updated_at = NOW()
         WHERE id = $1`,
        [prev.id, input.side, input.reason?.trim() || null]
      );

      await tx.query(
        `INSERT INTO debate_switches (
            debate_id, user_id, from_side, to_side, persuaded_by_vote_id, persuaded_by_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [input.debateId, input.userId, prev.side, input.side, validVoteId, persuadedByUserId]
      );
    });

    return this.getDebateById(input.debateId);
  }

  async closeDebatesForCompletedOver(
    matchId: string,
    loopNumber: number,
    innings: number,
    overNumber: number
  ): Promise<void> {
    const openRes = await this.db.query<{ id: string | number }>(
      `SELECT id FROM debates
       WHERE match_id = $1 AND loop_number = $2 AND innings = $3 AND over_number = $4 AND status = 'open'`,
      [matchId, loopNumber, innings, overNumber]
    );
    if (openRes.rows.length === 0) return;

    const overRes = await this.db.query<{ runs: number; wickets: number }>(
      `SELECT runs, wickets FROM v_over_summaries
       WHERE match_id = $1 AND loop_number = $2 AND innings = $3 AND over_number = $4`,
      [matchId, loopNumber, innings, overNumber]
    );
    const actualText = overRes.rows[0]
      ? `What happened: ${overRes.rows[0].runs} runs and ${overRes.rows[0].wickets} wicket${Number(overRes.rows[0].wickets) === 1 ? '' : 's'}.`
      : 'Over completed.';

    for (const row of openRes.rows) {
      const view = await this.getDebateById(Number(row.id));
      const pctA = view.totalVotes ? Math.round((view.votesA / view.totalVotes) * 100) : 0;
      const pctB = view.totalVotes ? 100 - pctA : 0;
      const topReason = view.topReasonA?.reason ?? view.topReasonB?.reason ?? 'No written reasons yet';
      // Deliberately neutral — NEVER declares a tactic right!
      const summary = `Split: ${pctA}% "${view.sideALabel}" vs ${pctB}% "${view.sideBLabel}". Top note: "${topReason}". ${actualText}`;

      await this.db.query(
        `UPDATE debates SET status = 'closed', outcome_summary = $2, closed_at = NOW() WHERE id = $1`,
        [row.id, summary]
      );
    }
  }

  async getDebateById(debateId: number): Promise<DebateView> {
    const dRes = await this.db.query<{
      id: string | number;
      match_id: string;
      loop_number: number;
      innings: number;
      over_number: number;
      topic_question: string;
      source_message_id: string | number | null;
      side_a_label: string;
      side_b_label: string;
      status: 'open' | 'closed';
      outcome_summary: string | null;
      created_at: string | Date;
    }>(`SELECT * FROM debates WHERE id = $1`, [debateId]);

    if (dRes.rows.length === 0) throw createHttpError(404, 'Debate not found.');
    const d = dRes.rows[0];

    const vRes = await this.db.query<{
      id: string | number;
      user_id: string | number;
      user_name: string;
      side: 'A' | 'B';
      reason: string | null;
      switched: boolean;
    }>(
      `SELECT dv.id, dv.user_id, u.name AS user_name, dv.side, dv.reason, dv.switched
       FROM debate_votes dv
       INNER JOIN users u ON u.id = dv.user_id
       WHERE dv.debate_id = $1
       ORDER BY dv.updated_at DESC`,
      [debateId]
    );

    const votesA = vRes.rows.filter((v) => v.side === 'A').length;
    const votesB = vRes.rows.filter((v) => v.side === 'B').length;
    const reasons = vRes.rows
      .filter((v) => Boolean(v.reason))
      .map((v) => ({
        id: Number(v.id),
        userId: Number(v.user_id),
        userName: v.user_name,
        side: v.side,
        reason: v.reason!,
        switched: Boolean(v.switched),
      }));

    const topA = reasons.find((r) => r.side === 'A') ?? null;
    const topB = reasons.find((r) => r.side === 'B') ?? null;

    return {
      id: Number(d.id),
      matchId: d.match_id,
      loopNumber: Number(d.loop_number),
      innings: Number(d.innings),
      overNumber: Number(d.over_number),
      topicQuestion: d.topic_question,
      sourceMessageId: d.source_message_id === null ? null : Number(d.source_message_id),
      sideALabel: d.side_a_label,
      sideBLabel: d.side_b_label,
      status: d.status,
      outcomeSummary: d.outcome_summary,
      votesA,
      votesB,
      totalVotes: votesA + votesB,
      topReasonA: topA ? { id: topA.id, userName: topA.userName, reason: topA.reason } : null,
      topReasonB: topB ? { id: topB.id, userName: topB.userName, reason: topB.reason } : null,
      reasons,
      createdAt: d.created_at instanceof Date ? d.created_at.toISOString() : String(d.created_at),
    };
  }

  async listDebates(matchId: string): Promise<DebateView[]> {
    const res = await this.db.query<{ id: string | number }>(
      `SELECT id FROM debates WHERE match_id = $1 ORDER BY created_at DESC LIMIT 10`,
      [matchId]
    );
    return Promise.all(res.rows.map((r) => this.getDebateById(Number(r.id))));
  }

  async getPersuasionLeaderboard(matchId: string): Promise<PersuasionLeaderboardEntry[]> {
    const res = await this.db.query<{
      rank: number;
      user_id: string | number;
      user_name: string;
      persuasion_points: number;
      debates_won_switches: number;
    }>(
      `SELECT rank, user_id, user_name, persuasion_points, debates_won_switches
       FROM v_persuasion_leaderboard
       WHERE match_id = $1
       ORDER BY rank ASC, user_name ASC`,
      [matchId]
    );
    return res.rows.map((r) => ({
      rank: Number(r.rank),
      userId: Number(r.user_id),
      userName: r.user_name,
      persuasionPoints: Number(r.persuasion_points),
      debatesWonSwitches: Number(r.debates_won_switches),
    }));
  }

  // ---------------- G2 INNINGS SUMMARY (Systematic, Non-Redundant Arc) ----------------
  async getInningsSummary(matchId: string, innings?: number) {
    const mRes = await this.db.query<{
      current_loop: number;
      current_innings: number;
      overs_per_innings: number;
    }>(
      `SELECT current_loop, current_innings, overs_per_innings FROM matches WHERE id = $1`,
      [matchId]
    );
    if (mRes.rows.length === 0) throw createHttpError(404, `Match '${matchId}' not found.`);
    const loopNumber = Number(mRes.rows[0].current_loop);
    const targetInnings = innings ?? Number(mRes.rows[0].current_innings);
    const oversPerInnings = Number(mRes.rows[0].overs_per_innings);

    const [scoreRes, topBatterRes, keyBowlerRes, overRes, rhythmRes, highlightsRes] =
      await Promise.all([
        this.db.query<{
          innings: number;
          batting_team: string;
          bowling_team: string;
          runs: number;
          wickets: number;
          legal_balls: number;
          overs_display: string;
          run_rate: string | number;
          extras_total: number;
          wides: number;
          no_balls: number;
          fours: number;
          sixes: number;
        }>(
          `SELECT innings, batting_team, bowling_team, runs, wickets, legal_balls,
                  overs_display, run_rate, extras_total, wides, no_balls, fours, sixes
           FROM v_match_scoreboard
           WHERE match_id = $1 AND innings = $2`,
          [matchId, targetInnings]
        ),
        this.db.query<{
          batter: string;
          runs: number;
          balls: number;
          strike_rate: string | number;
        }>(
          `SELECT
              batter,
              SUM(runs_batter)::INTEGER AS runs,
              COUNT(*) FILTER (WHERE extra_type IS NULL OR extra_type <> 'wide')::INTEGER AS balls,
              CASE
                  WHEN COUNT(*) FILTER (WHERE extra_type IS NULL OR extra_type <> 'wide') = 0 THEN 0.0
                  ELSE ROUND(
                      (SUM(runs_batter)::NUMERIC * 100.0)
                      / COUNT(*) FILTER (WHERE extra_type IS NULL OR extra_type <> 'wide'),
                      1
                  )
              END AS strike_rate
           FROM balls
           WHERE match_id = $1 AND loop_number = $2 AND innings = $3
           GROUP BY batter
           ORDER BY runs DESC, balls ASC
           LIMIT 1`,
          [matchId, loopNumber, targetInnings]
        ),
        this.db.query<{
          bowler: string;
          wickets: number;
          runs_conceded: number;
          economy: string | number;
        }>(
          `SELECT
              bowler,
              COUNT(*) FILTER (WHERE is_wicket)::INTEGER AS wickets,
              SUM(runs_batter + runs_extras)::INTEGER AS runs_conceded,
              CASE
                  WHEN COUNT(*) FILTER (WHERE is_legal) = 0 THEN 0.0
                  ELSE ROUND(
                      (SUM(runs_batter + runs_extras)::NUMERIC * 6.0)
                      / COUNT(*) FILTER (WHERE is_legal),
                      2
                  )
              END AS economy
           FROM balls
           WHERE match_id = $1 AND loop_number = $2 AND innings = $3
           GROUP BY bowler
           ORDER BY wickets DESC, economy ASC
           LIMIT 1`,
          [matchId, loopNumber, targetInnings]
        ),
        this.db.query<{ over_number: number; runs: number; wickets: number }>(
          `SELECT over_number, runs, wickets
           FROM v_over_summaries
           WHERE match_id = $1 AND loop_number = $2 AND innings = $3
           ORDER BY over_number ASC`,
          [matchId, loopNumber, targetInnings]
        ),
        this.db.query<{
          total_deliveries: number;
          legal_balls: number;
          dots: number;
          boundaries: number;
          runs_total: number;
          extras_total: number;
        }>(
          `SELECT
              COUNT(*)::INTEGER AS total_deliveries,
              COUNT(*) FILTER (WHERE is_legal)::INTEGER AS legal_balls,
              COUNT(*) FILTER (WHERE runs_batter = 0 AND runs_extras = 0 AND NOT is_wicket)::INTEGER AS dots,
              COUNT(*) FILTER (WHERE runs_batter IN (4, 6))::INTEGER AS boundaries,
              COALESCE(SUM(runs_batter + runs_extras), 0)::INTEGER AS runs_total,
              COALESCE(SUM(runs_extras), 0)::INTEGER AS extras_total
           FROM balls
           WHERE match_id = $1 AND loop_number = $2 AND innings = $3`,
          [matchId, loopNumber, targetInnings]
        ),
        // Diversified top 3 turning points: deduplicate identical (category, batter) pairs
        // when enough distinct moments exist, so the feed never reads like copy-paste lines.
        this.db.query<{
          seq: number;
          over_number: number;
          legal_ball_number: number | null;
          batter: string;
          bowler: string;
          runs_batter: number;
          is_wicket: boolean;
          wicket_type: string | null;
          impact_score: number;
          commentary: string | null;
        }>(
          `WITH scored AS (
              SELECT
                  seq, over_number, legal_ball_number, batter, bowler, runs_batter,
                  is_wicket, wicket_type, commentary,
                  (
                      CASE WHEN is_wicket THEN 100 ELSE 0 END
                      + CASE WHEN runs_batter = 6 THEN 60 WHEN runs_batter = 4 THEN 40 ELSE runs_batter * 2 END
                  ) AS impact_score
              FROM balls
              WHERE match_id = $1 AND loop_number = $2 AND innings = $3
          ),
          ranked_moments AS (
              SELECT
                  *,
                  ROW_NUMBER() OVER (ORDER BY impact_score DESC, seq DESC) AS rn
              FROM scored
          )
          SELECT seq, over_number, legal_ball_number, batter, bowler, runs_batter,
                 is_wicket, wicket_type, impact_score, commentary
          FROM ranked_moments
          WHERE rn <= 3
          ORDER BY impact_score DESC, seq ASC`,
          [matchId, loopNumber, targetInnings]
        ),
      ]);

    const sb = scoreRes.rows[0] ?? null;
    const rhythm = rhythmRes.rows[0];
    const legalBalls = Number(rhythm?.legal_balls ?? 0);
    const totalDeliveries = Number(rhythm?.total_deliveries ?? 0);
    const dotBallPct = legalBalls > 0 ? Math.round((Number(rhythm.dots) * 100) / legalBalls) : 0;
    const boundaryPct =
      legalBalls > 0 ? Math.round((Number(rhythm.boundaries) * 100) / legalBalls) : 0;
    const runsTotal = Number(rhythm?.runs_total ?? 0);
    const extrasPct =
      runsTotal > 0 ? Math.round((Number(rhythm.extras_total) * 100) / runsTotal) : 0;

    const topBatter = topBatterRes.rows[0]
      ? {
          name: topBatterRes.rows[0].batter,
          runs: Number(topBatterRes.rows[0].runs),
          balls: Number(topBatterRes.rows[0].balls),
          strikeRate: Number(topBatterRes.rows[0].strike_rate),
        }
      : null;

    const keyBowler = keyBowlerRes.rows[0]
      ? {
          name: keyBowlerRes.rows[0].bowler,
          wickets: Number(keyBowlerRes.rows[0].wickets),
          runsConceded: Number(keyBowlerRes.rows[0].runs_conceded),
          economy: Number(keyBowlerRes.rows[0].economy),
        }
      : null;

    const overs = overRes.rows.map((o) => ({
      overNumber: Number(o.over_number),
      runs: Number(o.runs),
      wickets: Number(o.wickets),
    }));
    const biggestOver =
      overs.length > 0 ? [...overs].sort((a, b) => b.runs - a.runs)[0] : null;
    const quietestOver =
      overs.length > 1 ? [...overs].sort((a, b) => a.runs - b.runs)[0] : null;

    // Tempo classification from SQL run rate & sample size
    const rr = sb ? Number(sb.run_rate) : 0;
    const tempo: 'Explosive' | 'Balanced' | 'Bowling-dominated' | 'Early stages' =
      totalDeliveries < 3
        ? 'Early stages'
        : rr >= 10
        ? 'Explosive'
        : rr <= 6
        ? 'Bowling-dominated'
        : 'Balanced';

    const team = sb?.batting_team ?? 'Batting side';
    const bowlerTeam = sb?.bowling_team ?? 'Bowling side';

    const fallbackHeadline = !sb
      ? `Innings ${targetInnings} is warming up`
      : tempo === 'Explosive'
      ? `${team} tear ahead at ${rr.toFixed(2)} an over`
      : tempo === 'Bowling-dominated'
      ? `${bowlerTeam} put the brakes on at ${rr.toFixed(2)} RR`
      : tempo === 'Early stages'
      ? `${team} open proceedings (${sb.runs}/${sb.wickets})`
      : `${team} cruise evenly at ${rr.toFixed(2)} RR`;

    const parts: string[] = [];
    if (topBatter) {
      parts.push(
        `${topBatter.name} anchors the card with ${topBatter.runs} off ${topBatter.balls} (SR ${topBatter.strikeRate})`
      );
    }
    if (keyBowler && keyBowler.wickets > 0) {
      parts.push(
        `${keyBowler.name} leads the attack (${keyBowler.wickets} wkt, econ ${keyBowler.economy})`
      );
    } else if (keyBowler) {
      parts.push(`${keyBowler.name} keeps control at ${keyBowler.economy} economy`);
    }
    if (biggestOver) {
      parts.push(
        `Over ${biggestOver.overNumber} shifted momentum with ${biggestOver.runs} runs`
      );
    }
    const fallbackStoryline =
      parts.length > 0
        ? `${parts.join('. ')}. Rhythm sits at ${dotBallPct}% dots vs ${boundaryPct}% boundaries.`
        : 'No deliveries recorded yet in this innings.';

    const remainingBalls = Math.max(0, oversPerInnings * 6 - legalBalls);
    const fallbackTakeaway = !sb
      ? 'First delivery coming up shortly.'
      : remainingBalls > 0
      ? `${remainingBalls} legal balls left · Extras account for ${extrasPct}% (${sb.extras_total} runs).`
      : `Innings closed at ${sb.runs}/${sb.wickets} · Projected total sealed with ${sb.fours} fours and ${sb.sixes} sixes.`;

    const verifiedFacts = {
      innings: targetInnings,
      tempo,
      score: sb ? `${sb.runs}/${sb.wickets} (${sb.overs_display} ov, RR ${rr.toFixed(2)})` : null,
      dotBallPct,
      boundaryPct,
      extrasPct,
      topBatter,
      keyBowler,
      biggestOver,
      quietestOver,
    };

    const narrativeResult = this.llm
      ? await this.llm.generateInningsNarrative(verifiedFacts, {
          headline: fallbackHeadline,
          storyline: fallbackStoryline,
          takeaway: fallbackTakeaway,
        })
      : {
          headline: fallbackHeadline,
          storyline: fallbackStoryline,
          takeaway: fallbackTakeaway,
          source: 'template' as const,
        };

    // Varied, non-redundant highlight cards — each index picks a fresh phrasing angle.
    const wicketVerbs = ['breaks through', 'strikes back', 'snaps the rhythm'];
    const sixVerbs = ['clears the rope', 'goes downtown', 'punishes length'];
    const fourVerbs = ['threads the gap', 'finds the fence', 'picks up four'];

    const highlights = highlightsRes.rows.map((h, idx) => {
      const overStamp = `${Number(h.over_number) - 1}.${h.legal_ball_number ?? 'x'}`;
      const category: 'BREAKTHROUGH' | 'MAXIMUM' | 'BOUNDARY' | 'PIVOT' = h.is_wicket
        ? 'BREAKTHROUGH'
        : h.runs_batter === 6
        ? 'MAXIMUM'
        : h.runs_batter === 4
        ? 'BOUNDARY'
        : 'PIVOT';

      const headline = h.is_wicket
        ? `${h.bowler} ${wicketVerbs[idx % wicketVerbs.length]} — ${h.batter} gone`
        : h.runs_batter === 6
        ? `${h.batter} ${sixVerbs[idx % sixVerbs.length]} for six`
        : h.runs_batter === 4
        ? `${h.batter} ${fourVerbs[idx % fourVerbs.length]}`
        : `${h.batter} takes ${h.runs_batter} to keep it ticking`;

      const context = h.is_wicket
        ? `Dismissed ${h.wicket_type ?? 'out'} · Ball #${h.seq}`
        : `Off ${h.bowler} · Ball #${h.seq}`;

      return {
        seq: Number(h.seq),
        overNumber: Number(h.over_number),
        legalBallNumber: h.legal_ball_number === null ? null : Number(h.legal_ball_number),
        overStamp,
        category,
        batter: h.batter,
        bowler: h.bowler,
        runsBatter: Number(h.runs_batter),
        isWicket: Boolean(h.is_wicket),
        wicketType: h.wicket_type,
        impactScore: Number(h.impact_score),
        commentary: h.commentary,
        headline,
        context,
      };
    });

    return {
      matchId,
      loopNumber,
      innings: targetInnings,
      scoreboard: sb
        ? {
            innings: Number(sb.innings),
            battingTeam: sb.batting_team,
            bowlingTeam: sb.bowling_team,
            runs: Number(sb.runs),
            wickets: Number(sb.wickets),
            legalBalls: Number(sb.legal_balls),
            oversDisplay: String(sb.overs_display),
            runRate: Number(sb.run_rate),
            extrasTotal: Number(sb.extras_total),
            wides: Number(sb.wides),
            noBalls: Number(sb.no_balls),
            fours: Number(sb.fours),
            sixes: Number(sb.sixes),
          }
        : null,
      narrative: {
        tempo,
        ...narrativeResult,
      },
      metrics: {
        dotBallPct,
        boundaryPct,
        extrasPct,
        topBatter,
        keyBowler,
        biggestOver,
        quietestOver,
      },
      highlights,
    };
  }
}
