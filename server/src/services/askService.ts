import type { Database } from '../db/database.js';
import type { LlmProvider } from '../ai/llmProvider.js';
import { createHttpError } from '../types/index.js';

export interface AskAnswer {
  answer: string;
  refused: boolean;
  intent: string;
  proofSeqs: number[];
  facts: Record<string, unknown>;
}

/**
 * Ask-the-Match Service (Zero Hallucination Architecture):
 *   1. Rule/LLM maps the user's question to a typed intent.
 *   2. Parameterized PostgreSQL queries calculate EVERY number.
 *   3. Exact backing ball `seq` values are returned as `proofSeqs` so tapping
 *      a number in the UI highlights the exact beads in The Thread.
 *   4. Unanswerable questions are explicitly refused.
 */
export class AskService {
  constructor(
    private readonly db: Database,
    private readonly llm: LlmProvider
  ) {}

  async answerQuestion(matchId: string, question: string): Promise<AskAnswer> {
    const matchRes = await this.db.query<{
      id: string;
      current_loop: number;
      current_innings: number;
      team_a: string;
      team_b: string;
    }>(
      `SELECT id, current_loop, current_innings, team_a, team_b FROM matches WHERE id = $1`,
      [matchId]
    );
    if (matchRes.rows.length === 0) {
      throw createHttpError(404, `Match '${matchId}' not found.`, 'MATCH_NOT_FOUND');
    }
    const match = matchRes.rows[0];
    const loopNumber = Number(match.current_loop);

    const intent = this.llm.interpretQuestionRuleBased(question);

    if (intent.type === 'unsupported') {
      return {
        answer: intent.reason,
        refused: true,
        intent: 'unsupported',
        proofSeqs: [],
        facts: {},
      };
    }

    if (intent.type === 'match_score') {
      const scoreRes = await this.db.query<{
        innings: number;
        batting_team: string;
        runs: number;
        wickets: number;
        overs_display: string;
        run_rate: string | number;
        extras_total: number;
        wides: number;
        no_balls: number;
      }>(
        `SELECT innings, batting_team, runs, wickets, overs_display, run_rate,
                extras_total, wides, no_balls
         FROM v_match_scoreboard
         WHERE match_id = $1
         ORDER BY innings ASC`,
        [matchId]
      );

      if (scoreRes.rows.length === 0) {
        return {
          answer: 'No balls have been bowled yet in the current loop.',
          refused: false,
          intent: 'match_score',
          proofSeqs: [],
          facts: { inningsCount: 0 },
        };
      }

      const seqRes = await this.db.query<{ seq: number }>(
        `SELECT seq FROM balls WHERE match_id = $1 AND loop_number = $2 ORDER BY seq ASC`,
        [matchId, loopNumber]
      );
      const proofSeqs = seqRes.rows.map((r) => Number(r.seq));

      const summaryParts = scoreRes.rows.map(
        (r) =>
          `${r.batting_team}: ${r.runs}/${r.wickets} in ${r.overs_display} overs (RR ${r.run_rate}, extras ${r.extras_total}: ${r.wides}w, ${r.no_balls}nb)`
      );
      const fallback = summaryParts.join(' | ');
      const facts = { innings: scoreRes.rows, loopNumber };
      const answer = await this.llm.phraseVerifiedAnswer(question, facts, fallback);
      return { answer, refused: false, intent: 'match_score', proofSeqs, facts };
    }

    if (intent.type === 'wickets') {
      const wRes = await this.db.query<{
        seq: number;
        innings: number;
        over_number: number;
        legal_ball_number: number | null;
        batter: string;
        bowler: string;
        wicket_type: string | null;
      }>(
        `SELECT seq, innings, over_number, legal_ball_number, batter, bowler, wicket_type
         FROM balls
         WHERE match_id = $1 AND loop_number = $2 AND is_wicket = TRUE
         ORDER BY seq ASC`,
        [matchId, loopNumber]
      );

      if (wRes.rows.length === 0) {
        return {
          answer: 'No wickets have fallen yet in the current loop.',
          refused: false,
          intent: 'wickets',
          proofSeqs: [],
          facts: { wickets: 0 },
        };
      }

      const proofSeqs = wRes.rows.map((r) => Number(r.seq));
      const list = wRes.rows
        .map((r) => `${r.batter} (${r.wicket_type ?? 'out'} b ${r.bowler}, ov ${r.over_number})`)
        .join(', ');
      const fallback = `${wRes.rows.length} wicket${wRes.rows.length === 1 ? '' : 's'} fallen so far: ${list}.`;
      const facts = { count: wRes.rows.length, dismissals: wRes.rows };
      const answer = await this.llm.phraseVerifiedAnswer(question, facts, fallback);
      return { answer, refused: false, intent: 'wickets', proofSeqs, facts };
    }

    if (intent.type === 'boundaries') {
      const bRes = await this.db.query<{
        seq: number;
        runs_batter: number;
        batter: string;
      }>(
        `SELECT seq, runs_batter, batter
         FROM balls
         WHERE match_id = $1 AND loop_number = $2 AND runs_batter IN (4, 6)
         ORDER BY seq ASC`,
        [matchId, loopNumber]
      );
      const fours = bRes.rows.filter((r) => Number(r.runs_batter) === 4).length;
      const sixes = bRes.rows.filter((r) => Number(r.runs_batter) === 6).length;
      const proofSeqs = bRes.rows.map((r) => Number(r.seq));
      const fallback = `There have been ${fours} fours and ${sixes} sixes (${fours + sixes} total boundaries) in the current loop.`;
      const facts = { fours, sixes, totalBoundaries: fours + sixes };
      const answer = await this.llm.phraseVerifiedAnswer(question, facts, fallback);
      return { answer, refused: false, intent: 'boundaries', proofSeqs, facts };
    }

    if (intent.type === 'over_summary') {
      const oRes = await this.db.query<{
        innings: number;
        over_number: number;
        runs: number;
        wickets: number;
        legal_balls: number;
        fours: number;
        sixes: number;
        ball_seqs: number[];
      }>(
        `SELECT innings, over_number, runs, wickets, legal_balls, fours, sixes, ball_seqs
         FROM v_over_summaries
         WHERE match_id = $1 AND loop_number = $2 AND over_number = $3
         ORDER BY innings DESC
         LIMIT 1`,
        [matchId, loopNumber, intent.overNumber]
      );

      if (oRes.rows.length === 0) {
        return {
          answer: `No balls are stored yet for over ${intent.overNumber} in the current loop.`,
          refused: true,
          intent: 'over_summary',
          proofSeqs: [],
          facts: { overNumber: intent.overNumber },
        };
      }

      const o = oRes.rows[0];
      const proofSeqs = Array.isArray(o.ball_seqs) ? o.ball_seqs.map(Number) : [];
      const fallback = `Over ${o.over_number} (innings ${o.innings}): ${o.runs} runs, ${o.wickets} wicket${o.wickets === 1 ? '' : 's'}, ${o.fours} fours, ${o.sixes} sixes (${o.legal_balls} legal balls).`;
      const facts = { ...o };
      const answer = await this.llm.phraseVerifiedAnswer(question, facts, fallback);
      return { answer, refused: false, intent: 'over_summary', proofSeqs, facts };
    }

    // intent.type === 'player_stats'
    const pRes = await this.db.query<{
      batter: string;
      runs: number;
      balls_faced: number;
      fours: number;
      sixes: number;
      strike_rate: string | number;
      proof_seqs: number[];
    }>(
      `SELECT
          batter,
          SUM(runs_batter)::INTEGER AS runs,
          COUNT(*) FILTER (WHERE extra_type IS NULL OR extra_type <> 'wide')::INTEGER AS balls_faced,
          COUNT(*) FILTER (WHERE runs_batter = 4)::INTEGER AS fours,
          COUNT(*) FILTER (WHERE runs_batter = 6)::INTEGER AS sixes,
          CASE
              WHEN COUNT(*) FILTER (WHERE extra_type IS NULL OR extra_type <> 'wide') = 0 THEN 0.0
              ELSE ROUND(
                  (SUM(runs_batter)::NUMERIC * 100.0)
                  / COUNT(*) FILTER (WHERE extra_type IS NULL OR extra_type <> 'wide'),
                  1
              )
          END AS strike_rate,
          ARRAY_AGG(seq ORDER BY seq) AS proof_seqs
       FROM balls
       WHERE match_id = $1
         AND loop_number = $2
         AND LOWER(batter) LIKE '%' || LOWER($3) || '%'
       GROUP BY batter
       ORDER BY runs DESC
       LIMIT 1`,
      [matchId, loopNumber, intent.nameHint]
    );

    if (pRes.rows.length === 0) {
      return {
        answer: `No batting deliveries are recorded yet for '${intent.nameHint}' in the current loop.`,
        refused: true,
        intent: 'player_stats',
        proofSeqs: [],
        facts: { queryName: intent.nameHint },
      };
    }

    const p = pRes.rows[0];
    const proofSeqs = Array.isArray(p.proof_seqs) ? p.proof_seqs.map(Number) : [];
    const fallback = `${p.batter} has scored ${p.runs} runs off ${p.balls_faced} balls (SR ${p.strike_rate}, ${p.fours} fours, ${p.sixes} sixes).`;
    const facts = { ...p };
    const answer = await this.llm.phraseVerifiedAnswer(question, facts, fallback);
    return { answer, refused: false, intent: 'player_stats', proofSeqs, facts };
  }
}
