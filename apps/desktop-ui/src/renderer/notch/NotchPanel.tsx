import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { groupSessions, stateCounts, type NotchSession, type PendingRequest } from '@yuri/agent-watch'
import type { NotchHost } from './host'
import { defaultSelection, enterAnswers, type NotchTab } from './notch-ui-state'
import { headerLine, voiceButton } from './yuri-sessions'
import { AskCards, NewSessionPane, SessionPane, VoiceStrips, useOwnedActions } from './NotchSessionPane'
import { sessionPanelModel } from './session-panel'
import { RecentDetail, RecentList, recentKey, useRecentList } from './NotchRecent'
import type { RecentSession } from './host'
import { formatTokens } from './recent'
import { batchKey, splitPending } from './approval-batch'
import { useBulkGate } from '../lib/use-bulk-gate'
import { hasOther, questionAnswers, type CardQuestion } from './question-answers'

const AGENT_LETTER: Record<NotchSession['agent'], string> = { claude: 'C', opencode: 'O', antigravity: 'A', hermes: 'H', yuri: 'Y' }
const AGENT_NAME: Record<NotchSession['agent'], string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes', yuri: 'Yuri' }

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
        {s.model && <span className="notch-row-model" title={s.model}>{s.model}</span>}
        {s.model && s.effort ? ' · ' : ''}{s.effort}
        {s.contextTokens !== undefined && <span className="notch-ctx" title={`${s.contextTokens.toLocaleString('en-US')} tokens in context`}>{formatTokens(s.contextTokens)} context</span>}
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

/**
 * Several approvals from one session at once: ONE card listing each request with its own buttons,
 * then Allow all N / Reject all N (once each — never Always in bulk) below the list. Those answer
 * exactly the rows in view when they were enabled (lib/bulk-gate.ts): the list fits or was scrolled
 * to its end, and a row joining restarts a short cooldown. A row goes when the daemon resolves it.
 */
function ApprovalBatchCard({ batch, voiceHint, disabled, onAnswer }: {
  batch: PendingRequest[]
  voiceHint: boolean
  disabled: boolean
  onAnswer(requestId: string, choiceId: string): void
}) {
  // A row locks once its answer is sent, for THAT copy of the request: a re-sent one (new askedAt,
  // its reply did not land) unlocks — what QuestionCard gets from its id:askedAt key, without
  // remounting the card, which would restart the bulk gate on every answered row.
  const [sent, setSent] = useState<Record<string, number>>({})
  const gate = useBulkGate<HTMLOListElement>(batch.map((r) => r.id))
  const locked = (r: PendingRequest) => sent[r.id] === r.askedAt
  const answer = (r: PendingRequest, choice: string) => { setSent((s) => ({ ...s, [r.id]: r.askedAt })); onAnswer(r.id, choice) }
  const inView = new Set(gate.ids)
  const open = batch.filter((r) => inView.has(r.id) && !locked(r))
  const bulkOff = disabled || !gate.enabled || open.length === 0
  const hintId = `notch-bulk-hint-${batch[0].id}`
  return (
    <div className="notch-card notch-batch" role="group" aria-label={`${batch.length} approvals`}>
      <div className="notch-card-q">{batch.length} approvals waiting</div>
      <ol className="notch-batch-rows" ref={gate.listRef} onScroll={gate.onScroll}>
        {batch.map((r) => {
          const descId = `notch-appr-t-${r.id}`
          return (
            <li key={r.id} className="notch-batch-row">
              <div className="notch-batch-q" id={r.detail ? undefined : descId}>{r.title}</div>
              {r.detail && <code className="notch-card-detail" id={descId}>{r.detail}</code>}
              <div className="notch-card-btns">
                {r.choices.map((c) => (
                  <button key={c.id} type="button" disabled={disabled || locked(r)} aria-describedby={descId} className={`notch-btn ${c.primary ? 'pri' : ''}`} onClick={() => answer(r, c.id)}>
                    {c.label}
                  </button>
                ))}
              </div>
            </li>
          )
        })}
      </ol>
      <div className="notch-card-btns notch-batch-bulk">
        <button type="button" disabled={bulkOff} aria-describedby={gate.hint ? hintId : undefined} className="notch-btn pri" onClick={() => open.forEach((r) => answer(r, 'once'))}>Allow all {open.length}</button>
        <button type="button" disabled={bulkOff} aria-describedby={gate.hint ? hintId : undefined} className="notch-btn" onClick={() => open.forEach((r) => answer(r, 'reject'))}>Reject all {open.length}</button>
        {gate.hint && <span className="notch-say" id={hintId}>{gate.hint}</span>}
        {!gate.hint && voiceHint && <span className="notch-say">🎙 “approve” answers the newest</span>}
      </div>
    </div>
  )
}

/**
 * A question the agent asked: each option is a button; multi-select (or several questions) needs Send.
 * Where free text is allowed beside the options (`custom`), an "Other…" field takes it: for a single
 * choice it replaces the pick, for a multi-select it is one more pick.
 */
function QuestionCard({ r, disabled, onAnswer, onRelease }: {
  r: PendingRequest
  disabled: boolean
  onAnswer(answers: Record<string, string>, picks: Record<string, string[]>): void
  onRelease(): void
}) {
  const questions: CardQuestion[] = r.questions ?? []
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  // Once an answer is sent the buttons lock; the card goes when the daemon resolves it.
  const [sent, setSent] = useState(false)
  disabled = disabled || sent
  const current = questionAnswers(questions, picked, other)
  const complete = current.complete
  const send = (a: { answers: Record<string, string>; picks: Record<string, string[]> }) => { setSent(true); onAnswer(a.answers, a.picks) }
  // A question with no options (a free-text form field from Yuri's own work) needs a typed answer and Send.
  const immediate = questions.length === 1 && !questions[0].multiSelect && questions[0].options.length > 0
  const showSend = questions.length > 0 && (!immediate || questions.some(hasOther))

  const pick = (q: CardQuestion, label: string) => {
    if (immediate) { send(questionAnswers(questions, { [q.question]: [label] }, {})); return }
    // A single choice is the option OR the typed text, never both.
    if (!q.multiSelect) setOther((o) => ({ ...o, [q.question]: '' }))
    setPicked((p) => {
      const cur = p[q.question] ?? []
      const next = q.multiSelect ? (cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label]) : [label]
      return { ...p, [q.question]: next }
    })
  }
  const typeOther = (q: CardQuestion, v: string) => {
    setOther((o) => ({ ...o, [q.question]: v }))
    if (!q.multiSelect && v.trim()) setPicked((p) => ({ ...p, [q.question]: [] }))
  }
  const onEnter = (e: ReactKeyboardEvent) => { if (e.key === 'Enter' && complete && !disabled) send(current) }
  return (
    <div className="notch-card" role="group" aria-label={r.title}>
      {questions.length === 0 && <div className="notch-card-q">{r.title}</div>}
      {questions.map((q) => (
        <div key={q.question} className="notch-qblock">
          {q.header && <div className="notch-qhead">{q.header}</div>}
          <div className="notch-card-q">{q.question}</div>
          {q.options.length === 0 && (
            <input
              className="notch-input"
              type="text"
              disabled={disabled}
              aria-label={q.question}
              value={picked[q.question]?.[0] ?? ''}
              onChange={(e) => { const v = e.target.value; setPicked((p) => ({ ...p, [q.question]: [v] })) }}
              onKeyDown={onEnter}
            />
          )}
          <div className="notch-card-btns">
            {q.options.map((o) => (
              <button
                key={o}
                type="button"
                disabled={disabled}
                aria-pressed={picked[q.question]?.includes(o) ?? false}
                className={`notch-btn ${picked[q.question]?.includes(o) ? 'pri' : ''}`}
                onClick={() => pick(q, o)}
              >{o}</button>
            ))}
          </div>
          {hasOther(q) && (
            <input
              className="notch-input"
              type="text"
              disabled={disabled}
              placeholder="Other…"
              aria-label={`${q.question} — other answer`}
              value={other[q.question] ?? ''}
              onChange={(e) => typeOther(q, e.target.value)}
              onKeyDown={onEnter}
            />
          )}
        </div>
      ))}
      <div className="notch-card-btns">
        {showSend && (
          <button type="button" disabled={disabled || !complete} className="notch-btn pri" onClick={() => send(current)}>Send</button>
        )}
        {r.choices.map((c) => (
          <button key={c.id} type="button" disabled={disabled} className="notch-btn" onClick={onRelease}>{c.label}</button>
        ))}
      </div>
    </div>
  )
}

/** The open notch: Yuri on top, every session below, approvals under the session asking. */
export function OpenPanel({ host, tab, onTab, top, settingsView, stage }: {
  host: NotchHost
  tab: NotchTab
  onTab(t: NotchTab): void
  /** Extra content above the list (the first-run card). */
  top?: ReactNode
  settingsView: ReactNode
  /** The companion header (replaces the plain avatar + name when given). */
  stage?: ReactNode
}) {
  const groups = useMemo(() => groupSessions(host.sessions), [host.sessions])
  const flat = useMemo(() => groups.flatMap((g) => g.sessions), [groups])
  const counts = stateCounts(host.sessions)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = flat.find((s) => s.id === (selectedId ?? defaultSelection(flat)))
  const yuri = host.yuri
  const actions = host.actions
  const own = useOwnedActions(actions)
  const [newOpen, setNewOpen] = useState(false)
  const [leftTab, setLeftTab] = useState<'live' | 'recent'>('live')
  const [query, setQuery] = useState('')
  const [recentSel, setRecentSel] = useState<RecentSession | null>(null)
  const recentRows = useRecentList(host, !!actions && tab === 'sessions' && leftTab === 'recent')
  // Keep the pane on the freshest copy of the selected row (the list is replaced on each answer).
  const recentRow = recentSel ? recentRows.find((r) => recentKey(r) === recentKey(recentSel)) ?? recentSel : null
  // The right pane is for the user's own sessions; Yuri's jobs keep their rows and cards.
  const detail = actions && selected && sessionPanelModel(selected, host.agents?.status ?? null, host.settings).kind === 'user' ? selected : null
  const detailId = detail?.id
  const requestTranscript = actions?.requestTranscript
  useEffect(() => { if (detailId && requestTranscript) requestTranscript(detailId) }, [detailId, requestTranscript])

  // ↑↓ walk the rows, ↩ gives the selected session's first request its primary answer.
  useEffect(() => {
    if (tab !== 'sessions' || leftTab !== 'live') return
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
  }, [tab, leftTab, flat, selected, host])

  return (
    <div className="notch-open">
      <header className="notch-head">
        {stage ?? <div className="notch-who">
          {yuri && (
            <button type="button" className="notch-yuri" onClick={yuri.toggleVoice} title={yuri.state === 'disconnected' ? 'Talk to Yuri' : 'Stop voice'}>
              <yuri.Avatar size="header" />
            </button>
          )}
          <div>
            <div className="notch-who-name">Yuri</div>
            <div className="notch-who-line">{headerLine(host.link, yuri?.state)}</div>
          </div>
        </div>}
        <div className="notch-counts">
          {yuri && <VoiceControls yuri={yuri} link={host.link} />}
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
          <div className={actions ? 'notch-split' : 'notch-split-none'}>
          <div className="notch-pane notch-list" role="listbox" aria-label="Sessions">
            {actions && (
              <div className="notch-lt" role="tablist">
                <button type="button" role="tab" aria-selected={leftTab === 'live'} onClick={() => setLeftTab('live')}>Live</button>
                <button type="button" role="tab" aria-selected={leftTab === 'recent'} onClick={() => { setLeftTab('recent'); setNewOpen(false) }}>Recent</button>
              </div>
            )}
            {actions && leftTab === 'recent' ? (
              <RecentList rows={recentRows} query={query} onQuery={setQuery} selectedKey={recentRow ? recentKey(recentRow) : null}
                onSelect={setRecentSel} link={host.link} />
            ) : (<>
            {top}
            {groups.length === 0 && (
              <p className="notch-empty">{host.link === 'down' ? "Yuri's daemon isn't running." : 'Nothing running. Ask Yuri to start something.'}</p>
            )}
            {groups.map((g) => (
              <section key={g.key}>
                <div className="notch-grp"><span>{g.title}</span><span>{g.sessions.length}</span></div>
                {g.sessions.map((s) => { const split = splitPending(s.pending); return (
                  <div key={s.id}>
                    <SessionRow s={s} selected={s.id === selected?.id} onSelect={() => { setSelectedId(s.id); setNewOpen(false) }} />
                    {split.batches.map((b) => (
                      <ApprovalBatchCard
                        // Keyed by its approval group, stable for the group's life: a resolved row must not
                        // remount it (that would unlock rows still in flight and restart the bulk gate).
                        key={`batch:${batchKey(b)}`}
                        batch={b}
                        voiceHint={!!yuri && host.settings.voiceApprovals && s.source === 'user'}
                        disabled={host.link !== 'up'}
                        onAnswer={(id, c) => host.answer(id, c)}
                      />
                    ))}
                    {split.single.map((r) => r.kind === 'question' && r.questions?.length ? (
                      <QuestionCard
                        // askedAt in the key: a re-sent card (reply failed) remounts unlocked.
                        key={`${r.id}:${r.askedAt}`}
                        r={r}
                        disabled={host.link !== 'up'}
                        onAnswer={(a, picks) => host.answerQuestion?.(r.id, a, picks)}
                        onRelease={() => host.answer(r.id, 'release')}
                      />
                    ) : (
                      <RequestCard
                        key={r.id}
                        r={r}
                        // Voice answers only the user's own sessions (spec §5.2) and only a card that
                        // can be answered here (it has a primary choice); Yuri's approvals stay click-only.
                        voiceHint={!!yuri && host.settings.voiceApprovals && s.source === 'user' && r.kind === 'approval' && r.choices.some((c) => c.primary)}
                        disabled={host.link !== 'up'}
                        onAnswer={(c) => host.answer(r.id, c)}
                      />
                    ))}
                  </div>
                ) })}
              </section>
            ))}
            {actions && host.agents?.status && (
              <button type="button" className="notch-btn notch-sv-new" aria-pressed={newOpen} onClick={() => setNewOpen((v) => !v)}>＋ New session…</button>
            )}
            </>)}
          </div>
          {actions && (
            <div className="notch-pane notch-sv-right">
              <AskCards actions={actions} />
              <VoiceStrips host={host} />
              {leftTab === 'recent' ? (recentRow ? <RecentDetail key={recentKey(recentRow)} host={host} row={recentRow} own={own} />
                : <p className="notch-empty">Select a past session to read it, or resume it in a new iTerm2 tab.</p>)
                : newOpen ? <NewSessionPane host={host} own={own} onClose={() => setNewOpen(false)} />
                : detail ? <SessionPane key={detail.id} host={host} session={detail} own={own} />
                : <p className="notch-empty">Select one of your own sessions to read it and talk to it.</p>}
            </div>
          )}
          </div>
        )}
      </div>
    </div>
  )
}

/** Voice on/off and mute, as in the main window's top strip. Mute exists only while there is a session to mute. */
function VoiceControls({ yuri, link }: { yuri: NonNullable<NotchHost['yuri']>; link: NotchHost['link'] }) {
  const v = voiceButton(link, yuri.state)
  return (
    <>
      <button
        type="button"
        className="notch-app-btn notch-vbtn"
        data-on={v.on || undefined}
        data-state={yuri.state}
        disabled={v.disabled}
        onClick={yuri.toggleVoice}
        aria-label={v.on ? 'Disconnect voice' : 'Connect voice'}
      >
        <i className="notch-vdot" aria-hidden="true" />{v.label}
      </button>
      {v.on && (
        <button
          type="button"
          className="notch-app-btn notch-vbtn"
          data-muted={yuri.muted || undefined}
          onClick={yuri.toggleMute}
          aria-pressed={yuri.muted}
          aria-label={yuri.muted ? 'Unmute microphone' : 'Mute microphone'}
          title={yuri.muted ? 'Your mic is muted — Yuri cannot hear you. Click to unmute.' : 'Stop sending your microphone to Yuri'}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {yuri.muted ? (
              <><path d="M3 3l18 18" /><path d="M9.5 5.5A2.5 2.5 0 0 1 14.5 6v4.3M9.5 9.6V12a2.5 2.5 0 0 0 3.8 2.1" /><path d="M5.5 11.5a6.5 6.5 0 0 0 9.6 5.7M18.5 11.5v.6a6.5 6.5 0 0 1-.5 2.4" /><path d="M12 18.5V21" /></>
            ) : (
              <><rect x="9.5" y="3" width="5" height="11" rx="2.5" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" /><path d="M12 18v3" /></>
            )}
          </svg>
          {yuri.muted ? 'Unmute' : 'Mute'}
        </button>
      )}
    </>
  )
}
