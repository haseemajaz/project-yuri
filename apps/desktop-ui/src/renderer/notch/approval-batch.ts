import type { PendingRequest } from '@yuri/agent-watch'

/**
 * The approval group a notch request belongs to (lib/approval-groups.ts approvalGroupKey), carried
 * on the request itself: PendingRequest is the agent-watch package's type, and this is the
 * renderer's own grouping, so it rides as an extra field the package never reads.
 */
type Grouped = PendingRequest & { group?: string }

export function withGroup(r: PendingRequest, group: string): PendingRequest {
  return { ...r, group } as Grouped
}
const groupOf = (r: PendingRequest): string => (r as Grouped).group ?? ''

/** A batch's identity for React: its approval group, stable while rows come and go. */
export const batchKey = (batch: readonly PendingRequest[]): string => groupOf(batch[0])
/** A key ending in its own id (a deliberate yes — routine_allow_changes, destructive_shell,
 *  over_budget, self_change, see lib/approval-groups.ts SOLO_KINDS — or a connector write with no session)
 *  never batches. */
const solo = (r: PendingRequest): boolean => groupOf(r).endsWith(`|id:${r.id}`)

/** A notch approval that "Allow all" / "Reject all" can answer: it offers both once and reject. */
const bulkable = (r: PendingRequest): boolean =>
  r.kind === 'approval' && !solo(r) && r.choices.some((c) => c.id === 'once') && r.choices.some((c) => c.id === 'reject')

/** A session's approvals that can be answered together, oldest first. */
export function approvalBatch(pending: readonly PendingRequest[]): PendingRequest[] {
  return pending.filter(bulkable).sort((a, b) => a.askedAt - b.askedAt)
}

/**
 * How a session row's waiting requests are drawn, grouped exactly like the main window's cards
 * (session over job): each approval group with two or more answerable approvals becomes ONE
 * batch card (Allow all / Reject all); a lone approval, a deliberate-yes one, questions and
 * terminal-only cards stay as they were. Batches oldest first.
 */
export function splitPending(pending: readonly PendingRequest[]): { batches: PendingRequest[][]; single: PendingRequest[] } {
  const byGroup = new Map<string, PendingRequest[]>()
  for (const r of approvalBatch(pending)) {
    const list = byGroup.get(groupOf(r))
    if (list) list.push(r)
    else byGroup.set(groupOf(r), [r])
  }
  const batches = [...byGroup.values()].filter((b) => b.length >= 2)
  const batched = new Set(batches.flat().map((r) => r.id))
  return { batches, single: pending.filter((r) => !batched.has(r.id)) }
}
