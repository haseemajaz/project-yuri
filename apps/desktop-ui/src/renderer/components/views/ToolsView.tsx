import { useMCPServersStore, type MCPServerInfo } from '../../stores/mcp-servers'
import { useThinkerStore } from '../../stores/thinker'
import { useToolsStore, type ToolCallLog } from '../../stores/tools'
import { Icon, Section } from '../ui'

interface ToolsViewProps {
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
 * The thinker: the user's own opencode CLI, which Yuri drives through its SDK.
 *
 * It gets its own section because it is the one dependency the user has to
 * install themselves, and until they do, `think` and background agents silently
 * do nothing useful. When it is missing this is a prompt, not an error report.
 */
function Thinker() {
  const status = useThinkerStore((s) => s.status)

  if (status.state === 'not-installed') {
    return (
      <div className="row" data-tone="warn">
        <div className="row-main">
          <div className="row-title">opencode isn't installed</div>
          <div className="row-sub">
            Yuri drives your own opencode CLI for deep thinking and background agents, so your
            providers, models and MCP config all apply. She never installs it for you.
            Once it's on your machine she picks it up — no restart.
          </div>
          <div className="frow">
            <button
              type="button"
              className="btn primary"
              onClick={() => window.open(status.installUrl, '_blank')}
            >
              <Icon name="external" /> Get opencode
            </button>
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
          {status.binary ?? 'found on PATH when she next needs it'}
        </div>
      </div>
    </div>
  )
}

/**
 * Her reach: which MCP servers are connected and what they expose, plus every
 * tool call she has made this session with its arguments and outcome.
 */
export default function ToolsView({ onReload, onRestartServer, onRemoveServer }: ToolsViewProps) {
  const servers = useMCPServersStore((s) => s.servers)
  const logs = useToolsStore((s) => s.logs)
  const clearLogs = useToolsStore((s) => s.clearLogs)

  const toolCount = servers.reduce((n, s) => n + s.tools.length, 0)

  return (
    <>
      <h2 className="viewtitle">Tools</h2>
      <p className="viewsub">What she can reach, and what she has actually reached for.</p>

      <Section
        title="Thinker"
        note="Deep reasoning and background agents run in opencode, on your machine."
      >
        <Thinker />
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
