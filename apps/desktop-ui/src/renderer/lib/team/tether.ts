import { isFinished, type BrainProgress } from '../brain-progress'
import type { DecisionRowUI } from '../../stores/specialists'

/** How long a tether shows after an exchange between Yuri and a run. */
export const TETHER_MS = 4000

/**
 * Whether the line between Yuri and a run shows: only while she is dealing with it directly — handing it the
 * work (its first seconds), taking its result back (just after it ends), or deciding one of its requests herself
 * (a Decisions row she answered, not one sent to the user). The rest of the time the orbs stand on their own.
 */
export function tetherActive(
  task: Pick<BrainProgress, 'taskId' | 'jobId' | 'sessionId' | 'startedAt' | 'updatedAt' | 'stage'>,
  decisions: Pick<DecisionRowUI, 'runId' | 'at' | 'decision'>[],
  now: number,
): boolean {
  if (now - task.startedAt < TETHER_MS) return true
  if (isFinished(task) && now - task.updatedAt < TETHER_MS) return true
  const ids = [task.taskId, task.jobId, task.sessionId].filter(Boolean)
  return decisions.some((d) => d.decision !== 'user' && now - d.at < TETHER_MS && ids.includes(d.runId))
}
