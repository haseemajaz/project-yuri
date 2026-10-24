import { approvalWho, type ApprovalRequest } from '../../stores/permissions'
import type { WatchedRequestUI } from '../../stores/agent-watch'
import type { RoutineViewUI } from '../../stores/routines'
import { firstLine, isToday } from './time'

export interface NeedsItem {
  id: string
  kind: 'approval' | 'question' | 'result'
  who: string
  text: string
  command?: string
  at: number
}

const oldestFirst = (a: NeedsItem, b: NeedsItem) => a.at - b.at

/** Everything waiting on the user: approvals, then questions, then fresh routine results. */
export function needsYou(q: {
  approvals: ApprovalRequest[]
  questions: WatchedRequestUI[]
  routines: RoutineViewUI[]
  now: number
}): NeedsItem[] {
  const approvals: NeedsItem[] = q.approvals.map((r) => ({
    id: r.id, kind: 'approval', who: approvalWho(r), text: r.action,
    command: r.target ?? r.patterns[0], at: r.askedAt,
  }))
  const questions: NeedsItem[] = q.questions.map((r) => ({
    id: r.id, kind: 'question', who: r.who, text: r.title, at: r.askedAt,
  }))
  const results: NeedsItem[] = []
  for (const r of q.routines) {
    const run = r.lastRun
    if (!run || run.status !== 'ready') continue
    const at = run.finishedAt ?? run.startedAt ?? run.scheduledFor
    if (!isToday(at, q.now)) continue
    results.push({ id: run.id, kind: 'result', who: r.name, text: firstLine(run.summary), at })
  }
  return [...approvals.sort(oldestFirst), ...questions.sort(oldestFirst), ...results.sort(oldestFirst)]
}
