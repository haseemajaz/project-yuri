import { useCallback, useEffect, useRef, useState } from 'react'
import {
  routineCardFromRun, useRoutinesStore, type RoutineRunStatusUI, type RoutineViewUI, type TaskViewUI,
} from '../../stores/routines'
import { useConnectionStore } from '../../stores/connection'
import { Icon, Section } from '../ui'
import type { Tone } from './connector-ui'
import RoutineForm from './RoutineForm'

const DELETE_CONFIRM_MS = 3000

const RUN_STATUS: Record<RoutineRunStatusUI, { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'acc' },
  ready: { label: 'Ready', tone: 'good' },
  delivered: { label: 'Delivered', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  skipped: { label: 'Skipped', tone: '' },
}

/** Local time; the weekday too when it is not today. */
function when(ms: number): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`
}

function RoutineRow({ r, linkUp, error, confirming, onSend, onEdit, onAskDelete }: {
  r: RoutineViewUI
  linkUp: boolean
  error: string | null
  confirming: boolean
  onSend: (msg: Record<string, unknown>) => void
  onEdit: () => void
  onAskDelete: () => void
}) {
  const showCards = useRoutinesStore((s) => s.showCards)
  const card = routineCardFromRun(r)
  const last = r.lastRun
  const st = last ? RUN_STATUS[last.status] : null
  const tone = r.running ? 'acc' : !r.enabled ? undefined : last?.status === 'failed' ? 'bad' : undefined

  return (
    <div className="row rt-row" data-tone={tone}>
      <div className="row-main">
        <span className="row-title rt-title">
          {r.name}
          {r.allowChanges && <span className="pill warn">can make changes</span>}
          {!r.enabled && <span className="pill">Paused</span>}
          {r.running && <span className="pill acc"><span className="spinner" aria-hidden="true" /> Running…</span>}
        </span>
        <span className="row-sub">{r.scheduleText} · delivered {r.deliveryText}</span>
        <span className="row-sub">Next run: {r.enabled && r.nextRunText ? r.nextRunText : '—'}</span>
        {last && st && card && (
          <button
            type="button" className="rt-last" title="Show this result"
            onClick={() => showCards([card])}
          >
            <span className={`pill ${st.tone}`}>{st.label}</span>
            <span className="row-time">{when(card.at)}</span>
            {last.status === 'failed' && last.error
              ? <span className="rt-last-err">{last.error}</span>
              : last.summary ? <span className="rt-last-sum">{last.summary}</span> : null}
          </button>
        )}
        {error && <div className="ferror selectable">{error}</div>}
      </div>
      <div className="row-actions rt-actions">
        <button
          type="button" className="btn" disabled={!linkUp || r.running}
          onClick={() => onSend({ type: 'run_routine_now', id: r.id })}
        >
          <Icon name="play" /> Run now
        </button>
        <button
          type="button" className="btn" disabled={!linkUp}
          onClick={() => onSend({ type: r.enabled ? 'pause_routine' : 'resume_routine', id: r.id })}
        >
          {r.enabled ? <><Icon name="pause" /> Pause</> : <><Icon name="play" /> Resume</>}
        </button>
        <button type="button" className="btn" disabled={!linkUp} onClick={onEdit}>Edit</button>
        <button
          type="button" className={`btn danger${confirming ? ' rt-confirm' : ''}`} disabled={!linkUp}
          onClick={confirming ? () => onSend({ type: 'delete_routine', id: r.id }) : onAskDelete}
        >
          <Icon name="trash" /> {confirming ? 'Confirm delete' : 'Delete'}
        </button>
      </div>
    </div>
  )
}

function TaskRow({ t, linkUp, onStop }: { t: TaskViewUI; linkUp: boolean; onStop: () => void }) {
  return (
    <div className="row" data-tone="acc">
      <div className="row-main">
        <span className="row-title">{t.label}</span>
        {t.check && <span className="row-sub">{t.check}</span>}
        <span className="row-sub">{t.cadence} · started {when(t.startedAt)}</span>
      </div>
      <div className="row-actions">
        <button type="button" className="btn danger" disabled={!linkUp} onClick={onStop}>Stop</button>
      </div>
    </div>
  )
}

/**
 * Routines: the things Yuri does on a schedule, plus the background tasks running right now.
 * Everything here is daemon state (`routines_state` / `tasks_state`), read over the data link —
 * voice does not need to be on. Pause/resume/delete/run-now succeed silently (the next
 * routines_state shows it); a failure comes back as routine_op_result and is shown on its row.
 */
export default function RoutinesView({ onSend }: { onSend: (msg: Record<string, unknown>) => void }) {
  const routines = useRoutinesStore((s) => s.routines)
  const tasks = useRoutinesStore((s) => s.tasks)
  const opResult = useRoutinesStore((s) => s.opResult)
  const setOpResult = useRoutinesStore((s) => s.setOpResult)
  const link = useConnectionStore((s) => s.link)
  const linkUp = link === 'up'

  const [form, setForm] = useState<{ editing?: RoutineViewUI } | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => { if (confirmTimer.current) clearTimeout(confirmTimer.current) }, [])

  const askDelete = (id: string) => {
    if (confirmTimer.current) clearTimeout(confirmTimer.current)
    setConfirmId(id)
    confirmTimer.current = setTimeout(() => setConfirmId(null), DELETE_CONFIRM_MS)
  }

  // A row action clears the last failure first, so an old error never sits beside a new attempt.
  const act = (msg: Record<string, unknown>) => {
    if (opResult) setOpResult(null)
    if (msg.type === 'delete_routine') setConfirmId(null)
    onSend(msg)
  }

  // Failures of the requestId-less actions ('' — see ws-contract.ts); the form's own answers are its business.
  const rowError = opResult && !opResult.ok && opResult.requestId === '' ? opResult : null
  const orphanError = rowError && !routines.some((r) => r.id === rowError.id) ? rowError.error : null

  const closeForm = useCallback(() => setForm(null), [])

  return (
    <>
      <header className="viewhead">
        <h2 className="viewtitle">Routines</h2>
        <p className="viewsub">Things Yuri does on a schedule — she works on them in the background and tells you how it went.</p>
      </header>

      <Section
        title="Routines"
        count={routines.length > 0 ? routines.length : undefined}
      >
        <div className="frow rt-new">
          <button type="button" className="btn primary" onClick={() => setForm({})}>
            <Icon name="plus" /> New routine
          </button>
          {!linkUp && <span className="row-sub">{link === 'down' ? 'Not connected to Yuri.' : 'Connecting to Yuri…'}</span>}
        </div>
        {orphanError && <div className="ferror selectable">{orphanError}</div>}
        {routines.length === 0 ? (
          <div className="empty">
            <b>No routines yet</b>
            Ask Yuri — “every weekday at 9, check my inbox for anything urgent” — or use New routine.
          </div>
        ) : (
          <div className="rows">
            {routines.map((r) => (
              <RoutineRow
                key={r.id} r={r} linkUp={linkUp}
                error={rowError && rowError.id === r.id ? (rowError.error ?? 'That did not work.') : null}
                confirming={confirmId === r.id}
                onSend={act}
                onEdit={() => setForm({ editing: r })}
                onAskDelete={() => askDelete(r.id)}
              />
            ))}
          </div>
        )}
      </Section>

      <Section title="Running tasks" count={tasks.length > 0 ? tasks.length : undefined}>
        {tasks.length === 0 ? (
          <p>No background tasks running.</p>
        ) : (
          <div className="rows">
            {tasks.map((t) => (
              <TaskRow key={t.id} t={t} linkUp={linkUp} onStop={() => onSend({ type: 'stop_task', id: t.id })} />
            ))}
          </div>
        )}
      </Section>

      {form && <RoutineForm editing={form.editing} onSend={onSend} onClose={closeForm} />}
    </>
  )
}
