import type { JobInfo } from '../../stores/jobs'
import type { RoutineViewUI } from '../../stores/routines'

export interface LatelyItem {
  id: string
  kind: 'Routine' | 'Job'
  title: string
  when: number
}

/** The three most recent finished things, newest first. */
export function lately(q: { routines: RoutineViewUI[]; jobs: JobInfo[] }): LatelyItem[] {
  const items: LatelyItem[] = []
  for (const r of q.routines) {
    const run = r.lastRun
    // A skipped run produced nothing to look at; a failed one still did something.
    if (!run || run.finishedAt == null || run.status === 'running' || run.status === 'skipped') continue
    items.push({ id: run.id, kind: 'Routine', title: r.name, when: run.finishedAt })
  }
  for (const j of q.jobs) {
    if (j.status !== 'completed' || j.endTime == null) continue
    items.push({ id: j.id, kind: 'Job', title: j.task, when: j.endTime })
  }
  return items.sort((a, b) => b.when - a.when).slice(0, 3)
}
