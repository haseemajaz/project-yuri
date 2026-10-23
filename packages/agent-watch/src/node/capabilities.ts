import type { AgentCapabilities, NotchSession } from '../types.js'
import type { WatchedAgent } from './adapters/types.js'
import { itermUuid } from './iterm.js'

/**
 * What an agent can do in principle, for the per-agent status. Typing is 'iterm' for every agent: whether a
 * given session can take it (a tab, or the shared server for OpenCode) is decided per session, not here.
 */
export function agentCapabilities(agent: WatchedAgent): AgentCapabilities {
  // Hermes is watch-only for approvals: its pre_tool_call hook can only block.
  if (agent === 'hermes') return { watch: true, approve: false, send: 'iterm', launch: true, reachYuri: false }
  return { watch: true, approve: true, send: 'iterm', launch: true, reachYuri: agent !== 'antigravity' }
}

/**
 * Honest per-session capabilities: send is 'server' for a session on the user's OpenCode service, 'iterm' only when
 * the session names a usable iTerm tab, else false (so the UI hides the control instead of refusing later).
 */
export function capabilitiesFor(agent: WatchedAgent, s?: Pick<NotchSession, 'viaServer' | 'term'>): AgentCapabilities {
  const send: AgentCapabilities['send'] =
    agent === 'opencode' && s?.viaServer ? 'server' : itermUuid(s?.term) ? 'iterm' : false
  // Hermes is watch-only: its pre_tool_call hook can only block, and its MCP setup keeps the key as a secret.
  if (agent === 'hermes') return { watch: true, approve: false, send: itermUuid(s?.term) ? 'iterm' : false, launch: true, reachYuri: false }
  return { watch: true, approve: true, send, launch: true, reachYuri: agent !== 'antigravity' }
}
