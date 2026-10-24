import type { NotchSession } from '@yuri/agent-watch'
import type { JobInfo } from '../../stores/jobs'

export interface MotionRow {
  id: string
  initials: 'Y' | 'CC' | 'OC' | 'AG' | 'HM'
  name: string
  sub: string
  tag: 'running' | 'waiting' | 'idle'
  startedAt: number
}

const INITIALS: Record<string, MotionRow['initials'] | undefined> = {
  claude: 'CC', opencode: 'OC', antigravity: 'AG', hermes: 'HM',
}
const TAG_ORDER = { waiting: 0, running: 1, idle: 2 } as const
const MAX_ROWS = 5

/** Yuri's running jobs plus the user's own live agent sessions, waiting ones first. */
export function inMotion(q: { jobs: JobInfo[]; sessions: NotchSession[]; now: number }): MotionRow[] {
  const rows: MotionRow[] = []
  for (const j of q.jobs) {
    if (j.status !== 'running') continue
    const mins = Math.max(0, Math.floor((q.now - j.startTime) / 60_000))
    rows.push({
      id: j.id, initials: 'Y', name: j.brief ?? j.task,
      sub: `Yuri · ${j.agent} job · ${mins}m`, tag: 'running', startedAt: j.startTime,
    })
  }
  for (const s of q.sessions) {
    const initials = INITIALS[s.agent]
    if (s.source !== 'user' || s.state === 'done' || !initials) continue
    rows.push({
      id: s.id, initials, name: s.name,
      sub: s.activity ?? s.where ?? s.folder ?? '',
      tag: s.pending.length > 0 ? 'waiting' : s.state === 'working' ? 'running' : 'idle',
      startedAt: s.startedAt,
    })
  }
  // Array.sort is stable, so insertion order (jobs, then sessions) breaks ties.
  return rows.sort((a, b) => TAG_ORDER[a.tag] - TAG_ORDER[b.tag]).slice(0, MAX_ROWS)
}
