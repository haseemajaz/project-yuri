import type { NotchSession } from '@yuri/agent-watch'
import type { JobInfo } from '../../stores/jobs'
import type { SpecialistUI } from '../../stores/specialists'
import { agentLabel, FINISHED_VISIBLE_MS, isFinished, isWaiting, type BrainProgress } from '../brain-progress'

export interface MotionRow {
  id: string
  initials: string
  name: string
  sub: string
  tag: 'running' | 'waiting' | 'idle' | 'done' | 'failed'
  startedAt: number
  /** Her own run (think, job, routine, study, roll-up): the card draws stage, elapsed, model and log. */
  progress?: BrainProgress
}

const INITIALS: Record<string, string | undefined> = {
  claude: 'CC', opencode: 'OC', antigravity: 'AG', hermes: 'HM',
}
const TAG_ORDER = { waiting: 0, running: 1, idle: 2, done: 2, failed: 2 } as const
const MAX_ROWS = 5

/** Yuri's running jobs plus the user's own live agent sessions, waiting ones first. */
export function inMotion(q: { jobs: JobInfo[]; sessions: NotchSession[]; now: number; brain?: BrainProgress[]; specialists?: SpecialistUI[] }): MotionRow[] {
  // Her own tasks come first, running newest first, then the ones that just finished (until the
  // daemon drops them). A job she ran through a brain is its task's row, not a second one.
  const brain = (q.brain ?? [])
    .filter((t) => !isFinished(t) || q.now - t.updatedAt < FINISHED_VISIBLE_MS)
    .sort((a, b) => Number(isFinished(a)) - Number(isFinished(b)) || b.startedAt - a.startedAt)
    .slice(0, MAX_ROWS)
    .map((t): MotionRow => {
      const spec = t.specialistId ? q.specialists?.find((s) => s.id === t.specialistId) : undefined
      const initials = spec ? spec.initials : 'Y'
      const name = spec ? spec.name : t.kind === 'think' ? "Yuri's brain" : t.title || t.kind
      return {
        id: t.taskId, initials, name,
        sub: `${agentLabel(t.agent)} · ${t.kind}`,
        tag: t.stage === 'failed' ? 'failed' : isFinished(t) ? 'done' : isWaiting(t) ? 'waiting' : 'running',
        startedAt: t.startedAt, progress: t,
      }
    })
  const covered = brain.length > 0
  const rows: MotionRow[] = []
  for (const j of q.jobs) {
    if (j.status !== 'running') continue
    if (covered && j.viaBrain) continue
    const mins = Math.max(0, Math.floor((q.now - j.startTime) / 60_000))
    rows.push({
      id: j.id, initials: 'Y', name: j.task,
      sub: `Yuri · ${agentLabel(j.agent)} job · ${mins}m`, tag: 'running', startedAt: j.startTime,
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
  return [...brain, ...rows.sort((a, b) => TAG_ORDER[a.tag] - TAG_ORDER[b.tag])].slice(0, MAX_ROWS)
}
