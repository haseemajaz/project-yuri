import type { AgentKind, NotchSession, PendingRequest } from '@yuri/agent-watch'
import type { JobView } from '../stores/jobs'
import { approvalWho, type ApprovalRequest } from '../stores/permissions'
import { approvalGroupKey } from '../lib/approval-groups'
import { withGroup } from './approval-batch'
import type { TaskViewUI } from '../stores/routines'
import type { LinkState, VoiceState } from './host'

/** How long a finished job stays in the notch before it is history. */
export const DONE_WINDOW_MS = 30 * 60_000

const AGENTS: readonly AgentKind[] = ['opencode', 'claude', 'antigravity']

export function approvalToRequest(r: ApprovalRequest): PendingRequest {
  return withGroup({
    id: r.id,
    kind: 'approval',
    title: r.action,
    detail: r.target ?? (r.patterns.join(' ') || undefined),
    choices: [
      { id: 'once', label: 'Yes', primary: true },
      ...(r.always.length > 0 ? [{ id: 'always', label: 'Always' }] : []),
      { id: 'reject', label: 'No' },
    ],
    askedAt: r.askedAt,
  }, approvalGroupKey(r))
}

function jobSession(j: JobView, now: number): NotchSession | null {
  if (j.status === 'cancelled') return null
  if (j.status !== 'running' && now - (j.endTime ?? j.startTime) > DONE_WINDOW_MS) return null
  return {
    id: `job:${j.id}`,
    source: 'yuri',
    agent: AGENTS.includes(j.agent as AgentKind) ? (j.agent as AgentKind) : 'opencode',
    name: (j.brief || j.task).slice(0, 60),
    folder: j.cwd,
    state: j.status === 'running' ? 'working' : j.status === 'completed' ? 'done' : 'error',
    activity: j.status === 'failed' ? j.error : undefined,
    model: j.model,
    pending: [],
    startedAt: j.startTime,
    updatedAt: j.endTime ?? j.startTime,
  }
}

/** Yuri's own work — jobs, running tasks and her pending approvals — as notch sessions. */
export function toYuriSessions(input: { jobs: JobView[]; tasks: TaskViewUI[]; approvals: ApprovalRequest[]; now: number }): NotchSession[] {
  const sessions: NotchSession[] = []
  const byJob = new Map<string, NotchSession>()
  for (const j of input.jobs) {
    const s = jobSession(j, input.now)
    if (!s) continue
    sessions.push(s)
    byJob.set(j.id, s)
  }
  for (const t of input.tasks) {
    sessions.push({
      id: `task:${t.id}`, source: 'yuri', agent: 'yuri', name: t.label, state: 'working',
      activity: t.cadence, pending: [], startedAt: t.startedAt, updatedAt: t.startedAt,
    })
  }
  // An asker with no job row (her thinking, her own tools, a job that already left) gets ONE row
  // per approval group, so several requests at once are one grouped card, not a row each.
  const byGroup = new Map<string, NotchSession>()
  for (const a of [...input.approvals].sort((x, y) => x.askedAt - y.askedAt)) {
    // The user's own agents' approvals (aw-) are attached to their sessions by user-sessions.ts.
    if (a.id.startsWith('aw-')) continue
    const req = approvalToRequest(a)
    const key = approvalGroupKey(a)
    const owner = (a.job ? byJob.get(a.job.id) : undefined) ?? byGroup.get(key)
    if (owner) {
      owner.pending.push(req)
      owner.state = 'asks'
      owner.updatedAt = Math.max(owner.updatedAt, a.askedAt)
      continue
    }
    const s: NotchSession = {
      id: `approval:${key}`, source: 'yuri', agent: 'yuri', name: approvalWho(a), state: 'asks',
      folder: a.directory || undefined, pending: [req], startedAt: a.askedAt, updatedAt: a.askedAt,
    }
    byGroup.set(key, s)
    sessions.push(s)
  }
  return sessions
}

export function headerLine(link: LinkState, state: VoiceState | undefined): string {
  if (link === 'down') return "Yuri's daemon isn't running"
  if (link === 'connecting') return 'Connecting…'
  switch (state) {
    // No "say approve" here: voice answers only the user's own sessions (Phase 2), never Yuri's.
    case 'listening': return 'Listening'
    case 'speaking': return 'Speaking'
    case 'disconnected': return 'Voice off · click her to talk'
    default: return 'Here'
  }
}

/** The header's voice button. Connecting needs the daemon; a start in progress can be stopped. */
export function voiceButton(link: LinkState, state: VoiceState | undefined): { label: string; on: boolean; disabled: boolean } {
  if (!state || state === 'disconnected') return { label: 'Connect voice', on: false, disabled: link !== 'up' }
  return { label: state === 'connecting' ? 'Connecting…' : 'Disconnect', on: true, disabled: false }
}

/**
 * Yuri's sessions as the notch may show them: none while the daemon link is not up. Her
 * stores keep their last snapshot through a drop, and a card answered then would be
 * delivered to a restarted daemon that never asked.
 */
export function yuriSessionsFor(link: LinkState, input: Parameters<typeof toYuriSessions>[0]): NotchSession[] {
  return link === 'up' ? toYuriSessions(input) : []
}
