'use client';

import { useState } from 'react';
import { Mic, Search, ShieldCheck } from 'lucide-react';
import type { AskResponse } from '@/lib/types';

interface AskPanelProps {
  onAsk: (question: string) => Promise<AskResponse>;
  onJumpToProof: (seqs: number[]) => void;
}

const SUGGESTIONS = [
  'What is the current score?',
  'How many wickets have fallen?',
  'How many fours and sixes?',
  'What happened in over 1?',
  'How many runs has Kohli scored?',
  'Who will win tomorrow?',
];

export function AskPanel({ onAsk, onJumpToProof }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AskResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);

  const submit = async (q: string) => {
    if (!q.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await onAsk(q.trim());
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to ask match');
    } finally {
      setLoading(false);
    }
  };

  // Bonus: Voice Ask via Web Speech API
  const startVoice = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('Voice Ask is not supported in this browser.');
      return;
    }
    const rec = new SpeechRec() as {
      lang: string;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onend: () => void;
      start: () => void;
    };
    rec.lang = 'en-IN';
    setListening(true);
    rec.onresult = (e) => {
      const transcript = e.results[0][0].transcript;
      setQuestion(transcript);
      void submit(transcript);
    };
    rec.onend = () => setListening(false);
    rec.start();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <ShieldCheck size={16} color="#10b981" aria-hidden="true" />
          <strong style={{ fontSize: '0.88rem' }}>SQL-Verified Ask the Match</strong>
        </div>
        <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: 10 }}>
          Every number is computed directly by PostgreSQL from stored deliveries. Unstored questions are refused.
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit(question);
          }}
          style={{ display: 'flex', gap: 8 }}
        >
          <input
            className="input"
            placeholder="Ask about score, wickets, overs, or players..."
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button type="button" className="btn" onClick={startVoice} aria-label="Voice Ask">
            <Mic size={16} color={listening ? '#f43f5e' : undefined} />
          </button>
          <button type="submit" disabled={loading} className="btn btn-primary" aria-label="Ask">
            <Search size={15} />
          </button>
        </form>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setQuestion(s);
                void submit(s);
              }}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      {result && (
        <div className="card" style={{ borderColor: result.refused ? 'var(--amber)' : 'var(--emerald)' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: result.refused ? 'var(--amber)' : 'var(--emerald)', marginBottom: 4 }}>
            {result.refused ? 'REFUSED (DATA NOT STORED)' : `VERIFIED · INTENT: ${result.intent}`}
          </div>
          <p style={{ fontSize: '0.94rem' }}>{result.answer}</p>

          {result.proofSeqs.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ marginTop: 10 }}
              onClick={() => onJumpToProof(result.proofSeqs)}
            >
              Highlight {result.proofSeqs.length} proof bead{result.proofSeqs.length === 1 ? '' : 's'} in Thread →
            </button>
          )}
        </div>
      )}

      {error && (
        <p role="alert" style={{ fontSize: '0.82rem', color: '#fda4af' }}>
          {error}
        </p>
      )}
    </div>
  );
}
