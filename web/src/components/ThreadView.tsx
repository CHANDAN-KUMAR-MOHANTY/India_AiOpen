'use client';

import { useState } from 'react';
import { GitFork, List, Sparkles, X } from 'lucide-react';
import type { BallRecord, DebateView, MatchSummary, PredictionBucket, PredictionRecord } from '@/lib/types';

interface ThreadViewProps {
  match: MatchSummary | null;
  balls: BallRecord[];
  debates: DebateView[];
  predictions: PredictionRecord[];
  proofSeqs: number[];
  awayMarkerAfterSeq: number | null;
  replayedCount: number;
  onDismissAway: () => void;
  onClearProof: () => void;
  onSelectBall: (seq: number) => void;
  onPredict: (innings: number, over: number, bucket: PredictionBucket) => Promise<void>;
  onVoteDebate: (debateId: number, side: 'A' | 'B', reason?: string, persuadedByVoteId?: number) => Promise<void>;
  isAuthenticated: boolean;
  onRequireAuth: () => void;
}

function getBeadMeta(ball: BallRecord) {
  if (ball.isWicket) return { label: 'W', cls: 'bead-glyph bead-wicket', kind: 'Wicket' };
  if (ball.extraType === 'wide') return { label: 'WD', cls: 'bead-glyph bead-extra', kind: 'Wide' };
  if (ball.extraType === 'no_ball') return { label: 'NB', cls: 'bead-glyph bead-extra', kind: 'No-ball' };
  if (ball.runsBatter === 6) return { label: '6', cls: 'bead-glyph bead-six', kind: 'Six' };
  if (ball.runsBatter === 4) return { label: '4', cls: 'bead-glyph bead-four', kind: 'Four' };
  if (ball.runsBatter === 0 && ball.runsExtras === 0) return { label: '•', cls: 'bead-glyph bead-dot', kind: 'Dot' };
  return { label: String(ball.runsBatter + ball.runsExtras), cls: 'bead-glyph bead-run', kind: 'Runs' };
}

export function ThreadView({
  match,
  balls,
  debates,
  predictions,
  proofSeqs,
  awayMarkerAfterSeq,
  replayedCount,
  onDismissAway,
  onClearProof,
  onSelectBall,
  onPredict,
  onVoteDebate,
  isAuthenticated,
  onRequireAuth,
}: ThreadViewProps) {
  const [plainList, setPlainList] = useState(false);
  const [predictOpen, setPredictOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [predictError, setPredictError] = useState<string | null>(null);
  const [debateReasons, setDebateReasons] = useState<Record<number, string>>({});

  // Compute the next upcoming over available for prediction
  const targetInnings = match?.currentInnings ?? 1;
  const currentLoop = match?.currentLoop ?? 1;
  const oversPerInnings = match?.oversPerInnings ?? 5;
  const activeOver = match ? Math.max(1, match.currentOver || 1) : 1;
  const overHasBalls = balls.some(
    (b) => b.loopNumber === currentLoop && b.innings === targetInnings && b.overNumber === activeOver
  );
  const nextPredOver = overHasBalls ? Math.min(oversPerInnings, activeOver + 1) : activeOver;
  const existingPred = predictions.find(
    (p) => p.loopNumber === currentLoop && p.innings === targetInnings && p.overNumber === nextPredOver
  );
  const openDebate = debates.find((d) => d.status === 'open') ?? debates[0] ?? null;
  const proofSet = new Set(proofSeqs);

  const handleBucket = async (bucket: PredictionBucket) => {
    if (!isAuthenticated) {
      onRequireAuth();
      return;
    }
    setSubmitting(true);
    setPredictError(null);
    try {
      await onPredict(targetInnings, nextPredOver, bucket);
      setPredictOpen(false);
    } catch (err) {
      setPredictError(err instanceof Error ? err.message : 'Prediction failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Reverse chronological for The Thread (newest ball on top, right below the 6 empty next-over beads)
  const newestFirst = [...balls].reverse();

  // Compute over knots map for latest loop
  const overTotals = new Map<string, { runs: number; wickets: number; over: number; innings: number }>();
  for (const b of balls) {
    const key = `${b.loopNumber}-${b.innings}-${b.overNumber}`;
    const cur = overTotals.get(key) ?? { runs: 0, wickets: 0, over: b.overNumber, innings: b.innings };
    cur.runs += b.runsBatter + b.runsExtras;
    if (b.isWicket) cur.wickets += 1;
    overTotals.set(key, cur);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* View toggle & proof highlight banner */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>
          {balls.length} deliveries tracked · Shape + label coded
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setPlainList((v) => !v)}
          aria-pressed={plainList}
        >
          <List size={13} aria-hidden="true" />
          <span>{plainList ? 'Thread View' : 'Plain List'}</span>
        </button>
      </div>

      {proofSeqs.length > 0 && (
        <div
          className="card"
          style={{
            borderColor: 'var(--cyan)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 12px',
          }}
        >
          <span style={{ fontSize: '0.8rem', color: '#a5f3fc' }}>
            <Sparkles size={13} style={{ display: 'inline', marginRight: 5 }} aria-hidden="true" />
            Highlighting {proofSeqs.length} proof bead{proofSeqs.length === 1 ? '' : 's'}
          </span>
          <button type="button" className="btn btn-sm" onClick={onClearProof}>
            <X size={13} aria-hidden="true" /> Clear
          </button>
        </div>
      )}

      {/* Next Over: 6 Empty Prediction Beads right above the latest ball */}
      <section className="predict-tray" aria-label="Next over prediction">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: '0.86rem' }}>
            Over {nextPredOver} prediction (Innings {targetInnings})
          </strong>
          {existingPred ? (
            <span className="status-pill status-live">Locked: {existingPred.bucket}</span>
          ) : (
            <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>Tap a bead to predict</span>
          )}
        </div>

        <div className="empty-beads">
          {[1, 2, 3, 4, 5, 6].map((slot) => (
            <button
              key={slot}
              type="button"
              className={existingPred ? 'empty-bead empty-bead-locked' : 'empty-bead'}
              onClick={() => {
                if (existingPred) return;
                if (!isAuthenticated) {
                  onRequireAuth();
                  return;
                }
                setPredictOpen((v) => !v);
              }}
              aria-label={
                existingPred
                  ? `Prediction locked at ${existingPred.bucket}`
                  : `Predict runs for over ${nextPredOver}`
              }
            >
              {slot}
            </button>
          ))}
        </div>

        {predictOpen && !existingPred && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              10 pts exact bucket · 3 pts adjacent · locks when over starts
            </div>
            <div className="bucket-row">
              {(['0-5', '6-10', '11+'] as PredictionBucket[]).map((bucket) => (
                <button
                  key={bucket}
                  type="button"
                  disabled={submitting}
                  className="btn btn-primary"
                  onClick={() => void handleBucket(bucket)}
                >
                  {bucket} runs
                </button>
              ))}
            </div>
            {predictError && (
              <div role="alert" style={{ fontSize: '0.8rem', color: '#fda4af' }}>
                {predictError}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Debate Fork in the Thread */}
      {openDebate && (
        <section className="debate-fork" aria-label="Dressing Room Debate">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
            <GitFork size={15} color="#22d3ee" aria-hidden="true" />
            <strong style={{ fontSize: '0.82rem', color: '#a5f3fc' }}>
              Dressing Room Debate · Over {openDebate.overNumber}
            </strong>
            <span className="status-pill" style={{ marginLeft: 'auto' }}>
              {openDebate.status.toUpperCase()}
            </span>
          </div>
          <p style={{ fontSize: '0.9rem', fontWeight: 600, marginBottom: 8 }}>{openDebate.topicQuestion}</p>

          {openDebate.status === 'open' ? (
            <>
              <input
                className="input"
                placeholder="One-line reason (optional)"
                value={debateReasons[openDebate.id] ?? ''}
                onChange={(e) =>
                  setDebateReasons((prev) => ({ ...prev, [openDebate.id]: e.target.value }))
                }
                style={{ marginBottom: 8 }}
              />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (!isAuthenticated) return onRequireAuth();
                    void onVoteDebate(openDebate.id, 'A', debateReasons[openDebate.id]);
                  }}
                >
                  {openDebate.sideALabel} ({openDebate.votesA})
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (!isAuthenticated) return onRequireAuth();
                    void onVoteDebate(openDebate.id, 'B', debateReasons[openDebate.id]);
                  }}
                >
                  {openDebate.sideBLabel} ({openDebate.votesB})
                </button>
              </div>
              {openDebate.reasons.slice(0, 2).map((r) => (
                <div
                  key={r.id}
                  style={{
                    marginTop: 6,
                    fontSize: '0.76rem',
                    color: 'var(--text-muted)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <span>
                    <strong>{r.userName}</strong> ({r.side}): &ldquo;{r.reason}&rdquo;
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      if (!isAuthenticated) return onRequireAuth();
                      void onVoteDebate(openDebate.id, r.side, undefined, r.id);
                    }}
                  >
                    Convinced me
                  </button>
                </div>
              ))}
            </>
          ) : (
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              {openDebate.outcomeSummary}
            </p>
          )}
        </section>
      )}

      {/* Empty state */}
      {newestFirst.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
          Waiting for the next delivery... the live simulator drops a ball every few seconds.
        </div>
      ) : plainList ? (
        /* Accessible Plain List View */
        <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {newestFirst.map((ball) => {
            const meta = getBeadMeta(ball);
            return (
              <li key={ball.seq}>
                <button
                  type="button"
                  className={`bead-row ${proofSet.has(ball.seq) ? 'bead-proof' : ''}`}
                  onClick={() => onSelectBall(ball.seq)}
                >
                  <strong style={{ minWidth: 42 }}>
                    {ball.overNumber - 1}.{ball.legalBallNumber ?? '*'}
                  </strong>
                  <span style={{ minWidth: 44, fontWeight: 700 }}>{meta.label}</span>
                  <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)', flex: 1 }}>
                    {ball.bowler} to {ball.batter} — {ball.commentary ?? meta.kind}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        /* The Vertical Thread */
        <div className="thread-spine" role="feed" aria-label="Ball by ball thread">
          {newestFirst.map((ball, idx) => {
            const meta = getBeadMeta(ball);
            const prevBall = newestFirst[idx - 1];
            const showKnot =
              prevBall &&
              (prevBall.overNumber !== ball.overNumber ||
                prevBall.innings !== ball.innings ||
                prevBall.loopNumber !== ball.loopNumber);
            const knot = overTotals.get(`${ball.loopNumber}-${ball.innings}-${ball.overNumber}`);
            const showAwayMarker =
              awayMarkerAfterSeq !== null && ball.seq === awayMarkerAfterSeq + 1;

            return (
              <div key={ball.seq} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {showAwayMarker && (
                  <div className="away-marker" role="status">
                    <span>While you were away · {replayedCount} missed ball(s) replayed</span>
                    <button type="button" className="btn btn-sm" onClick={onDismissAway}>
                      OK
                    </button>
                  </div>
                )}

                {showKnot && knot && (
                  <div className="over-knot">
                    <span>
                      Over {knot.over} complete · Inn {knot.innings}
                    </span>
                    <span>
                      {knot.runs} runs · {knot.wickets} wkt
                    </span>
                  </div>
                )}

                {ball.isWicket && (
                  <div className="wicket-break" role="separator">
                    <span>Thread Broken · Wicket</span>
                  </div>
                )}

                <button
                  type="button"
                  className={`bead-row ${proofSet.has(ball.seq) ? 'bead-proof' : ''}`}
                  onClick={() => onSelectBall(ball.seq)}
                  aria-label={`Ball ${ball.overNumber - 1}.${ball.legalBallNumber ?? 'extra'}: ${meta.kind}, ${ball.batter} vs ${ball.bowler}`}
                >
                  <div className={meta.cls} aria-hidden="true">
                    <span>{meta.label}</span>
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem' }}>
                      <strong>
                        {ball.overNumber - 1}.{ball.legalBallNumber ?? 'x'} · {ball.bowler} → {ball.batter}
                      </strong>
                      <span style={{ color: 'var(--text-muted)' }}>#{ball.seq}</span>
                    </div>
                    <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 2 }}>
                      {ball.commentary ?? `${meta.kind} · Tap for moment, chat & reactions`}
                    </div>
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
