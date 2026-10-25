import { useMCPServersStore, type MCPServerInfo } from '../../stores/mcp-servers'
import { useShowcaseStore } from '../../stores/showcase'
import { thinkerStatusCopy, useThinkerStore } from '../../stores/thinker'
import { useAgentsStore, type AgentSettings, type KnownAgent } from '../../stores/agents'
import { Fragment, useEffect, useState } from 'react'
import { useToolsStore, type ToolCallLog } from '../../stores/tools'
import { Icon, Section, Switch } from '../ui'

interface ToolsViewProps {
  /** Send a Background agents change: `{ [agentId]: { enabled?, model? } }`. */
  onUpdateAgents: (agents: Record<string, Partial<AgentSettings>>) => void
  /** Open opencode's own UI in its window. */
  onOpenOpencode: () => void
  /** Antigravity approvals hook: read its status, install, or remove it. */
  onAgyHook: (action: 'get' | 'install' | 'remove') => void
  onReload: () => void
  onRestartServer: (name: string) => void
  onRemoveServer: (name: string) => void
}

function serverTone(status: MCPServerInfo['status']): 'good' | 'warn' | 'bad' | '' {
  if (status === 'connected') return 'good'
  if (status === 'connecting') return 'warn'
  if (status === 'error') return 'bad'
  return ''
}

function callTone(status: ToolCallLog['status']): 'good' | 'warn' | 'bad' {
  if (status === 'pending') return 'warn'
  if (status === 'failed') return 'bad'
  return 'good'
}

/**
 * The thinker: Yuri's own pinned opencode, which she fetches and drives herself.
 *
 * It gets its own section because deep thinking and background agents depend on it:
 * the first start downloads it, and a newer opencode on the user's machine can need a Yuri update.
 */
function Thinker({ onOpen }: { onOpen: () => void }) {
  const status = useThinkerStore((s) => s.status)
  const copy = thinkerStatusCopy(status)

  if (status.state === 'downloading') {
    return (
      <div className="row">
        <div className="row-main">
          <div className="row-title">
            <span className="dotmark" aria-hidden="true" /> {copy}
          </div>
        </div>
      </div>
    )
  }

  if (status.state === 'version_mismatch') {
    return (
      <div className="row" data-tone="warn">
        <div className="row-main">
          <div className="row-title">
            <span className="dotmark warn" aria-hidden="true" /> {copy}
          </div>
        </div>
      </div>
    )
  }

  if (status.state === 'failed') {
    return (
      <div className="row" data-tone="bad">
        <div className="row-main">
          <div className="row-title">
            <span className="dotmark bad" aria-hidden="true" /> opencode failed to start
          </div>
          {status.binary && <div className="row-sub mono">{status.binary}</div>}
          {status.detail && <pre className="code selectable">{status.detail}</pre>}
        </div>
      </div>
    )
  }

  const ready = status.state === 'ready'
  return (
    <div className="row" data-tone={ready ? 'good' : undefined}>
      <div className="row-main">
        <div className="row-title">
          <span className={`dotmark ${ready ? 'good' : ''}`} aria-hidden="true" />
          {' '}opencode {ready ? 'connected' : 'ready to connect'}
        </div>
        <div className="row-sub mono">
          {status.binary ?? "Yuri's own opencode, started when she next needs it"}
        </div>
        <div className="frow">
          <button type="button" className="btn" onClick={onOpen}>
            <Icon name="external" /> Open opencode
          </button>
          <span className="row-sub">Every session she and her background agents run, live. Open any job in a terminal from the dock.</span>
        </div>
      </div>
    </div>
  )
}

/**
 * The model field for an agent that takes one. Local while typing and sent on
 * Enter or blur — sending per keystroke would rewrite config.json and re-brief
 * Yuri for every character. Re-syncs when the daemon's value changes (the
 * other window, or a rejected value being reverted).
 */
function ModelField({ agent, value, onCommit }: { agent: KnownAgent; value: string; onCommit: (m: string) => void }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = () => { if (draft.trim() !== value) onCommit(draft.trim()) }
  return (
    <div className="field" style={{ marginBottom: 0, marginTop: 8 }}>
      <label htmlFor={`agent-model-${agent.id}`}>Model</label>
      <input
        id={`agent-model-${agent.id}`}
        type="text"
        className="mono"
        value={draft}
        placeholder={agent.defaultModel ?? 'default'}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit() } }}
      />
      <span className="fhint">
        Passed as <span className="mono">--model</span>. An alias (sonnet, opus, haiku) or a full model id.
        Empty uses {agent.defaultModel ? <span className="mono">{agent.defaultModel}</span> : 'its default'}.
      </span>
    </div>
  )
}

/**
 * Antigravity's "ask me before it runs commands" hook. Installing edits the user's own
 * ~/.gemini/config/hooks.json, so it is never one click: Install… first lists what will change.
 */
function AgyApprovals({ onAction }: { onAction: ToolsViewProps['onAgyHook'] }) {
  const agyHook = useAgentsStore((s) => s.agyHook)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  // Refresh once on open; the join snapshot already seeded it. Deliberately not keyed on onAction (an inline arrow upstream).
  useEffect(() => { onAction('get') }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // A status that arrives after Confirm means the daemon acted; close the confirm.
  useEffect(() => { setConfirming(false); setBusy(false) }, [agyHook])
  const st = agyHook?.status
  const installed = st === 'installed'
  const label = st === 'installed' ? 'Installed' : st === 'outdated' ? 'Outdated — reinstall to update' : st === 'not_installed' ? 'Not installed' : 'Checking…'
  return (
    <div className="row" style={{ marginLeft: 16 }} data-tone={installed ? 'good' : st === 'outdated' ? 'warn' : undefined}>
      <div className="row-main">
        <div className="row-title">Ask me before Antigravity runs commands</div>
        <div className="row-sub">
          <span className={`dotmark ${installed ? 'good' : ''}`} aria-hidden="true" /> {label}
        </div>
        {confirming && agyHook ? (
          <>
            <ul className="row-sub" style={{ listStyle: 'none', padding: 0, margin: '6px 0' }}>
              {agyHook.summary.map((line) => <li key={line}>{line}</li>)}
            </ul>
            <div className="frow">
              <button type="button" className="btn primary" disabled={busy} onClick={() => { setBusy(true); onAction('install') }}>Confirm</button>
              <button type="button" className="btn" onClick={() => setConfirming(false)}>Cancel</button>
            </div>
          </>
        ) : (
          <div className="frow">
            {st !== 'installed' && agyHook && (
              <button type="button" className="btn" onClick={() => setConfirming(true)}>Install…</button>
            )}
            {st && st !== 'not_installed' && (
              <button type="button" className="btn" onClick={() => onAction('remove')}>Remove</button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Which agents Yuri may hand a long job to. Off means she is told it is
 * unavailable and the daemon refuses it — not just hidden from her.
 */
function BackgroundAgents({ onUpdate, onAgyHook }: { onUpdate: ToolsViewProps['onUpdateAgents']; onAgyHook: ToolsViewProps['onAgyHook'] }) {
  const { known, agents, loaded } = useAgentsStore()
  if (!loaded) return <div className="empty"><b>Waiting for the daemon</b>Her agents appear as soon as it answers.</div>
  const enabledCount = known.filter((a) => agents[a.id]?.enabled).length
  return (
    <div className="rows">
      {known.map((a) => {
        const s = agents[a.id] ?? { enabled: true }
        return (
          <Fragment key={a.id}>
          <div className="row" data-tone={s.enabled ? 'good' : undefined}>
            <div className="row-main">
              <Switch
                id={`agent-${a.id}`}
                title={a.label}
                sub={a.description}
                checked={s.enabled}
                onChange={(enabled) => onUpdate({ [a.id]: { enabled } })}
              />
              {a.takesModel && s.enabled && (
                <ModelField agent={a} value={s.model ?? ''} onCommit={(model) => onUpdate({ [a.id]: { model } })} />
              )}
            </div>
          </div>
          {a.id === 'antigravity' && <AgyApprovals onAction={onAgyHook} />}
          </Fragment>
        )
      })}
      {enabledCount === 0 && (
        <div className="row" data-tone="warn">
          <div className="row-main">
            <div className="row-sub">Every agent is off — she will do long jobs with her other tools, or say she can't.</div>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Her reach: which MCP servers are connected and what they expose, plus every
 * tool call she has made this session with its arguments and outcome.
 */
export default function ToolsView({ onUpdateAgents, onAgyHook, onOpenOpencode, onReload, onRestartServer, onRemoveServer }: ToolsViewProps) {
  const servers = useMCPServersStore((s) => s.servers)
  const logs = useToolsStore((s) => s.logs)
  const clearLogs = useToolsStore((s) => s.clearLogs)

  const toolCount = servers.reduce((n, s) => n + s.tools.length, 0)
  const openShowcase = useShowcaseStore((s) => s.openShowcase)

  return (
    <>
      <header className="viewhead">
        <h2 className="viewtitle">Tools</h2>
        <p className="viewsub">What she can reach, and what she has actually reached for.</p>
      </header>

      <Section
        title="Showcase & Visual Media"
        note="Preview how Yuri presents files, images, PDFs, and interactive data tables on your screen."
      >
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            onClick={() =>
              openShowcase(
                'Quarterly Growth Data',
                `Quarter,New Users,Revenue ($),Churn (%)\nQ1 2026,1250,45000,4.2\nQ2 2026,1820,68000,3.8\nQ3 2026,2410,95000,3.1\nQ4 2026,3100,128000,2.5`,
                'data'
              )
            }
          >
            Test Data Table & Charts
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              openShowcase(
                'Sample Showcase Image',
                'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=1200',
                'image'
              )
            }
          >
            Test Image Viewer
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              openShowcase(
                'Sample PDF Document',
                'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
                'pdf'
              )
            }
          >
            Test PDF Viewer
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              openShowcase(
                'Yuri Showcase Guide',
                `# Yuri Showcase System\n\nYuri can now present:\n- **PDF Documents** with embedded multi-page viewer.\n- **High-res Images** with zoom & pan.\n- **Data Tables** with search, sorting, and instant visual charts!\n\n### Window Controls\n- Click **⊞ (Dock)** in the top right to dock this view beside Yuri so her avatar and voice remain active!\n- Click **_ (Minimize)** to collapse it into a chip in the corner.\n- Click **✕** to close.`,
                'markdown'
              )
            }
          >
            Test Markdown Document
          </button>
        </div>
      </Section>

      <Section
        title="Thinker"
        note="Deep reasoning and background agents run in opencode, on your machine."
      >
        <Thinker onOpen={onOpenOpencode} />
      </Section>

      <Section
        title="Background agents"
        note="Who she may hand a long job to. She only uses the ones switched on, and is told the moment you change this."
      >
        <BackgroundAgents onUpdate={onUpdateAgents} onAgyHook={onAgyHook} />
      </Section>

      <Section
        title="Connected servers"
        count={servers.length > 0 ? `${servers.length} · ${toolCount} tools` : undefined}
        note="Add and configure servers in Settings. Reload picks up changes made to the config file directly."
      >
        <div className="frow" style={{ marginTop: 0, marginBottom: 10 }}>
          <button type="button" className="btn" onClick={onReload}>
            <Icon name="refresh" /> Reload from config
          </button>
        </div>

        {servers.length === 0 ? (
          <div className="empty">
            <b>No servers connected</b>
            Connect one in Settings to give her access to tools beyond her built-ins.
          </div>
        ) : (
          <div className="rows">
            {servers.map((sv) => (
              <div key={sv.name} className="row" data-tone={serverTone(sv.status) || undefined}>
                <div className="row-main">
                  <div className="row-title">
                    <span className={`dotmark ${serverTone(sv.status)}`} aria-hidden="true" />
                    {' '}{sv.name}
                    {' '}<span className="pill">{sv.transport}</span>
                  </div>
                  <div className="row-sub">
                    {sv.tools.length > 0
                      ? `${sv.tools.length} tool${sv.tools.length === 1 ? '' : 's'}: ${sv.tools.map((t) => t.name).join(', ')}`
                      : sv.status === 'error'
                        ? sv.error || 'Failed to connect'
                        : sv.status === 'connected' ? 'No tools exposed' : sv.status}
                  </div>
                </div>
                <div className="row-actions">
                  <button
                    type="button" className="iconbtn" onClick={() => onRestartServer(sv.name)}
                    aria-label={`Restart ${sv.name}`} title="Restart"
                  >
                    <Icon name="refresh" size={13} />
                  </button>
                  <button
                    type="button" className="iconbtn danger" onClick={() => onRemoveServer(sv.name)}
                    aria-label={`Remove ${sv.name}`} title="Remove"
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Calls this session" count={logs.length > 0 ? `${logs.length}` : undefined}>
        {logs.length > 0 && (
          <div className="frow" style={{ marginTop: 0, marginBottom: 10 }}>
            <button type="button" className="btn danger" onClick={clearLogs}>Clear</button>
          </div>
        )}
        {logs.length === 0 ? (
          <div className="empty">
            <b>Nothing called yet</b>
            Ask her to look something up, or to do something on your Mac.
          </div>
        ) : (
          <div className="rows">
            {logs.map((l) => (
              <div key={l.id} className="row tight" data-tone={callTone(l.status)}>
                <div className="row-main">
                  <div className="row-title">
                    {l.name}
                    {' '}<span className={`pill ${callTone(l.status)}`}>{l.status}</span>
                  </div>
                  {Object.keys(l.args).length > 0 && (
                    <pre className="code selectable">{JSON.stringify(l.args, null, 2)}</pre>
                  )}
                </div>
                <span className="row-time">
                  {new Date(l.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  )
}
