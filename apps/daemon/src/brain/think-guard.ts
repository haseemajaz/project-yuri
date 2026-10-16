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
