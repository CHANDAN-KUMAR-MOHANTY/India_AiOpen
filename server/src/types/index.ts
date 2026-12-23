/**
 * Shared TypeScript domain models for Krikbuzz Live.
 * Kept flat and readable so newcomers can trace every field straight to SQL.
 */

export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  canUploadPhotos: boolean;
  createdAt: string;
}

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';
export type ExtraType = 'wide' | 'no_ball' | 'bye' | 'leg_bye' | null;
export type WicketType = 'bowled' | 'caught' | 'lbw' | 'run_out' | 'stumped' | null;
export type ReactionEmoji = 'fire' | 'wow' | 'clap' | 'sad' | 'wicket' | 'six';

export interface MatchSummary {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  oversPerInnings: number;
  status: 'upcoming' | 'live' | 'completed';
  currentLoop: number;
  currentInnings: number;
  currentOver: number;
  currentLegalBall: number;
  lastSeq: number;
  scoreboard: InningsScoreboard[];
}

export interface InningsScoreboard {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  oversDisplay: string;
  runRate: number;
  extrasTotal: number;
  wides: number;
  noBalls: number;
  fours: number;
  sixes: number;
}

export interface BallRecord {
  seq: number;
  matchId: string;
  loopNumber: number;
  innings: number;
  overNumber: number;
  ballInOver: number;
  legalBallNumber: number | null;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: WicketType;
  commentary: string | null;
  createdAt: string;
}

export interface OverSummary {
  loopNumber: number;
  innings: number;
  overNumber: number;
  battingTeam: string;
  bowler: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  extraDeliveries: number;
  fours: number;
  sixes: number;
  dots: number;
  actualBucket: PredictionBucket;
  ballSeqs: number[];
}

export interface PredictionRecord {
  id: number;
  matchId: string;
  userId: number;
  loopNumber: number;
  innings: number;
  overNumber: number;
  bucket: PredictionBucket;
  status: 'locked' | 'scored';
  actualRuns: number | null;
  points: number | null;
  createdAt: string;
  scoredAt: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  userId: number;
  userName: string;
  points: number;
  exactHits: number;
  adjacentHits: number;
  scoredPredictions: number;
  totalPredictions: number;
  exactAccuracyPct: number;
}

export interface PersuasionLeaderboardEntry {
  rank: number;
  userId: number;
  userName: string;
  persuasionPoints: number;
  debatesWonSwitches: number;
}

export interface HttpError extends Error {
  statusCode: number;
  code?: string;
}

export function createHttpError(statusCode: number, message: string, code?: string): HttpError {
  const err = new Error(message) as HttpError;
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}
