import { create } from 'zustand'

// UI mirrors of the daemon's routine types (the renderer imports no workspace packages):
// RoutineSchedule/Weekday in memory-engine routine-store.ts; RunView/RoutineView/RoutineCard in
// daemon routines/service.ts; TaskView in daemon tasks/task-view.ts.

export type WeekdayUI = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
export const WEEKDAYS_UI: readonly WeekdayUI[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

export type RoutineScheduleUI =
  | { type: 'once'; at: string }
  | { type: 'daily'; time: string; days?: WeekdayUI[] }
  | { type: 'weekly'; day: WeekdayUI; time: string }
  | { type: 'every'; minutes: number }

export type RoutineDeliveryUI = 'next_greeting' | 'now' | 'quiet'
export type RoutineRunStatusUI = 'running' | 'ready' | 'delivered' | 'failed' | 'skipped'

export interface RunViewUI {
  id: string; routineId: string; scheduledFor: number; startedAt: number | null; finishedAt: number | null
  status: RoutineRunStatusUI; summary: string | null; detailsMd: string | null; error: string | null; late: boolean
  deliveredVia: 'spoken' | 'superseded' | 'stale' | 'quiet' | null
}

export interface RoutineViewUI {
  id: string; name: string; instruction: string; schedule: RoutineScheduleUI; delivery: RoutineDeliveryUI
  allowChanges: boolean; enabled: boolean; createdAt: number; nextRunAt: number | null
  scheduleText: string; deliveryText: string; nextRunText: string | null; running: boolean; lastRun: RunViewUI | null
  agent?: string;    // Which brain agent runs this routine
  model?: string;    // Specific model to use
}

export interface RoutineCardUI {
  runId: string; routineId: string; name: string; at: number; status: RoutineRunStatusUI
  summary: string | null; detailsMd: string | null; error: string | null
}

export interface TaskViewUI {
  id: string; label: string; kind: 'interval' | 'timer' | 'until'; check: string; cadence: string
  startedAt: number; fireAtMs?: number
}

export const DELIVERY_LABELS: Record<RoutineDeliveryUI, string> = {
  next_greeting: 'At my next hello',
  now: 'Right away',
  quiet: 'Quietly',
}

export const MIN_EVERY_MINUTES_UI = 15

export interface RoutineFormState {
  name: string; instruction: string; when: 'once' | 'daily' | 'weekly' | 'every'
  onceDate: string; onceTime: string; dailyTime: string; dailyDays: WeekdayUI[]
  weeklyDay: WeekdayUI; weeklyTime: string; everyAmount: number; everyUnit: 'minutes' | 'hours'
  delivery: RoutineDeliveryUI; allowChanges: boolean
  agent?: string;    // Which brain agent runs this routine
  model?: string;    // Specific model to use
}

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

export function emptyForm(now: Date = new Date()): RoutineFormState {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  return {
    name: '', instruction: '', when: 'daily',
    onceDate: ymd(tomorrow), onceTime: '09:00', dailyTime: '09:00', dailyDays: [...WEEKDAYS_UI],
    weeklyDay: 'mon', weeklyTime: '09:00', everyAmount: 1, everyUnit: 'hours',
    delivery: 'next_greeting', allowChanges: false,
    agent: undefined, model: undefined,
  }
}

export function formToSchedule(f: RoutineFormState): RoutineScheduleUI {
  switch (f.when) {
    case 'once': return { type: 'once', at: `${f.onceDate}T${f.onceTime}` }
    case 'daily': {
      const all = WEEKDAYS_UI.every(d => f.dailyDays.includes(d))
      return all
        ? { type: 'daily', time: f.dailyTime }
        : { type: 'daily', time: f.dailyTime, days: WEEKDAYS_UI.filter(d => f.dailyDays.includes(d)) }
    }
    case 'weekly': return { type: 'weekly', day: f.weeklyDay, time: f.weeklyTime }
    // Rounded: 0.3 h * 60 is 17.999…, and the daemon wants a whole number.
    case 'every': return { type: 'every', minutes: Math.round(f.everyUnit === 'hours' ? f.everyAmount * 60 : f.everyAmount) }
  }
}

export function scheduleToForm(
  r: Pick<RoutineViewUI, 'name' | 'instruction' | 'schedule' | 'delivery' | 'allowChanges' | 'agent' | 'model'>,
  now: Date = new Date(),
): RoutineFormState {
  const f: RoutineFormState = { ...emptyForm(now), name: r.name, instruction: r.instruction, delivery: r.delivery, allowChanges: r.allowChanges, agent: r.agent, model: r.model }
  const s = r.schedule
  switch (s.type) {
    case 'once': {
      const [date, time] = s.at.split('T')
      return { ...f, when: 'once', onceDate: date ?? f.onceDate, onceTime: time ?? f.onceTime }
    }
    case 'daily': return { ...f, when: 'daily', dailyTime: s.time, dailyDays: s.days && s.days.length ? [...s.days] : [...WEEKDAYS_UI] }
    case 'weekly': return { ...f, when: 'weekly', weeklyDay: s.day, weeklyTime: s.time }
    case 'every': {
      const hours = s.minutes >= 60 && s.minutes % 60 === 0
      return { ...f, when: 'every', everyUnit: hours ? 'hours' : 'minutes', everyAmount: hours ? s.minutes / 60 : s.minutes }
    }
  }
}

export const MAX_EVERY_MINUTES_UI = 7 * 24 * 60

/** The schedule half of validateForm — what the next-run preview depends on. */
function validateSchedulePart(f: RoutineFormState): string | null {
  if (f.when === 'daily' && f.dailyDays.length === 0) return 'Pick at least one day'
  if (f.when === 'every') {
    const minutes = f.everyUnit === 'hours' ? f.everyAmount * 60 : f.everyAmount
    if (!Number.isFinite(minutes) || minutes < MIN_EVERY_MINUTES_UI) return 'At least every 15 minutes'
    // The daemon refuses these too; saying so here keeps Save honest. A float error (0.1 h * 60) is not a fraction.
    if (Math.abs(minutes - Math.round(minutes)) > 1e-9) return 'Use a whole number of minutes'
    if (Math.round(minutes) > MAX_EVERY_MINUTES_UI) return 'At most once a week'
  }
  if (f.when === 'once' && (!f.onceDate || !f.onceTime)) return 'Pick a date and time'
  if (f.when === 'daily' && !f.dailyTime) return 'Pick a time'
  if (f.when === 'weekly' && !f.weeklyTime) return 'Pick a time'
  return null
}

export function validateForm(f: RoutineFormState): string | null {
  if (!f.name.trim()) return 'Give it a name'
  if (!f.instruction.trim()) return 'Say what Yuri should do'
  return validateSchedulePart(f)
}

/** The `preview_routine` payload for the form, or null while its schedule part is invalid
 *  (the inline error says why; asking the daemon would only echo it). */
export function previewRequestFor(f: RoutineFormState): { schedule: RoutineScheduleUI; delivery: RoutineDeliveryUI; agent?: string; model?: string } | null {
  if (validateSchedulePart(f)) return null
  return { schedule: formToSchedule(f), delivery: f.delivery, agent: f.agent, model: f.model }
}

/** A result card for a routine's last run (the row's "last result" click), or null if it never ran. */
export function routineCardFromRun(r: RoutineViewUI): RoutineCardUI | null {
  const run = r.lastRun
  if (!run) return null
  return {
    runId: run.id, routineId: r.id, name: r.name, at: run.finishedAt ?? run.startedAt ?? run.scheduledFor,
    status: run.status, summary: run.summary, detailsMd: run.detailsMd, error: run.error,
  }
}

export interface RoutinePreviewUI {
  requestId: string; ok: boolean; nextRunText?: string | null; scheduleText?: string; deliveryText?: string; error?: string
}
/** `id` names the routine a pause/resume/delete/run-now failure was about (those carry requestId ''). */
export interface RoutineOpResultUI { requestId: string; ok: boolean; id?: string; error?: string }

interface RoutinesState {
  routines: RoutineViewUI[]
  tasks: TaskViewUI[]
  runs: Record<string, RunViewUI[]>
  /** Result cards Yuri pushed (broadcast; only the dashboard shows them); null = closed. */
  cards: RoutineCardUI[] | null
  /** The latest preview answer; the form compares requestId against the one it sent last. */
  preview: RoutinePreviewUI | null
  opResult: RoutineOpResultUI | null
  setRoutines(r: RoutineViewUI[]): void
  setTasks(t: TaskViewUI[]): void
  setRuns(id: string, runs: RunViewUI[]): void
  showCards(c: RoutineCardUI[]): void
  closeCards(): void
  setPreview(p: RoutinesState['preview']): void
  setOpResult(r: RoutinesState['opResult']): void
}

export const useRoutinesStore = create<RoutinesState>((set) => ({
  routines: [], tasks: [], runs: {}, cards: null, preview: null, opResult: null,
  setRoutines: (routines) => set({ routines }),
  setTasks: (tasks) => set({ tasks }),
  setRuns: (id, runs) => set((s) => ({ runs: { ...s.runs, [id]: runs } })),
  showCards: (cards) => set({ cards }),
  closeCards: () => set({ cards: null }),
  setPreview: (preview) => set({ preview }),
  setOpResult: (opResult) => set({ opResult }),
}))
