// Claude Code `--output-format stream-json` lines → the few events the brain needs.
// Shapes recorded in docs/superpowers/specs/2026-10-25-brain-spikes.md (Claude Code 2.1.310).
import { fromClaudeResult, type Usage } from '../../spend/usage'

export type ClaudeResultEvent = {
  type: 'result'
  ok: boolean
  subtype: string
  text: string | null
  errors: string[]
  usage: Usage | null
  sessionId: string
}

export type ClaudeEvent =
  | { type: 'init'; sessionId: string; model: string; tools: string[] }
  | {
      type: 'assistant'
      text: string
      toolUses: Array<{ id: string; name: string; input: unknown }>
      /** Set on a sub-agent's own messages; the top-level turn has none. */
      parentToolUseId?: string
    }
  | { type: 'tool_result'; id: string; isError: boolean; parentToolUseId?: string }
  | ClaudeResultEvent

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const parent = (e: Record<string, any>): { parentToolUseId?: string } =>
  typeof e.parent_tool_use_id === 'string' && e.parent_tool_use_id ? { parentToolUseId: e.parent_tool_use_id } : {}

/** One stdout line → its events (usually one). A `user` line may carry several tool results; unrelated lines
 *  (hooks, thinking ticks, rate limits, non-JSON) yield none. */
export function parseClaudeLines(line: string): ClaudeEvent[] {
  const t = line.trim()
  if (!t.startsWith('{')) return []
  let e: unknown
  try {
    e = JSON.parse(t)
  } catch {
    return []
  }
  if (!isObj(e)) return []

  if (e.type === 'system' && e.subtype === 'init') {
    return [
      {
        type: 'init',
        sessionId: str(e.session_id),
        model: str(e.model),
        tools: Array.isArray(e.tools) ? e.tools.filter((x: unknown): x is string => typeof x === 'string') : [],
      },
    ]
  }

  if (e.type === 'assistant' && isObj(e.message) && Array.isArray(e.message.content)) {
    const texts: string[] = []
    const toolUses: Array<{ id: string; name: string; input: unknown }> = []
    for (const b of e.message.content) {
      if (!isObj(b)) continue
      if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
      else if (b.type === 'tool_use') toolUses.push({ id: str(b.id), name: str(b.name), input: b.input })
    }
    return [{ type: 'assistant', text: texts.join('\n').trim(), toolUses, ...parent(e) }]
  }

  if (e.type === 'user' && isObj(e.message) && Array.isArray(e.message.content)) {
    return e.message.content
      .filter((b: unknown) => isObj(b) && b.type === 'tool_result')
      .map((b: Record<string, any>): ClaudeEvent => ({
        type: 'tool_result',
        id: str(b.tool_use_id),
        isError: b.is_error === true,
        ...parent(e as Record<string, any>),
      }))
  }

  if (e.type === 'result') {
    const subtype = str(e.subtype)
    const text = typeof e.result === 'string' ? e.result : null
    const errors = Array.isArray(e.errors) ? e.errors.filter((x: unknown): x is string => typeof x === 'string') : []
    const isError = e.is_error === true
    // `subtype` can read "success" on a failure (not-logged-in does), so is_error decides.
    if (isError && !errors.length && text) errors.push(text)
    return [
      {
        type: 'result',
        ok: !isError && subtype === 'success',
        subtype,
        text,
        errors,
        usage: fromClaudeResult(e),
        sessionId: str(e.session_id),
      },
    ]
  }
  return []
}

/** First event of the line, or null. */
export const parseClaudeLine = (line: string): ClaudeEvent | null => parseClaudeLines(line)[0] ?? null

const NOT_LOGGED_IN = /not logged in|please run \/login|invalid api key|oauth token has expired/i
const LIMIT = new RegExp(
  [
    'usage limit',
    'rate limit',
    '\\b429\\b',
    'overloaded',
    'hit your (\\d+-hour |weekly |daily |session )?(usage )?limit',
    '\\d+-hour limit reached',
    'limit reached.{0,40}resets',
    'resets (at )?\\d{1,2}(:\\d{2})?\\s?(am|pm)',
  ].join('|'),
  'i',
)
/** The failure text classifyFailure reads: the result's own text, else stderr. */
const failureText = (r: ClaudeResultEvent, stderr: string): string => {
  const own = [r.text ?? '', ...r.errors].join('\n')
  return own.trim() ? own : stderr
}

/** A failure that means Claude Code is not signed in (its status turns `failed` until a later check passes). */
export const isNotLoggedIn = (r: ClaudeResultEvent, stderr: string): boolean => NOT_LOGGED_IN.test(failureText(r, stderr))

const MODEL_GONE = /\bmodel\b[^\n]{0,80}\bnot (found|available)\b|\b(unknown|invalid) model\b/i

/** Why a failed run failed. `unavailable` = this agent cannot answer now (next brain may); `model_unavailable` =
 *  the tier's model is gone (step down); anything else is a plain error. Conservative: unknown text → 'error'. */
export function classifyFailure(r: ClaudeResultEvent, stderr: string): 'unavailable' | 'model_unavailable' | 'error' {
  // A run that merely ran out of turns is not an availability problem, whatever its text says.
  if (r.subtype === 'error_max_turns') return 'error'
  // stderr is noisy (warnings, logs): read it only when the result itself carries no failure text.
  const hay = failureText(r, stderr)
  if (MODEL_GONE.test(hay)) return 'model_unavailable'
  if (NOT_LOGGED_IN.test(hay) || LIMIT.test(hay)) return 'unavailable'
  return 'error'
}
