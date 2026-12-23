import type { AppConfig } from '../config/env.js';
import type { BallRecord } from '../types/index.js';

export interface ModerationResult {
  allowed: boolean;
  source: 'llm' | 'word_filter';
  reason?: string;
}

export type QuestionIntent =
  | { type: 'match_score' }
  | { type: 'wickets' }
  | { type: 'boundaries' }
  | { type: 'over_summary'; overNumber: number }
  | { type: 'player_stats'; nameHint: string }
  | { type: 'unsupported'; reason: string };

const BLOCKED_WORDS = [
  'idiot',
  'stupid',
  'moron',
  'bastard',
  'bitch',
  'asshole',
  'fuck',
  'shit',
  'slut',
  'die',
  'kill yourself',
  'spam link',
  'free crypto',
];

/**
 * Rule-based word filter fallback used when the LLM is disabled, slow, or over quota.
 */
export function runWordFilter(text: string): ModerationResult {
  const lower = text.toLowerCase();
  for (const word of BLOCKED_WORDS) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (regex.test(lower)) {
      return {
        allowed: false,
        source: 'word_filter',
        reason: `Blocked by safety filter (inappropriate language detected).`,
      };
    }
  }
  return { allowed: true, source: 'word_filter' };
}

/**
 * Deterministic ball-only commentary template (zero hallucination fallback).
 */
export function buildTemplateCommentary(ball: BallRecord): string {
  const overLabel = `${ball.overNumber - 1}.${ball.legalBallNumber ?? ball.ballInOver}`;
  if (ball.isWicket) {
    return `WICKET! (${overLabel}) ${ball.batter} is out (${ball.wicketType ?? 'out'}) — ${ball.bowler} strikes!`;
  }
  if (ball.extraType === 'wide') {
    return `Wide ball by ${ball.bowler} (${overLabel}). +${ball.runsExtras} extra to ${ball.battingTeam}.`;
  }
  if (ball.extraType === 'no_ball') {
    const total = ball.runsBatter + ball.runsExtras;
    return `No-ball by ${ball.bowler} (${overLabel})! ${total} run${total === 1 ? '' : 's'} added.`;
  }
  if (ball.runsBatter === 6) {
    return `SIX! (${overLabel}) ${ball.batter} smashes ${ball.bowler} over the boundary!`;
  }
  if (ball.runsBatter === 4) {
    return `FOUR! (${overLabel}) ${ball.batter} drives ${ball.bowler} for four.`;
  }
  if (ball.runsBatter === 0) {
    return `Dot ball (${overLabel}). Disciplined delivery from ${ball.bowler} to ${ball.batter}.`;
  }
  return `${ball.runsBatter} run${ball.runsBatter === 1 ? '' : 's'} (${overLabel}) — ${ball.batter} rotates strike off ${ball.bowler}.`;
}

/**
 * Single pluggable LLM provider module.
 * All AI interactions flow through this class so:
 *   1. Switching providers (mock / gemini / openai) is a single env change.
 *   2. Turning LLM_ENABLED=false leaves the entire app fast & functional.
 *   3. Ask-the-Match NEVER lets the LLM compute or invent statistics.
 */
export class LlmProvider {
  constructor(private readonly config: AppConfig) {}

  private get isActive(): boolean {
    return (
      this.config.llmEnabled &&
      this.config.llmProvider !== 'mock' &&
      Boolean(this.config.llmApiKey)
    );
  }

  private async callLlm(prompt: string): Promise<string | null> {
    if (!this.isActive) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.llmTimeoutMs);

    try {
      if (this.config.llmProvider === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          this.config.llmModel
        )}:generateContent?key=${encodeURIComponent(this.config.llmApiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.3, maxOutputTokens: 120 },
          }),
        });
        if (!res.ok) return null;
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        return json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? null;
      }

      if (this.config.llmProvider === 'openai') {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.llmApiKey}`,
          },
          signal: controller.signal,
          body: JSON.stringify({
            model: this.config.llmModel || 'gpt-4o-mini',
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.3,
            max_tokens: 120,
          }),
        });
        if (!res.ok) return null;
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        return json.choices?.[0]?.message?.content?.trim() ?? null;
      }

      return null;
    } catch {
      // Timeout, quota error, or network failure — callers always have safe fallback.
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 1. Ball-by-ball commentary (strictly from ball data only).
   */
  async generateCommentary(ball: BallRecord): Promise<{ text: string; source: 'llm' | 'template' }> {
    const prompt = [
      'Write ONE short, energetic cricket commentary sentence (max 22 words).',
      'Use ONLY the delivery facts below. Do NOT mention unprovided scores, partnerships, or records.',
      JSON.stringify({
        over: ball.overNumber,
        ball: ball.legalBallNumber ?? ball.ballInOver,
        batter: ball.batter,
        bowler: ball.bowler,
        runsBatter: ball.runsBatter,
        runsExtras: ball.runsExtras,
        extraType: ball.extraType,
        isWicket: ball.isWicket,
        wicketType: ball.wicketType,
      }),
    ].join('\n');

    const text = await this.callLlm(prompt);
    if (text) {
      return { text: text.replace(/^["']|["']$/g, ''), source: 'llm' };
    }
    return { text: buildTemplateCommentary(ball), source: 'template' };
  }

  /**
   * 2. Chat moderation with word-filter fallback.
   */
  async moderateMessage(text: string): Promise<ModerationResult> {
    // Always run fast local word filter first to immediately catch obvious abuse.
    const filterResult = runWordFilter(text);
    if (!filterResult.allowed) return filterResult;

    if (!this.isActive) return filterResult;

    const prompt = [
      'Classify whether the following live cricket fan chat message contains harassment, hate speech, threats, or explicit abuse.',
      'Reply strictly with JSON: {"allowed": true} or {"allowed": false, "reason": "short reason"}.',
      `Message: ${JSON.stringify(text)}`,
    ].join('\n');

    const raw = await this.callLlm(prompt);
    if (!raw) return filterResult; // Fallback cleanly

    try {
      const cleaned = raw.replace(/```json|```/g, '').trim();
      const parsed = JSON.parse(cleaned) as { allowed?: boolean; reason?: string };
      if (parsed.allowed === false) {
        return {
          allowed: false,
          source: 'llm',
          reason: parsed.reason ?? 'Message flagged by AI moderation.',
        };
      }
      return { allowed: true, source: 'llm' };
    } catch {
      return filterResult;
    }
  }

  /**
   * 3. Question intent parser (maps natural language to safe DB query type).
   *    The LLM NEVER calculates numbers — our SQL code does!
   */
  interpretQuestionRuleBased(question: string): QuestionIntent {
    const q = question.toLowerCase().trim();

    // Refuse future predictions / off-match trivia explicitly
    if (
      /\b(who will win|predict|tomorrow|weather|pitch report|ipl|world cup|toss|salary|president|capital)\b/.test(q)
    ) {
      return {
        type: 'unsupported',
        reason: 'I can only answer questions using stored ball-by-ball data from this match.',
      };
    }

    const overMatch = q.match(/\bover\s*(\d+)\b/);
    if (overMatch) {
      return { type: 'over_summary', overNumber: Number(overMatch[1]) };
    }

    if (/\b(wicket|wickets|out|dismissed|fall of wicket|who got out)\b/.test(q)) {
      return { type: 'wickets' };
    }

    if (/\b(four|fours|six|sixes|boundary|boundaries)\b/.test(q)) {
      return { type: 'boundaries' };
    }

    // Known player surname or first-name lookup
    const knownPlayers = [
      'sharma',
      'kohli',
      'gill',
      'yadav',
      'pandya',
      'jadeja',
      'bumrah',
      'siraj',
      'head',
      'marsh',
      'smith',
      'maxwell',
      'stoinis',
      'cummins',
      'starc',
      'zampa',
    ];
    for (const p of knownPlayers) {
      if (q.includes(p)) {
        return { type: 'player_stats', nameHint: p };
      }
    }

    if (/\b(score|runs|run rate|overs|total|extras|wide|no ball|status|happening)\b/.test(q)) {
      return { type: 'match_score' };
    }

    return {
      type: 'unsupported',
      reason:
        'I could not map that question to stored match data. Try asking about the score, wickets, boundaries, a specific over (e.g. "over 2"), or a player (e.g. "Kohli").',
    };
  }

  /**
   * 4. Wording helper: receives ONLY verified SQL-computed facts and phrasing fallback.
   */
  async phraseVerifiedAnswer(
    question: string,
    verifiedFacts: Record<string, unknown>,
    fallbackAnswer: string
  ): Promise<string> {
    if (!this.isActive) return fallbackAnswer;

    const prompt = [
      'Answer the fan question in 1-2 short sentences using ONLY the exact numbers inside verifiedFacts.',
      'Do NOT invent, estimate, or alter any number.',
      `Question: ${JSON.stringify(question)}`,
      `verifiedFacts: ${JSON.stringify(verifiedFacts)}`,
    ].join('\n');

    const text = await this.callLlm(prompt);
    return text || fallbackAnswer;
  }

  /**
   * 5. Structured, non-redundant G2 innings narrative.
   *    The model ONLY frames pre-computed PostgreSQL metrics into a crisp 3-part arc:
   *      - headline (max 10 words, tempo-matched)
   *      - storyline (2 tight sentences on leaders & momentum; NEVER repeats highlights verbatim)
   *      - takeaway (1 sharp outlook line)
   */
  async generateInningsNarrative(
    verifiedFacts: Record<string, unknown>,
    fallback: { headline: string; storyline: string; takeaway: string }
  ): Promise<{ headline: string; storyline: string; takeaway: string; source: 'llm' | 'template' }> {
    if (!this.isActive) return { ...fallback, source: 'template' };

    const prompt = [
      'You are a crisp sports broadcast editor summarizing ONE cricket innings.',
      'Use ONLY the exact numbers in verifiedFacts. Never invent or alter any number.',
      'Avoid clichés, filler, and repeating the same phrase or player template.',
      'Do NOT restate the 3 highlight events verbatim; focus on momentum, leaders, and rhythm.',
      'Respond strictly with JSON: {"headline":"...","storyline":"...","takeaway":"..."}',
      `verifiedFacts: ${JSON.stringify(verifiedFacts)}`,
    ].join('\n');

    const raw = await this.callLlm(prompt);
    if (!raw) return { ...fallback, source: 'template' };

    try {
      const cleaned = raw.replace(/```json|```/g, '').trim();
      const parsed = JSON.parse(cleaned) as Partial<{
        headline: string;
        storyline: string;
        takeaway: string;
      }>;
      if (parsed.headline && parsed.storyline && parsed.takeaway) {
        return {
          headline: String(parsed.headline).trim(),
          storyline: String(parsed.storyline).trim(),
          takeaway: String(parsed.takeaway).trim(),
          source: 'llm',
        };
      }
      return { ...fallback, source: 'template' };
    } catch {
      return { ...fallback, source: 'template' };
    }
  }
}
