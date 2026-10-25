// Argument and environment builders for `agy -p`. Pure.
//
// Never `--effort` (R5): the model id carries the effort, and agy exits 1 on `--effort` with a
// `-low`/`-high` id or a claude-* model. Never `--dangerously-skip-permissions`. The token goes in
// the env (the yuri-approvals bridge reads it there), never argv or the prompt.
import type { TierModel } from '../brain-choice'
import type { Profile } from '../brain'

/**
 * Best effort: F0 saw `init.permission_mode` report request-review whatever `--mode` was given, so
 * this is a hint, not a guarantee; the approval hook is what actually gates tools.
 */
export function agyMode(profile: Profile): 'plan' | 'accept-edits' | null {
  switch (profile) {
    case 'readonly': return 'plan'
    case 'default':
    case 'routine-allow': return 'accept-edits'
    default: return null // summary: agy has no tool-free mode
  }
}

/** A model or conversation id as it may enter argv: a plain id, never something agy could read as a flag (RA3). */
const PLAIN_ID = /^[A-Za-z0-9][\w.\-]*$/

export function agyArgv(i: {
  prompt: string
  brief?: string
  conversationId?: string
  model: TierModel
  profile: Profile
  hardMs: number
}): string[] {
  // agy has no system-prompt flag, so the brief rides in the prompt.
  const composed = i.brief ? `${i.brief}\n\n## Your task\n${i.prompt}` : i.prompt
  // A value after -p that starts with '-' could be parsed as a flag (RA3).
  const prompt = composed.startsWith('-') ? `Task:\n${composed}` : composed
  if (!PLAIN_ID.test(i.model.model)) throw new Error('agy: refusing a model id that is not a plain id')
  if (i.conversationId !== undefined && i.conversationId !== '' && !PLAIN_ID.test(i.conversationId)) {
    throw new Error('agy: refusing a conversation id that is not a plain id')
  }
  const argv = ['-p', prompt, '--output-format', 'stream-json', '--model', i.model.model]
  const mode = agyMode(i.profile)
  if (mode) argv.push('--mode', mode)
  if (i.conversationId) argv.push('--conversation', i.conversationId)
  argv.push('--print-timeout', `${Math.max(1, Math.ceil(i.hardMs / 1000))}s`)
  return argv
}

/** The yuri-approvals bridge contract (agy/approval-hook.ts): `brain_` marks a brain run. */
export function agyEnv(i: { runId: string; url: string; token: string }): Record<string, string> {
  return { YURI_AGY_JOB: `brain_${i.runId}`, YURI_AGY_URL: i.url, YURI_AGY_TOKEN: i.token }
}
