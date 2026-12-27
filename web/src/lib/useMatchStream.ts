'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, getWsUrl } from './api';
import type { BallRecord, ChatMessage, DebateView, MatchSummary } from './types';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

const CACHE_KEY = 'krikbuzz_offline_snapshot_v1';

interface StreamCallbacks {
  onChat?: (msg: ChatMessage) => void;
  onDebate?: (debate: DebateView) => void;
  onPredictionScored?: () => void;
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
        if (typeof window !== 'undefined') {
          localStorage.setItem(CACHE_KEY, JSON.stringify({ match: found, balls: [] }));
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
    // Load cached snapshot first so offline/slow reloads feel instant
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(CACHE_KEY);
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
          CACHE_KEY,
          JSON.stringify({ match, balls: balls.slice(-120) })
        );
      } catch {
        // Storage quota ignored
      }
    }
  }, [match, balls]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    let hadConnectedOnce = false;

    const connect = () => {
      if (cancelled) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setConnection('offline');
        reconnectTimer = setTimeout(connect, 2500);
        return;
      }

      const since = lastSeqRef.current;
      const beforeReconnectSeq = since;
      setConnection(hadConnectedOnce ? 'reconnecting' : 'connecting');

      ws = new WebSocket(`${getWsUrl()}?matchId=${encodeURIComponent(matchId)}&since=${since}`);

      ws.onopen = () => {
        if (cancelled) return;
        if (hadConnectedOnce && beforeReconnectSeq > 0) {
          setAwayMarkerAfterSeq(beforeReconnectSeq);
        }
        hadConnectedOnce = true;
        setConnection('live');
        setError(null);
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(event.data as string);

          if (msg.type === 'ball') {
            const ball = msg as BallRecord;
            if (seenSeqsRef.current.has(ball.seq)) return; // Strict dedupe by seq!
            seenSeqsRef.current.add(ball.seq);
            if (ball.seq > lastSeqRef.current) lastSeqRef.current = ball.seq;

            setBalls((prev) => {
              const next = [...prev, ball];
              next.sort((a, b) => a.seq - b.seq);
              return next.slice(-180);
            });

            if (ball.isWicket && !ball.replayed) {
              const announcement = `Wicket! ${ball.batter} dismissed by ${ball.bowler}, over ${ball.overNumber}.`;
              setWicketAnnouncement(announcement);
              callbacksRef.current.onWicket?.(ball);
            }
            void refreshMatch();
          } else if (msg.type === 'commentary') {
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b
              )
            );
          } else if (msg.type === 'replay_complete') {
            setReplayedCount(Number(msg.replayedCount ?? 0));
          } else if (msg.type === 'chat' && msg.message) {
            callbacksRef.current.onChat?.(msg.message as ChatMessage);
          } else if (msg.type === 'debate' && msg.debate) {
            callbacksRef.current.onDebate?.(msg.debate as DebateView);
          } else if (msg.type === 'prediction_scored') {
            callbacksRef.current.onPredictionScored?.();
          }
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        setConnection(typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'reconnecting');
        reconnectTimer = setTimeout(connect, 1800);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const handleOnline = () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      connect();
    };
    const handleOffline = () => setConnection('offline');

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      ws?.close();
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
