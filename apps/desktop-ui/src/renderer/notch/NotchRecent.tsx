import { useEffect, useMemo, useState } from 'react'
import type { NotchSession } from '@yuri/agent-watch'
import type { NotchHost, RecentSession } from './host'
import { AGENT_LABEL, filterRecent, relativeTime, formatTokens, usageStripModel } from './recent'
import { CONSENT_LINE, ConfirmStrip, Refusal, Transcript, type OwnedActions } from './NotchSessionPane'
import { stripsFor } from './session-view'

export const recentKey = (r: Pick<RecentSession, 'agent' | 'sessionId'>) => `${r.agent}:${r.sessionId}`
const folderName = (cwd: string | undefined) => (cwd ? cwd.split('/').filter(Boolean).pop() ?? cwd : '')

/** Asks for the past-session list whenever the tab is showing and the link is up. Callbacks are stable, so this fires once per open / link-up. */
export function useRecentList(host: NotchHost, active: boolean): RecentSession[] {
  const requestRecent = host.actions?.requestRecent
  const up = host.link === 'up'
  useEffect(() => { if (active && up && requestRecent) requestRecent() }, [active, up, requestRecent])
  return host.actions?.recent ?? []
}

/** Left pane of the Recent tab: search box and rows. */
export function RecentList({ rows, query, onQuery, selectedKey, onSelect, link }: {
  rows: RecentSession[]; query: string; onQuery(q: string): void; selectedKey: string | null; onSelect(r: RecentSession): void; link: NotchHost['link']
}) {
  const shown = useMemo(() => filterRecent(rows, query), [rows, query])
  const now = Date.now()
  return (
    <>
      <input className="finput notch-rc-search" value={query} placeholder="Search recent sessions…" aria-label="Search recent sessions" spellCheck={false}
        onChange={(e) => onQuery(e.target.value)} />
      {shown.length === 0 && (
        <p className="notch-empty">
          {link === 'down' ? "Yuri's daemon isn't running." : rows.length === 0 ? 'No sessions in the last 30 days.' : 'Nothing matches.'}
        </p>
      )}
      {shown.map((r) => {
        const key = recentKey(r)
        return (
          <div key={key} className={`notch-row ${key === selectedKey ? 'sel' : ''}`} role="option" aria-selected={key === selectedKey} onClick={() => onSelect(r)}>
            <span className={`notch-agent ${r.agent}`}>{(AGENT_LABEL[r.agent] ?? r.agent)[0]}</span>
            <div className="notch-row-main">
              <div className="notch-row-l1"><span className="notch-row-name">{r.title}</span></div>
              <div className="notch-row-l2">{[AGENT_LABEL[r.agent], folderName(r.cwd)].filter(Boolean).join(' · ')}</div>
            </div>
            <div className="notch-row-meta">{relativeTime(r.updatedAt, now)}</div>
          </div>
        )
      })}
    </>
  )
}

/** Right pane: the read-only transcript of the selected past session, and Resume. */
export function RecentDetail({ host, row, own }: { host: NotchHost; row: RecentSession; own: OwnedActions }) {
  const actions = host.actions!
  const key = recentKey(row)
  const { agent, sessionId, cwd } = row
  const requestPast = actions.requestPastTranscript
  useEffect(() => { if (cwd) requestPast({ agent, sessionId, cwd }) }, [agent, sessionId, cwd, requestPast])
  const strips = stripsFor(own.owned, key)
  const consent = host.settings.typeIntoITerm === true
  const canResume = !!cwd && consent && host.link === 'up' && strips.length === 0
  return (
    <div className="notch-sv-pane">
      <div className="notch-sv-head">
        <div className="notch-sv-title"><b>{row.title}</b></div>
        <div className="notch-sv-sub">{[AGENT_LABEL[row.agent], cwd, relativeTime(row.updatedAt, Date.now())].filter(Boolean).join(' · ')}</div>
        <div className="notch-sv-acts">
          <button type="button" className="notch-btn pri" disabled={!canResume}
            onClick={() => cwd && own.propose({ type: 'resume', past: { agent, sessionId, cwd } })}>Resume…</button>
        </div>
      </div>
      <div className="notch-sv-scroll">
        {cwd ? <Transcript entries={actions.transcripts[key]} /> : <p className="notch-empty">This session has no folder recorded, so it can't be read or resumed here.</p>}
      </div>
      <div className="notch-sv-foot">
        {strips.map((p) => <ConfirmStrip key={p.id} p={p} sessions={host.sessions} actions={actions} />)}
        <Refusal own={own} paneKey={key} />
        {!consent && <p className="notch-sv-note">{CONSENT_LINE}</p>}
      </div>
    </div>
  )
}

/** The strip at the top of the open panel: Yuri's Gemini quota and how full each live Claude session's context is. */
export function UsageStrip({ host, sessions }: { host: NotchHost; sessions: NotchSession[] }) {
  const snapshot = host.usage?.snapshot ?? null
  const [now, setNow] = useState(() => Date.now())
  // A cooldown ends by itself; re-evaluate it once a minute while the panel is open.
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t) }, [])
  const m = useMemo(() => usageStripModel(snapshot, sessions, now), [snapshot, sessions, now])
  if (!host.usage) return null
  return (
    <div className="notch-us" aria-label="Usage">
      {m.gemini.length > 0 && (
        <span className="notch-us-group" title="Gemini requests today (Yuri)">
          <span className="notch-us-h">Gemini</span>
          {m.gemini.map((b) => (
            <span key={b.id} className={`notch-us-chip ${b.coolingDown ? 'cool' : ''}`}>
              {b.label} {b.used}{b.limit !== null ? `/${b.limit}` : ''}{b.coolingDown ? ' · cooling' : ''}
            </span>
          ))}
        </span>
      )}
      <span className="notch-us-group">
        <span className="notch-us-h">Claude</span>
        <span className="notch-us-note">{m.claudeNote}</span>
        {m.contexts.map((c) => <span key={c.id} className="notch-us-chip" title={`${c.name}: ${c.tokens.toLocaleString('en-US')} tokens in context`}>{c.name} {formatTokens(c.tokens)} context</span>)}
      </span>
    </div>
  )
}
