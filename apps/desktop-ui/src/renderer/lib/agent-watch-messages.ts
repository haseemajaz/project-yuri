import { WATCHED_AGENTS, useAgentWatchStore, type ItermStatus, type RecentSessionUI, type WatchedAgentId } from '../stores/agent-watch'

// The daemon → renderer half of the agent-plugins contract (daemon notch/agent-plugins.ts),
// as one pure function so every message is tested. useDaemonSocket has a case per type that
// calls it; a new message needs both.

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null
const isAgent = (v: unknown): v is WatchedAgentId => typeof v === 'string' && (WATCHED_AGENTS as readonly string[]).includes(v)
const str = (v: unknown): v is string => typeof v === 'string'
const ITERM: readonly string[] = ['granted', 'denied', 'unknown']

/** True when `p` was one of the agent-plugins messages (even a malformed one, which is dropped). */
export function applyAgentMessage(p: unknown): boolean {
  if (!isObj(p) || !str(p.type)) return false
  const s = useAgentWatchStore.getState()
  switch (p.type) {
    case 'agent_watch_status':
      if (isObj(p.status)) s.setStatus(p.status as never, ITERM.includes(p.iterm) ? (p.iterm as ItermStatus) : 'unknown')
      return true
    case 'agent_action_pending':
      if (isObj(p.pending) && str(p.pending.id)) s.addPendingAction(p.pending as never)
      return true
    case 'agent_action_resolved':
      if (str(p.id)) s.resolveAction({ id: p.id, ok: p.ok === true, reason: p.reason, message: str(p.message) ? p.message : '' })
      return true
    case 'agent_action_result':
      s.setActionResult({
        ...(str(p.id) ? { id: p.id } : {}), ok: p.ok === true, reason: p.reason, message: str(p.message) ? p.message : '',
        ...(isObj(p.pending) && str(p.pending.id) ? { pending: p.pending as never } : {}),
      })
      return true
    case 'agent_ask':
      if (str(p.id) && str(p.question)) s.addAsk({ id: p.id, agent: str(p.agent) ? p.agent : 'agent', question: p.question })
      return true
    case 'agent_ask_resolved':
      if (str(p.id)) s.resolveAsk(p.id)
      return true
    case 'agent_transcript':
      if (str(p.sessionKey) && Array.isArray(p.entries)) s.setTranscript(p.sessionKey, p.entries)
      return true
    case 'agent_reach_plan':
      if (isAgent(p.agent)) s.setReachPlan(p.agent, isObj(p.plan) ? (p.plan as never) : null)
      return true
    case 'agent_reach_result':
      if (str(p.agent) && (p.action === 'install' || p.action === 'remove')) {
        s.setReachResult({ agent: p.agent, action: p.action, ok: p.ok === true, message: str(p.message) ? p.message : '' })
      }
      return true
    case 'agent_recent':
      s.setRecent(Array.isArray(p.sessions)
        ? p.sessions.filter((r): r is RecentSessionUI => isObj(r) && isAgent(r.agent) && str(r.sessionId) && str(r.title) && typeof r.updatedAt === 'number')
          .map((r) => ({ agent: r.agent, sessionId: r.sessionId, title: r.title, ...(str(r.cwd) ? { cwd: r.cwd } : {}), updatedAt: r.updatedAt }))
        : [])
      return true
    default:
      return false
  }
}
