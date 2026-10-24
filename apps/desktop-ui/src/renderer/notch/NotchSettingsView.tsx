import { useEffect, useRef, useState } from 'react'
import { HOLD_SECONDS_MAX, HOLD_SECONDS_MIN, type AlertStyle, type NotchSettings } from '@yuri/agent-watch'
import { Switch } from '../components/ui'
import type { NotchHost, WatchAgentId } from './host'
import { installConfirmModel } from './session-panel'
import { itermStatusText, reachLine } from './session-view'
import { UsageStrip } from './NotchRecent'

const ALERTS: Array<{ id: AlertStyle; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: 'banner', label: 'Banner' },
  { id: 'card', label: 'Card until handled' },
]

export function AlertPicker({ value, onChange }: { value: AlertStyle; onChange(a: AlertStyle): void }) {
  return (
    <div className="seg" role="group" aria-label="Alerts">
      {ALERTS.map((a) => (
        <button key={a.id} type="button" aria-pressed={value === a.id} onClick={() => onChange(a.id)}>{a.label}</button>
      ))}
    </div>
  )
}

/** An Electron accelerator, saved on Enter or blur; a clash keeps the old one and says so. */
export function ShortcutField({ host }: { host: NotchHost }) {
  const [draft, setDraft] = useState(host.settings.shortcut)
  const [error, setError] = useState<string | null>(host.shortcutProblem)
  useEffect(() => setDraft(host.settings.shortcut), [host.settings.shortcut])
  useEffect(() => setError(host.shortcutProblem), [host.shortcutProblem])

  const save = async () => {
    const next = draft.trim()
    if (!next || next === host.settings.shortcut) { setDraft(host.settings.shortcut); return }
    const r = await host.setSettings({ shortcut: next })
    setError(r.shortcutError ?? null)
  }
  return (
    <div className="notch-shortcut">
      <input
        className="finput"
        value={draft}
        aria-label="Shortcut to open the notch"
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => { if (e.key === 'Enter') void save() }}
      />
      {error && <p className="notch-error">{error}</p>}
    </div>
  )
}

const AGENT_ROWS: Array<{ id: WatchAgentId; label: string; letter: string }> = [
  { id: 'claude', label: 'Claude Code', letter: 'C' },
  { id: 'opencode', label: 'OpenCode', letter: 'O' },
  { id: 'antigravity', label: 'Antigravity', letter: 'A' },
  { id: 'hermes', label: 'Hermes', letter: 'H' },
]

const INSTALL_LABEL = {
  installed: '● installed', outdated: '● needs an update', not_installed: '○ not installed',
  'built-in': '● built in', not_running: '○ not running', unsupported: '● partly supported',
} as const
/** Watched with nothing to install (OpenCode v2 reads the user's own service). */
const BUILT_IN: ReadonlySet<string> = new Set(['built-in', 'not_running', 'unsupported'])

/** One agent: detected/installed state, Install…/Remove, and the watch switch. */
function AgentRow({ host, agent, confirming, onConfirm, onCancel, onAskInstall }: {
  host: NotchHost
  agent: (typeof AGENT_ROWS)[number]
  confirming: boolean
  onConfirm(): void
  onCancel(): void
  onAskInstall(enableAfter: boolean): void
}) {
  const agents = host.agents!
  const st = agents.status?.[agent.id]
  const builtIn = !!st && BUILT_IN.has(st.installed)
  const installed = st?.installed === 'installed' || builtIn
  const on = host.settings.watch[agent.id]
  const plan = agents.plan(agent.id)
  const setWatch = (v: boolean) => { void host.setSettings({ watch: { ...host.settings.watch, [agent.id]: v } }) }
  return (
    <div className="notch-agentrow">
      <div className="notch-opt">
        <span className={`notch-agent ${agent.id}`}>{agent.letter}</span>
        <div className="notch-opt-main">
          <div>{agent.label} <span className={`notch-inst ${installed ? 'on' : ''}`}>{st ? INSTALL_LABEL[st.installed] : 'checking…'}</span></div>
          <div className="notch-opt-sub">{st ? (st.detected ? `Found${st.version ? ` ${st.version}` : ''}` : 'Not found on this Mac') : ' '}{st?.note ? ` · ${st.note}` : ''}</div>
        </div>
        {builtIn
          ? st?.oldPlugin && <button type="button" className="notch-btn" onClick={() => onAskInstall(false)}>Remove old plugin…</button>
          : installed
          ? <button type="button" className="notch-btn" onClick={() => agents.remove(agent.id)}>Remove</button>
          : <button type="button" className="notch-btn" onClick={() => onAskInstall(false)}>{st?.installed === 'outdated' ? 'Update…' : 'Install…'}</button>}
        <button
          type="button" role="switch" className="notch-tg" aria-checked={on} aria-label={`Watch ${agent.label}`}
          onClick={() => (!on && !installed ? onAskInstall(true) : setWatch(!on))}
        />
      </div>
      {st?.capabilities?.reachYuri && (agent.id === 'claude' || agent.id === 'opencode') && <ReachRow host={host} agent={agent} />}
      {confirming && (
        <div className="notch-confirm" role="group" aria-label={`Install for ${agent.label}`}>
          <div>{installConfirmModel(plan).heading}</div>
          <ul>{installConfirmModel(plan).lines.map((l, i) => <li key={`${i}-${l}`}>{l}</li>)}</ul>
          <div className="notch-card-btns">
            <button type="button" className="notch-btn pri" disabled={!installConfirmModel(plan).canInstall} onClick={onConfirm}>{builtIn ? 'Remove' : 'Install'}</button>
            <button type="button" className="notch-btn" onClick={onCancel}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

/** "Reach Yuri": lets the user's own agent talk to Yuri (her connected tools, questions). Separate from the hooks. */
function ReachRow({ host, agent }: { host: NotchHost; agent: (typeof AGENT_ROWS)[number] }) {
  const reach = host.agents!.reach
  const st = host.agents!.status?.[agent.id]
  const installed = st?.reachYuri === 'installed'
  const [asking, setAsking] = useState(false)
  const plan = reach.plan(agent.id)
  return (
    <div className="notch-sv-reach">
      <div className="notch-opt">
        <div className="notch-opt-main">
          <div>Reach Yuri</div>
          <div className="notch-opt-sub">{reachLine(agent.id, st?.reachYuri, reach.lastResult)}</div>
        </div>
        {installed
          ? <button type="button" className="notch-btn" onClick={() => reach.remove(agent.id)}>Remove</button>
          : <button type="button" className="notch-btn" onClick={() => { reach.requestPlan(agent.id); setAsking(true) }}>{st?.reachYuri === 'outdated' ? 'Update…' : 'Install…'}</button>}
      </div>
      {asking && !installed && (
        <div className="notch-confirm" role="group" aria-label={`Reach Yuri for ${agent.label}`}>
          {plan === null ? <div>This can’t be set up right now.</div> : (
            <>
              <div>{plan ? 'This will change:' : 'Working out what this changes…'}</div>
              <ul>{(plan?.summary ?? []).map((l) => <li key={l}>{l}</li>)}</ul>
            </>
          )}
          <div className="notch-card-btns">
            <button type="button" className="notch-btn pri" disabled={!plan} onClick={() => { reach.install(agent.id); setAsking(false) }}>Install</button>
            <button type="button" className="notch-btn" onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

function WatchSection({ host }: { host: NotchHost }) {
  const agents = host.agents!
  const s = host.settings
  const [confirming, setConfirming] = useState<{ agent: WatchAgentId; enableAfter: boolean } | null>(null)
  // The voice owner may have changed elsewhere; ask when this view opens.
  // Through a ref so a host that rebuilds `agents` can never re-fire this.
  const refreshRef = useRef(agents.refresh)
  refreshRef.current = agents.refresh
  useEffect(() => { if (host.link === 'up') refreshRef.current() }, [host.link])
  const [hold, setHold] = useState(String(s.holdSeconds))
  useEffect(() => setHold(String(s.holdSeconds)), [s.holdSeconds])
  const saveHold = () => {
    const n = Math.round(Number(hold))
    if (!Number.isFinite(n) || hold.trim() === '') { setHold(String(s.holdSeconds)); return }
    const v = Math.min(HOLD_SECONDS_MAX, Math.max(HOLD_SECONDS_MIN, n))
    setHold(String(v))
    if (v !== s.holdSeconds) void host.setSettings({ holdSeconds: v })
  }
  const people = agents.owner?.people ?? []
  return (
    <>
      <div className="notch-sec">Watch my own sessions</div>
      {AGENT_ROWS.map((a) => (
        <AgentRow
          key={a.id} host={host} agent={a}
          confirming={confirming?.agent === a.id}
          onAskInstall={(enableAfter) => { agents.requestPlan(a.id); setConfirming({ agent: a.id, enableAfter }) }}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            agents.install(a.id)
            if (confirming?.enableAfter) void host.setSettings({ watch: { ...s.watch, [a.id]: true } })
            setConfirming(null)
          }}
        />
      ))}
      <Switch id="notch-type" title="Type into iTerm2 sessions"
        sub={`Lets Yuri send your messages to your agents and start or hand off sessions in iTerm2, after you confirm each one. ${itermStatusText(agents.iterm)}`}
        checked={s.typeIntoITerm} onChange={(v) => { void host.setSettings({ typeIntoITerm: v }) }} />
      <div className="notch-opt">
        <div><div>Hold time</div><div className="notch-opt-sub">How long a prompt waits for the notch before the terminal asks ({HOLD_SECONDS_MIN}–{HOLD_SECONDS_MAX} s)</div></div>
        <input
          className="finput notch-num" type="number" min={HOLD_SECONDS_MIN} max={HOLD_SECONDS_MAX} value={hold} aria-label="Hold time in seconds"
          onChange={(e) => setHold(e.target.value)} onBlur={saveHold} onKeyDown={(e) => { if (e.key === 'Enter') saveHold() }}
        />
      </div>
      <Switch id="notch-voice" title="Answer approvals by voice" sub={'Say "approve" or "deny" — only in your voice, never "always"'}
        checked={s.voiceApprovals} onChange={(v) => { void host.setSettings({ voiceApprovals: v }) }} />
      <div className="notch-opt">
        <div><div>This is me</div><div className="notch-opt-sub">Whose voice may answer approvals</div></div>
        <select
          className="finput" aria-label="Which person is you" value={agents.owner?.ownerId ?? ''}
          onChange={(e) => agents.setOwner(e.target.value === '' ? null : e.target.value)}
        >
          <option value="">Not set</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
        </select>
      </div>
    </>
  )
}

/** The notch's own settings. */
export function NotchSettingsView({ host }: { host: NotchHost }) {
  const s = host.settings
  const set = (patch: Partial<NotchSettings>) => { void host.setSettings(patch) }
  return (
    <div className="notch-settings">
      <div className="notch-sec">Yuri</div>
      <Switch id="notch-enabled" title="Live in the notch" sub="Replaces the menu-bar tray. Turning it off brings the tray back."
        checked={s.enabled} onChange={(v) => set({ enabled: v })} />
      <Switch id="notch-jobs" title="Show Yuri's jobs and routines" sub="Her opencode, Claude Code and Antigravity runs, and the tasks she is running"
        checked={s.showYuriJobs} onChange={(v) => set({ showYuriJobs: v })} />

      {host.usage && (<>
        <div className="notch-sec">Usage</div>
        <UsageStrip host={host} sessions={host.sessions} />
      </>)}

      {host.agents && <WatchSection host={host} />}

      <div className="notch-sec">Behaviour</div>
      <div className="notch-opt">
        <div><div>Alerts</div><div className="notch-opt-sub">When something needs you or finishes</div></div>
        <AlertPicker value={s.alerts} onChange={(a) => set({ alerts: a })} />
      </div>
      <div className="notch-opt">
        <div><div>Shortcut to open</div><div className="notch-opt-sub">Inside the notch: ↑↓ ↩ Esc</div></div>
        <ShortcutField host={host} />
      </div>
      <Switch id="notch-pill" title="On screens without a notch" sub="Draw one at the top centre of the screen"
        checked={s.pillWithoutNotch} onChange={(v) => set({ pillWithoutNotch: v })} />
      <Switch id="notch-fullscreen" title="Show over full-screen apps"
        checked={s.showOverFullScreen} onChange={(v) => set({ showOverFullScreen: v })} />
    </div>
  )
}
