import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { NotchSession } from '@yuri/agent-watch'
import type { AgentAction, NotchHost, NotchHostActions, PendingAction, RecentSession, WatchAgentId } from './host'
import { filesTouched, sessionHistory } from './session-files'
import { AGENT_LABEL, relativeTime } from './recent'
import {
  actionTarget, changeEntries, knownFolders, newSessionAgents, NO_OWNERSHIP, observePending, observeResult, ownedPending, proposeOwned, stripsFor, visibleResult,
  voicePending, transcriptPollPlan, activityLine, nearBottom, sendConfirmed, SENT_WAIT_MS, type Ownership,
} from './session-view'
import { confirmStripText, refusalModel, sessionPanelModel } from './session-panel'

export const POLL_MS = 2000
type ActionResultRef = NonNullable<NotchHostActions['lastResult']> | null
const NAME: Record<string, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes', yuri: 'Yuri' }
export const CONSENT_LINE = 'Turn on “Type into iTerm2 sessions” in settings to send or start sessions.'

/** What this window has proposed. Side effects only ever come from a click in this window. */
export function useOwnedActions(actions: NotchHostActions | undefined) {
  const [own, setOwn] = useState<Ownership>(NO_OWNERSHIP)
  const ref = useRef(actions)
  ref.current = actions
  const pending = actions?.pendingActions
  const last = actions?.lastResult ?? null
  useEffect(() => { if (pending) setOwn((o) => observePending(o, pending)) }, [pending])
  // The asker-only answer carries the pending id; that is the only way an id becomes ours.
  useEffect(() => { setOwn((o) => observeResult(o, last)) }, [last])
  const propose = useCallback((a: AgentAction) => {
    setOwn((o) => proposeOwned(o))
    ref.current?.proposeAction(a)
  }, [])
  const dismissResult = useCallback(() => setOwn((o) => (o.expectResult ? { ...o, expectResult: false } : o)), [])
  const owned = actions ? ownedPending(own, actions.pendingActions) : []
  const resultFor = (paneKey: string | null) => (actions ? visibleResult(own, actions.lastResult, paneKey) : null)
  return { owned, resultFor, propose, dismissResult }
}
export type OwnedActions = ReturnType<typeof useOwnedActions>

export function ConfirmStrip({ p, sessions, actions, onEdit }: {
  p: PendingAction; sessions: NotchSession[]; actions: NotchHostActions; onEdit?(text: string): void
}) {
  const t = confirmStripText(p, sessions)
  // A voice strip appears unasked in every window: it must not grab the keyboard (a stray Enter would confirm).
  const voice = p.origin === 'voice'
  return (
    <div className="notch-sv-strip" role="group" aria-label="Confirm">
      <div className="notch-sv-strip-title">{t.title}</div>
      {t.body && <pre className="notch-sv-strip-body">{t.body}</pre>}
      <div className="notch-card-btns">
        <button type="button" autoFocus={!voice} className="notch-btn pri" onClick={() => actions.confirmAction(p.id)}>{t.confirmLabel}{!voice && <span className="notch-key">↵</span>}</button>
        {t.canEdit && (
          <button type="button" className="notch-btn" onClick={() => {
            actions.cancelAction(p.id)
            if (p.action.type === 'send') onEdit?.(p.text ?? p.action.text)
          }}>Edit</button>
        )}
        <button type="button" className="notch-btn" onClick={() => actions.cancelAction(p.id)}>Cancel</button>
      </div>
    </div>
  )
}

export function Refusal({ own, paneKey }: { own: OwnedActions; paneKey: string | null }) {
  const result = own.resultFor(paneKey)
  const r = refusalModel(result)
  if (!r) return null
  const a = result?.action
  return (
    <div className="notch-sv-refusal" role="alert">
      <span>{r.message}</span>
      {r.sendAnyway && a?.type === 'send' && (
        <button type="button" className="notch-btn" onClick={() => own.propose({ ...a, anyway: true })}>Send anyway</button>
      )}
      <button type="button" className="notch-sv-x" aria-label="Dismiss" onClick={own.dismissResult}>×</button>
    </div>
  )
}

export function Transcript({ entries }: { entries: NonNullable<NotchHostActions['transcripts'][string]> | undefined }) {
  if (!entries) return <p className="notch-empty">Loading the conversation…</p>
  if (entries.length === 0) return <p className="notch-empty">Nothing to show yet.</p>
  return (
    <div className="notch-sv-log">
      {entries.map((e, i) => (
        <div key={i} className={`notch-sv-msg notch-sv-${e.role}`}>
          <span className="notch-sv-role">{e.role === 'tool' ? (e.tool ?? 'tool') : e.role === 'user' ? 'You' : 'Agent'}</span>
          <span className="notch-sv-text">{e.text}</span>
        </div>
      ))}
    </div>
  )
}

function Changes({ entries, file, onClear }: { entries: NonNullable<NotchHostActions['transcripts'][string]> | undefined; file?: string | null; onClear?(): void }) {
  const ch = changeEntries(entries ?? []).filter((c) => !file || c.file === file)
  if (ch.length === 0) return <p className="notch-empty">No file changes in this session.</p>
  return (
    <div className="notch-sv-log">
      {file && (
        <div className="notch-sv-filter">
          <span className="notch-sv-file">{file}</span>
          <button type="button" className="notch-sv-x" aria-label="Show all changes" onClick={onClear}>×</button>
        </div>
      )}
      {ch.map((c, i) => (
        <div key={i} className="notch-sv-change">
          <div className="notch-sv-file">{c.file}</div>
          <pre className="notch-sv-diff">{c.lines.map((l, j) => (
            <span key={j} className={`notch-sv-ln notch-sv-ln-${l.sign === '-' ? 'del' : l.sign === '+' ? 'add' : 'more'}`}>{l.sign} {l.text}{'\n'}</span>
          ))}</pre>
        </div>
      ))}
    </div>
  )
}

const baseName = (f: string) => f.split('/').filter(Boolean).pop() ?? f
const dirName = (f: string) => { const i = f.lastIndexOf('/'); return i > 0 ? f.slice(0, i) : '' }

function FilesTab({ entries, onPick }: { entries: NonNullable<NotchHostActions['transcripts'][string]> | undefined; onPick(file: string): void }) {
  const files = filesTouched(entries ?? [])
  if (files.length === 0) return <p className="notch-empty">No files changed in this session.</p>
  return (
    <div className="notch-sv-log">
      {files.map((f) => (
        <button key={f.file} type="button" className="notch-row notch-sv-filerow" title={f.file} onClick={() => onPick(f.file)}>
          <div className="notch-row-main">
            <div className="notch-row-l1"><span className="notch-row-name">{baseName(f.file)}</span></div>
            <div className="notch-row-l2">{dirName(f.file)}</div>
          </div>
          <div className="notch-row-meta">{f.changes === 1 ? '1 change' : `${f.changes} changes`}</div>
        </button>
      ))}
    </div>
  )
}

const pastKey = (r: Pick<RecentSession, 'agent' | 'sessionId'>) => `${r.agent}:${r.sessionId}`

function HistoryTab({ rows, canResume, onResume }: { rows: RecentSession[]; canResume: boolean; onResume(r: RecentSession & { cwd: string }): void }) {
  if (rows.length === 0) return <p className="notch-empty">No other sessions in this folder in the last 30 days.</p>
  const now = Date.now()
  return (
    <div className="notch-sv-log">
      {rows.map((r) => (
        <div key={pastKey(r)} className="notch-row">
          <span className={`notch-agent ${r.agent}`}>{(AGENT_LABEL[r.agent] ?? r.agent)[0]}</span>
          <div className="notch-row-main">
            <div className="notch-row-l1"><span className="notch-row-name">{r.title}</span></div>
            <div className="notch-row-l2">{[AGENT_LABEL[r.agent], relativeTime(r.updatedAt, now)].filter(Boolean).join(' · ')}</div>
          </div>
          <button type="button" className="notch-btn" disabled={!canResume || !r.cwd} onClick={() => r.cwd && onResume({ ...r, cwd: r.cwd })}>Resume…</button>
        </div>
      ))}
    </div>
  )
}

/** The right pane for one of the user's own sessions. */
export function SessionPane({ host, session, own }: { host: NotchHost; session: NotchSession; own: OwnedActions }) {
  const actions = host.actions!
  const model = sessionPanelModel(session, host.agents?.status ?? null, host.settings)
  const [tab, setTab] = useState<'transcript' | 'changes' | 'files' | 'history'>('transcript')
  const [file, setFile] = useState<string | null>(null)
  const [histKey, setHistKey] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [menu, setMenu] = useState(false)
  const entries = actions.transcripts[session.id]
  const requestTranscript = actions.requestTranscript
  const link = host.link
  // Keep the transcript live: re-ask every POLL_MS while the agent works or asks, once more when it stops.
  const prevState = useRef<NotchSession['state'] | undefined>(undefined)
  const state = session.state
  const sessionId = session.id
  useEffect(() => {
    const plan = transcriptPollPlan(prevState.current, state)
    prevState.current = state
    if (link !== 'up') return
    if (plan.refreshNow) requestTranscript(sessionId)
    if (!plan.poll) return
    const t = setInterval(() => requestTranscript(sessionId), POLL_MS)
    return () => clearInterval(t)
  }, [state, sessionId, link, requestTranscript])
  // This window's send went out: ask now, and say we are waiting until the agent shows as working.
  const result = own.resultFor(session.id)
  const pendingIds = actions.pendingActions.map((p) => p.id)
  const handled = useRef<ActionResultRef>(null)
  const [sentAt, setSentAt] = useState<number | undefined>(undefined)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!result || handled.current === result || !sendConfirmed(result, pendingIds)) return
    handled.current = result
    const t = Date.now()
    setSentAt(t); setNow(t)
    requestTranscript(sessionId)
  })
  useEffect(() => {
    if (sentAt === undefined) return
    const t = setTimeout(() => setNow(Date.now()), SENT_WAIT_MS + 50)
    return () => clearTimeout(t)
  }, [sentAt])
  const activity = activityLine(session, sentAt, Math.max(now, sentAt ?? 0))
  // Stick to the newest entry unless the user scrolled up.
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (tab === 'transcript' && el && stick.current) el.scrollTop = el.scrollHeight
  }, [entries, tab, activity?.text])
  const requestRecent = actions.requestRecent
  const up = host.link === 'up'
  useEffect(() => { if (tab === 'history' && up) requestRecent() }, [tab, up, requestRecent])
  const history = sessionHistory(actions.recent, session)
  const histKeys = new Set(history.map(pastKey))
  const consent = host.settings.typeIntoITerm === true
  const strips = [
    ...stripsFor(own.owned, session.id),
    ...own.owned.filter((p) => { const t = actionTarget(p.action); return t !== null && histKeys.has(t) }),
  ]
  const sendStrip = strips.find((p) => p.action.type === 'send')
  const canSend = text.trim() !== '' && host.link === 'up'
  const submit = () => { if (canSend) own.propose({ type: 'send', sessionKey: session.id, text }) }
  const agentName = NAME[session.agent] ?? session.agent

  return (
    <div className="notch-sv-pane">
      <div className="notch-sv-head">
        <div className="notch-sv-title">
          <i className={`notch-dot notch-dot-${session.pending.length ? 'asks' : session.state}`} />
          <b>{session.name}</b>
        </div>
        <div className="notch-sv-sub">{[agentName, model.where, session.model, session.state].filter(Boolean).join(' · ')}</div>
        <div className="notch-sv-acts">
          {model.focus && <button type="button" className="notch-btn" onClick={() => actions.focus(session.id)}>Open in iTerm ↗</button>}
          {model.resume && (
            <button type="button" className="notch-btn" disabled={!up || strips.length > 0} title="Resume this session in a new iTerm2 tab"
              onClick={() => own.propose({ type: 'resume', sessionKey: session.id })}>Resume…</button>
          )}
          {model.handoffAgents.length > 0 && (
            <div className="notch-sv-menu">
              <button type="button" className="notch-btn" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>Hand off to… ▾</button>
              {menu && (
                <div className="notch-sv-menulist" role="menu">
                  {model.handoffAgents.map((a: WatchAgentId) => (
                    <button key={a} type="button" role="menuitem" className="notch-btn"
                      onClick={() => { setMenu(false); own.propose({ type: 'handoff', fromKey: session.id, toAgent: a, ...(session.cwd ? { cwd: session.cwd } : {}) }) }}>
                      {NAME[a] ?? a}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="notch-sv-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'transcript'} onClick={() => setTab('transcript')}>Transcript</button>
        <button type="button" role="tab" aria-selected={tab === 'changes'} onClick={() => { setFile(null); setTab('changes') }}>Changes</button>
        <button type="button" role="tab" aria-selected={tab === 'files'} onClick={() => setTab('files')}>Files</button>
        <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>History</button>
      </div>
      <div className="notch-sv-scroll" ref={scrollRef} onScroll={(e) => { stick.current = nearBottom(e.currentTarget) }}>
        {tab === 'transcript' && <Transcript entries={entries} />}
        {tab === 'changes' && <Changes entries={entries} file={file} onClear={() => setFile(null)} />}
        {tab === 'files' && <FilesTab entries={entries} onPick={(f) => { setFile(f); setTab('changes') }} />}
        {tab === 'history' && (
          <HistoryTab rows={history} canResume={consent && up && strips.length === 0}
            onResume={(r) => { setHistKey(pastKey(r)); own.propose({ type: 'resume', past: { agent: r.agent, sessionId: r.sessionId, cwd: r.cwd } }) }} />
        )}
      </div>
      <div className="notch-sv-foot">
        {strips.filter((p) => p !== sendStrip).map((p) => <ConfirmStrip key={p.id} p={p} sessions={host.sessions} actions={actions} />)}
        {sendStrip && <ConfirmStrip p={sendStrip} sessions={host.sessions} actions={actions} onEdit={setText} />}
        <Refusal own={own} paneKey={session.id} />
        {histKey && <Refusal own={own} paneKey={histKey} />}
        {tab === 'history' && !consent && <p className="notch-sv-note">{CONSENT_LINE}</p>}
        {model.consentNeeded && <p className="notch-sv-note">{CONSENT_LINE}</p>}
        {activity && (
          <div className={`notch-sv-activity${activity.busy ? ' busy' : ''}`} role="status" aria-live="polite">
            {activity.busy && <i className="notch-sv-pulse" aria-hidden="true" />}
            <span>{activity.busy ? activity.text.replace(/…$/, '') : activity.text}</span>{activity.busy && <span className="notch-sv-dots" aria-hidden="true"><b>.</b><b>.</b><b>.</b></span>}
          </div>
        )}
        {model.composer && !sendStrip && (
          <div className="notch-sv-compose">
            <input
              className="finput" value={text} placeholder={`Message ${agentName}…`} aria-label={`Message ${agentName}`}
              onChange={(e) => { setText(e.target.value); own.dismissResult() }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit() } }}
            />
            <button type="button" className="notch-btn pri" disabled={!canSend} onClick={submit}>Send</button>
          </div>
        )}
      </div>
    </div>
  )
}

/** The right pane for "＋ New session…". */
export function NewSessionPane({ host, own, onClose }: { host: NotchHost; own: OwnedActions; onClose(): void }) {
  const actions = host.actions!
  const agents = newSessionAgents(host.agents?.status ?? null)
  const folders = knownFolders(host.sessions)
  const [agent, setAgent] = useState<WatchAgentId | null>(null)
  const [cwd, setCwd] = useState('')
  const chosen = agent ?? agents[0] ?? null
  const valid = cwd.startsWith('/') && !/[\r\n\0]/.test(cwd)
  const strips = stripsFor(own.owned, null)
  const consent = host.settings.typeIntoITerm === true
  return (
    <div className="notch-sv-pane">
      <div className="notch-sv-head">
        <div className="notch-sv-title"><b>New session</b></div>
        <div className="notch-sv-acts"><button type="button" className="notch-btn" onClick={onClose}>Close</button></div>
      </div>
      <div className="notch-sv-scroll">
        {!consent ? <p className="notch-sv-note">{CONSENT_LINE}</p> : agents.length === 0 ? (
          <p className="notch-empty">No agent that can start a session was found on this Mac.</p>
        ) : (
          <>
            <div className="notch-sec">Agent</div>
            <div className="notch-card-btns">
              {agents.map((a) => <button key={a} type="button" className="notch-btn" aria-pressed={chosen === a} onClick={() => setAgent(a)}>{NAME[a]}</button>)}
            </div>
            <div className="notch-sec">Folder</div>
            <div className="notch-card-btns">
              {folders.map((f) => <button key={f} type="button" className="notch-btn" aria-pressed={cwd === f} title={f} onClick={() => setCwd(f)}>{f.split('/').filter(Boolean).pop() ?? f}</button>)}
            </div>
            <input
              className="finput notch-sv-path" value={cwd} placeholder="/absolute/path/to/folder" aria-label="Folder" spellCheck={false}
              onChange={(e) => { setCwd(e.target.value); own.dismissResult() }}
            />
          </>
        )}
      </div>
      <div className="notch-sv-foot">
        {strips.map((p) => <ConfirmStrip key={p.id} p={p} sessions={host.sessions} actions={actions} />)}
        <Refusal own={own} paneKey={null} />
        {consent && strips.length === 0 && (
          <div className="notch-card-btns">
            <button type="button" className="notch-btn pri" disabled={!chosen || !valid || host.link !== 'up'}
              onClick={() => chosen && own.propose({ type: 'start', agent: chosen, cwd })}>Start…</button>
          </div>
        )}
      </div>
    </div>
  )
}

/** Strips for actions proposed by voice: owned by no window, so shown in every one (spec §6.1). */
export function VoiceStrips({ host }: { host: NotchHost }) {
  const actions = host.actions
  if (!actions) return null
  const list = voicePending(actions.pendingActions)
  if (list.length === 0) return null
  return <div className="notch-sv-voice">{list.map((p) => <ConfirmStrip key={p.id} p={p} sessions={host.sessions} actions={actions} />)}</div>
}

/** A card per question an agent put to the user through Yuri. */
export function AskCards({ actions }: { actions: NotchHostActions }) {
  return <>{actions.asks.map((a) => <AskCard key={a.id} ask={a} actions={actions} />)}</>
}

function AskCard({ ask, actions }: { ask: NotchHostActions['asks'][number]; actions: NotchHostActions }) {
  const [text, setText] = useState('')
  const [sent, setSent] = useState(false)
  const send = () => { if (text.trim() && !sent) { setSent(true); actions.replyAsk(ask.id, text.trim()) } }
  return (
    <div className="notch-sv-ask" role="group" aria-label={`${NAME[ask.agent] ?? ask.agent} asks`}>
      <div className="notch-qhead">{NAME[ask.agent] ?? ask.agent} asks</div>
      <div className="notch-card-q">{ask.question}</div>
      <div className="notch-sv-compose">
        <input
          className="finput" value={text} disabled={sent} aria-label="Your answer" placeholder="Your answer…"
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') send() }}
        />
        <button type="button" className="notch-btn pri" disabled={sent || !text.trim()} onClick={send}>Send</button>
      </div>
    </div>
  )
}
