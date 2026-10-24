import type { RoutineViewUI } from '../../stores/routines'
import { clock, firstLine, isToday, untilText } from './time'

export interface TodayRow {
  time: string
  name: string
  status: string
  tone: 'good' | 'quiet' | 'next' | 'now' | 'failed'
  at: number
}

/** Today's timeline: finished runs, upcoming runs, and a "now" marker, in time order. */
export function routinesToday(q: { routines: RoutineViewUI[]; now: number }): TodayRow[] {
  const rows: TodayRow[] = []
  for (const r of q.routines) {
    const run = r.lastRun
    if (run) {
      const at = run.finishedAt ?? run.startedAt ?? run.scheduledFor
      if (isToday(at, q.now)) {
        const summary = firstLine(run.summary)
        let row: Pick<TodayRow, 'status' | 'tone'> | null = null
        if (run.status === 'ready') row = { status: summary ? `Ready · ${summary}` : 'Ready', tone: 'good' }
        else if (run.status === 'delivered') {
          row = run.deliveredVia === 'quiet'
            ? { status: 'Checked · all normal', tone: 'quiet' }
            : { status: summary ? `Delivered · ${summary}` : 'Delivered', tone: 'good' }
        } else if (run.status === 'failed') row = { status: 'Failed', tone: 'failed' }
        if (row) rows.push({ time: clock(at), name: r.name, at, ...row })
      }
    }
    if (r.enabled && r.nextRunAt != null && r.nextRunAt > q.now && isToday(r.nextRunAt, q.now)) {
      rows.push({
        time: clock(r.nextRunAt), name: r.name, at: r.nextRunAt,
        status: `Next · ${untilText(r.nextRunAt, q.now)}`, tone: 'next',
      })
    }
  }
  rows.push({ time: clock(q.now), name: 'now', status: '', tone: 'now', at: q.now })
  return rows.sort((a, b) => a.at - b.at)
}
