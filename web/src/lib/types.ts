export type UserRole = 'fan' | 'admin';
export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface User {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  canUploadPhotos: boolean;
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

export interface MatchSummary {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  oversPerInnings: number;
  status: string;
  currentLoop: number;
  currentInnings: number;
  currentOver: number;
  currentLegalBall: number;
  lastSeq: number;
  scoreboard: InningsScoreboard[];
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
  extraType: 'wide' | 'no_ball' | 'bye' | 'leg_bye' | null;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: string | null;
  commentary: string | null;
  createdAt: string;
  replayed?: boolean;
}

export interface PredictionRecord {
  id: number;
  loopNumber: number;
  innings: number;
  overNumber: number;
  bucket: PredictionBucket;
  status: 'locked' | 'scored';
  actualRuns: number | null;
  points: number | null;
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

export interface ChatMessage {
  id: number;
  matchId: string;
  userId: number;
  userName: string;
  ballSeq: number | null;
  replyToId: number | null;
  text: string;
  topicKey: string | null;
  createdAt: string;
}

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
  sideALabel: string;
  sideBLabel: string;
  status: 'open' | 'closed';
  outcomeSummary: string | null;
  votesA: number;
  votesB: number;
  totalVotes: number;
  topReasonA: { id: number; userName: string; reason: string } | null;
  topReasonB: { id: number; userName: string; reason: string } | null;
  reasons: Array<{
    id: number;
    userId: number;
    userName: string;
    side: 'A' | 'B';
    reason: string;
    switched: boolean;
  }>;
}

export interface AskResponse {
  answer: string;
  refused: boolean;
  intent: string;
  proofSeqs: number[];
}

export interface InningsSummary {
  innings: number;
  scoreboard: InningsScoreboard | null;
  narrative: {
    tempo: 'Explosive' | 'Balanced' | 'Bowling-dominated' | 'Early stages';
    headline: string;
    storyline: string;
    takeaway: string;
    source: 'llm' | 'template';
  };
  metrics: {
    dotBallPct: number;
    boundaryPct: number;
    extrasPct: number;
    topBatter: { name: string; runs: number; balls: number; strikeRate: number } | null;
    keyBowler: { name: string; wickets: number; runsConceded: number; economy: number } | null;
    biggestOver: { overNumber: number; runs: number; wickets: number } | null;
    quietestOver: { overNumber: number; runs: number; wickets: number } | null;
  };
  highlights: Array<{
    seq: number;
    overNumber: number;
    legalBallNumber: number | null;
    overStamp: string;
    category: 'BREAKTHROUGH' | 'MAXIMUM' | 'BOUNDARY' | 'PIVOT';
    batter: string;
    bowler: string;
    runsBatter: number;
    isWicket: boolean;
    wicketType: string | null;
    headline: string;
    context: string;
    commentary: string | null;
  }>;
}
