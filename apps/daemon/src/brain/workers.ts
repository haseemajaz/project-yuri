// The background CLIs an opencode session may hand work to (when the user named one for the task).
// One module for the type, the names and the display labels, so the voice tool, the session tag and
// the plugin route cannot drift apart. Kept free of imports: tests mock the heavier modules.

export const WORKERS = ['claude', 'antigravity', 'codex'] as const;
export type Worker = (typeof WORKERS)[number];
export const WORKER_NAMES: Record<Worker, string> = { claude: 'Claude Code', antigravity: 'agy', codex: 'Codex' };
export const isWorker = (v: unknown): v is Worker => (WORKERS as readonly unknown[]).includes(v);

/** How each worker is named. A bare "claude" is NOT one: it is also a model name ("claude sonnet")
 *  and an SDK ("the Claude Agent SDK"). */
const NAME: Record<Worker, string> = {
  claude: String.raw`claude[\s-]?code`,
  antigravity: String.raw`agy|antigravity`,
  codex: String.raw`codex`,
};
/** Words that ask for the agent to do the work, then at most two filler words ("the", "my"). */
const ASK = String.raw`(?:use|using|with|via|ask|have|let|get|(?:hand|give|pass|send|delegate)(?:\s+(?:it|this|that|them))?(?:\s+off|\s+over)?\s+to)(?:\s+[\w'-]+){0,2}?\s+`;
/** A negation right before the ask cancels it: "not with Claude Code", "don't use agy". */
const NEGATED = /\b(?:not|don't|dont|do not|never|no)\s*$/i;

function requested(text: string, w: Worker): boolean {
  const asks = new RegExp(String.raw`\b${ASK}(?:${NAME[w]})\b`, 'gi');
  for (const m of text.matchAll(asks)) {
    if (!NEGATED.test(text.slice(Math.max(0, m.index - 20), m.index))) return true;
  }
  // "the Claude Code subagent", "a Claude Code agent": naming the agent as the doer is a request too.
  return w === 'claude' && /\bclaude[\s-]?code[\s-]+(?:sub-?)?agent\b/i.test(text);
}

/** The workers a request ASKS for, each once, in WORKERS order — a mention is not a request. The
 *  voice model often leaves the optional `workers` parameter out even when the task says "use Claude Code". */
export function namedWorkers(text: string): Worker[] {
  return WORKERS.filter((w) => requested(text, w));
}
