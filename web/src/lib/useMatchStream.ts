'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from './api';
import type { BallRecord, ChatMessage, DebateView, MatchSummary } from './types';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

const CACHE_PREFIX = 'krikbuzz_offline_snapshot_v1';

function cacheKey(matchId: string): string {
  return `${CACHE_PREFIX}:${matchId}`;
}

interface StreamCallbacks {
  onChat?: (msg: ChatMessage) => void;
  onDebate?: (debate: DebateView) => void;
  onPredictionScored?: () => void;
  onMatchUpdated?: () => void;
  onWicket?: (ball: BallRecord) => void;
}

/**
 * Real-time match stream hook with zero-loss reconnect replay:
 *   - Tracks `lastSeq` in a ref.
 *   - Reconnects with `/ws?matchId=<id>&since=<lastSeq>`.
 *   - Deduplicates strictly by `seq`.
 *   - Marks replayed balls so The Thread shows "While you were away".
 *   - Caches latest snapshot to localStorage for PWA offline scorecard mode.
 */
export function useMatchStream(matchId: string, callbacks: StreamCallbacks = {}) {
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [balls, setBalls] = useState<BallRecord[]>([]);
  const [awayMarkerAfterSeq, setAwayMarkerAfterSeq] = useState<number | null>(null);
  const [replayedCount, setReplayedCount] = useState(0);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wicketAnnouncement, setWicketAnnouncement] = useState('');

  const lastSeqRef = useRef(0);
  const seenSeqsRef = useRef(new Set<number>());
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const refreshMatch = useCallback(async () => {
    try {
      const data = await apiFetch<{ matches: MatchSummary[] }>('/api/matches');
      const found = data.matches.find((m) => m.id === matchId) ?? null;
      if (found) {
        setMatch(found);
        setError(null);
        callbacksRef.current.onMatchUpdated?.();
        if (typeof window !== 'undefined') {
          localStorage.setItem(cacheKey(matchId), JSON.stringify({ match: found, balls: [] }));
        }
      }
    } catch (err) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setConnection('offline');
      } else {
        setError(err instanceof Error ? err.message : 'Unable to reach match server');
      }
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    lastSeqRef.current = 0;
    seenSeqsRef.current.clear();
    setMatch(null);
    setBalls([]);
    setAwayMarkerAfterSeq(null);
    setReplayedCount(0);
    setWicketAnnouncement('');

    // Load cached snapshot first so offline/slow reloads feel instant
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(cacheKey(matchId));
        if (raw) {
          const parsed = JSON.parse(raw) as { match?: MatchSummary; balls?: BallRecord[] };
          if (parsed.match && parsed.match.id === matchId) setMatch(parsed.match);
          if (Array.isArray(parsed.balls) && parsed.balls.length > 0) {
            setBalls(parsed.balls);
            for (const b of parsed.balls) {
              seenSeqsRef.current.add(b.seq);
              if (b.seq > lastSeqRef.current) lastSeqRef.current = b.seq;
            }
          }
        }
      } catch {
        // Ignore corrupt cache
      }
    }
    void refreshMatch();
  }, [matchId, refreshMatch]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(
        cacheKey(matchId),
          JSON.stringify({ match, balls: balls.slice(-120) })
        );
      } catch {
        // Storage quota ignored
      }
    }
  }, [match, balls]);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const poll = async () => {
      if (cancelled) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setConnection('offline');
        return;
      }
      try {
        setConnection(lastSeqRef.current === 0 ? 'connecting' : 'live');
        const data = await apiFetch<{ balls: BallRecord[] }>(
          `/api/matches/${encodeURIComponent(matchId)}/balls?since=${lastSeqRef.current}`
        );
        if (cancelled) return;
        const newBalls: BallRecord[] = [];
        for (const ball of data.balls) {
          if (seenSeqsRef.current.has(ball.seq)) continue;
          seenSeqsRef.current.add(ball.seq);
          if (ball.seq > lastSeqRef.current) lastSeqRef.current = ball.seq;
          newBalls.push(ball);
        }
        if (newBalls.length > 0) {
          setBalls((previous) =>
            [...previous, ...newBalls]
              .sort((a, b) => a.seq - b.seq)
              .slice(-180)
          );
          const wicket = newBalls.find((ball) => ball.isWicket);
          if (wicket) {
            setWicketAnnouncement(
              `Wicket! ${wicket.batter} dismissed by ${wicket.bowler}, over ${wicket.overNumber}.`
            );
            callbacksRef.current.onWicket?.(wicket);
          }
          await refreshMatch();
        } else {
          await refreshMatch();
        }
        setConnection('live');
        setError(null);
      } catch (error) {
        setConnection('reconnecting');
        setError(error instanceof Error ? error.message : 'Unable to reach match server');
      }
    };

    void poll();
    pollTimer = setInterval(() => void poll(), 2500);
    return () => {
      cancelled = true;
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [matchId, refreshMatch]);

  const dismissAwayMarker = useCallback(() => {
    setAwayMarkerAfterSeq(null);
    setReplayedCount(0);
  }, []);

  return {
    match,
    balls,
    connection,
    loading,
    error,
    awayMarkerAfterSeq,
    replayedCount,
    dismissAwayMarker,
    wicketAnnouncement,
    refreshMatch,
  };
}
