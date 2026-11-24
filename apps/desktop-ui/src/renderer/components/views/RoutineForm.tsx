import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DELIVERY_LABELS, WEEKDAYS_UI, emptyForm, formToSchedule, previewRequestFor, scheduleToForm, useRoutinesStore,
  validateForm, type RoutineDeliveryUI, type RoutineFormState, type RoutineViewUI, type WeekdayUI,
} from '../../stores/routines'
import { useConnectionStore } from '../../stores/connection'
import { useSettingsStore } from '../../stores/settings'
import { Icon, Switch } from '../ui'
import { Overlay } from './connector-ui'

const WHEN_LABELS: Record<RoutineFormState['when'], string> = {
  once: 'Once',
  daily: 'Every day',
  weekly: 'Every week',
  every: 'Every N',
}

const DAY_SHORT: Record<WeekdayUI, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' }
const DAY_LONG: Record<WeekdayUI, string> = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
}

const PREVIEW_DEBOUNCE_MS = 250

const newRequestId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/**
 * New / Edit routine. The schedule is checked here first (validateForm) and then by the daemon,
 * which also computes the next run — the preview is the daemon's answer, never local math, so it
 * is exactly what the scheduler will do. Answers are matched by requestId: a slow reply to an
 * older schedule never overwrites the current one, and a Save closes only on ITS result.
 */
export default function RoutineForm({ editing, onSend, onClose }: {
  editing?: RoutineViewUI
  onSend: (msg: Record<string, unknown>) => void
  onClose: () => void
}) {
  const link = useConnectionStore((s) => s.link)
  const preview = useRoutinesStore((s) => s.preview)
  const opResult = useRoutinesStore((s) => s.opResult)
  const thinkerModels = useSettingsStore((s) => s.thinkerModels)

  const [form, setForm] = useState<RoutineFormState>(() => (editing ? scheduleToForm(editing) : emptyForm()))
  const [touched, setTouched] = useState<{ name?: boolean; instruction?: boolean }>({})
  // A Save attempt (Enter, or a click on the disabled-looking button's row) reveals every field's error.
  const [attempted, setAttempted] = useState(false)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [saveId, setSaveId] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)

  // Available agents from thinker_models (only enabled ones that aren't failed)
  const availableAgents = useMemo(() => {
    if (!thinkerModels?.agents) return []
    return thinkerModels.agents
      .filter(a => a.enabled && a.status.state !== 'failed')
      .map(a => ({ id: a.agent, label: a.agent === 'opencode' ? 'opencode' : a.agent === 'claude' ? 'Claude Code' : a.agent === 'agy' ? 'Antigravity' : 'Codex' }))
  }, [thinkerModels])

  // Models for the currently selected agent
  const availableModels = useMemo(() => {
    if (!form.agent || !thinkerModels?.agents) return []
    const agentInfo = thinkerModels.agents.find(a => a.agent === form.agent)
    if (!agentInfo) return []
    return agentInfo.models.map(m => ({ id: m.model, label: m.label || m.model }))
  }, [form.agent, thinkerModels])

  const set = <K extends keyof RoutineFormState>(k: K, v: RoutineFormState[K]) => setForm((f) => ({ ...f, [k]: v }))

  // When agent changes, clear model if it's not valid for the new agent
  const setAgent = (agent: string | undefined) => {
    set('agent', agent)
    if (agent) {
      const models = availableModels.map(m => m.id)
      if (form.model && !models.includes(form.model)) {
        set('model', models[0] || undefined)
      }
    } else {
      set('model', undefined)
    }
  }

  // Ask the daemon for the next run whenever the schedule or delivery changes (debounced), and
  // again when the link comes back. Name and instruction are not part of the key.
  const request = previewRequestFor(form)
  const requestKey = request ? JSON.stringify(request) : null
  const sendRef = useRef(onSend)
  sendRef.current = onSend
  useEffect(() => {
    // Forget the old answer at once, so a stale "Next run" is not shown during the debounce.
    setPreviewId(null)
    if (!requestKey || link !== 'up') return
    const t = setTimeout(() => {
      const requestId = newRequestId('pv')
      setPreviewId(requestId)
      sendRef.current({ type: 'preview_routine', requestId, ...JSON.parse(requestKey) })
    }, PREVIEW_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [requestKey, link])

  // Close only on the answer to this form's own Save.
  useEffect(() => {
    if (!saveId || !opResult || opResult.requestId !== saveId) return
    setSaveId(null)
    if (opResult.ok) onClose()
    else setSaveError(opResult.error ?? 'The routine could not be saved.')
  }, [opResult, saveId, onClose])

  // The link dropped mid-save: its answer may never come, so give the button back.
  useEffect(() => {
    if (link !== 'up') setSaveId(null)
  }, [link])

  const invalid = validateForm(form)
  // Name / instruction complaints wait until the field has been left, so an empty new form opens quiet.
  const shownError = invalid && (
    (invalid === 'Give it a name' && !touched.name && !attempted)
    || (invalid === 'Say what Yuri should do' && !touched.instruction && !attempted)
  ) ? null : invalid
  const needsText = !form.name.trim() || !form.instruction.trim()
  const linkUp = link === 'up'
  const canSave = !invalid && linkUp && saveId === null

  const save = () => {
    setAttempted(true)
    if (!canSave) return
    const requestId = newRequestId('rt')
    const body = {
      name: form.name.trim(), instruction: form.instruction.trim(), schedule: formToSchedule(form),
      delivery: form.delivery, allowChanges: form.allowChanges,
      agent: form.agent, model: form.model,
    }
    setSaveError(null)
    setSaveId(requestId)
    onSend(editing
      ? { type: 'update_routine', requestId, id: editing.id, patch: body }
      : { type: 'create_routine', requestId, input: body })
  }

  const toggleDay = (d: WeekdayUI) =>
    set('dailyDays', form.dailyDays.includes(d) ? form.dailyDays.filter((x) => x !== d) : [...form.dailyDays, d])

  const currentPreview = preview && previewId && preview.requestId === previewId ? preview : null
  const title = editing ? 'Edit routine' : 'New routine'

  return (
    <Overlay title={title} head={<h2>{title}</h2>} onClose={onClose}>
      <form className="rt-form" noValidate onSubmit={(e) => { e.preventDefault(); save() }} autoComplete="off">
        <div className="field">
          <label htmlFor="rt-name">Name</label>
          <input
            id="rt-name" type="text" value={form.name} placeholder="Morning inbox check"
            onChange={(e) => set('name', e.target.value)} onBlur={() => setTouched((t) => ({ ...t, name: true }))}
          />
        </div>

        <div className="field">
          <label htmlFor="rt-instr">What should Yuri do</label>
          <textarea
            id="rt-instr" rows={3} value={form.instruction}
            placeholder="Check my inbox for anything urgent and tell me who it's from."
            onChange={(e) => set('instruction', e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, instruction: true }))}
          />
        </div>

        <div className="field">
          <span className="flabel">When</span>
          <div className="seg" role="group" aria-label="When">
            {(Object.keys(WHEN_LABELS) as RoutineFormState['when'][]).map((k) => (
              <button key={k} type="button" aria-pressed={form.when === k} onClick={() => set('when', k)}>{WHEN_LABELS[k]}</button>
            ))}
          </div>
        </div>

        {form.when === 'once' && (
          <div className="fgrid">
            <div className="field">
              <label htmlFor="rt-date">Date</label>
              <input id="rt-date" type="date" value={form.onceDate} onChange={(e) => set('onceDate', e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="rt-otime">Time</label>
              <input id="rt-otime" type="time" value={form.onceTime} onChange={(e) => set('onceTime', e.target.value)} />
            </div>
          </div>
        )}

        {form.when === 'daily' && (
          <>
            <div className="field rt-time">
              <label htmlFor="rt-dtime">Time</label>
              <input id="rt-dtime" type="time" value={form.dailyTime} onChange={(e) => set('dailyTime', e.target.value)} />
            </div>
            <div className="field">
              <span className="flabel">Days</span>
              <div className="chips" role="group" aria-label="Days">
                {WEEKDAYS_UI.map((d) => (
                  <button
                    key={d} type="button" className="chip" data-on={form.dailyDays.includes(d)}
                    aria-pressed={form.dailyDays.includes(d)} onClick={() => toggleDay(d)}
                  >
                    {DAY_SHORT[d]}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {form.when === 'weekly' && (
          <div className="fgrid">
            <div className="field">
              <label htmlFor="rt-wday">Day</label>
              <div className="selwrap">
                <select id="rt-wday" value={form.weeklyDay} onChange={(e) => set('weeklyDay', e.target.value as WeekdayUI)}>
                  {WEEKDAYS_UI.map((d) => <option key={d} value={d}>{DAY_LONG[d]}</option>)}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="rt-wtime">Time</label>
              <input id="rt-wtime" type="time" value={form.weeklyTime} onChange={(e) => set('weeklyTime', e.target.value)} />
            </div>
          </div>
        )}

        {form.when === 'every' && (
          <div className="fgrid">
            <div className="field">
              <label htmlFor="rt-every">Every</label>
              <input
                id="rt-every" type="number" step="any"
                value={Number.isFinite(form.everyAmount) ? form.everyAmount : ''}
                onChange={(e) => set('everyAmount', e.target.value === '' ? Number.NaN : Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="rt-unit">Unit</label>
              <div className="selwrap">
                <select id="rt-unit" value={form.everyUnit} onChange={(e) => set('everyUnit', e.target.value as RoutineFormState['everyUnit'])}>
                  <option value="minutes">minutes</option>
                  <option value="hours">hours</option>
                </select>
              </div>
            </div>
          </div>
        )}

        <div className="field">
          <span className="flabel">Delivery</span>
          <div className="seg" role="group" aria-label="Delivery">
            {(Object.keys(DELIVERY_LABELS) as RoutineDeliveryUI[]).map((k) => (
              <button key={k} type="button" aria-pressed={form.delivery === k} onClick={() => set('delivery', k)}>
                {DELIVERY_LABELS[k]}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <Switch
            id="rt-allow" title="Can make changes" checked={form.allowChanges}
            onChange={(v) => set('allowChanges', v)}
            sub="Lets this routine send, post or change things on its own — no click needed, except shell commands, which still ask. Every change is listed in its result and the activity log."
          />
          {form.allowChanges && (
            <span className="fwarn">
              <Icon name="alert" size={13} />
              Content it reads (like an email) could steer what it does — keep the instruction specific.
            </span>
          )}
        </div>

        {availableAgents.length > 0 && (
          <div className="field">
            <span className="flabel">Agent</span>
            <div className="selwrap">
              <select
                id="rt-agent"
                value={form.agent || ''}
                onChange={(e) => setAgent(e.target.value || undefined)}
              >
                <option value="">Use default (primary brain)</option>
                {availableAgents.map(a => (
                  <option key={a.id} value={a.id}>{a.label}</option>
                ))}
              </select>
            </div>
            <span className="fhint">Which brain runs this routine. Default uses your primary brain from Settings → Her brain.</span>
          </div>
        )}

        {form.agent && availableModels.length > 0 && (
          <div className="field">
            <span className="flabel">Model</span>
            <div className="selwrap">
              <select
                id="rt-model"
                value={form.model || ''}
                onChange={(e) => set('model', e.target.value || undefined)}
              >
                <option value="">Agent default</option>
                {availableModels.map(m => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
            </div>
            <span className="fhint">Specific model to use. Empty = agent's default model for this task.</span>
          </div>
        )}

        {/* What the scheduler will actually do, as the daemon computed it. */}
        <div className="rt-preview" aria-live="polite">
          {currentPreview
            ? currentPreview.ok
              ? <>Next run: <b>{currentPreview.nextRunText ?? '—'}</b>, delivered {currentPreview.deliveryText}</>
              : <span className="rt-preview-err">{currentPreview.error ?? 'That schedule does not work.'}</span>
            : request && linkUp ? <span className="rt-preview-dim">Working out the next run…</span> : null}
        </div>

        {shownError && <div className="ferror">{shownError}</div>}
        {!shownError && needsText && <div className="fhint rt-hint">Fill in a name and what Yuri should do.</div>}
        {saveError && <div className="ferror selectable">{saveError}</div>}
        {!linkUp && <div className="ferror">Not connected to Yuri</div>}

        <div className="frow">
          {/* aria-disabled, not disabled, while only the fields are wrong: a click must still reach
              save() so it can reveal which ones. Offline or mid-save it is truly disabled. */}
          <button
            type="submit" className="btn primary" disabled={!linkUp || saveId !== null}
            aria-disabled={!canSave}
          >
            {saveId ? <><span className="spinner" aria-hidden="true" /> Saving…</> : editing ? 'Save changes' : <><Icon name="plus" /> Create routine</>}
          </button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Overlay>
  )
}
