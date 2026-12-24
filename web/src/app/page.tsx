'use client';

import { useCallback, useEffect, useState } from 'react';
import { MessageSquare, Sparkles, Trophy, Waypoints } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useMatchStream } from '@/lib/useMatchStream';
import type {
  AskResponse,
  ChatMessage,
  DebateView,
  InningsSummary,
  LeaderboardEntry,
  PersuasionLeaderboardEntry,
  PredictionBucket,
  PredictionRecord,
  TrendingItem,
  User,
} from '@/lib/types';
import { Scoreboard } from '@/components/Scoreboard';
import { ThreadView } from '@/components/ThreadView';
import { MomentSheet } from '@/components/MomentSheet';
import { ChatPanel } from '@/components/ChatPanel';
import { AskPanel } from '@/components/AskPanel';
import { RanksPanel } from '@/components/RanksPanel';
import { AuthModal } from '@/components/AuthModal';

type Tab = 'thread' | 'chat' | 'ask' | 'ranks';
const MATCH_ID = 'demo';

export default function HomePage() {
  const [tab, setTab] = useState<Tab>('thread');
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [selectedBallSeq, setSelectedBallSeq] = useState<number | null>(null);
  const [proofSeqs, setProofSeqs] = useState<number[]>([]);
  const [highlightedMsgId, setHighlightedMsgId] = useState<number | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [trending, setTrending] = useState<TrendingItem[]>([]);
  const [debates, setDebates] = useState<DebateView[]>([]);
  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [persuasionLeaderboard, setPersuasionLeaderboard] = useState<PersuasionLeaderboardEntry[]>([]);
  const [summary, setSummary] = useState<InningsSummary | null>(null);

  // Restore session & register PWA service worker
  useEffect(() => {
    const savedTok = localStorage.getItem('krikbuzz_token');
    const savedUser = localStorage.getItem('krikbuzz_user');
    if (savedTok && savedUser) {
      setToken(savedTok);
      try {
        setUser(JSON.parse(savedUser) as User);
      } catch {
        localStorage.removeItem('krikbuzz_user');
      }
    }
    const params = new URLSearchParams(window.location.search);
    const msgId = Number(params.get('msg'));
    if (Number.isFinite(msgId) && msgId > 0) {
      setHighlightedMsgId(msgId);
      setTab('chat');
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // Ignore SW errors on dev HTTP
      });
    }
  }, []);

  const refreshSideData = useCallback(async () => {
    try {
      const [chatData, trendData, debData, lbData, pLbData, sumData] = await Promise.all([
        apiFetch<{ messages: ChatMessage[] }>(`/api/matches/${MATCH_ID}/chat`),
        apiFetch<{ trending: TrendingItem[] }>(`/api/matches/${MATCH_ID}/trending`),
        apiFetch<{ debates: DebateView[] }>(`/api/matches/${MATCH_ID}/debates`),
        apiFetch<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${MATCH_ID}/leaderboard`),
        apiFetch<{ leaderboard: PersuasionLeaderboardEntry[] }>(
          `/api/matches/${MATCH_ID}/persuasion-leaderboard`
        ),
        apiFetch<InningsSummary>(`/api/matches/${MATCH_ID}/summary`),
      ]);
      setMessages(chatData.messages);
      setTrending(trendData.trending);
      setDebates(debData.debates);
      setLeaderboard(lbData.leaderboard);
      setPersuasionLeaderboard(pLbData.leaderboard);
      setSummary(sumData);
    } catch {
      // Keep cached UI intact when offline
    }
  }, []);

  const refreshMyPredictions = useCallback(async () => {
    if (!token) {
      setPredictions([]);
      return;
    }
    try {
      const res = await apiFetch<{ predictions: PredictionRecord[] }>(
        `/api/matches/${MATCH_ID}/predictions/me`,
        {},
        token
      );
      setPredictions(res.predictions);
    } catch {
      // Ignore offline
    }
  }, [token]);

  useEffect(() => {
    void refreshSideData();
  }, [refreshSideData]);

  useEffect(() => {
    void refreshMyPredictions();
  }, [refreshMyPredictions]);

  const stream = useMatchStream(MATCH_ID, {
    onChat: (msg) => setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg])),
    onDebate: () => void refreshSideData(),
    onPredictionScored: () => {
      void refreshSideData();
      void refreshMyPredictions();
    },
    onWicket: (ball) => {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification('WICKET! — Krikbuzz Live', {
          body: `${ball.batter} dismissed by ${ball.bowler} (Over ${ball.overNumber})`,
        });
      }
    },
  });

  const handleAuth = (tok: string, usr: User) => {
    setToken(tok);
    setUser(usr);
    localStorage.setItem('krikbuzz_token', tok);
    localStorage.setItem('krikbuzz_user', JSON.stringify(usr));
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    setPredictions([]);
    localStorage.removeItem('krikbuzz_token');
    localStorage.removeItem('krikbuzz_user');
  };

  const handlePredict = async (innings: number, over: number, bucket: PredictionBucket) => {
    await apiFetch(
      `/api/matches/${MATCH_ID}/predictions`,
      { method: 'POST', body: JSON.stringify({ innings, over, bucket }) },
      token
    );
    await refreshMyPredictions();
    await refreshSideData();
  };

  const handleVoteDebate = async (
    debateId: number,
    side: 'A' | 'B',
    reason?: string,
    persuadedByVoteId?: number
  ) => {
    await apiFetch(
      `/api/matches/${MATCH_ID}/debates/${debateId}/vote`,
      { method: 'POST', body: JSON.stringify({ side, reason, persuadedByVoteId }) },
      token
    );
    await refreshSideData();
  };

  const handleSendChat = async (text: string) => {
    await apiFetch(
      `/api/matches/${MATCH_ID}/chat`,
      { method: 'POST', body: JSON.stringify({ text }) },
      token
    );
    await refreshSideData();
  };

  const handleAsk = async (question: string): Promise<AskResponse> => {
    return apiFetch<AskResponse>(`/api/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    });
  };

  return (
    <div className="app-shell">
      <Scoreboard
        match={stream.match}
        connection={stream.connection}
        wicketAnnouncement={stream.wicketAnnouncement}
        user={user}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={handleLogout}
      />

      <main className="main-content">
        <header className="view-heading">
          <p className="view-eyebrow">KRIKBUZZ LIVE · MATCH CENTRE</p>
          <h1>
            {tab === 'thread'
              ? 'The Thread'
              : tab === 'chat'
              ? 'Fan stand'
              : tab === 'ask'
              ? 'Ask the match'
              : 'The clubhouse'}
          </h1>
          <p>
            {tab === 'thread'
              ? 'Every delivery. One living match story.'
              : tab === 'chat'
              ? 'The conversation moves with every ball.'
              : tab === 'ask'
              ? 'Straight answers, backed by the scorebook.'
              : 'Predictions, big calls, and match-day bragging rights.'}
          </p>
        </header>

        {stream.error && (
          <div className="card" role="alert" style={{ borderColor: 'var(--crimson)', color: '#fda4af', fontSize: '0.84rem' }}>
            {stream.error}
          </div>
        )}

        {stream.loading && stream.balls.length === 0 ? (
          <div className="card" style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
            Connecting to Krikbuzz Live feed...
          </div>
        ) : tab === 'thread' ? (
          <ThreadView
            match={stream.match}
            balls={stream.balls}
            debates={debates}
            predictions={predictions}
            proofSeqs={proofSeqs}
            awayMarkerAfterSeq={stream.awayMarkerAfterSeq}
            replayedCount={stream.replayedCount}
            onDismissAway={stream.dismissAwayMarker}
            onClearProof={() => setProofSeqs([])}
            onSelectBall={(seq) => setSelectedBallSeq(seq)}
            onPredict={handlePredict}
            onVoteDebate={handleVoteDebate}
            isAuthenticated={Boolean(token)}
            onRequireAuth={() => setAuthOpen(true)}
          />
        ) : tab === 'chat' ? (
          <ChatPanel
            messages={messages}
            trending={trending}
            highlightedMsgId={highlightedMsgId}
            onHighlightMsg={(id) => setHighlightedMsgId(id)}
            onSendMessage={handleSendChat}
            isAuthenticated={Boolean(token)}
            onRequireAuth={() => setAuthOpen(true)}
          />
        ) : tab === 'ask' ? (
          <AskPanel
            onAsk={handleAsk}
            onJumpToProof={(seqs) => {
              setProofSeqs(seqs);
              setTab('thread');
            }}
          />
        ) : (
          <RanksPanel
            predictions={predictions}
            leaderboard={leaderboard}
            persuasionLeaderboard={persuasionLeaderboard}
            summary={summary}
            matchTitle={stream.match?.title ?? 'Krikbuzz Live Demo'}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label="Primary navigation">
        {[
          { id: 'thread' as Tab, label: 'Thread', icon: Waypoints },
          { id: 'chat' as Tab, label: 'Chat', icon: MessageSquare },
          { id: 'ask' as Tab, label: 'Ask', icon: Sparkles },
          { id: 'ranks' as Tab, label: 'Ranks', icon: Trophy },
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`nav-btn ${tab === id ? 'nav-btn-active' : ''}`}
            onClick={() => setTab(id)}
            aria-current={tab === id ? 'page' : undefined}
          >
            <Icon size={19} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {selectedBallSeq !== null && (
        <MomentSheet
          matchId={MATCH_ID}
          ballSeq={selectedBallSeq}
          token={token}
          user={user}
          onClose={() => setSelectedBallSeq(null)}
          onRequireAuth={() => setAuthOpen(true)}
        />
      )}

      {authOpen && <AuthModal onClose={() => setAuthOpen(false)} onAuthenticated={handleAuth} />}
    </div>
  );
}
