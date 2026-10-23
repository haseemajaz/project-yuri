import type { AgentKind, NotchSession, PendingRequest, RequestChoice } from '@yuri/agent-watch'
import type { ApprovalRequest } from '../stores/permissions'
import type { WatchedRequestUI } from '../stores/agent-watch'
import { approvalGroupKey } from '../lib/approval-groups'
import { withGroup } from './approval-batch'

/** The user's agent approvals ride the permission channel under this id prefix (daemon notch/agent-watch.ts). */
export const WATCHED_PREFIX = 'aw-'
export const isWatchedId = (id: string): boolean => id.startsWith(WATCHED_PREFIX)

const AGENT_BY_WHO: Record<string, AgentKind> = { 'Claude Code': 'claude', OpenCode: 'opencode', Antigravity: 'antigravity', Hermes: 'hermes' }

/**
 * The buttons on a user-session approval. Built here, on the host side, so NotchPanel stays
 * a generic renderer: when the notch cannot answer (it holds nothing for that agent) the only
 * honest choice is to point at the terminal.
 */
export function approvalChoices(r: { canAnswer: boolean; canAlways: boolean }): RequestChoice[] {
  if (!r.canAnswer) return [{ id: 'release', label: 'Answer in iTerm ↗' }]
  return [
    { id: 'once', label: 'Yes', primary: true },
    ...(r.canAlways ? [{ id: 'always', label: 'Always' }] : []),
    { id: 'reject', label: 'No' },
    { id: 'release', label: 'Answer in terminal ↗' },
  ]
}

function approvalRequest(a: ApprovalRequest): PendingRequest {
  return withGroup({
    id: a.id,
    kind: 'approval',
    title: a.action,
    detail: a.target ?? (a.patterns.join(' ') || undefined),
    // Every watched approval the daemon sends is answerable from here (agy's run_command included);
    // "always" is offered when the agent offered it (never for agy).
    choices: approvalChoices({ canAnswer: true, canAlways: a.always.length > 0 }),
    askedAt: a.askedAt,
  }, approvalGroupKey(a))
}

function questionRequest(q: WatchedRequestUI): PendingRequest {
  return {
    id: q.id,
    kind: 'question',
    title: q.questions?.[0]?.question ?? q.title,
    detail: q.detail,
    // Yuri's own question has no terminal to hand back to.
    choices: q.who === 'Yuri' || q.id.startsWith('yuri-form-') ? [] : [{ id: 'release', label: 'Answer in terminal ↗' }],
    questions: q.questions,
    askedAt: q.askedAt,
  }
}

/**
 * The user's own sessions with their waiting approvals and questions attached. This runs
 * BEFORE grouping and sorting (they order by pending.length). A request whose session the
 * daemon has not reported gets a row of its own, named by who is asking.
 */
export function userSessionsWithRequests(sessions: NotchSession[], approvals: ApprovalRequest[], questions: WatchedRequestUI[]): NotchSession[] {
  const out = sessions.map((s) => ({ ...s, pending: [...s.pending] }))
  const attach = (sessionId: string, req: PendingRequest, agent: AgentKind, who: string, cwd?: string) => {
    // A session the daemon has not reported still gets ONE row for all its requests (keyed like
    // the main window's approval cards), so a burst of them is one grouped card.
    const orphanId = `aw:${who}|${sessionId}`
    let s = out.find((x) => x.id === `${agent}:${sessionId}`) ?? out.find((x) => x.id === orphanId)
    if (!s) {
      s = { id: orphanId, agent, source: 'user', name: who, folder: cwd || undefined, state: 'asks', pending: [], startedAt: req.askedAt, updatedAt: req.askedAt }
      out.push(s)
    }
    s.pending.push(req)
    s.state = 'asks'
    s.updatedAt = Math.max(s.updatedAt, req.askedAt)
  }
  for (const a of approvals) {
    if (!isWatchedId(a.id)) continue
    attach(a.sessionId, approvalRequest(a), AGENT_BY_WHO[a.who ?? ''] ?? 'claude', a.who ?? 'Agent', a.directory)
  }
  for (const q of questions) attach(q.sessionId, questionRequest(q), q.agent, q.who, q.cwd)
  for (const s of out) s.pending.sort((a, b) => a.askedAt - b.askedAt)
  return out
}
