import { create } from 'zustand'

/** A background agent job as the daemon reports it (job-manager.ts `Job`). */
export interface JobInfo {
  id: string
  agent: string
  task: string
  /** Yuri's project context that was prepended to the task. */
  brief?: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  startTime: number
  endTime?: number
  cwd?: string
  exitCode?: number | null
  signal?: string | null
  error?: string
  logFile?: string
  /** opencode jobs: the session it runs in, for "Open in opencode". */
  sessionId?: string
  /** The model it was told to use, when the agent takes one. */
  model?: string
  /** The past job this one continues, in that job's session. */
  continuedFrom?: string
  /** One of her own runs (a brain's job): it also has a live-progress task. */
  viaBrain?: boolean
}

export interface JobView extends JobInfo {
  /** Readable progress so far (tail-capped). */
  output: string
}

/** Same cap as the daemon's, so a window that joined late and one that watched
 *  from the start hold the same text. */
export const OUTPUT_CAP = 30_000

const cap = (s: string) => (s.length > OUTPUT_CAP ? s.slice(-OUTPUT_CAP) : s)

/** Fold one `job_output` message into a job's output. Pure, for tests. */
export function mergeOutput(prev: string, text: string, mode: 'append' | 'replace'): string {
  if (mode === 'replace') return cap(text)
  return cap(prev ? `${prev}\n${text}` : text)
}

interface JobsState {
  jobs: Record<string, JobView>
  /** Tabs the user closed. A job is never removed — only its tab is hidden. */
  dismissed: Record<string, true>
  upsert: (job: JobInfo) => void
  output: (id: string, text: string, mode: 'append' | 'replace') => void
  snapshot: (jobs: Array<JobInfo & { output?: string }>) => void
  dismiss: (id: string) => void
}

export const useJobsStore = create<JobsState>((set) => ({
  jobs: {},
  dismissed: {},
  upsert: (job) => set((s) => ({
    jobs: { ...s.jobs, [job.id]: { ...job, output: s.jobs[job.id]?.output ?? '' } },
  })),
  output: (id, text, mode) => set((s) => {
    const prev = s.jobs[id]
    // Output can arrive before the job_update that introduces it (both are
    // broadcast, but nothing orders them across reconnects) — hold it anyway.
    const base: JobView = prev ?? { id, agent: 'agent', task: '', status: 'running', startTime: Date.now(), output: '' }
    return { jobs: { ...s.jobs, [id]: { ...base, output: mergeOutput(base.output, text, mode) } } }
  }),
  snapshot: (jobs) => set((s) => ({
    jobs: Object.fromEntries(jobs.map((j) => [j.id, { ...j, output: cap(j.output ?? '') }])),
    // Keep the user's closed tabs closed across a reconnect.
    dismissed: s.dismissed,
  })),
  dismiss: (id) => set((s) => ({ dismissed: { ...s.dismissed, [id]: true } })),
}))

/** The jobs that get a tab: not closed by the user, newest first. */
export function visibleJobs(s: Pick<JobsState, 'jobs' | 'dismissed'>): JobView[] {
  return Object.values(s.jobs)
    .filter((j) => !s.dismissed[j.id])
    .sort((a, b) => b.startTime - a.startTime)
}
