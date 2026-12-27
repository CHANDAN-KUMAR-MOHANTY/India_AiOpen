export interface SportmonksTeam {
  id: string;
  name: string;
  logo: string | null;
}

export interface SportmonksFixtureSummary {
  fixtureId: string;
  name: string;
  competition: string | null;
  format: string | null;
  status: 'upcoming' | 'live' | 'completed';
  statusText: string | null;
  startsAt: string | null;
  venue: string | null;
  teams: [SportmonksTeam, SportmonksTeam];
  innings: SportmonksInningsTotal[];
}

export interface SportmonksPlayer {
  id: string;
  name: string;
  role: string | null;
  captain: boolean;
  wicketkeeper: boolean;
  teamId: string;
}

export interface SportmonksInningsTotal {
  innings: number;
  teamId: string | null;
  teamName: string | null;
  runs: number | null;
  wickets: number | null;
  overs: string | null;
  runRate: number | null;
}

export interface SportmonksBatter {
  playerId: string;
  name: string;
  teamId: string | null;
  innings: number | null;
  runs: number | null;
  balls: number | null;
  fours: number | null;
  sixes: number | null;
  strikeRate: number | null;
  dismissal: string | null;
}

export interface SportmonksBowler {
  playerId: string;
  name: string;
  teamId: string | null;
  innings: number | null;
  overs: string | null;
  maidens: number | null;
  runs: number | null;
  wickets: number | null;
  economy: number | null;
}

export interface SportmonksDelivery {
  externalId: string;
  innings: number;
  overNumber: number;
  ballNumber: number;
  teamId: string | null;
  batter: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  extraType: 'wide' | 'no_ball' | 'bye' | 'leg_bye' | null;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: 'bowled' | 'caught' | 'lbw' | 'run_out' | 'stumped' | null;
  commentary: string | null;
}

export interface SportmonksFixtureDetails extends SportmonksFixtureSummary {
  playingXI: SportmonksPlayer[];
  batting: SportmonksBatter[];
  bowling: SportmonksBowler[];
  deliveries: SportmonksDelivery[];
}

type JsonRecord = Record<string, unknown>;

const FIXTURE_INCLUDES = 'localteam,visitorteam,runs,batting,bowling,lineup,balls.batsman,balls.bowler,balls.score';

function record(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function list(value: unknown): JsonRecord[] {
  const raw = record(value);
  const unwrapped = Array.isArray(value) ? value : Array.isArray(raw.data) ? raw.data : [];
  return unwrapped.map(record);
}

function firstRecord(value: unknown): JsonRecord {
  if (Array.isArray(value)) return record(value[0]);
  const raw = record(value);
  return raw.data !== undefined ? firstRecord(raw.data) : raw;
}

function firstText(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

function numberOrNull(...values: unknown[]): number | null {
  for (const value of values) {
    const parsed = typeof value === 'number' ? value : Number(value);
    if (value !== null && value !== undefined && value !== '' && Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

export function oversToLegalBalls(overs: string | null | undefined): number | null {
  const match = /^(\d+)(?:\.(\d))?$/.exec(overs?.trim() ?? '');
  if (!match) return null;
  const balls = Number(match[2] ?? 0);
  if (balls > 5) return null;
  return Number(match[1]) * 6 + balls;
}

function bool(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function idOf(value: unknown): string | null {
  const raw = record(value);
  return firstText(raw.id, raw.player_id, raw.team_id, value);
}

function relationName(value: unknown, fallback: unknown): string {
  const relation = firstRecord(value);
  const firstName = firstText(relation.firstname, relation.first_name);
  const lastName = firstText(relation.lastname, relation.last_name);
  const combinedName = firstName && lastName ? `${firstName} ${lastName}` : firstName ?? lastName;
  return firstText(
    relation.fullname,
    relation.full_name,
    relation.name,
    combinedName,
    fallback
  ) ?? 'Unknown';
}

function mapTeam(value: unknown, fallbackId: unknown, fallbackName: unknown): SportmonksTeam {
  const team = firstRecord(value);
  const id = firstText(team.id, fallbackId) ?? 'unknown';
  return {
    id,
    name: firstText(team.name, team.fullname, fallbackName) ?? `Team ${id}`,
    logo: firstText(team.image_path, team.logo_url, team.logo),
  };
}

function statusOf(raw: JsonRecord): SportmonksFixtureSummary['status'] {
  const state = `${firstText(raw.status, raw.note) ?? ''}`.toLowerCase();
  if (/not.?started|scheduled|upcoming|fixture|\bns\b/.test(state)) return 'upcoming';
  if (/finished|complete|result|abandoned|cancelled|no result/.test(state)) return 'completed';
  if (bool(raw.live) || /live|innings|stumps|in progress|delayed|rain/.test(state)) return 'live';
  return 'upcoming';
}

function mapInnings(raw: JsonRecord, index: number, teams: SportmonksTeam[]): SportmonksInningsTotal {
  const teamId = firstText(raw.team_id, raw.teamId, idOf(raw.team));
  const teamName = relationName(raw.team, teams.find((team) => team.id === teamId)?.name);
  return {
    innings: numberOrNull(raw.inning, raw.innings, raw.number) ?? index + 1,
    teamId,
    teamName,
    runs: numberOrNull(raw.score, raw.runs, raw.total),
    wickets: numberOrNull(raw.wickets, raw.wickets_out),
    overs: firstText(raw.overs, raw.overs_played),
    runRate: numberOrNull(raw.run_rate, raw.runrate, raw.rate),
  };
}

function mapBatting(raw: JsonRecord, lineup: SportmonksPlayer[]): SportmonksBatter {
  const playerId = firstText(raw.player_id, raw.batsman_id, idOf(raw.batsman ?? raw.player)) ?? 'unknown';
  const lineupPlayer = lineup.find((player) => player.id === playerId);
  const wicketId = numberOrNull(raw.wicket_id, raw.score_id);
  const dismissed =
    wicketId !== null ||
    raw.batsmanout_id !== null && raw.batsmanout_id !== undefined ||
    bool(raw.out) ||
    bool(raw.is_out);
  const bowlerId = firstText(raw.bowling_player_id);
  const bowlerName = bowlerId
    ? lineup.find((player) => player.id === bowlerId)?.name
    : null;
  const wicketName =
    wicketId === 54 ? 'Caught' :
    wicketId === 79 ? 'Bowled' :
    wicketId === 84 ? 'Run out' :
    wicketId === 82 ? 'LBW' :
    wicketId === 85 ? 'Stumped' :
    null;
  const wicketLabel = firstText(raw.how_out, raw.dismissal, raw.out_text);
  return {
    playerId,
    name: lineupPlayer?.name ?? relationName(raw.batsman ?? raw.player, raw.player_name ?? raw.name),
    teamId: firstText(raw.team_id, idOf(raw.team)),
    innings: numberOrNull(raw.inning, raw.innings),
    runs: numberOrNull(raw.score, raw.runs, raw.runs_scored),
    balls: numberOrNull(raw.ball, raw.balls, raw.balls_faced),
    fours: numberOrNull(raw.four_x, raw.four, raw.fours),
    sixes: numberOrNull(raw.six_x, raw.six, raw.sixes),
    strikeRate: numberOrNull(raw.rate, raw.strike_rate, raw.strikerate),
    dismissal: dismissed
      ? wicketLabel ?? (wicketName
          ? bowlerName && wicketName !== 'Run out' ? `${wicketName} b ${bowlerName}` : wicketName
          : 'Dismissed')
      : 'Not out',
  };
}

function mapBowling(raw: JsonRecord, lineup: SportmonksPlayer[]): SportmonksBowler {
  const playerId = firstText(raw.player_id, raw.bowler_id, idOf(raw.bowler ?? raw.player)) ?? 'unknown';
  const lineupPlayer = lineup.find((player) => player.id === playerId);
  return {
    playerId,
    name: lineupPlayer?.name ?? relationName(raw.bowler ?? raw.player, raw.player_name ?? raw.name),
    teamId: firstText(raw.team_id, idOf(raw.team)),
    innings: numberOrNull(raw.inning, raw.innings),
    overs: firstText(raw.overs, raw.overs_bowled),
    maidens: numberOrNull(raw.medians, raw.median, raw.maidens, raw.maiden_overs),
    runs: numberOrNull(raw.runs, raw.runs_conceded),
    wickets: numberOrNull(raw.wickets, raw.wicket),
    economy: numberOrNull(raw.rate, raw.economy, raw.economy_rate),
  };
}

function extraTypeOf(raw: JsonRecord): SportmonksDelivery['extraType'] {
  const score = firstRecord(raw.score);
  const kind = `${firstText(raw.extra_type, raw.extras_type, raw.type, raw.score, score.name) ?? ''}`.toLowerCase();
  if (bool(score.wide) || bool(raw.wide) || /\bwide|wd\b/.test(kind)) return 'wide';
  if (bool(score.noball) || bool(score.no_ball) || bool(raw.noball) || bool(raw.no_ball) || /\bno.?ball|nb\b/.test(kind)) return 'no_ball';
  if (bool(score.bye) || bool(raw.bye) || /\bbye\b/.test(kind)) return 'bye';
  if (bool(score.leg_bye) || bool(raw.legbye) || bool(raw.leg_bye) || /\bleg.?bye\b/.test(kind)) return 'leg_bye';
  return null;
}

function mapDelivery(
  raw: JsonRecord,
  index: number,
  teams: SportmonksTeam[]
): SportmonksDelivery {
  const scoreboard = `${firstText(raw.scoreboard) ?? ''}`.toUpperCase();
  const scoreboardInnings = /^S([12])/.exec(scoreboard);
  const innings = numberOrNull(raw.inning, raw.innings, raw.inning_number)
    ?? (scoreboardInnings ? Number(scoreboardInnings[1]) : 1);
  const ballValue = numberOrNull(raw.ball, raw.ball_number, raw.delivery_number);
  const overRaw = numberOrNull(raw.over, raw.over_number, raw.overs);
  const cricketBallValue = ballValue !== null &&
    !Number.isInteger(ballValue) &&
    ballValue >= 0.1 &&
    ballValue < 51
    ? ballValue
    : null;
  const overNumber = raw.over_number !== undefined || raw.over !== undefined
    ? Math.max(1, Number(overRaw ?? 0))
    : cricketBallValue !== null
      ? Math.floor(cricketBallValue) + 1
      : Math.max(1, Number(overRaw ?? index) + 1);
  const ballNumber = cricketBallValue !== null
    ? Math.round((cricketBallValue - Math.floor(cricketBallValue)) * 10)
    : Number(ballValue ?? index + 1);
  const extraType = extraTypeOf(raw);
  const batterRelation = raw.batsman ?? raw.batter;
  const bowlerRelation = raw.bowler;
  const scoreRelation = firstRecord(raw.score);
  const runsBatter =
    numberOrNull(
      raw.batsman_runs,
      raw.batter_runs,
      raw.runs_batter,
      raw.batsman_score,
      raw.batter_score,
      scoreRelation.runs
    ) ??
    Math.max(
      0,
      (numberOrNull(raw.total_runs, raw.runs, typeof raw.score === 'number' ? raw.score : null) ?? 0) -
        (extraType ? 1 : 0)
    );
  const runsExtras =
    numberOrNull(
      raw.extra_runs,
      raw.runs_extras,
      raw.extras,
      raw.total_extras,
      scoreRelation.noball_runs,
      scoreRelation.wide,
      scoreRelation.bye,
      scoreRelation.leg_bye
    ) ??
    (extraType ? 1 : 0);
  const isLegal = extraType !== 'wide' && extraType !== 'no_ball';
  const rawWicketType = `${firstText(raw.wicket_type, raw.dismissal_type, raw.wicket) ?? ''}`.toLowerCase();
  const scoreName = `${firstText(scoreRelation.name) ?? ''}`.toLowerCase();
  const wicketType =
    rawWicketType.includes('bowled') || scoreName.includes('bowled') ? 'bowled' :
    rawWicketType.includes('caught') || scoreName.includes('catch') ? 'caught' :
    rawWicketType.includes('lbw') || scoreName.includes('lbw') ? 'lbw' :
    rawWicketType.includes('run') || scoreName.includes('run out') ? 'run_out' :
    rawWicketType.includes('stump') || scoreName.includes('stump') ? 'stumped' : null;
  const isWicket =
    bool(raw.is_wicket) ||
    bool(raw.wicket) ||
    bool(raw.out) ||
    bool(scoreRelation.is_wicket) ||
    bool(scoreRelation.out) ||
    wicketType !== null;
  const teamId = firstText(raw.team_id, idOf(raw.team));
  const team = teams.find((item) => item.id === teamId);
  const externalId =
    firstText(raw.id, raw.ball_id, raw.delivery_id) ??
    `${innings}:${overNumber}:${ballNumber}:${firstText(raw.batsman_id, raw.batter_id) ?? 'x'}:${firstText(raw.bowler_id) ?? 'x'}`;

  return {
    externalId,
    innings,
    overNumber,
    ballNumber,
    teamId,
    batter: relationName(batterRelation, raw.batsman_name ?? raw.batter_name),
    bowler: relationName(bowlerRelation, raw.bowler_name),
    runsBatter: Math.max(0, Math.trunc(runsBatter)),
    runsExtras: Math.max(0, Math.trunc(runsExtras)),
    extraType,
    isLegal,
    isWicket,
    wicketType: isWicket ? wicketType ?? 'caught' : null,
    commentary: firstText(raw.commentary, raw.description, raw.note, scoreRelation.name),
  };
}

function mapFixtureSummary(value: unknown): SportmonksFixtureSummary {
  const raw = firstRecord(value);
  const localteam = mapTeam(raw.localteam, raw.localteam_id, raw.localteam_name);
  const visitorteam = mapTeam(raw.visitorteam, raw.visitorteam_id, raw.visitorteam_name);
  const teams: [SportmonksTeam, SportmonksTeam] = [localteam, visitorteam];
  const inningsRows = list(raw.runs);
  const innings = inningsRows.map((row, index) => mapInnings(row, index, teams));
  const name = firstText(raw.name, raw.note) ?? `${localteam.name} vs ${visitorteam.name}`;

  return {
    fixtureId: firstText(raw.id, raw.fixture_id) ?? '',
    name,
    competition: firstText(firstRecord(raw.league).name, raw.league_name),
    format: firstText(raw.type, raw.format),
    status: statusOf(raw),
    statusText: firstText(raw.note, raw.status),
    startsAt: firstText(raw.starting_at, raw.start_at),
    venue: firstText(firstRecord(raw.venue).name, raw.venue_name),
    teams,
    innings,
  };
}

export class SportmonksService {
  constructor(
    private readonly apiToken: string,
    private readonly baseUrl: string,
    private readonly requestTimeoutMs = 8000,
    private readonly fetcher: typeof fetch = fetch
  ) {}

  get configured(): boolean {
    return this.apiToken.trim().length > 0;
  }

  private async get(path: string, includes: string): Promise<unknown> {
    if (!this.configured) {
      throw new Error('Sportmonks API is not configured. Set SPORTMONKS_API_TOKEN on the server.');
    }
    const url = new URL(`${this.baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`);
    url.searchParams.set('api_token', this.apiToken);
    if (includes) url.searchParams.set('include', includes);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      const response = await this.fetcher(url, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`Sportmonks returned HTTP ${response.status} for ${path}.`);
      }
      const payload: unknown = await response.json();
      const root = record(payload);
      if (root.data === undefined) {
        throw new Error('Sportmonks response did not contain a data field.');
      }
      return root.data;
    } finally {
      clearTimeout(timeout);
    }
  }

  async fetchLiveFixtures(): Promise<SportmonksFixtureSummary[]> {
    const data = await this.get(
      'livescores',
      'localteam,visitorteam,league,runs'
    );
    return list(data)
      .map(mapFixtureSummary)
      .filter((fixture) => fixture.fixtureId.length > 0 && fixture.status === 'live');
  }

  async fetchUpcomingFixtures(): Promise<SportmonksFixtureSummary[]> {
    const today = new Date();
    const endDate = new Date(today);
    endDate.setUTCDate(endDate.getUTCDate() + 14);
    const date = (value: Date) => value.toISOString().slice(0, 10);
    const data = await this.get(
      `fixtures?filter[starts_between]=${date(today)},${date(endDate)}&per_page=50`,
      'localteam,visitorteam,league,venue,runs'
    );
    return list(data)
      .map(mapFixtureSummary)
      .filter((fixture) => fixture.fixtureId.length > 0 && fixture.status === 'upcoming');
  }

  async fetchFixtureDetails(fixtureId: string | number): Promise<SportmonksFixtureDetails> {
    const data = await this.get(`fixtures/${encodeURIComponent(String(fixtureId))}`, FIXTURE_INCLUDES);
    const raw = firstRecord(data);
    const summary = mapFixtureSummary(raw);
    const teams = summary.teams;
    const lineup = list(raw.lineup).map((item) => {
      const player = firstRecord(item.player) as JsonRecord;
      const playerRecord = Object.keys(player).length > 0 ? player : item;
      const lineupMeta = firstRecord(item.lineup);
      const teamId = firstText(
        item.team_id,
        idOf(item.team),
        lineupMeta.team_id
      ) ?? 'unknown';
      return {
        id: firstText(item.player_id, playerRecord.id, item.id) ?? 'unknown',
        name: relationName(playerRecord, item.name),
        role: firstText(
          item.role,
          item.type,
          firstRecord(item.position).name,
          typeof item.position === 'string' ? item.position : null
        ),
        captain: bool(item.captain) || bool(item.is_captain) || bool(lineupMeta.captain),
        wicketkeeper:
          bool(item.wicketkeeper) ||
          bool(item.is_wicketkeeper) ||
          bool(item.wicket_keeper) ||
          bool(lineupMeta.wicketkeeper),
        teamId,
      };
    });
    const batting = list(raw.batting).map((row) => mapBatting(row, lineup));
    const bowling = list(raw.bowling).map((row) => mapBowling(row, lineup));
    const deliveries = list(raw.balls)
      .map((ball, index) => mapDelivery(ball, index, teams))
      .sort((a, b) =>
        a.innings - b.innings ||
        a.overNumber - b.overNumber ||
        a.ballNumber - b.ballNumber ||
        a.externalId.localeCompare(b.externalId)
      );

    return {
      ...summary,
      playingXI: lineup,
      batting,
      bowling,
      deliveries,
    };
  }
}
