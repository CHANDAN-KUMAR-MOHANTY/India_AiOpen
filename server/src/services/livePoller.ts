import type { Database } from '../db/database.js';
import { createHttpError } from '../types/index.js';
import type { PubSubBus } from './pubsub.js';
import type { PredictionService } from './predictionService.js';
import type {
  SportmonksFixtureDetails,
  SportmonksFixtureSummary,
  SportmonksService,
} from './sportmonksService.js';
import { oversToLegalBalls } from './sportmonksService.js';

export interface MatchScorecard {
  configured: boolean;
  source: 'sportmonks' | 'demo';
  playingXI: SportmonksFixtureDetails['playingXI'];
  innings: SportmonksFixtureDetails['innings'];
  batting: SportmonksFixtureDetails['batting'];
  bowling: SportmonksFixtureDetails['bowling'];
  updatedAt: string | null;
}

interface AttachedFixture {
  fixtureId: string;
  timer: NodeJS.Timeout | null;
  inFlight: boolean;
  intervalMs: number;
  failures: number;
}

type AttachResult = { matchId: string; fixtureId: string; importedBalls: number };

export class LivePoller {
  private readonly attached = new Map<string, AttachedFixture>();
  private readonly attaching = new Map<string, Promise<AttachResult>>();
  private fixturesCache: { expiresAt: number; fixtures: SportmonksFixtureSummary[] } | null = null;
  private discoveryTimer: NodeJS.Timeout | null = null;
  private discoveryInFlight = false;
  private started = false;

  constructor(
    private readonly db: Database,
    private readonly pubsub: PubSubBus,
    private readonly sportmonks: SportmonksService,
    private readonly pollIntervalMs = 4000,
    private readonly predictions?: PredictionService
  ) {}

  get configured(): boolean {
    return this.sportmonks.configured;
  }

  async start(): Promise<void> {
    if (!this.configured || this.started) return;
    this.started = true;
    this.discoveryTimer = setInterval(() => {
      void this.discoverLiveFixtures().catch((error) => {
        console.error('[sportmonks] automatic fixture discovery failed; retrying:', error);
      });
    }, 30_000);
    this.discoveryTimer.unref();

    await this.restoreActiveFixtures();
    await this.discoverLiveFixtures();
  }

  private async restoreActiveFixtures(): Promise<void> {
    try {
      const result = await this.db.query<{ match_id: string; fixture_id: string }>(
        `SELECT sm.match_id, sm.fixture_id
         FROM sportmonks_matches sm
         JOIN matches m ON m.id = sm.match_id
         WHERE m.status IN ('upcoming', 'live')`
      );
      await Promise.all(result.rows.map(async ({ match_id, fixture_id }) => {
        try {
          await this.attach(match_id, fixture_id);
        } catch (error) {
          console.error(`[sportmonks] could not restore ${match_id}:`, error);
        }
      }));
    } catch (error) {
      console.error('[sportmonks] could not restore previously followed fixtures:', error);
    }
  }

  private async discoverLiveFixtures(): Promise<void> {
    if (this.discoveryInFlight) return;
    this.discoveryInFlight = true;
    try {
      const fixtures = await this.fetchFixtures();
      await Promise.all(fixtures
        .filter((fixture) => fixture.status === 'live')
        .map(async (fixture) => {
          const matchId = `sportmonks-${fixture.fixtureId}`;
          if (this.attached.has(matchId) || this.attaching.has(matchId)) return;
          try {
            await this.attach(matchId, fixture.fixtureId);
          } catch (error) {
            console.error(`[sportmonks] could not auto-connect ${matchId}:`, error);
          }
        }));
    } finally {
      this.discoveryInFlight = false;
    }
  }

  async fetchFixtures(): Promise<SportmonksFixtureSummary[]> {
    if (!this.configured) return [];
    if (this.fixturesCache && this.fixturesCache.expiresAt > Date.now()) {
      return this.fixturesCache.fixtures;
    }
    const [liveFixtures, upcomingFixtures] = await Promise.all([
      this.sportmonks.fetchLiveFixtures(),
      this.sportmonks.fetchUpcomingFixtures(),
    ]);
    const fixturesById = new Map(
      [...liveFixtures, ...upcomingFixtures].map((fixture) => [fixture.fixtureId, fixture])
    );
    const fixtures = [...fixturesById.values()].sort((left, right) => {
      if (!left.startsAt) return right.startsAt ? 1 : 0;
      if (!right.startsAt) return -1;
      return left.startsAt.localeCompare(right.startsAt);
    });
    this.fixturesCache = { fixtures, expiresAt: Date.now() + Math.min(this.pollIntervalMs, 10_000) };
    return fixtures;
  }

  async attach(matchId: string, fixtureId: string): Promise<AttachResult> {
    if (!this.configured) {
      throw createHttpError(
        503,
        'Live sync is unavailable until SPORTMONKS_API_TOKEN is configured on the server.',
        'SPORTMONKS_NOT_CONFIGURED'
      );
    }
    if (!/^sportmonks-[A-Za-z0-9_-]+$/.test(matchId)) {
      throw createHttpError(
        400,
        'Live match IDs must use the sportmonks-<fixtureId> format.',
        'INVALID_LIVE_MATCH_ID'
      );
    }
    const normalizedFixtureId = fixtureId.trim();
    if (!normalizedFixtureId || !/^[A-Za-z0-9_-]+$/.test(normalizedFixtureId)) {
      throw createHttpError(400, 'A valid Sportmonks fixtureId is required.', 'INVALID_FIXTURE_ID');
    }
    if (matchId !== `sportmonks-${normalizedFixtureId}`) {
      throw createHttpError(400, 'The path match ID must match the supplied fixtureId.', 'FIXTURE_ID_MISMATCH');
    }

    const current = this.attached.get(matchId);
    if (current?.fixtureId === normalizedFixtureId) {
      return { matchId, fixtureId: normalizedFixtureId, importedBalls: 0 };
    }
    const pending = this.attaching.get(matchId);
    if (pending) return pending;

    const attaching = this.attachAndStart(matchId, normalizedFixtureId);
    this.attaching.set(matchId, attaching);
    try {
      return await attaching;
    } finally {
      if (this.attaching.get(matchId) === attaching) this.attaching.delete(matchId);
    }
  }

  private async attachAndStart(matchId: string, fixtureId: string): Promise<AttachResult> {
    const details = await this.sportmonks.fetchFixtureDetails(fixtureId);
    const snapshotChanged = await this.persistFixture(matchId, fixtureId, details);
    const importedBalls = await this.persistNewDeliveries(matchId, details);
    await this.persistMatchCursor(matchId, details);
    await this.scoreCompletedOvers(matchId);
    if (snapshotChanged) {
      await this.pubsub.publish({ type: 'match_updated', matchId });
    }

    const previous = this.attached.get(matchId);
    if (previous?.timer) clearTimeout(previous.timer);
    if (details.status === 'completed') {
      this.attached.delete(matchId);
    } else {
      const attached: AttachedFixture = {
        fixtureId,
        timer: null,
        inFlight: false,
        intervalMs: details.status === 'upcoming'
          ? Math.max(60_000, this.pollIntervalMs)
          : Math.max(4000, this.pollIntervalMs),
        failures: 0,
      };
      this.attached.set(matchId, attached);
      this.schedule(matchId, attached, attached.intervalMs);
    }
    this.fixturesCache = null;
    return { matchId, fixtureId, importedBalls };
  }

  private async persistFixture(
    matchId: string,
    fixtureId: string,
    details: SportmonksFixtureDetails
  ): Promise<boolean> {
    const localTeam = details.teams[0];
    const visitorTeam = details.teams[1];
    const oversPerInnings = details.format?.toLowerCase().includes('odi') ? 50 : 20;
    const currentInnings = Math.min(
      2,
      Math.max(
        1,
        details.innings.reduce((latest, innings) => Math.max(latest, innings.innings), 0) ||
          details.deliveries[details.deliveries.length - 1]?.innings ||
          1
      )
    );
    const latestInnings = details.innings.find((innings) => innings.innings === currentInnings);
    const legalBalls = oversToLegalBalls(latestInnings?.overs);
    const currentOver = legalBalls === null
      ? Math.max(0, details.deliveries[details.deliveries.length - 1]?.overNumber ?? 0)
      : Math.ceil(legalBalls / 6);
    const currentLegalBall = legalBalls === null ? 0 : legalBalls % 6;
    const snapshot = {
      configured: true,
      source: 'sportmonks' as const,
      competition: details.competition,
      startsAt: details.startsAt,
      venue: details.venue,
      teams: details.teams,
      playingXI: details.playingXI,
      innings: details.innings,
      batting: details.batting,
      bowling: details.bowling,
    };

    return this.db.withTransaction(async (tx) => {
      const previousMatch = await tx.query<{ status: string }>(
        `SELECT status FROM matches WHERE id = $1 FOR UPDATE`,
        [matchId]
      );
      const statusChanged = previousMatch.rows[0]?.status !== details.status;
      await tx.query(
        `INSERT INTO matches (
            id, title, team_a, team_b, overs_per_innings, status,
            current_loop, current_innings, current_over, current_legal_ball, last_seq
         )
         VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9, 0)
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           team_a = EXCLUDED.team_a,
           team_b = EXCLUDED.team_b,
           status = EXCLUDED.status,
           current_innings = EXCLUDED.current_innings,
           current_over = EXCLUDED.current_over,
           current_legal_ball = EXCLUDED.current_legal_ball,
           updated_at = NOW()`,
        [
          matchId,
          details.name,
          localTeam.name,
          visitorTeam.name,
          Math.max(1, Math.min(50, oversPerInnings)),
          details.status,
          currentInnings,
          currentOver,
          currentLegalBall,
        ]
      );
      const snapshotResult = await tx.query(
        `INSERT INTO sportmonks_matches (match_id, fixture_id, snapshot_json, synced_at)
         VALUES ($1, $2, $3::JSONB, NOW())
         ON CONFLICT (match_id) DO UPDATE SET
           fixture_id = EXCLUDED.fixture_id,
           snapshot_json = EXCLUDED.snapshot_json,
           synced_at = NOW()
         WHERE sportmonks_matches.snapshot_json IS DISTINCT FROM EXCLUDED.snapshot_json
         RETURNING match_id`,
        [matchId, fixtureId, JSON.stringify(snapshot)]
      );
      return statusChanged || snapshotResult.rowCount > 0;
    });
  }

  private async scoreCompletedOvers(matchId: string): Promise<void> {
    if (!this.predictions) return;
    const result = await this.db.query<{ innings: number; over_number: number }>(
      `SELECT innings, over_number
       FROM balls
       WHERE match_id = $1 AND loop_number = 1
       GROUP BY innings, over_number
       HAVING COUNT(*) FILTER (WHERE is_legal) >= 6
       ORDER BY innings, over_number`,
      [matchId]
    );
    for (const over of result.rows) {
      await this.predictions.scoreCompletedOver(
        matchId,
        1,
        Number(over.innings),
        Number(over.over_number)
      );
    }
  }

  private async persistNewDeliveries(matchId: string, details: SportmonksFixtureDetails): Promise<number> {
    let insertedCount = 0;
    for (const delivery of details.deliveries) {
      const validInnings = delivery.innings === 1 || delivery.innings === 2;
      const validOver = Number.isInteger(delivery.overNumber) && delivery.overNumber >= 1;
      const validRuns =
        delivery.runsBatter >= 0 && delivery.runsBatter <= 6 &&
        delivery.runsExtras >= 0 && delivery.runsExtras <= 7;
      const validExtra =
        delivery.extraType === null ||
        ['wide', 'no_ball', 'bye', 'leg_bye'].includes(delivery.extraType);
      const validWicket =
        delivery.wicketType === null ||
        ['bowled', 'caught', 'lbw', 'run_out', 'stumped'].includes(delivery.wicketType);
      if (!validInnings || !validOver || !validRuns || !validExtra || !validWicket) continue;
      const inserted = await this.db.withTransaction(async (tx) => {
        const matchResult = await tx.query<{
          last_seq: string | number;
          team_a: string;
          team_b: string;
        }>(
          `SELECT last_seq, team_a, team_b FROM matches WHERE id = $1 FOR UPDATE`,
          [matchId]
        );
        if (matchResult.rows.length === 0) {
          throw createHttpError(404, `Match '${matchId}' not found.`, 'MATCH_NOT_FOUND');
        }

        const duplicate = await tx.query<{ seq: number }>(
          `SELECT seq FROM balls WHERE match_id = $1 AND source_ball_id = $2`,
          [matchId, delivery.externalId]
        );
        if (duplicate.rows.length > 0) return null;

        const sequence = Number(matchResult.rows[0].last_seq) + 1;
        const positionResult = await tx.query<{ count: string | number; legal_count: string | number }>(
          `SELECT COUNT(*)::INTEGER AS count,
                  COUNT(*) FILTER (WHERE is_legal)::INTEGER AS legal_count
           FROM balls
           WHERE match_id = $1 AND loop_number = 1 AND innings = $2 AND over_number = $3`,
          [matchId, delivery.innings, delivery.overNumber]
        );
        const position = positionResult.rows[0];
        // Sportmonks fixtures can contain malformed or duplicated late deliveries.
        // Keep all provider events for replay, but never violate the 1-6 per-over
        // database invariant by assigning a seventh logical legal ball.
        const legalBallNumber = delivery.isLegal
          ? Math.min(6, Number(position.legal_count) + 1)
          : null;
        const battingTeam = delivery.teamId
          ? details.teams.find((team) => team.id === delivery.teamId)?.name ?? matchResult.rows[0].team_a
          : delivery.innings === 1
          ? matchResult.rows[0].team_a
          : matchResult.rows[0].team_b;
        const bowlingTeam = battingTeam === matchResult.rows[0].team_a
          ? matchResult.rows[0].team_b
          : matchResult.rows[0].team_a;

        await tx.query(
          `INSERT INTO balls (
              match_id, seq, loop_number, innings, over_number, ball_in_over, legal_ball_number,
              batting_team, bowling_team, batter, bowler, runs_batter, runs_extras,
              extra_type, is_legal, is_wicket, wicket_type, commentary, source_ball_id
           )
           VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
          [
            matchId,
            sequence,
            delivery.innings,
            delivery.overNumber,
            Number(position.count) + 1,
            legalBallNumber,
            battingTeam,
            bowlingTeam,
            delivery.batter,
            delivery.bowler,
            delivery.runsBatter,
            delivery.runsExtras,
            delivery.extraType,
            delivery.isLegal,
            delivery.isWicket,
            delivery.wicketType,
            delivery.commentary,
            delivery.externalId,
          ]
        );
        const currentLegalBall = delivery.isLegal
          ? Math.min(5, Number(position.legal_count) + 1)
          : Number(position.legal_count);
        await tx.query(
          `UPDATE matches
           SET last_seq = $2, current_innings = $3, current_over = $4,
               current_legal_ball = $5, updated_at = NOW()
           WHERE id = $1`,
          [matchId, sequence, delivery.innings, delivery.overNumber, currentLegalBall]
        );

        return {
          seq: sequence,
          matchId,
          loopNumber: 1,
          innings: delivery.innings,
          overNumber: delivery.overNumber,
          ballInOver: Number(position.count) + 1,
          legalBallNumber,
          battingTeam,
          bowlingTeam,
          batter: delivery.batter,
          bowler: delivery.bowler,
          runsBatter: delivery.runsBatter,
          runsExtras: delivery.runsExtras,
          extraType: delivery.extraType,
          isLegal: delivery.isLegal,
          isWicket: delivery.isWicket,
          wicketType: delivery.wicketType,
          commentary: delivery.commentary,
          createdAt: new Date().toISOString(),
        };
      });

      if (inserted) {
        await this.pubsub.publish({ type: 'ball', matchId, ball: inserted });
        insertedCount += 1;
      }
    }
    return insertedCount;
  }

  private async persistMatchCursor(matchId: string, details: SportmonksFixtureDetails): Promise<void> {
    const currentInnings = details.innings.reduce(
      (latest, innings) => Math.max(latest, innings.innings),
      0
    );
    const activeInnings = details.innings.find((innings) => innings.innings === currentInnings);
    const legalBalls = oversToLegalBalls(activeInnings?.overs);
    if (!activeInnings || legalBalls === null) return;

    await this.db.query(
      `UPDATE matches
       SET current_innings = $2, current_over = $3, current_legal_ball = $4, updated_at = NOW()
       WHERE id = $1`,
      [matchId, currentInnings, Math.ceil(legalBalls / 6), legalBalls % 6]
    );
  }

  private schedule(matchId: string, attached: AttachedFixture, delay: number): void {
    attached.timer = setTimeout(() => {
      void this.poll(matchId, attached);
    }, delay);
  }

  private async poll(matchId: string, attached: AttachedFixture): Promise<void> {
    if (attached.inFlight || this.attached.get(matchId) !== attached) return;
    attached.inFlight = true;
    let nextDelay = attached.intervalMs;
    try {
      const details = await this.sportmonks.fetchFixtureDetails(attached.fixtureId);
      const snapshotChanged = await this.persistFixture(matchId, attached.fixtureId, details);
      await this.persistNewDeliveries(matchId, details);
      await this.persistMatchCursor(matchId, details);
      await this.scoreCompletedOvers(matchId);
      if (snapshotChanged) {
        await this.pubsub.publish({ type: 'match_updated', matchId });
      }
      attached.failures = 0;
      if (details.status === 'completed') {
        this.attached.delete(matchId);
        this.fixturesCache = null;
        return;
      }
      attached.intervalMs = details.status === 'upcoming'
        ? Math.max(60_000, this.pollIntervalMs)
        : Math.max(4000, this.pollIntervalMs);
      this.fixturesCache = null;
    } catch (error) {
      attached.failures += 1;
      nextDelay = Math.min(60_000, attached.intervalMs * 2 ** Math.min(attached.failures, 4));
      console.error(`[sportmonks] poll failed for ${matchId}; retrying in ${nextDelay}ms:`, error);
    } finally {
      attached.inFlight = false;
      if (this.attached.get(matchId) === attached) this.schedule(matchId, attached, nextDelay);
    }
  }

  async refreshAll(): Promise<{ liveFixtures: number; refreshedMatches: number }> {
    let refreshedMatches = 0;
    for (const [matchId, attached] of this.attached.entries()) {
      if (attached.inFlight) continue;
      await this.poll(matchId, attached);
      refreshedMatches += 1;
    }
    const liveFixtures = refreshedMatches;
    return { liveFixtures, refreshedMatches };
  }

  async getScorecard(matchId: string): Promise<MatchScorecard> {
    if (matchId === 'demo') {
      return {
        configured: this.configured,
        source: 'demo',
        playingXI: [],
        innings: [],
        batting: [],
        bowling: [],
        updatedAt: null,
      };
    }
    const result = await this.db.query<{
      snapshot_json: MatchScorecard;
      synced_at: string | Date;
    }>(
      `SELECT snapshot_json, synced_at FROM sportmonks_matches WHERE match_id = $1`,
      [matchId]
    );
    if (!result.rows[0]) {
      throw createHttpError(404, `Scorecard for match '${matchId}' is not available.`, 'SCORECARD_NOT_FOUND');
    }
    const snapshot = result.rows[0].snapshot_json;
    return {
      ...snapshot,
      updatedAt: result.rows[0].synced_at instanceof Date
        ? result.rows[0].synced_at.toISOString()
        : String(result.rows[0].synced_at),
    };
  }

  close(): void {
    if (this.discoveryTimer) clearInterval(this.discoveryTimer);
    for (const attached of this.attached.values()) {
      if (attached.timer) clearTimeout(attached.timer);
    }
    this.discoveryTimer = null;
    this.attached.clear();
  }
}
