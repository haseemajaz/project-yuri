import type { RoutineViewUI } from '../../stores/routines'
import { clock, dayBounds, isToday } from './time'
import type { CalendarEvent, RoutineInputUI } from './types'

/** The 24 h ring sits this many orb radii from the orb's centre. */
export const RING = 1.32

const MIN = 60_000
const pad = (n: number) => String(n).padStart(2, '0')

/** 0 h at the top, clockwise. */
export function hourAngle(h: number): number {
  return (h / 24) * Math.PI * 2 - Math.PI / 2
}

export function pointAt(cx: number, cy: number, r: number, h: number): [number, number] {
  const a = hourAngle(h)
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]
}

export function arcPath(cx: number, cy: number, r: number, fromH: number, toH: number): string {
  const [x1, y1] = pointAt(cx, cy, r, fromH)
  const [x2, y2] = pointAt(cx, cy, r, toH)
  return `M${x1} ${y1} A${r} ${r} 0 ${toH - fromH > 12 ? 1 : 0} 1 ${x2} ${y2}`
}

export type DialItem =
  | { kind: 'now'; h: number }
  | { kind: 'routine'; h: number; routine: RoutineViewUI; state: 'ready' | 'quiet' | 'next' | 'failed' }
  | { kind: 'event'; from: number; to: number; event: CalendarEvent }

/** Local wall-clock hour of day (so it matches the clock labels, also on DST days). */
function hourOf(at: number): number {
  const d = new Date(at)
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
}

export function dialItems(q: { routines: RoutineViewUI[]; events: CalendarEvent[]; now: number }): DialItem[] {
  const { now } = q
  const items: DialItem[] = [{ kind: 'now', h: hourOf(now) }]
  for (const routine of q.routines) {
    const run = routine.lastRun
    if (run && isToday(run.scheduledFor, now) && run.status !== 'running' && run.status !== 'skipped') {
      const state = run.status === 'failed' ? 'failed' : run.deliveredVia === 'quiet' ? 'quiet' : 'ready'
      items.push({ kind: 'routine', h: hourOf(run.scheduledFor), routine, state })
    }
    if (routine.nextRunAt !== null && isToday(routine.nextRunAt, now)) {
      items.push({ kind: 'routine', h: hourOf(routine.nextRunAt), routine, state: 'next' })
    }
  }
  const { start, end } = dayBounds(now)
  for (const event of q.events) {
    if (event.end <= start || event.start >= end) continue
    const from = event.start <= start ? 0 : hourOf(event.start)
    const to = event.end >= end ? 24 : hourOf(event.end)
    items.push({ kind: 'event', from, to, event })
  }
  return items
}

export function hitDial(
  items: DialItem[],
  q: { dx: number; dy: number; r: number; now: number },
): DialItem | { kind: 'empty'; h: number } | null {
  const ring = q.r * RING
  if (Math.abs(Math.hypot(q.dx, q.dy) - (ring + 4)) > 16) return null
  const h = ((((Math.atan2(q.dy, q.dx) + Math.PI / 2) / (Math.PI * 2)) * 24) + 24) % 24
  const nowH = hourOf(q.now)
  if (Math.abs(h - nowH) < 0.35) return items.find((i) => i.kind === 'now') ?? { kind: 'now', h: nowH }
  for (const i of items) if (i.kind === 'routine' && Math.abs(h - i.h) < 0.4) return i
  for (const i of items) if (i.kind === 'event' && h >= i.from - 0.1 && h <= i.to + 0.1) return i
  return { kind: 'empty', h: (Math.round(h * 4) / 4) % 24 }
}

function localStamp(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Local `YYYY-MM-DDTHH:MM` for hour `h`; an hour at or before `now` is tomorrow's. */
export function scheduleFor(h: number, now: number): { at: string; tomorrow: boolean } {
  const total = Math.round(h * 60)
  const d = new Date(now)
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, total).getTime()
  if (today > now) return { at: localStamp(today), tomorrow: false }
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, total).getTime()
  return { at: localStamp(tomorrow), tomorrow: true }
}

const NAME_MAX = 60

function briefName(title: string): string {
  const full = `Brief: ${title}`
  return full.length <= NAME_MAX ? full : `${full.slice(0, NAME_MAX - 1)}…`
}

export function briefMeInput(e: CalendarEvent, now: number): RoutineInputUI | null {
  const when = e.start - 10 * MIN
  if (when <= now) return null
  return {
    name: briefName(e.title),
    instruction: `Brief me for "${e.title}" at ${clock(e.start)}: who's in it and what I should know from my notes and recent email.`,
    schedule: { type: 'once', at: localStamp(when) },
    delivery: 'now',
    allowChanges: false,
  }
}

export function scheduleInput(text: string, h: number, now: number, repeat: 'once' | 'daily'): RoutineInputUI {
  const total = Math.round(h * 60) % (24 * 60)
  return {
    name: text.slice(0, 40),
    instruction: text,
    schedule: repeat === 'once'
      ? { type: 'once', at: scheduleFor(h, now).at }
      : { type: 'daily', time: `${pad(Math.floor(total / 60))}:${pad(total % 60)}` },
    delivery: 'now',
    allowChanges: false,
  }
}
