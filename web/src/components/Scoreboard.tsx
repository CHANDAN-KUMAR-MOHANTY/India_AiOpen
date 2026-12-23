'use client';

import { LogOut, Radio, UserCircle2, WifiOff, RefreshCw } from 'lucide-react';
import type { ConnectionState } from '@/lib/useMatchStream';
import type { MatchSummary, User } from '@/lib/types';

interface ScoreboardProps {
  match: MatchSummary | null;
  connection: ConnectionState;
  wicketAnnouncement: string;
  user: User | null;
  onOpenAuth: () => void;
  onLogout: () => void;
}

export function Scoreboard({
  match,
  connection,
  wicketAnnouncement,
  user,
  onOpenAuth,
  onLogout,
}: ScoreboardProps) {
  const activeInnings =
    match?.scoreboard.find((s) => s.innings === match.currentInnings) ??
    match?.scoreboard[match.scoreboard.length - 1] ??
    null;

  const badgeClass =
    connection === 'live'
      ? 'status-pill status-live'
      : connection === 'offline'
      ? 'status-pill status-offline'
      : 'status-pill status-reconnecting';

  const badgeLabel =
    connection === 'live'
      ? 'LIVE'
      : connection === 'offline'
      ? 'OFFLINE'
      : connection === 'reconnecting'
      ? 'RECONNECTING'
      : 'CONNECTING';

  return (
    <header className="scoreboard">
      {/* Screen-reader polite wicket announcement (never interrupts speech abruptly) */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {wicketAnnouncement}
      </div>

      <div className="scoreboard-top">
        <div className="brand">
          <Radio size={15} aria-hidden="true" />
          <span>Krikbuzz Live</span>
          <span className={badgeClass}>
            {connection === 'offline' && <WifiOff size={12} aria-hidden="true" />}
            {connection === 'reconnecting' && <RefreshCw size={12} aria-hidden="true" />}
            {badgeLabel}
          </span>
        </div>

        {user ? (
          <button type="button" className="btn btn-sm" onClick={onLogout} aria-label="Sign out">
            <span>{user.name.split(' ')[0]}</span>
            <LogOut size={13} aria-hidden="true" />
          </button>
        ) : (
          <button type="button" className="btn btn-sm btn-primary" onClick={onOpenAuth}>
            <UserCircle2 size={14} aria-hidden="true" />
            <span>Sign in</span>
          </button>
        )}
      </div>

      {match ? (
        <div className="score-row">
          <div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              {activeInnings ? activeInnings.battingTeam : match.teamA} vs{' '}
              {activeInnings ? activeInnings.bowlingTeam : match.teamB} · Loop #{match.currentLoop}
            </div>
            <div className="score-big">
              {activeInnings ? `${activeInnings.runs}/${activeInnings.wickets}` : '0/0'}{' '}
              <span style={{ fontSize: '0.92rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                ({activeInnings ? activeInnings.oversDisplay : '0.0'} ov)
              </span>
            </div>
          </div>

          <div style={{ textAlign: 'right' }}>
            <div className="score-meta">
              RR {activeInnings ? activeInnings.runRate.toFixed(2) : '0.00'}
            </div>
            <div className="score-meta">
              Ext {activeInnings ? activeInnings.extrasTotal : 0} ({activeInnings ? activeInnings.wides : 0}w,{' '}
              {activeInnings ? activeInnings.noBalls : 0}nb)
            </div>
          </div>
        </div>
      ) : (
        <div className="score-meta">Loading live match centre...</div>
      )}
    </header>
  );
}
