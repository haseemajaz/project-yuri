// apps/daemon/src/brain/proactive-recall.ts
//
// After each turn, look for something from EARLIER conversations that bears on
// what the user just said, and slip it into her context before the next turn —
// so she remembers a past decision without having to call `think`.
//
// Free by construction: the user's turn is embedded anyway to be stored, and
// that same vector is reused here; the keyword half is local FTS5. No new Gemini
// call per utterance (CLAUDE.md §6).

import { fuseRankings, type SemanticHit, type StoredMessage } from '@yuri/memory-engine';
import { ago } from '../system-instruction';

/** Below this, a vector-only match is too loose to volunteer. */
export const MIN_COSINE = 0.78;
/** Short acknowledgements ("yes", "okay go") carry nothing to recall against. */
const MIN_WORDS = 4;
const MAX_SNIPPETS = 3;

export function worthRecalling(userText: string): boolean {
  return userText.trim().split(/\s+/).filter(Boolean).length >= MIN_WORDS;
}

/**
 * Which past messages to volunteer. A candidate qualifies when both searches
 * found it, or the vector match alone is strong. Only messages OLDER than what
 * her prompt carries qualify (archived history), and never one already placed in
 * the prompt (raw fallback days sit below the floor yet are in context) nor
 * anything already shared this session.
 */
export function selectRecall(opts: {
  keyword: StoredMessage[];
  semantic: SemanticHit[];
  inContextSince: number;
  inContext: Set<string>;
  alreadyShared: Set<string>;
  now?: number;
}): StoredMessage[] {
  const strong = new Map(opts.semantic.map((h) => [h.message.id, h.score]));
  const inKeyword = new Set(opts.keyword.map((m) => m.id));
  const eligible = (m: StoredMessage) =>
    m.ts < opts.inContextSince &&
    !opts.inContext.has(m.id) &&
    !opts.alreadyShared.has(m.id) &&
    m.content.trim().length >= 20 &&
    ((inKeyword.has(m.id) && strong.has(m.id)) || (strong.get(m.id) ?? 0) >= MIN_COSINE);
  return fuseRankings(
    opts.keyword.filter(eligible),
    opts.semantic.map((h) => h.message).filter(eligible),
    MAX_SNIPPETS,
    { now: opts.now },
  ).map((h) => h.item);
}

/** The injected note. It tells her how to use it, so it never becomes a recital. */
export function formatRecall(messages: StoredMessage[], now = Date.now()): string {
  const lines = messages.map((m) => {
    const who = m.role === 'assistant' ? 'you' : 'user';
    const text = m.content.length > 300 ? `${m.content.slice(0, 300)}…` : m.content;
    return `- (${ago(m.ts, now)}) ${who}: ${text}`;
  });
  return [
    '[system] Possibly relevant from earlier conversations — use it only if it genuinely helps with what the user is saying now, and do not mention this note:',
    ...lines,
  ].join('\n');
}
