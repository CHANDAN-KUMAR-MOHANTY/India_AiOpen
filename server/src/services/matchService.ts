import type { Database } from '../db/database.js';
import type { BallRecord, InningsScoreboard, MatchSummary, OverSummary } from '../types/index.js';

interface MatchRow {
  [column: string]: unknown;
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  overs_per_innings: number;
  status: 'upcoming' | 'live' | 'completed';
  current_loop: number;
  current_innings: number;
  current_over: number;
  current_legal_ball: number;
  last_seq: number;
}

interface ScoreboardRow {
  [column: string]: unknown;
  match_id: string;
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
}

interface BallRow {
  [column: string]: unknown;
  seq: number;
  match_id: string;
  loop_number: number;
  innings: number;
  over_number: number;
  ball_in_over: number;
  legal_ball_number: number | null;
  batting_team: string;
  bowling_team: string;
  batter: string;
  bowler: string;
  runs_batter: number;
  runs_extras: number;
  extra_type: BallRecord['extraType'];
  is_legal: boolean;
  is_wicket: boolean;
  wicket_type: BallRecord['wicketType'];
  commentary: string | null;
  created_at: string | Date;
}

interface OverSummaryRow {
  [column: string]: unknown;
  loop_number: number;
  innings: number;
  over_number: number;
  batting_team: string;
  bowler: string;
  runs: number;
  wickets: number;
  legal_balls: number;
  extra_deliveries: number;
  fours: number;
  sixes: number;
  dots: number;
  actual_bucket: '0-5' | '6-10' | '11+';
  ball_seqs: number[];
}

export function mapBallRow(row: BallRow): BallRecord {
  return {
    seq: Number(row.seq),
    matchId: row.match_id,
    loopNumber: Number(row.loop_number),
    innings: Number(row.innings),
    overNumber: Number(row.over_number),
    ballInOver: Number(row.ball_in_over),
    legalBallNumber: row.legal_ball_number === null ? null : Number(row.legal_ball_number),
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    batter: row.batter,
    bowler: row.bowler,
    runsBatter: Number(row.runs_batter),
    runsExtras: Number(row.runs_extras),
    extraType: row.extra_type ?? null,
    isLegal: Boolean(row.is_legal),
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type ?? null,
    commentary: row.commentary ?? null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

function mapScoreboardRow(row: ScoreboardRow): InningsScoreboard {
  return {
    innings: Number(row.innings),
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    runs: Number(row.runs),
    wickets: Number(row.wickets),
    legalBalls: Number(row.legal_balls),
    oversDisplay: String(row.overs_display),
    runRate: Number(row.run_rate),
    extrasTotal: Number(row.extras_total),
    wides: Number(row.wides),
    noBalls: Number(row.no_balls),
    fours: Number(row.fours),
    sixes: Number(row.sixes),
  };
}

export class MatchService {
  constructor(private readonly db: Database) {}

  async listMatches(): Promise<MatchSummary[]> {
    const matchRes = await this.db.query<MatchRow>(
      `SELECT id, title, team_a, team_b, overs_per_innings, status,
              current_loop, current_innings, current_over, current_legal_ball, last_seq
       FROM matches
       ORDER BY id ASC`
    );

    const scoreRes = await this.db.query<ScoreboardRow>(
      `SELECT match_id, innings, batting_team, bowling_team, runs, wickets,
              legal_balls, overs_display, run_rate, extras_total, wides, no_balls, fours, sixes
       FROM v_match_scoreboard
       ORDER BY match_id, innings ASC`
    );

    const scoreByMatch = new Map<string, InningsScoreboard[]>();
    for (const row of scoreRes.rows) {
      const list = scoreByMatch.get(row.match_id) ?? [];
      list.push(mapScoreboardRow(row));
      scoreByMatch.set(row.match_id, list);
    }

    return matchRes.rows.map((m) => ({
      id: m.id,
      title: m.title,
      teamA: m.team_a,
      teamB: m.team_b,
      oversPerInnings: Number(m.overs_per_innings),
      status: m.status,
      currentLoop: Number(m.current_loop),
      currentInnings: Number(m.current_innings),
      currentOver: Number(m.current_over),
      currentLegalBall: Number(m.current_legal_ball),
      lastSeq: Number(m.last_seq),
      scoreboard: scoreByMatch.get(m.id) ?? [],
    }));
  }

  async getMatchById(matchId: string): Promise<MatchSummary | null> {
    const all = await this.listMatches();
    return all.find((m) => m.id === matchId) ?? null;
  }

  async getBallsSince(matchId: string, sinceSeq: number): Promise<BallRecord[]> {
    const res = await this.db.query<BallRow>(
      `SELECT seq, match_id, loop_number, innings, over_number, ball_in_over, legal_ball_number,
              batting_team, bowling_team, batter, bowler, runs_batter, runs_extras,
              extra_type, is_legal, is_wicket, wicket_type, commentary, created_at
       FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [matchId, sinceSeq]
    );
    return res.rows.map(mapBallRow);
  }

  async getOverSummaries(matchId: string, loopNumber?: number): Promise<OverSummary[]> {
    const params: unknown[] = [matchId];
    let sql = `
      SELECT o.loop_number, o.innings, o.over_number, o.batting_team, o.bowler,
             o.runs, o.wickets, o.legal_balls, o.extra_deliveries, o.fours, o.sixes,
             o.dots, o.actual_bucket, o.ball_seqs
      FROM v_over_summaries o
      INNER JOIN matches m ON m.id = o.match_id
      WHERE o.match_id = $1
    `;
    if (loopNumber !== undefined) {
      params.push(loopNumber);
      sql += ` AND o.loop_number = $2`;
    } else {
      sql += ` AND o.loop_number = m.current_loop`;
    }
    sql += ` ORDER BY o.innings ASC, o.over_number ASC`;

    const res = await this.db.query<OverSummaryRow>(sql, params);
    return res.rows.map((r) => ({
      loopNumber: Number(r.loop_number),
      innings: Number(r.innings),
      overNumber: Number(r.over_number),
      battingTeam: r.batting_team,
      bowler: r.bowler,
      runs: Number(r.runs),
      wickets: Number(r.wickets),
      legalBalls: Number(r.legal_balls),
      extraDeliveries: Number(r.extra_deliveries),
      fours: Number(r.fours),
      sixes: Number(r.sixes),
      dots: Number(r.dots),
      actualBucket: r.actual_bucket,
      ballSeqs: Array.isArray(r.ball_seqs) ? r.ball_seqs.map(Number) : [],
    }));
  }
}
