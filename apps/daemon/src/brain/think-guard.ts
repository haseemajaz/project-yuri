// apps/daemon/src/brain/think-guard.ts
//
// `think` is for hard work, and its description says so in plain words — yet the
// voice model still reaches for it to decide how to answer small talk ("user small
// talk reply"). Each such call costs a thinker round-trip, delays the reply by
// seconds, and lands as an extra spoken turn after she has already answered, so
// the user hears her repeat herself. Prompt text alone did not stop it; this does.
//
// Deliberately narrow: it only refuses a think that is plainly about producing
// her own conversational reply, or that is too short to be real work.

/** Words that say nothing about WHAT a task is. */
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'from', 'with', 'my', 'me', 'i', 'it', 'its',
  'is', 'are', 'be', 'what', 'whats', 'which', 'that', 'this', 'please', 'can', 'could', 'you', 'your', 'all',
  'any', 'some', 'check', 'find', 'list', 'show', 'get', 'tell', 'look', 'up', 'about', 'new', 'latest',
  'newest', 'recent', 'lately', 'now', 'today', 'google',
]);

/** Content words, lightly normalised so "summarise"/"summarize" and "files"/"file" match. */
function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!raw || STOPWORDS.has(raw)) continue;
    let w = raw.replace(/is(e|ed|es|ing)$/, 'iz$1');
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    out.add(w);
  }
  return out;
}

const normTopic = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * A running think this one repeats, if any. The exact-text check in server.ts missed
 * rephrasings: the voice model asks again in new words while the first is still
 * working (each a full multi-step thinker run). Same topic label, or most of the
 * shorter task's content words shared (≥ 3 of them), counts as the same task.
 */
export function duplicateThink<T extends { task: string; topic: string }>(
  task: string, topic: string, running: readonly T[],
): T | undefined {
  const words = contentWords(task);
  const topicKey = normTopic(topic);
  return running.find((r) => {
    if (topicKey && normTopic(r.topic) === topicKey) return true;
    const other = contentWords(r.task);
    let shared = 0;
    for (const w of words) if (other.has(w)) shared++;
    const smaller = Math.min(words.size, other.size);
    return shared >= 3 && smaller > 0 && shared / smaller >= 0.6;
  });
}

/** Topics/tasks that are about her own reply, not about a problem. */
const META_REPLY = [
  /\bsmall\s*talk\b/i,
  /\bchit-?chat\b/i,
  /\b(greeting|pleasantr(y|ies)|banter)\b/i,
  /\bhow (should|do|can|would) i (respond|reply|answer)\b/i,
  /\b(respond|reply|answer) to the user\b/i,
  /\buser'?s? (reply|response|request|message|greeting)\b/i,
  /\bwhat (should|do) i say\b/i,
];

/** Fewer words than this is a question she can answer in a breath. */
const MIN_TASK_WORDS = 6;

/**
 * Why this think call should not run, or null when it may. The reason is
 * returned to her as the tool's error, so it tells her what to do instead.
 */
export function trivialThinkReason(task: string, topic?: string): string | null {
  const text = `${topic ?? ''} ${task}`;
  const words = task.trim().split(/\s+/).filter(Boolean).length;
  if (META_REPLY.some((re) => re.test(text)) || words < MIN_TASK_WORDS) {
    return 'Not a job for think — it is only for hard analysis, research or planning. Answer the user directly, in your own words, right now, in one or two sentences. Do not call think again for this.';
  }
  return null;
}
