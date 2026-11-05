/** Mirrors apps/daemon/src/brain/brain-router.ts (BrainProgress) — the renderer never imports daemon code. */
export type BrainStage =
  | 'queued' | 'starting' | 'thinking' | 'using_tool' | 'waiting_approval' | 'waiting_answer'
  | 'writing' | 'retrying' | 'done' | 'failed' | 'cancelled' | 'blocked'

export interface BrainProgress {
  taskId: string
  kind: 'think' | 'job' | 'routine' | 'bootstrap' | 'summary'
  title: string
  stage: BrainStage
  detail?: string
  agent: string
  model: string
  tier: string
  startedAt: number
  updatedAt: number
  log: Array<{ at: number; text: string }>
  specialistId?: string
  jobId?: string
  sessionId?: string
  needs?: 'approval' | 'question'
  toolUseCount?: number
  tokens?: number
  flagged?: boolean
}

/** How long a finished task stays listed (the daemon drops it then too). */
export const FINISHED_VISIBLE_MS = 10 * 60_000

export const isFinished = (t: Pick<BrainProgress, 'stage'>): boolean =>
  t.stage === 'done' || t.stage === 'failed' || t.stage === 'cancelled' || t.stage === 'blocked'

export const isWaiting = (t: Pick<BrainProgress, 'stage'>): boolean =>
  t.stage === 'waiting_approval' || t.stage === 'waiting_answer'

/** Tasks the Cancel button applies to: a running think or job (not a roll-up). */
export const isCancellable = (t: Pick<BrainProgress, 'stage' | 'kind'>): boolean =>
  !isFinished(t) && t.kind !== 'summary'

/** The short stage text shown on the chip. */
export function stageLabel(t: Pick<BrainProgress, 'stage' | 'detail'>): string {
  switch (t.stage) {
    case 'queued': return 'Queued'
    case 'starting': return 'Starting'
    case 'thinking': return 'Thinking'
    case 'using_tool': return t.detail || 'Using a tool'
    case 'waiting_approval': return 'Waiting for your OK'
    case 'waiting_answer': return 'Waiting for your answer'
    case 'writing': return 'Writing it up'
    case 'retrying': return t.detail || 'Trying again'
    case 'done': return 'Done'
    case 'failed': return 'Failed'
    case 'cancelled': return 'Cancelled'
    case 'blocked': return 'Blocked on you'
  }
}

/** "12s", "3m 05s", "1h 02m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

/** How long a task has run, or took once it ended. */
export function taskElapsed(t: Pick<BrainProgress, 'stage' | 'startedAt' | 'updatedAt'>, now: number): string {
  return formatElapsed((isFinished(t) ? t.updatedAt : now) - t.startedAt)
}

/** One product name per agent: 'agy' (her brain) and 'antigravity' (a worker) are both Antigravity. */
/**
 * Whether a job's panel offers "Open in terminal": her own brain's jobs (any agent) and opencode jobs.
 * A worker Claude/agy job (dispatch_subagent) has no terminal path, so the button would only fail.
 */
export function canOpenInTerminal(job: { agent: string; viaBrain?: boolean; sessionId?: string }): boolean {
  return Boolean(job.sessionId) && (job.viaBrain === true || job.agent === 'opencode')
}

export function agentLabel(agent: string): string {
  switch (agent) {
    case 'agy':
    case 'antigravity': return 'Antigravity'
    case 'claude': return 'Claude Code'
    case 'opencode': return 'opencode'
    default: return agent
  }
}

/**
 * Line shown in the live transcript when a task has no log entries yet.
 * Unfinished tasks starting/thinking say who they wait for and how long; finished tasks say "No steps recorded.".
 */
export function waitingLine(
  task: Pick<BrainProgress, 'stage' | 'startedAt' | 'updatedAt'>,
  modelLabel: string,
  now: number
): string {
  if (isFinished(task)) return 'No steps recorded.'
  switch (task.stage) {
    case 'queued':
    case 'starting':
    case 'thinking':
    case 'retrying': {
      const label = modelLabel.trim() || 'the model'
      const elapsed = taskElapsed(task, now)
      return `Waiting for ${label} to reply · ${elapsed}`
    }
    default:
      return 'No steps recorded.'
  }
}

/**
 * The Doing pill's text for a think while one runs ("Thinking — reading server.ts"); null when
 * none does, so the fixed label stands. A think asks the newest running one.
 */
export function liveThinkText(tasks: BrainProgress[]): string | null {
  const t = tasks
    .filter((x) => x.kind === 'think' && !isFinished(x))
    .sort((a, b) => b.startedAt - a.startedAt)[0]
  if (!t) return null
  switch (t.stage) {
    case 'using_tool': return t.detail ? `Thinking — ${t.detail.charAt(0).toLowerCase()}${t.detail.slice(1)}` : 'Thinking — using a tool'
    case 'waiting_approval':
    case 'waiting_answer': return stageLabel(t)
    case 'retrying': return stageLabel(t)
    default: return null
  }
}
