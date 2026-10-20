import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { groupSessions, stateCounts, type NotchSession, type PendingRequest } from '@yuri/agent-watch'
import type { NotchHost } from './host'
import { defaultSelection, enterAnswers, type NotchTab } from './notch-ui-state'
import { headerLine } from './yuri-sessions'

const AGENT_LETTER: Record<NotchSession['agent'], string> = { claude: 'C', opencode: 'O', antigravity: 'A', yuri: 'Y' }
const AGENT_NAME: Record<NotchSession['agent'], string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', yuri: 'Yuri' }

function SessionRow({ s, selected, onSelect }: { s: NotchSession; selected: boolean; onSelect(): void }) {
  const where = [s.where, s.source === 'yuri' ? (s.agent === 'yuri' ? 'Yuri' : `${AGENT_NAME[s.agent]} job`) : AGENT_NAME[s.agent]]
    .filter(Boolean).join(' · ')
  const line = s.pending[0]?.title ? `Waiting for you: ${s.pending[0].title}` : s.activity ?? s.folder ?? ''
  return (
    <div className={`notch-row ${selected ? 'sel' : ''}`} onClick={onSelect} aria-selected={selected} role="option">
      <span className={`notch-agent ${s.agent}`}>{AGENT_LETTER[s.agent]}</span>
      <div className="notch-row-main">
        <div className="notch-row-l1">
          <i className={`notch-dot notch-dot-${s.pending.length ? 'asks' : s.state}`} />
          <span className="notch-row-name">{s.name}</span>
          <span className="notch-row-where">{where}</span>
        </div>
        {line && <div className="notch-row-l2">{line}</div>}
      </div>
      <div className="notch-row-meta">
        {[s.model, s.effort].filter(Boolean).join(' · ')}
        {s.contextPct !== undefined && (
          <span className="notch-ctx" title={`${s.contextPct}% context`}><b style={{ width: `${Math.min(100, s.contextPct)}%` }} /></span>
        )}
      </div>
    </div>
  )
}

function RequestCard({ r, voiceHint, disabled, onAnswer }: { r: PendingRequest; voiceHint: boolean; disabled: boolean; onAnswer(choiceId: string): void }) {
  return (
    <div className="notch-card" role="group" aria-label={r.title}>
      <div className="notch-card-q">{r.title}</div>
      {r.detail && <code className="notch-card-detail">{r.detail}</code>}
      <div className="notch-card-btns">
        {r.choices.map((c) => (
          <button key={c.id} type="button" disabled={disabled} className={`notch-btn ${c.primary ? 'pri' : ''}`} onClick={() => onAnswer(c.id)}>
            {c.label}{c.primary && <span className="notch-key">↩</span>}
          </button>
        ))}
        {voiceHint && <span className="notch-say">🎙 or say “approve”</span>}
      </div>
    </div>
  )
}

/** The open notch: Yuri on top, every session below, approvals under the session asking. */
export function OpenPanel({ host, tab, onTab, top, settingsView }: {
  host: NotchHost
  tab: NotchTab
  onTab(t: NotchTab): void
  /** Extra content above the list (the first-run card). */
  top?: ReactNode
  settingsView: ReactNode
}) {
  const groups = useMemo(() => groupSessions(host.sessions), [host.sessions])
  const flat = useMemo(() => groups.flatMap((g) => g.sessions), [groups])
  const counts = stateCounts(host.sessions)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = flat.find((s) => s.id === (selectedId ?? defaultSelection(flat)))
  const yuri = host.yuri

  // ↑↓ walk the rows, ↩ gives the selected session's first request its primary answer.
  useEffect(() => {
    if (tab !== 'sessions') return
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof HTMLElement && e.target !== document.body ? e.target : null
      if (el?.closest('input, textarea, select')) return
      const i = selected ? flat.indexOf(selected) : -1
      if (e.key === 'ArrowDown' && flat.length) { e.preventDefault(); setSelectedId(flat[Math.min(flat.length - 1, i + 1)].id) }
      else if (e.key === 'ArrowUp' && flat.length) { e.preventDefault(); setSelectedId(flat[Math.max(0, i - 1)].id) }
      // A focused control (the No button, say) answers itself; Enter never overrides it.
      else if (e.key === 'Enter' && selected?.pending[0] && enterAnswers(el && { tag: el.tagName, role: el.getAttribute('role') })) {
        const primary = selected.pending[0].choices.find((c) => c.primary)
        if (primary) { e.preventDefault(); host.answer(selected.pending[0].id, primary.id) }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tab, flat, selected, host])

  return (
    <div className="notch-open">
      <header className="notch-head">
        <div className="notch-who">
          {yuri && (
            <button type="button" className="notch-yuri" onClick={yuri.toggleVoice} title={yuri.state === 'disconnected' ? 'Talk to Yuri' : 'Stop voice'}>
              <yuri.Avatar size="header" />
            </button>
          )}
          <div>
            <div className="notch-who-name">Yuri</div>
            <div className="notch-who-line">{headerLine(host.link, yuri?.state)}</div>
          </div>
        </div>
        <div className="notch-counts">
          {host.openApp && <button type="button" className="notch-app-btn" onClick={host.openApp} title="Open the full Yuri window">Open Yuri ↗</button>}
          {counts.asks > 0 && <span><i className="notch-dot notch-dot-asks" />{counts.asks} asks</span>}
          {counts.working > 0 && <span><i className="notch-dot notch-dot-working" />{counts.working} working</span>}
          {counts.done > 0 && <span><i className="notch-dot notch-dot-done" />{counts.done} done</span>}
        </div>
      </header>
      <div className="notch-body">
        <nav className="notch-rail" aria-label="Notch">
          <button type="button" aria-pressed={tab === 'sessions'} onClick={() => onTab('sessions')} title="Sessions">☰</button>
          <button type="button" aria-pressed={tab === 'settings'} onClick={() => onTab('settings')} title="Settings">⚙</button>
        </nav>
        {tab === 'settings' ? <div className="notch-pane">{settingsView}</div> : (
          <div className="notch-pane notch-list" role="listbox" aria-label="Sessions">
            {top}
            {groups.length === 0 && (
              <p className="notch-empty">{host.link === 'down' ? "Yuri's daemon isn't running." : 'Nothing running. Ask Yuri to start something.'}</p>
            )}
            {groups.map((g) => (
              <section key={g.key}>
                <div className="notch-grp"><span>{g.title}</span><span>{g.sessions.length}</span></div>
                {g.sessions.map((s) => (
                  <div key={s.id}>
                    <SessionRow s={s} selected={s.id === selected?.id} onSelect={() => setSelectedId(s.id)} />
                    {s.pending.map((r) => (
                      <RequestCard
                        key={r.id}
                        r={r}
                        // Voice answers only the user's own sessions (spec §5.2); Yuri's approvals stay click-only.
                        voiceHint={!!yuri && host.settings.voiceApprovals && s.source === 'user'}
                        disabled={host.link !== 'up'}
                        onAnswer={(c) => host.answer(r.id, c)}
                      />
                    ))}
                  </div>
                ))}
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
