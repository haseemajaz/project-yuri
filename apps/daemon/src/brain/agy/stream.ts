// Parser for `agy -p --output-format stream-json` (agy 1.4.7, F0 spikes doc) and failure
// classification. Pure: no process, no I/O. Shapes come from __fixtures__/*.jsonl.
import { fromAgyResult, type Usage } from '../../spend/usage'

export type AgyResultEvent = {
  type: 'result'
  conversationId: string
  status: 'SUCCESS' | 'ERROR' | 'CANCELED' | 'INTERRUPTED' | 'INVALID' | 'WAITING' | 'RUNNING'
  response: string | null
  error: string | null
  usage: Usage | null
  /** Tools agy reports it auto-denied (`result.denied_actions`), e.g. `mcp:CallMcpTool`. */
  deniedActions?: string[]
}

export type AgyEvent =
  | { type: 'init'; conversationId: string | null; model: string; tools: string[] }
  | {
      type: 'step'
      conversationId: string
      kind: 'user_input' | 'agent_response' | 'tool' | 'checkpoint'
      state: 'ACTIVE' | 'DONE'
      textDelta?: string
      tool?: { name: string; parameters: unknown; output?: string; error?: string }
    }
  | AgyResultEvent

const STATUSES = new Set(['SUCCESS', 'ERROR', 'CANCELED', 'INTERRUPTED', 'INVALID', 'WAITING', 'RUNNING'])
const KINDS = new Set(['user_input', 'agent_response', 'tool', 'checkpoint'])

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** A tool error is a string, or `{type, message}` (hook deny: TOOL_ERROR). */
function errorText(v: unknown): string | undefined {
  if (typeof v === 'string') return v
  if (isObj(v)) return str(v.message) ?? str(v.type)
  return undefined
}

function deniedActions(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out = v
    .map((d) => {
      if (typeof d === 'string') return d
      if (!isObj(d)) return ''
      const action = str(d.action)
      const name = str(d.display_name)
      return action && name ? `${action}:${name}` : (name ?? action ?? '')
    })
    .filter(Boolean)
  return out.length ? out : undefined
}

/** One stdout line → an event, or null for anything unrecognised (never throws). */
export function parseAgyLine(line: string): AgyEvent | null {
  let j: unknown
  try {
    j = JSON.parse(line)
  } catch {
    return null
  }
  if (!isObj(j)) return null

  if (j.event === 'init') {
    const init = isObj(j.init) ? j.init : {}
    return {
      type: 'init',
      conversationId: str(j.conversation_id) || null,
      model: str(init.model) ?? '',
      tools: Array.isArray(init.tools) ? init.tools.filter((t): t is string => typeof t === 'string') : [],
    }
  }

  if (j.event === 'step_update' && isObj(j.step_update)) {
    const s = j.step_update
    const kind = str(s.step_type)
    if (!kind || !KINDS.has(kind)) return null
    const failed = s.state === 'ERROR'
    const ev: AgyEvent = {
      type: 'step',
      conversationId: str(s.conversation_id) ?? '',
      kind: kind as 'user_input' | 'agent_response' | 'tool' | 'checkpoint',
      state: s.state === 'ACTIVE' ? 'ACTIVE' : 'DONE',
    }
    const delta = str(s.text_delta)
    if (delta !== undefined) ev.textDelta = delta
    if (kind === 'tool') {
      const info = isObj(s.tool_info) ? s.tool_info : {}
      const error = errorText(info.error) ?? (failed ? (errorText(s.error) ?? 'tool error') : errorText(s.error))
      ev.tool = {
        name: str(info.name) ?? str(s.tool_name) ?? '',
        parameters: info.parameters ?? {},
        ...(str(info.output) !== undefined ? { output: str(info.output) } : {}),
        ...(error !== undefined ? { error } : {}),
      }
    }
    return ev
  }

  if (j.event === 'result' && isObj(j.result)) {
    const r = j.result
    const status = str(r.status)
    const denied = deniedActions(r.denied_actions)
    return {
      type: 'result',
      conversationId: str(r.conversation_id) ?? '',
      status: status && STATUSES.has(status) ? (status as AgyResultEvent['status']) : 'INVALID',
      response: typeof r.response === 'string' ? r.response : null,
      error: str(r.error) || null,
      usage: fromAgyResult(j),
      ...(denied ? { deniedActions: denied } : {}),
    }
  }
  return null
}

/** agy reports a SIGINT as status ERROR + error "interrupted" (F0 n), not INTERRUPTED; accept both. */
export function isInterrupted(r: AgyResultEvent | null): boolean {
  return !!r && (r.status === 'INTERRUPTED' || (r.status === 'ERROR' && /^interrupted$/i.test((r.error ?? '').trim())))
}

/**
 * Why a run failed, from the result, the exit code and stderr (never logged raw: it can hold a
 * login URL). 'unavailable' = this agent can't answer now (not signed in, quota/credits, 5xx),
 * 'model_unavailable' = that model id isn't usable (a max run may step down), else 'error'.
 */
export function classifyAgyFailure(
  r: AgyResultEvent | null,
  exitCode: number | null,
  stderr: string,
): 'unavailable' | 'model_unavailable' | 'error' {
  const text = `${r?.error ?? ''}\n${stderr}`
  if (isInterrupted(r)) return 'error'
  if (/invalid model selection|unknown model|invalid model|model .*(not found|not available|unavailable)|not supported for model/i.test(text))
    return 'model_unavailable'
  if (/authentication (required|failed)|not signed in/i.test(text)) return 'unavailable'
  // Google switched the account off (seen 2026-11: "disabled in this account for violation of Terms of
  // Service"): no retry can work, so the router must move on rather than say "ask me again".
  if (/disabled in this account|violation of terms of service|account (has been |is )?(disabled|suspended)/i.test(text))
    return 'unavailable'
  if (exitCode === 3 || /AGY_ERROR/.test(text)) {
    if (/NOT_FOUND.*model|model.*NOT_FOUND/i.test(text)) return 'model_unavailable'
    if (/quota|exhaust|credit|rate.?limit|\b429\b|UNAVAILABLE|overloaded|\b50[0-4]\b|limit/i.test(text)) return 'unavailable'
  }
  return 'error'
}

/**
 * Tools agy soft-denied in this run, from stderr notices such as
 * `jetski: no output produced — a tool required the "mcp" permission that headless mode cannot
 * prompt for`. Unique, in order of appearance.
 */
export function softDenials(stderr: string): string[] {
  const out: string[] = []
  for (const m of stderr.matchAll(/required the "([^"]+)" permission/g)) if (!out.includes(m[1])) out.push(m[1])
  return out
}
