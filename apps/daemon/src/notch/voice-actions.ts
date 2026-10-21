// Voice side of "act on my own agent sessions": Yuri proposes, the owner says yes, only then does it
// happen. Pure and injectable (no server.ts here — Task 9 wires it). Runs inside the Live session, so
// no model call, per CLAUDE.md §6.
import { basename } from 'node:path'
import type { NotchSession } from '@yuri/agent-watch'
import type { ActionBroker, AgentAction } from './actions'
import { REFUSAL_SPEECH, voiceApprovalCheck } from './voice-approval'

export type FloorKind = 'action' | 'question'
export interface FloorItem { kind: FloorKind; id: string }

/**
 * One voice-answerable item at a time, so a spoken "yes" can never be ambiguous between a send
 * confirm and an agent's question. A second open() returns false and the caller waits for onFree.
 */
export class VoiceFloor {
  private cur: FloorItem | null = null
  private readonly freeCbs: Array<() => void> = []

  current(): FloorItem | null {
    return this.cur ? { ...this.cur } : null
  }

  open(kind: FloorKind, id: string): boolean {
    if (this.cur && this.cur.id !== id) return false
    this.cur = { kind, id }
    return true
  }

  /** The user just acted (a proposed action): it takes the floor; whoever held it is returned to be re-queued. */
  preempt(kind: FloorKind, id: string): FloorItem | null {
    const displaced = this.cur && this.cur.id !== id ? { ...this.cur } : null
    this.cur = { kind, id }
    return displaced
  }

  close(id: string): void {
    if (!this.cur || this.cur.id !== id) return
    this.cur = null
    for (const cb of [...this.freeCbs]) {
      try { cb() } catch { /* one listener must not block the rest */ }
    }
  }

  /** Called every time the floor becomes free (the ask queue delivers its next question here). */
  onFree(cb: () => void): () => void {
    this.freeCbs.push(cb)
    return () => {
      const i = this.freeCbs.indexOf(cb)
      if (i >= 0) this.freeCbs.splice(i, 1)
    }
  }
}

// ---- session resolution ----

const AGENT_LABEL: Record<string, string> = { claude: 'Claude', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes' }

const folderOf = (s: NotchSession): string => {
  const p = s.cwd ?? s.folder ?? ''
  return p ? basename(p) : ''
}

export function resolveSession(
  spoken: string,
  sessions: NotchSession[],
): { ok: true; session: NotchSession } | { ok: false; speech: string } {
  const q = spoken.trim().toLowerCase()
  if (!q) return { ok: false, speech: 'Which session?' }
  const keys = (s: NotchSession) =>
    [s.name, folderOf(s), s.cwd ?? '', s.folder ?? ''].map((k) => k.toLowerCase()).filter(Boolean)
  const exact = sessions.filter((s) => keys(s).includes(q))
  const hits = exact.length ? exact : sessions.filter((s) => keys(s).some((k) => k.startsWith(q)))
  if (hits.length === 1) return { ok: true, session: hits[0]! }
  if (hits.length === 0) return { ok: false, speech: `I can't find a session called ${spoken.trim()}.` }
  const names = hits.map((s) => s.name)
  const dup = new Set(names.filter((n, i) => names.indexOf(n) !== i))
  const labels = hits.map((s) => {
    if (!dup.has(s.name)) return s.name
    const where = s.folder ?? s.cwd
    return where ? `${AGENT_LABEL[s.agent] ?? s.agent} in ${where}` : `${s.name} (${s.agent})`
  })
  const shown = labels.slice(0, 3)
  const last = shown.pop()!
  return { ok: false, speech: `Which one — ${shown.length ? `${shown.join(', ')} or ${last}` : last}?` }
}

// ---- tools ----

export interface VoiceActionDeps {
  broker: Pick<ActionBroker, 'propose' | 'confirm' | 'cancel' | 'pending'>
  sessions(): NotchSession[]
  /** Extra folders a spoken name may resolve to (Yuri's configured project dirs). */
  folders?(): string[]
  floor: VoiceFloor
  /** Same inputs as the approval owner rule (spec §6.1); `voiceApprovals` off also disables voice confirms. */
  voiceApprovals(): boolean
  ownerId(): string | null
  speakerAvailable(): boolean
  continuous(): boolean
  speakerFresh(): boolean
  currentPerson(): { id: string; isNew: boolean } | undefined
  /**
   * When the owner's voice was last matched to an utterance (null: the latest utterance was not
   * theirs). A voice answer counts only if it is NEWER than the readback it answers — otherwise the
   * model could propose and confirm in one turn on the strength of the original request (or of text
   * injected into its input), with nothing read back and nothing heard.
   */
  lastOwnerUtteranceAt(): number | null
  /** Mutable per-daemon memory: a send refused for "typing" can be redone by saying "send anyway". */
  memo: { typing?: { action: Extract<AgentAction, { type: 'send' }>; at: number } }
  now?: () => number
}

const AGENTS = ['claude', 'opencode', 'antigravity', 'hermes'] as const
type Agent = (typeof AGENTS)[number]
const ANYWAY_WINDOW_MS = 60_000
const VERB: Record<AgentAction['type'], string> = { send: 'Send', start: 'Start', resume: 'Resume', handoff: 'Hand off' }
const NOTHING = 'Nothing is waiting for a yes.'
export const NOT_AFTER_READBACK = 'Say yes after I read it back.'
const SPOKEN_MAX = 240
const IN_NOTCH = ' — the full text is in the notch. Okay?'

/** Cut at a word boundary, marked with an ellipsis. */
function clip(s: string, max: number): string {
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const sp = cut.lastIndexOf(' ')
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).trimEnd()}…`
}

/**
 * The spoken readback. A long one is shortened and says so: the strip in the notch always shows the
 * whole thing, so the user never confirms something they could neither hear nor see in full.
 */
function readBack(summary: string): string {
  const full = `${summary} — okay?`
  if (full.length <= SPOKEN_MAX) return full
  const nl = summary.indexOf('\n')
  const head = nl >= 0 ? summary.slice(0, nl).replace(/:\s*$/, '') : ''
  if (head && head.length <= 200) return `${head}${IN_NOTCH}`
  return `${clip(head || summary, 200)}${IN_NOTCH}`
}
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

function resolveFolder(spoken: string, sessions: NotchSession[], extra: string[] = []): { ok: true; cwd: string } | { ok: false; speech: string } {
  if (spoken.startsWith('/')) return { ok: true, cwd: spoken }
  const q = spoken.toLowerCase()
  const dirs = [...new Set([...sessions.map((s) => s.cwd), ...extra].filter((c): c is string => !!c && c.startsWith('/')))]
  const exact = dirs.filter((d) => basename(d).toLowerCase() === q)
  const hits = exact.length ? exact : dirs.filter((d) => basename(d).toLowerCase().startsWith(q))
  if (hits.length === 1) return { ok: true, cwd: hits[0]! }
  if (hits.length > 1) return { ok: false, speech: `Which folder — ${hits.map((h) => basename(h)).join(' or ')}?` }
  return { ok: false, speech: `I don't know a folder called ${spoken} — give me the full path.` }
}

export function agentActionTool(deps: VoiceActionDeps, args: Record<string, unknown>): string {
  const action = str(args.action)
  if (!['send', 'start', 'resume', 'handoff'].includes(action)) return 'I can send, start, resume or hand off a session.'
  const sessions = deps.sessions()
  const agent = str(args.agent)
  const agentOk = (AGENTS as readonly string[]).includes(agent)
  let proposal: AgentAction

  if (action === 'start') {
    if (!agentOk) return 'Which agent — Claude, OpenCode, Antigravity or Hermes?'
    const folder = str(args.folder)
    if (!folder) return 'Which folder?'
    const f = resolveFolder(folder, sessions, deps.folders?.() ?? [])
    if (!f.ok) return f.speech
    proposal = { type: 'start', agent: agent as Agent, cwd: f.cwd }
  } else {
    const spoken = str(args.session)
    if (!spoken) return 'Which session?'
    const r = resolveSession(spoken, sessions)
    if (!r.ok) return r.speech
    if (action === 'send') {
      const text = str(args.message)
      if (!text) return 'What should I send?'
      proposal = { type: 'send', sessionKey: r.session.id, text }
    } else if (action === 'resume') {
      proposal = { type: 'resume', sessionKey: r.session.id }
    } else {
      if (!agentOk) return 'Which agent should take it — Claude, OpenCode or Antigravity?'
      if (agent === 'hermes') return "Hermes can't take a hand-off. Claude, OpenCode or Antigravity can."
      const folder = str(args.folder)
      let cwd: string | undefined
      if (folder) {
        const f = resolveFolder(folder, sessions, deps.folders?.() ?? [])
        if (!f.ok) return f.speech
        cwd = f.cwd
      }
      proposal = { type: 'handoff', fromKey: r.session.id, toAgent: agent as Agent, ...(cwd ? { cwd } : {}) }
    }
  }

  deps.broker.pending() // sweep: an expired action must not keep the floor
  const held = deps.floor.current()
  if (held?.kind === 'action') return 'Another action is still waiting for a yes — answer that one first.'
  const p = deps.broker.propose(proposal, 'voice')
  if (!p.ok) return p.message
  // A question that held the floor yields: the user just acted. The ask queue re-delivers it on onFree.
  delete deps.memo.typing // a new request supersedes any "send anyway" offer
  if (held) deps.floor.preempt('action', p.pending.id)
  else if (!deps.floor.open('action', p.pending.id)) {
    deps.broker.cancel(p.pending.id)
    return 'Another action is still waiting for a yes — answer that one first.'
  }
  return readBack(p.pending.summary)
}

export async function confirmAgentActionTool(deps: VoiceActionDeps, decision: string): Promise<string> {
  const d = decision.trim().toLowerCase()
  if (d !== 'yes' && d !== 'no' && d !== 'send anyway') return 'Say yes, no or send anyway.'
  const now = (deps.now ?? Date.now)()
  deps.broker.pending() // sweeps expired ones, which closes their floor via onResolved

  const cur = deps.floor.current()
  const floorAction = cur?.kind === 'action' ? deps.broker.pending().find((p) => p.id === cur.id) : undefined
  const memo = deps.memo.typing && now - deps.memo.typing.at <= ANYWAY_WINDOW_MS ? deps.memo.typing : undefined
  if (deps.memo.typing && !memo) delete deps.memo.typing
  const openId = cur?.kind === 'action' ? cur.id : undefined
  const anywayRetry = d === 'send anyway' && !openId && !!memo

  const check = voiceApprovalCheck({
    decision: d === 'no' ? 'deny' : 'approve',
    voiceApprovals: deps.voiceApprovals(),
    ownerId: deps.ownerId(),
    speakerAvailable: deps.speakerAvailable(),
    continuous: deps.continuous(),
    speakerFresh: deps.speakerFresh(),
    currentPerson: deps.currentPerson(),
    pending: openId ? { id: openId, canAnswer: true } : anywayRetry ? { id: 'retry', canAnswer: true } : null,
  })
  if (!check.ok) {
    const verb = VERB[(floorAction?.action ?? memo?.action)?.type ?? 'send']
    if (check.reason === 'disabled') return `Tap ${verb} in the notch instead.`
    if (check.reason === 'nothing_pending') return NOTHING
    return REFUSAL_SPEECH[check.reason].replace('tap Approve in the notch', `tap ${verb} in the notch`)
  }
  // Only an utterance made after what it answers: the proposal's readback, or the typing refusal.
  const readAt = floorAction ? floorAction.createdAt : anywayRetry ? memo!.at : undefined
  const heard = deps.lastOwnerUtteranceAt()
  if (readAt === undefined || heard === null || !(heard > readAt)) return NOT_AFTER_READBACK

  if (d === 'no') {
    delete deps.memo.typing
    deps.broker.cancel(check.id)
    deps.floor.close(check.id)
    return 'Cancelled.'
  }

  let id = check.id
  if (d === 'send anyway') {
    const base = floorAction?.action ?? memo?.action
    if (!base || base.type !== 'send') return 'Send anyway only applies to a message.'
    // A question holds the floor: leave the memo for when it frees.
    if (!floorAction && cur) return 'An agent question is waiting for your answer first.'
    const p = deps.broker.propose({ type: 'send', sessionKey: base.sessionKey, text: base.text, anyway: true }, 'voice')
    if (!p.ok) return p.message
    delete deps.memo.typing
    // Take the floor over from the original (no gap for the ask queue), then drop the original.
    deps.floor.preempt('action', p.pending.id)
    if (floorAction) deps.broker.cancel(floorAction.id)
    id = p.pending.id
  }

  const sendAction = d === 'yes' && floorAction?.action.type === 'send' ? floorAction.action : undefined
  const r = await deps.broker.confirm(id)
  deps.floor.close(id)
  if (r.ok) {
    delete deps.memo.typing
    return r.message
  }
  if (r.reason === 'typing' && sendAction) {
    deps.memo.typing = { action: sendAction, at: now }
    return `${r.message} Say send anyway if you want it sent regardless.`
  }
  return r.message
}
