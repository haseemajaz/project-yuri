import { approvalWho, type ApprovalReply, type ApprovalRequest } from '../stores/permissions'

/** Kinds the codebase treats as needing a deliberate yes: never answered in bulk, always a card of their own. */
const SOLO_KINDS: ReadonlySet<string> = new Set(['routine_allow_changes', 'specialist_rights', 'destructive_shell', 'over_budget', 'harness_proposal', 'self_change'])
export const isSoloApproval = (r: { kind?: string }): boolean => !!r.kind && SOLO_KINDS.has(r.kind)

/**
 * Which card an approval belongs on: one per asking agent session. `who` first, so two agents
 * that happen to share a session id never merge; then the session; else the job the card carries
 * (Claude Code / agy job cards ride Yuri's broker with an empty session). A connector-broker card
 * (`yuri-conn-`) with neither — a voice connector write, the user's own "(yours)" agents, a job
 * that could not be named — is keyed by its own id: never grouped with anything. Yuri's own
 * direct-tool approvals all share one card (`who` alone), except a deliberate-yes kind, which is
 * always alone.
 *
 * The daemon applies the SAME rule to coalesce notifications and spoken notes
 * (apps/daemon/src/approval-burst.ts). Both copies are asserted against
 * approval-group-keys.fixture.ts — change both, and the table, together.
 */
export function approvalGroupKey(r: { id: string; who?: string; sessionId: string; kind?: string; job?: { id: string } }): string {
  const who = r.who ?? 'opencode'
  if (isSoloApproval(r)) return `${who}|id:${r.id}`
  if (r.sessionId) return `${who}|s:${r.sessionId}`
  if (r.job?.id) return `${who}|j:${r.job.id}`
  if (r.id.startsWith('yuri-conn-')) return `${who}|id:${r.id}`
  return who
}

export interface ApprovalGroup {
  key: string
  /** Who is asking, as the single toast named it ("claude job aaaa", "Claude Code", "Yuri"). */
  who: string
  /** The job's task, when a job asked. */
  task?: string
  /** Oldest first. */
  requests: ApprovalRequest[]
}

/** Approvals as one group per asking session; groups oldest first (the longest-blocked on top). */
export function groupApprovals(reqs: readonly ApprovalRequest[]): ApprovalGroup[] {
  const byKey = new Map<string, ApprovalRequest[]>()
  for (const r of [...reqs].sort((a, b) => a.askedAt - b.askedAt)) {
    const k = approvalGroupKey(r)
    const list = byKey.get(k)
    if (list) list.push(r)
    else byKey.set(k, [r])
  }
  // Map keeps insertion order, and insertion went oldest first, so groups are already in order.
  return [...byKey].map(([key, requests]) => {
    const task = requests.find((r) => r.job?.task)?.job?.task
    return { key, who: approvalWho(requests[0]), ...(task ? { task } : {}), requests }
  })
}

export interface PermissionReplyMessage { type: 'permission_reply'; id: string; reply: ApprovalReply }

/**
 * "Allow all" / "Reject all": one reply per row. Bulk allow is always `once` — a permanent grant
 * stays a per-row click. `snapshot` is the ids the user had in view when the bulk buttons were
 * enabled (lib/bulk-gate.ts): a row that arrived since is NOT answered. Rows whose answer is
 * already on its way, and snapshot ids that have since resolved, are skipped.
 */
export function bulkReplies(
  group: ApprovalGroup, reply: 'once' | 'reject', sending: Record<string, true> = {}, snapshot?: readonly string[],
): PermissionReplyMessage[] {
  const seen = snapshot ? new Set(snapshot) : null
  return group.requests
    .filter((r) => !sending[r.id] && (!seen || seen.has(r.id)))
    .map((r) => ({ type: 'permission_reply', id: r.id, reply }))
}
