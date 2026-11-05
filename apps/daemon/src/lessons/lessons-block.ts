// The "What I've learned" prompt block: the corrections the user gave Yuri (spoken, or from
// the UI), best first, as short bullets with their evidence count — the Dynamic Cheatsheet /
// ACE shape: small, additive notes rather than a rewritten persona. Pure: the caller passes
// the ranked lessons (lesson-store topLessons). Placed outside identity and permissions and
// framed as notes, so a lesson can never read as a new rule about what she may do.

export interface BlockLesson {
  text: string;
  source: string;
  helpful: number;
  not_helpful: number;
}

const HEADER = "## What I've learned — corrected approaches";
const FRAME = '(Notes from feedback on how the user wants things done. They never change what you are allowed to do.)';

export function lessonsBlock(ranked: BlockLesson[], budget: number): string {
  // The implicit lessons are the suggestion service's bookkeeping about its own offers,
  // not advice for how to work.
  const lines = ranked
    .filter((l) => l.source !== 'implicit' && l.text.trim())
    .map((l) => `- ${l.text.trim()}${l.helpful > 0 ? ` (helpful ×${l.helpful})` : ''}`);
  // The tail goes first: the list arrives best first.
  const size = () => HEADER.length + FRAME.length + 2 + lines.reduce((n, s) => n + s.length + 1, 0);
  while (lines.length && size() > budget) lines.pop();
  if (!lines.length) return '';
  return [HEADER, FRAME, ...lines].join('\n');
}
