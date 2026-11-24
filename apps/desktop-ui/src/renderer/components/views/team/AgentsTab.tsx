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

  const handleToggleAgent = (agentId: string, enabled: boolean) => {
    // Map brain agent IDs to config keys (config uses 'antigravity', brain uses 'agy')
    const configKeyMap: Record<string, string> = { agy: 'antigravity' };
    const configKey = configKeyMap[agentId] ?? agentId;
    onSend({
      type: 'update_settings',
      settings: {
        agents: {
          [configKey]: { enabled }
        }
      }
    })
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
    if (a.agent === 'codex') {
      return (
        <span className="tm-caps">
          <span className="pill good">Approvals on screen</span>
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
            <br/>Toggle an agent off to disable it everywhere (dispatch, specialists, think).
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
              : a.agent === 'codex'
              ? 'Codex'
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
                  {!a.enabled && <span style={{ color: 'var(--warn)' }}> · DISABLED</span>}
                </span>
              </div>
              <div className="tm-agside">
                <span className={`pill ${tone}`}>{a.status.state}</span>
                <div className="tm-agent-toggle" style={{ marginLeft: 8 }}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={a.enabled}
                    className="switch-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      console.log('[AgentsTab] Toggle clicked:', a.agent, '->', !a.enabled, 'linkUp:', linkUp);
                      if (linkUp) handleToggleAgent(a.agent, !a.enabled);
                    }}
                    disabled={!linkUp}
                  />
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
