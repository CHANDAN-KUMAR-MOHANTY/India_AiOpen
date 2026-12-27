'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CalendarClock, CircleAlert, Radio, RefreshCw } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import type { MatchSummary, SportmonksFixtureSummary, User } from '@/lib/types';
import { SessionGate } from '@/components/SessionGate';

type MatchCardItem = {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: string;
  source: 'demo' | 'sportmonks';
  startsAt: string | null;
  score: string | null;
  runRate: number | null;
  competition: string | null;
};

function isLive(status: string): boolean {
  return /live|in.?progress|innings|stumps/i.test(status);
}

function isScheduled(status: string): boolean {
  return /scheduled|upcoming|fixture|not.?started/i.test(status);
}

function localStartTime(value: string | null): string {
  if (!value) return 'Start time to be announced';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Start time to be announced';
  const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
  return `${day} • ${time}`;
}

function toMatchCard(match: MatchSummary): MatchCardItem {
  const innings = match.scoreboard.find((item) => item.innings === match.currentInnings)
    ?? match.scoreboard[match.scoreboard.length - 1];
  return {
    id: match.id,
    title: match.title,
    teamA: match.teamA,
    teamB: match.teamB,
    status: match.status,
    source: match.source ?? 'demo',
    startsAt: match.startsAt ?? null,
    score: innings ? `${innings.runs}/${innings.wickets} (${innings.oversDisplay} ov)` : null,
    runRate: innings?.runRate ?? null,
    competition: match.competition ?? null,
  };
}

function toFixtureCard(fixture: SportmonksFixtureSummary): MatchCardItem {
  const innings = fixture.innings[fixture.innings.length - 1];
  return {
    id: `sportmonks-${fixture.fixtureId}`,
    title: fixture.name,
    teamA: fixture.teams[0].name,
    teamB: fixture.teams[1].name,
    status: fixture.status,
    source: 'sportmonks',
    startsAt: fixture.startsAt,
    score: innings?.runs !== null && innings?.runs !== undefined
      ? `${innings.runs}/${innings.wickets ?? 0} (${innings.overs ?? '0.0'} ov)`
      : null,
    runRate: innings?.runRate ?? null,
    competition: fixture.competition ?? fixture.format,
  };
}

function HomeContent() {
  const [cards, setCards] = useState<MatchCardItem[]>([]);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMatches = useCallback(async () => {
    setError(null);
    const [matchResult, fixtureResult] = await Promise.allSettled([
      apiFetch<{ matches: MatchSummary[] }>('/api/matches'),
      apiFetch<{ matches: SportmonksFixtureSummary[] }>('/api/live-matches'),
    ]);

    const matches = matchResult.status === 'fulfilled' ? matchResult.value.matches : [];
    const fixtures = fixtureResult.status === 'fulfilled' ? fixtureResult.value.matches : [];
    if (matchResult.status === 'rejected' && fixtureResult.status === 'rejected') {
      setError('Matches could not be loaded. Check your connection and try again.');
    }
    const attachedFixtureIds = new Set(matches.map((match) => match.fixtureId).filter(Boolean));
    setCards([
      ...matches.map(toMatchCard),
      ...fixtures
        .filter((fixture) => !attachedFixtureIds.has(fixture.fixtureId))
        .map(toFixtureCard),
    ]);
    setLoading(false);
  }, []);

  useEffect(() => {
    const rawUser = localStorage.getItem('krikbuzz_user');
    if (rawUser) {
      try {
        setUser(JSON.parse(rawUser) as User);
      } catch {
        localStorage.removeItem('krikbuzz_user');
      }
    }
    void loadMatches();
    const timer = window.setInterval(() => void loadMatches(), 30_000);
    return () => window.clearInterval(timer);
  }, [loadMatches]);

  return (
    <main className="home-page">
      <header className="home-header">
        <div>
          <div className="auth-brand"><Radio size={17} /><span>Krikbuzz Live</span></div>
          <p className="view-eyebrow">MATCH CENTRE</p>
          <h1>Choose a match</h1>
          <p>Pick any match to open its live centre or pre-match page.</p>
        </div>
        <div className="home-user">
          {user && <span>Hi, {user.name.split(' ')[0]}</span>}
          <button type="button" className="btn btn-sm" onClick={() => {
            localStorage.removeItem('krikbuzz_token');
            localStorage.removeItem('krikbuzz_user');
            window.location.assign('/');
          }}>Sign out</button>
        </div>
      </header>

      <div className="home-list-heading">
        <h2>Matches</h2>
        <button className="btn btn-sm" type="button" onClick={() => void loadMatches()} aria-label="Refresh matches">
          <RefreshCw size={13} /> Refresh
        </button>
      </div>
      {error && <div className="card error-state" role="alert"><CircleAlert size={16} />{error}</div>}
      {loading ? (
        <div className="card empty-state" role="status">Loading matches…</div>
      ) : cards.length === 0 ? (
        <div className="card empty-state">No matches are available right now.</div>
      ) : (
        <div className="match-grid">
          {cards.map((match) => {
            const live = isLive(match.status);
            const scheduled = isScheduled(match.status);
            return (
              <Link className="match-card" href={`/matches/${encodeURIComponent(match.id)}`} key={match.id}>
                <div className="match-card-top">
                  <span className={`match-status ${live ? 'match-status-live' : scheduled ? 'match-status-scheduled' : ''}`}>
                    {match.source === 'demo' && live
                      ? 'DEMO LIVE'
                      : live
                      ? 'LIVE NOW'
                      : scheduled
                      ? 'SCHEDULED'
                      : 'COMPLETED'}
                  </span>
                  {match.competition && <span className="match-competition">{match.competition}</span>}
                </div>
                <h3>{match.title || `${match.teamA} vs ${match.teamB}`}</h3>
                <p className="match-teams">{match.teamA} <span>vs</span> {match.teamB}</p>
                {live ? (
                  <div className="match-card-score">
                    <strong>{match.score ?? 'Score updating'}</strong>
                    {match.runRate !== null && <span>RR {match.runRate.toFixed(2)}</span>}
                  </div>
                ) : scheduled ? (
                  <p className="match-card-time"><CalendarClock size={15} />{localStartTime(match.startsAt)}</p>
                ) : (
                  <p className="match-card-time">Match completed</p>
                )}
                <span className="match-card-action">Open match <span aria-hidden="true">→</span></span>
              </Link>
            );
          })}
        </div>
      )}
    </main>
  );
}

export default function HomePage() {
  return (
    <SessionGate requireAuth>
      <HomeContent />
    </SessionGate>
  );
}
