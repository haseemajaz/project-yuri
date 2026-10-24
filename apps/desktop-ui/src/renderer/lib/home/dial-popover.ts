import { briefMeInput, scheduleFor, type DialItem } from './day-dial'
import { clock, firstLine, untilText } from './time'

/** Anything the day dial can point at: one of its items, or an empty spot on the ring. */
export type DialTarget = DialItem | { kind: 'empty'; h: number }

export type DialAction =
  | 'brief_me' | 'what_missed'
  | 'open_result' | 'open_log' | 'run_now' | 'pause' | 'skip_today' | 'edit'
  | 'brief_before' | 'open_calendar'
  | 'schedule' | 'repeat_daily'

export interface DialPopover {
  kicker: string
  title: string
  sub: string
  actions: { id: DialAction; label: string }[]
}

const MIN = 60_000

/** Where a target sits on the ring; an event sits at its middle. */
export function itemHour(t: DialTarget): number {
  return t.kind === 'event' ? (t.from + t.to) / 2 : t.h
}

/** A stable identity across re-renders (the items are rebuilt every time the stores change). */
export function dialKey(t: DialTarget): string {
  switch (t.kind) {
    case 'now': return 'now'
    case 'routine': return `routine:${t.routine.id}:${t.state}`
    case 'event': return `event:${t.event.id}`
    case 'empty': return `empty:${t.h}`
  }
}

/** "HH:MM" for an hour of the day. */
export function fmtHour(h: number): string {
  const total = Math.round(h * 60) % (24 * 60)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** The item before or after `from` in time order, wrapping; from an empty spot, the nearest one that way. */
export function stepDial(items: DialItem[], from: DialTarget, dir: 1 | -1): DialItem | null {
  if (items.length === 0) return null
  const order = [...items].sort((a, b) => itemHour(a) - itemHour(b))
  const i = order.findIndex((x) => dialKey(x) === dialKey(from))
  if (i >= 0) return order[(i + dir + order.length) % order.length]
  const h = itemHour(from)
  if (dir === 1) return order.find((x) => itemHour(x) > h) ?? order[0]
  return [...order].reverse().find((x) => itemHour(x) < h) ?? order[order.length - 1]
}

const lowerFirst = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s)

/** What the popover for `t` says and offers. */
export function dialPopover(t: DialTarget, q: { items: DialItem[]; now: number }): DialPopover {
  const { now } = q
  if (t.kind === 'now') {
    const upcoming: { name: string; at: number }[] = []
    for (const i of q.items) {
      if (i.kind === 'event' && i.event.start > now) upcoming.push({ name: i.event.title, at: i.event.start })
      if (i.kind === 'routine' && i.state === 'next' && i.routine.nextRunAt !== null && i.routine.nextRunAt > now) {
        upcoming.push({ name: i.routine.name, at: i.routine.nextRunAt })
      }
    }
    upcoming.sort((a, b) => a.at - b.at)
    const [first, ...rest] = upcoming
    const then = rest.slice(0, 2).map((u) => `${u.name} at ${clock(u.at)}`)
    return {
      kicker: `Now · ${clock(now)}`,
      title: first ? `Next: ${first.name} ${untilText(first.at, now)}` : 'Nothing else on the dial today',
      sub: then.length ? `Then ${then.join(' and ')}.` : '',
      actions: [{ id: 'brief_me', label: 'Brief me' }, { id: 'what_missed', label: 'What did I miss?' }],
    }
  }

  if (t.kind === 'routine') {
    const r = t.routine
    const kicker = `Routine · ${r.scheduleText || fmtHour(t.h)}`
    const pause = r.enabled ? [{ id: 'pause' as const, label: 'Pause' }] : []
    if (t.state === 'next') {
      const until = r.nextRunAt !== null ? untilText(r.nextRunAt, now) : ''
      const sub = [until && `Next run ${until}`, lowerFirst(r.deliveryText)].filter(Boolean).join(' · ')
      return {
        kicker, title: r.name, sub,
        actions: [{ id: 'run_now', label: 'Run now' }, { id: 'skip_today', label: 'Skip today' }, { id: 'edit', label: 'Edit' }],
      }
    }
    const run = r.lastRun
    const ranAt = run ? clock(run.finishedAt ?? run.startedAt ?? run.scheduledFor) : fmtHour(t.h)
    let sub: string
    if (t.state === 'quiet') sub = `Checked at ${ranAt} · all normal, so it stayed quiet`
    else if (t.state === 'failed') sub = [`Failed at ${ranAt}`, firstLine(run?.error)].filter(Boolean).join(' · ')
    else sub = [`Ready at ${ranAt}`, firstLine(run?.summary)].filter(Boolean).join(' · ')
    const open = t.state === 'quiet'
      ? { id: 'open_log' as const, label: 'Open run log' }
      : { id: 'open_result' as const, label: 'Open result' }
    return { kicker, title: r.name, sub, actions: [open, { id: 'run_now', label: 'Run now' }, ...pause] }
  }

  if (t.kind === 'event') {
    const e = t.event
    const where = [e.where, e.people ? `${e.people} people` : ''].filter(Boolean)
    const timing = e.start > now ? `starts ${untilText(e.start, now)}` : e.end > now ? 'on now' : 'ended'
    const actions: DialPopover['actions'] = []
    if (briefMeInput(e, now)) actions.push({ id: 'brief_before', label: `Brief me at ${clock(e.start - 10 * MIN)}` })
    if (e.link) actions.push({ id: 'open_calendar', label: 'Open in Calendar' })
    return {
      kicker: `Calendar · ${clock(e.start)}–${clock(e.end)}`,
      title: e.title,
      sub: [...where, timing].join(' · '),
      actions,
    }
  }

  const { tomorrow } = scheduleFor(t.h, now)
  return {
    kicker: `Schedule · ${tomorrow ? 'tomorrow' : 'today'} ${fmtHour(t.h)}`,
    title: 'What should Yuri do then?',
    sub: 'Saved as a one-off routine. Read-only unless you allow changes.',
    actions: [{ id: 'schedule', label: 'Schedule' }, { id: 'repeat_daily', label: 'Repeat daily…' }],
  }
}
