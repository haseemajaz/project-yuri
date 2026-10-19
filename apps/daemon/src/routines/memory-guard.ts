// apps/daemon/src/routines/memory-guard.ts
//
// Keeps future / repeating requests out of memory. "Every morning at 9, check my mail" saved as a
// preference is a promise nothing keeps — it belongs in a routine. Pure regex, no model call: used by
// save_memory (refuse) and by post-conversation extraction (drop preferences that restate a routine).

const SCHEDULE_PATTERNS: readonly RegExp[] = [
  /\b(every|each)\s+(morning|evening|night|day|weekday|week|month|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?|sun(day)?|\d+\s*(min(ute)?s?|h(ou)?rs?))\b/i,
  /\b(daily|weekly|tomorrow at|remind me (at|in|on))\b/i,
  /\b(after|at|before)\s+\d{1,2}(:\d{2})?\s*(am|pm)\b/i,
];

/** Time phrases that are only a schedule when paired with a request ("at 9 brief me", "check mail on weekdays"). */
const LOOSE_TIME_PATTERNS: readonly RegExp[] = [
  /\b(at|after|before|by|around)\s+\d{1,2}(:\d{2})?\b/i,
  /\bon\s+(weekdays|weekends|mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays)\b/i,
  /\bafter\s+my\s+first\s+(greeting|hello)\b/i,
];

/** Asking for something to be DONE — an imperative verb or a first-person ask ("remind me", "brief me"). */
const REQUEST_PATTERNS: readonly RegExp[] = [
  /\b(check|send|remind|tell|brief|summari[sz]e|update|report|call out|give|notify|ping|review|run|fetch|email|post|draft|list|look up)\b/i,
  /\b(remind|brief|tell|give|update|notify|ping|send|show|wake|alert|email|message|text)\s+me\b/i,
];

/** Words too common to tie a note to a routine on their own. */
const STOPWORDS = new Set([
  'about', 'after', 'again', 'also', 'always', 'before', 'daily', 'each', 'every', 'from', 'have', 'into',
  'just', 'like', 'make', 'more', 'please', 'remind', 'should', 'some', 'than', 'that', 'their', 'them',
  'then', 'there', 'they', 'this', 'tell', 'want', 'weekly', 'what', 'when', 'will', 'with', 'would',
  'your', 'yuri', 'user', 'wants', 'prefers',
]);

export function looksLikeSchedule(text: string): boolean {
  if (typeof text !== 'string' || !text) return false;
  return SCHEDULE_PATTERNS.some((re) => re.test(text));
}

/** A future / repeating request to DO something ("after 9 every morning, check my mail") — what save_memory
 *  refuses. A habit or preference that merely mentions a time ("prefers no meetings after 2 pm",
 *  "drinks coffee every morning") is not one. */
export function isScheduledRequest(text: string): boolean {
  if (typeof text !== 'string' || !text) return false;
  const timed = looksLikeSchedule(text) || LOOSE_TIME_PATTERNS.some((re) => re.test(text));
  return timed && REQUEST_PATTERNS.some((re) => re.test(text));
}

function contentWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return new Set(words.filter((w) => w.length >= 4 && !STOPWORDS.has(w)));
}

/** A schedule-like note that shares a content word with an existing routine's name or instruction. */
export function duplicatesRoutine(text: string, routines: Array<{ name: string; instruction: string }>): boolean {
  if (!routines.length || !looksLikeSchedule(text)) return false;
  const mine = contentWords(text);
  if (!mine.size) return false;
  return routines.some((r) => {
    for (const w of contentWords(`${r.name} ${r.instruction}`)) if (mine.has(w)) return true;
    return false;
  });
}
