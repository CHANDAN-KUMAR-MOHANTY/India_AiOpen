'use client';

import { useState } from 'react';
import { Bell, Download, Share2, Sparkles, Trophy, Users } from 'lucide-react';
import type {
  InningsSummary,
  LeaderboardEntry,
  PersuasionLeaderboardEntry,
  PredictionRecord,
} from '@/lib/types';

interface RanksPanelProps {
  predictions: PredictionRecord[];
  leaderboard: LeaderboardEntry[];
  persuasionLeaderboard: PersuasionLeaderboardEntry[];
  summary: InningsSummary | null;
  matchTitle: string;
}

export function RanksPanel({
  predictions,
  leaderboard,
  persuasionLeaderboard,
  summary,
  matchTitle,
}: RanksPanelProps) {
  const [notifStatus, setNotifStatus] = useState<string>('');
  const latestScored = predictions.find((p) => p.status === 'scored') ?? null;

  const generateCardBlob = async (pred: PredictionRecord): Promise<Blob | null> => {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#08100e';
    ctx.fillRect(0, 0, 900, 480);
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 8;
    ctx.strokeRect(24, 24, 852, 432);

    ctx.fillStyle = '#10b981';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText('KRIKBUZZ LIVE · I CALLED IT', 64, 92);

    ctx.fillStyle = '#eef6f3';
    ctx.font = 'bold 46px sans-serif';
    ctx.fillText(`Over ${pred.overNumber} · Predicted ${pred.bucket}`, 64, 195);

    ctx.fillStyle = '#f59e0b';
    ctx.font = 'bold 54px sans-serif';
    ctx.fillText(`Actual: ${pred.actualRuns ?? 0} runs (+${pred.points ?? 0} pts)`, 64, 285);

    ctx.fillStyle = '#9ab3aa';
    ctx.font = '24px sans-serif';
    ctx.fillText(matchTitle, 64, 385);

    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  };

  const handleShare = async (pred: PredictionRecord) => {
    const text = `I called it on Krikbuzz Live! Over ${pred.overNumber}: predicted ${pred.bucket}, actual ${pred.actualRuns} runs (+${pred.points} pts)!`;
    const blob = await generateCardBlob(pred);
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };

    if (blob && nav.share) {
      try {
        const file = new File([blob], 'krikbuzz-i-called-it.png', { type: 'image/png' });
        await nav.share({ title: 'I called it — Krikbuzz Live', text, files: [file] });
        return;
      } catch {
        // Fallback to download below
      }
    }
    if (blob) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `krikbuzz-over-${pred.overNumber}.png`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  const enableWicketAlerts = async () => {
    if (!('Notification' in window)) {
      setNotifStatus('Notifications not supported on this browser.');
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifStatus(perm === 'granted' ? 'Wicket alerts enabled!' : 'Permission denied.');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Wicket notifications bonus */}
      <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontSize: '0.82rem' }}>
          <strong>Wicket Notifications</strong>
          <div style={{ color: 'var(--text-muted)', fontSize: '0.74rem' }}>
            {notifStatus || 'Get browser alerts when a wicket falls'}
          </div>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => void enableWicketAlerts()}>
          <Bell size={13} /> Enable
        </button>
      </div>

      {/* "I called it" Shareable Card */}
      {latestScored && (
        <section className="card" style={{ borderColor: 'var(--amber)' }}>
          <div style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--amber)' }}>
            I CALLED IT CARD
          </div>
          <div style={{ fontSize: '1rem', fontWeight: 700, margin: '4px 0' }}>
            Over {latestScored.overNumber}: Predicted {latestScored.bucket} · Actual{' '}
            {latestScored.actualRuns} runs (+{latestScored.points} pts)
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleShare(latestScored)}>
              <Share2 size={13} /> Share / Download PNG
            </button>
            <a
              className="btn btn-sm"
              style={{ textDecoration: 'none' }}
              target="_blank"
              rel="noreferrer"
              href={`https://x.com/intent/tweet?text=${encodeURIComponent(
                `I called it on Krikbuzz Live! Over ${latestScored.overNumber}: predicted ${latestScored.bucket}, actual ${latestScored.actualRuns} runs (+${latestScored.points} pts)!`
              )}`}
            >
              <Download size={13} /> Post on X
            </a>
          </div>
        </section>
      )}

      {/* Prediction Leaderboard */}
      <section className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
          <Trophy size={16} color="#f59e0b" aria-hidden="true" />
          <strong style={{ fontSize: '0.88rem' }}>Prediction Leaderboard</strong>
        </div>
        {leaderboard.length === 0 ? (
          <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            No scored predictions yet. Predict the next over on The Thread!
          </p>
        ) : (
          <table style={{ width: '100%', fontSize: '0.82rem', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ color: 'var(--text-muted)', textAlign: 'left' }}>
                <th style={{ paddingBottom: 6 }}>#</th>
                <th style={{ paddingBottom: 6 }}>Fan</th>
                <th style={{ paddingBottom: 6 }}>Pts</th>
                <th style={{ paddingBottom: 6 }}>Exact</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((row) => (
                <tr key={row.userId} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ padding: '7px 0', fontWeight: 700 }}>{row.rank}</td>
                  <td>{row.userName}</td>
                  <td style={{ color: 'var(--emerald)', fontWeight: 700 }}>{row.points}</td>
                  <td>{row.exactHits}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {/* Separate Persuasion Leaderboard */}
      <section className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
          <Users size={16} color="#22d3ee" aria-hidden="true" />
          <strong style={{ fontSize: '0.88rem' }}>Persuasion Leaderboard (Separate)</strong>
        </div>
        {persuasionLeaderboard.length === 0 ? (
          <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Earn persuasion points when a fan switches sides in a Dressing Room Debate because of your reason.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {persuasionLeaderboard.map((p) => (
              <div key={p.userId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem' }}>
                <span>
                  #{p.rank} {p.userName}
                </span>
                <strong style={{ color: 'var(--cyan)' }}>{p.persuasionPoints} pts</strong>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* G2 Innings Summary — Systematic 4-Part Broadcast Card */}
      {summary && summary.highlights.length > 0 && (
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={15} color="#10b981" aria-hidden="true" />
              <strong style={{ fontSize: '0.88rem' }}>Innings {summary.innings} Brief</strong>
            </div>
            <span className="status-pill status-live" style={{ fontSize: '0.68rem' }}>
              {summary.narrative.tempo.toUpperCase()}
            </span>
          </div>

          <div>
            <h3 style={{ fontSize: '1rem', fontWeight: 800, marginBottom: 4 }}>
              {summary.narrative.headline}
            </h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              {summary.narrative.storyline}
            </p>
          </div>

          {/* 3-Stat Leader Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
            <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '7px 8px' }}>
              <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Top Bat</div>
              <div style={{ fontSize: '0.78rem', fontWeight: 700 }}>
                {summary.metrics.topBatter ? `${summary.metrics.topBatter.name}` : '—'}
              </div>
              <div style={{ fontSize: '0.7rem', color: 'var(--emerald)' }}>
                {summary.metrics.topBatter ? `${summary.metrics.topBatter.runs} (${summary.metrics.topBatter.balls})` : ''}
              </div>
            </div>
            <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '7px 8px' }}>
              <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Key Bowl</div>
              <div style={{ fontSize: '0.78rem', fontWeight: 700 }}>
                {summary.metrics.keyBowler ? `${summary.metrics.keyBowler.name}` : '—'}
              </div>
              <div style={{ fontSize: '0.7rem', color: 'var(--cyan)' }}>
                {summary.metrics.keyBowler
                  ? `${summary.metrics.keyBowler.wickets}w · ${summary.metrics.keyBowler.economy}`
                  : ''}
              </div>
            </div>
            <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '7px 8px' }}>
              <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Best Over</div>
              <div style={{ fontSize: '0.78rem', fontWeight: 700 }}>
                {summary.metrics.biggestOver ? `Over ${summary.metrics.biggestOver.overNumber}` : '—'}
              </div>
              <div style={{ fontSize: '0.7rem', color: 'var(--amber)' }}>
                {summary.metrics.biggestOver ? `${summary.metrics.biggestOver.runs} runs` : ''}
              </div>
            </div>
          </div>

          {/* Dot % vs Boundary % Rhythm Bar */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: 'var(--text-muted)', marginBottom: 4 }}>
              <span>Dots {summary.metrics.dotBallPct}%</span>
              <span>Boundaries {summary.metrics.boundaryPct}%</span>
              <span>Extras {summary.metrics.extrasPct}%</span>
            </div>
            <div style={{ display: 'flex', height: 6, borderRadius: 999, overflow: 'hidden', background: 'var(--bg)' }}>
              <div style={{ width: `${summary.metrics.dotBallPct}%`, background: '#64748b' }} />
              <div style={{ width: `${summary.metrics.boundaryPct}%`, background: 'var(--amber)' }} />
            </div>
          </div>

          {/* 3 Turning Points (Non-Redundant Category Chips) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
              3 Turning Points
            </div>
            {summary.highlights.map((h) => {
              const chipColor =
                h.category === 'BREAKTHROUGH'
                  ? 'var(--crimson)'
                  : h.category === 'MAXIMUM'
                  ? 'var(--amber)'
                  : h.category === 'BOUNDARY'
                  ? 'var(--cyan)'
                  : 'var(--emerald)';
              return (
                <div
                  key={h.seq}
                  style={{
                    background: 'var(--bg)',
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: '8px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.68rem' }}>
                    <span style={{ fontWeight: 800, color: chipColor }}>{h.category}</span>
                    <span style={{ color: 'var(--text-muted)' }}>ov {h.overStamp}</span>
                  </div>
                  <strong style={{ fontSize: '0.82rem' }}>{h.headline}</strong>
                  <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{h.context}</span>
                </div>
              );
            })}
          </div>

          <div
            style={{
              borderTop: '1px solid var(--border)',
              paddingTop: 8,
              fontSize: '0.78rem',
              color: 'var(--text-muted)',
            }}
          >
            <strong style={{ color: 'var(--text)' }}>Takeaway:</strong> {summary.narrative.takeaway}
          </div>
        </section>
      )}
    </div>
  );
}
