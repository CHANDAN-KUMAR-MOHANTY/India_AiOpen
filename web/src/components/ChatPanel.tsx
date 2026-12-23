'use client';

import { useState } from 'react';
import { Flame, Send } from 'lucide-react';
import type { ChatMessage, TrendingItem } from '@/lib/types';

interface ChatPanelProps {
  messages: ChatMessage[];
  trending: TrendingItem[];
  highlightedMsgId: number | null;
  onHighlightMsg: (id: number) => void;
  onSendMessage: (text: string) => Promise<void>;
  isAuthenticated: boolean;
  onRequireAuth: () => void;
}

export function ChatPanel({
  messages,
  trending,
  highlightedMsgId,
  onHighlightMsg,
  onSendMessage,
  isAuthenticated,
  onRequireAuth,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) return onRequireAuth();
    if (!text.trim()) return;
    setSending(true);
    setError(null);
    try {
      await onSendMessage(text.trim());
      setText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Message blocked or rate-limited');
    } finally {
      setSending(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {trending.length > 0 && (
        <section className="card" aria-label="Trending questions">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
            <Flame size={15} color="#f59e0b" aria-hidden="true" />
            <strong style={{ fontSize: '0.84rem' }}>Trending questions</strong>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {trending.map((t) => (
              <a
                key={t.topicKey}
                href={t.deepLink}
                className="btn btn-sm"
                style={{ justifyContent: 'space-between', textDecoration: 'none' }}
                onClick={(e) => {
                  e.preventDefault();
                  window.history.replaceState(null, '', t.deepLink);
                  onHighlightMsg(t.anchorMessageId);
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {t.sampleQuestion}
                </span>
                <span style={{ color: 'var(--amber)' }}>{t.distinctFans} fans</span>
              </a>
            ))}
          </div>
        </section>
      )}

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8, minHeight: 260 }}>
        {messages.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', fontSize: '0.84rem' }}>
            No fan chat yet. Say hello or ask a question! (Limit: 5 msgs / 10s, moderated.)
          </p>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              style={{
                padding: '8px 10px',
                borderRadius: 10,
                background: m.id === highlightedMsgId ? 'rgba(245,158,11,0.2)' : 'var(--bg)',
                border: m.id === highlightedMsgId ? '1px solid var(--amber)' : '1px solid var(--border)',
                fontSize: '0.86rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                <strong style={{ color: 'var(--emerald)' }}>{m.userName}</strong>
                {m.ballSeq && <span>Ball #{m.ballSeq}</span>}
              </div>
              <div>{m.text}</div>
            </div>
          ))
        )}
      </div>

      <form onSubmit={handleSubmit} style={{ display: 'flex', gap: 8 }}>
        <input
          className="input"
          placeholder={isAuthenticated ? 'Share a thought (5 msgs / 10s)...' : 'Sign in to join chat'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={sending} className="btn btn-primary" aria-label="Send message">
          <Send size={15} />
        </button>
      </form>

      {error && (
        <div role="alert" className="card" style={{ borderColor: 'var(--crimson)', color: '#fda4af', fontSize: '0.82rem' }}>
          {error}
        </div>
      )}
    </div>
  );
}
