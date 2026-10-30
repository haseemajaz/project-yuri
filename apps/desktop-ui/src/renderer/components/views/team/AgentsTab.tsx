import { useState } from 'react'
import { useSettingsStore } from '../../../stores/settings'
import { useSpecialistsStore } from '../../../stores/specialists'
import { Icon } from '../../ui'
import type { AgentInfo } from '../../../lib/brain-choice'

export interface AgentsTabProps {
  onSend: (msg: Record<string, unknown>) => void
  linkUp: boolean
}

export default function AgentsTab({ onSend, linkUp }: AgentsTabProps) {
  const thinkerModels = useSettingsStore((s) => s.thinkerModels)
  const specialists = useSpecialistsStore((s) => s.specialists)
  const [refreshing, setRefreshing] = useState(false)

  const agents: AgentInfo[] = thinkerModels?.agents ?? []

  const handleRefresh = () => {
    setRefreshing(true)
    onSend({ type: 'get_thinker_models', force: true })
    setTimeout(() => setRefreshing(false), 1200)
  }

  const renderCaps = (a: AgentInfo) => {
    if (a.agent === 'claude') {
      return (
        <span className="tm-caps">
          <span className="pill good">Approvals on screen</span>
          <span className="pill good">Read-only enforced</span>
          <span className="pill good">Yuri can approve commands (sandboxed)</span>
          <span className="pill good">Reports cost</span>
        </span>
      )
    }
    if (a.agent === 'opencode') {
      return (
        <span className="tm-caps">
          <span className="pill good">Approvals on screen</span>
          <span className="pill good">Read-only enforced</span>
          <span className="pill warn">Commands ask you</span>
          <span className="pill good">Reports cost</span>
        </span>
      )
    }
    if (a.agent === 'agy') {
      return (
        <span className="tm-caps">
          <span className="pill warn">Shell approvals only</span>
          <span className="pill warn">Read-only not enforced</span>
          <span className="pill warn">Commands ask you</span>
          <span className="pill">Tokens only</span>
        </span>
      )
    }
    return (
      <span className="tm-caps">
        <span className="pill">
          {a.capabilities.approvals === 'cards'
            ? 'Approvals on screen'
            : a.capabilities.approvals === 'shell-only'
            ? 'Shell approvals only'
            : 'No approvals'}
        </span>
      </span>
    )
  }

  return (
    <div className="viewsec">
      <div className="frow" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h3>Agents on this Mac</h3>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--mut)' }}>
            The command-line agents a specialist can run on. What each can do decides which work it may take.
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={!linkUp || refreshing}
          onClick={handleRefresh}
        >
          <Icon name="refresh" /> {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="rows" style={{ marginTop: 16 }}>
        {agents.map((a) => {
          const used = specialists.filter((s) => s.agent === a.agent)
          const isReady = a.status.state === 'ready'
          const tone = isReady ? 'good' : 'warn'

          const agentName =
            a.agent === 'claude'
              ? 'Claude Code'
              : a.agent === 'agy'
              ? 'Antigravity'
              : a.agent === 'opencode'
              ? 'opencode'
              : a.agent

          return (
            <div key={a.agent} className="row tm-agent">
              <span className="tm-av">{agentName.slice(0, 1).toUpperCase()}</span>
              <div className="row-main">
                <span className="row-title">
                  {agentName}
                  {a.status.detail && <span className="tm-ver">{a.status.detail}</span>}
                </span>
                {renderCaps(a)}
                <span className="row-sub">
                  Specialists on it: {used.length > 0 ? used.map((s) => s.name).join(', ') : 'None'}
                  {a.agent === 'opencode' && ' · also her brain'}
                </span>
              </div>
              <div className="tm-agside">
                <span className={`pill ${tone}`}>{a.status.state}</span>
              </div>
            </div>
          )
        })}

        {/* Codex placeholder row per plan/spec */}
        <div className="row tm-agent" style={{ opacity: 0.65 }}>
          <span className="tm-av">X</span>
          <div className="row-main">
            <span className="row-title">
              Codex <span className="tm-ver">OpenAI</span>
            </span>
            <span className="row-sub">Not supported yet.</span>
          </div>
          <div className="tm-agside">
            <span className="pill">not supported yet</span>
          </div>
        </div>
      </div>
    </div>
  )
}
