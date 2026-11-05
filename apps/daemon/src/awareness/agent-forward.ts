// The 'agent' producer of ambient awareness: the user's own agent sessions (Claude
// Code, OpenCode, agy, Hermes — what the notch watches) become awareness rows, but
// only at the moments worth remembering: a session starting, erroring, stalling,
// finishing, ending, or asking the user. Working ↔ waiting churn is noise and is
// never written. Pure: the daemon's DaemonAgentWatch hands in snapshots and requests;
// this class decides which rows they are worth.
import type { NotchSession, SessionState } from '@yuri/agent-watch'
import type { WatchedRequest } from '@yuri/agent-watch/node'
import type { AwarenessEventInput } from '@yuri/memory-engine'

/** How each agent is named in a row — the notch's own labels. */
const WHO: Record<string, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes', yuri: 'Yuri' }

/** One error line is a hint, not a transcript. */
const ACTIVITY_CAP = 120

/** The engine's row id is already `<agent>:<session id>`; a request carries the raw session id. */
const sessionKey = (s: { id: string }): string => s.id
const who = (agent: string): string => WHO[agent] ?? agent

/** An agent's own text goes into prompts quoted: one line, and no double quote to break out of it. */
function cap(raw: string): string {
  const s = raw.replace(/\s+/g, ' ').replace(/"/g, "'").trim()
  return s.length > ACTIVITY_CAP ? `${s.slice(0, ACTIVITY_CAP)}…` : s
}

/** The line a state transition is worth, or null for one that is not (working/waiting/idle/asks). */
function transitionLine(agent: string, state: SessionState, activity: string | undefined): string | null {
  switch (state) {
    case 'error': return `${who(agent)} hit an error${activity ? `: ${cap(activity)}` : ''}`
    case 'not_responding': return `${who(agent)} stopped responding`
    case 'done': return `${who(agent)} finished`
    default: return null
  }
}

export class AgentForward {
  /** The last state written per session, so a repeated snapshot never writes the same transition twice. */
  private readonly written = new Map<string, SessionState>()

  /**
   * Rows for what changed between two `sessions()` snapshots. `prev` is the caller's
   * last snapshot (the engine emits whole lists); the per-session memory here is
   * what keeps a transition from being written again when the list merely repeats.
   */
  diff(prev: NotchSession[], next: NotchSession[], now: number): AwarenessEventInput[] {
    const rows: AwarenessEventInput[] = []
    const seen = new Set<string>()
    for (const s of next) {
      // Her own runs live in brain_tasks; awareness is about what happens around her.
      if (s.source === 'yuri') continue
      const key = sessionKey(s)
      seen.add(key)
      const last = this.written.get(key)
      if (last === undefined) {
        this.written.set(key, s.state)
        rows.push({ ts: now, kind: 'agent', sessionKey: key, summary: `${who(s.agent)} started${s.folder ? ` in ${s.folder}` : ''}`, detail: { state: s.state } })
        continue
      }
      if (last === s.state) continue
      this.written.set(key, s.state)
      const line = transitionLine(s.agent, s.state, s.activity)
      if (line) rows.push({ ts: now, kind: 'agent', sessionKey: key, summary: line, detail: { state: s.state } })
    }
    for (const s of prev) {
      if (s.source === 'yuri') continue
      const key = sessionKey(s)
      if (seen.has(key) || !this.written.has(key)) continue
      this.written.delete(key)
      rows.push({ ts: now, kind: 'agent', sessionKey: key, summary: `${who(s.agent)} ended`, detail: { state: 'ended' } })
    }
    return rows
  }

  /** An agent asking the user: the tool's name for an approval, nothing of its arguments; a
   *  question says only that one was asked — its text is the user's, not awareness data. */
  request(r: Pick<WatchedRequest, 'agent' | 'sessionId' | 'kind' | 'title'>, now: number): AwarenessEventInput {
    const summary = r.kind === 'approval' ? `${who(r.agent)} asked approval for ${r.title}` : `${who(r.agent)} asked a question`
    return { ts: now, kind: 'agent', sessionKey: `${r.agent}:${r.sessionId}`, summary }
  }
}
