'use client';

import { useEffect, useState } from 'react';
import { Camera, Send, X } from 'lucide-react';
import { apiFetch, getApiUrl } from '@/lib/api';
import type { BallRecord, User } from '@/lib/types';

interface MomentSheetProps {
  matchId: string;
  ballSeq: number;
  token: string | null;
  user: User | null;
  onClose: () => void;
  onRequireAuth: () => void;
}

const EMOJIS = [
  { key: 'fire', label: '🔥' },
  { key: 'six', label: '6️⃣' },
  { key: 'wicket', label: '💥' },
  { key: 'clap', label: '👏' },
  { key: 'wow', label: '😮' },
  { key: 'sad', label: '😢' },
];

export function MomentSheet({
  matchId,
  ballSeq,
  token,
  user,
  onClose,
  onRequireAuth,
}: MomentSheetProps) {
  const [ball, setBall] = useState<BallRecord | null>(null);
  const [reactions, setReactions] = useState<Record<string, number>>({});
  const [chat, setChat] = useState<Array<{ id: number; userName: string; text: string }>>([]);
  const [photos, setPhotos] = useState<Array<{ id: number; url: string; caption: string | null; userName: string }>>([]);
  const [reply, setReply] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [photoCaption, setPhotoCaption] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const data = await apiFetch<{
        ball: {
          seq: number;
          over_number: number;
          legal_ball_number: number | null;
          batter: string;
          bowler: string;
          runs_batter: number;
          runs_extras: number;
          extra_type: string | null;
          is_wicket: boolean;
          wicket_type: string | null;
          commentary: string | null;
        };
        reactions: Record<string, number>;
        chat: Array<{ id: number; userName: string; text: string }>;
        photos: Array<{ id: number; url: string; caption: string | null; userName: string }>;
      }>(`/api/matches/${matchId}/balls/${ballSeq}/moment`);
      setBall({
        seq: data.ball.seq,
        matchId,
        loopNumber: 1,
        innings: 1,
        overNumber: data.ball.over_number,
        ballInOver: 1,
        legalBallNumber: data.ball.legal_ball_number,
        battingTeam: '',
        bowlingTeam: '',
        batter: data.ball.batter,
        bowler: data.ball.bowler,
        runsBatter: data.ball.runs_batter,
        runsExtras: data.ball.runs_extras,
        extraType: data.ball.extra_type as BallRecord['extraType'],
        isLegal: true,
        isWicket: data.ball.is_wicket,
        wicketType: data.ball.wicket_type,
        commentary: data.ball.commentary,
        createdAt: '',
      });
      setReactions(data.reactions);
      setChat(data.chat);
      setPhotos(data.photos);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load moment');
    }
  };

  useEffect(() => {
    void load();
  }, [matchId, ballSeq]);

  const handleReact = async (emoji: string) => {
    if (!token) return onRequireAuth();
    const res = await apiFetch<{ counts: Record<string, number> }>(
      `/api/matches/${matchId}/balls/${ballSeq}/reactions`,
      { method: 'POST', body: JSON.stringify({ emoji }) },
      token
    );
    setReactions(res.counts);
  };

  const handleReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return onRequireAuth();
    if (!reply.trim()) return;
    setError(null);
    try {
      await apiFetch(
        `/api/matches/${matchId}/chat`,
        { method: 'POST', body: JSON.stringify({ text: reply.trim(), ballSeq }) },
        token
      );
      setReply('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post');
    }
  };

  const handlePhoto = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return onRequireAuth();
    setError(null);
    try {
      await apiFetch(
        `/api/matches/${matchId}/balls/${ballSeq}/photos`,
        { method: 'POST', body: JSON.stringify({ url: photoUrl.trim(), caption: photoCaption.trim() }) },
        token
      );
      setPhotoUrl('');
      setPhotoCaption('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload denied');
    }
  };

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={`Ball #${ballSeq} moment`} onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <strong>Moment #{ballSeq}</strong>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        {ball && (
          <div className="card" style={{ marginBottom: 12 }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>
              Over {ball.overNumber - 1}.{ball.legalBallNumber ?? 'x'} · {ball.bowler} to {ball.batter}
            </div>
            <p style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>
              {ball.commentary ?? 'Commentary arriving shortly...'}
            </p>
          </div>
        )}

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          {EMOJIS.map((em) => (
            <button key={em.key} type="button" className="btn btn-sm" onClick={() => void handleReact(em.key)}>
              <span>{em.label}</span>
              <span>{reactions[em.key] ?? 0}</span>
            </button>
          ))}
        </div>

        {photos.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
            {photos.map((p) => (
              <figure key={p.id} className="card" style={{ padding: 6 }}>
                <img
                  src={p.url.startsWith('/uploads') ? `${getApiUrl()}${p.url}` : p.url}
                  alt={p.caption ?? `Moment photo by ${p.userName}`}
                  style={{ width: '100%', height: 110, objectFit: 'cover', borderRadius: 8 }}
                />
                {p.caption && (
                  <figcaption style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 4 }}>
                    {p.caption}
                  </figcaption>
                )}
              </figure>
            ))}
          </div>
        )}

        {user?.canUploadPhotos && (
          <form onSubmit={handlePhoto} className="card" style={{ marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: '0.78rem', display: 'flex', alignItems: 'center', gap: 5, color: 'var(--emerald)' }}>
              <Camera size={13} /> Allowlisted photo attachment
            </div>
            <input
              className="input"
              placeholder="Image URL (https://...)"
              value={photoUrl}
              onChange={(e) => setPhotoUrl(e.target.value)}
            />
            <input
              className="input"
              placeholder="Caption (optional)"
              value={photoCaption}
              onChange={(e) => setPhotoCaption(e.target.value)}
            />
            <button type="submit" className="btn btn-sm btn-primary">Attach Photo</button>
          </form>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
          <strong style={{ fontSize: '0.82rem' }}>Moment replies ({chat.length})</strong>
          {chat.length === 0 && (
            <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>No replies yet — start the thread!</span>
          )}
          {chat.map((c) => (
            <div key={c.id} className="card" style={{ padding: '7px 10px', fontSize: '0.82rem' }}>
              <strong>{c.userName}:</strong> {c.text}
            </div>
          ))}
        </div>

        <form onSubmit={handleReply} style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            placeholder="Comment on this delivery..."
            value={reply}
            onChange={(e) => setReply(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" aria-label="Send reply">
            <Send size={15} />
          </button>
        </form>

        {error && (
          <p role="alert" style={{ marginTop: 8, fontSize: '0.8rem', color: '#fda4af' }}>
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
