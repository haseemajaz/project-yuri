import { create } from 'zustand'

/** An opencode approval the daemon is waiting on (daemon brain/permissions.ts). */
export interface ApprovalRequest {
  id: string
  sessionId: string
  directory: string
  kind: string
  patterns: string[]
  always: string[]
  target?: string
  /** "wants to access files outside its folder" */
  action: string
  askedAt: number
  /** Set when a background job asked (rather than her own thinking). */
  job?: { id: string; agent: string; task: string }
  /** Set for Yuri's OWN tool calls (daemon approvals.ts) — no opencode session behind it. */
  who?: string
}

export type ApprovalReply = 'once' | 'always' | 'reject'

interface PermissionsState {
  requests: Record<string, ApprovalRequest>
  /** Ids whose answer has been sent and not yet confirmed — their buttons lock. */
  sending: Record<string, true>
  add: (r: ApprovalRequest) => void
  resolve: (id: string) => void
  snapshot: (rs: ApprovalRequest[]) => void
  markSending: (id: string) => void
}

export const usePermissionsStore = create<PermissionsState>((set) => ({
  requests: {},
  sending: {},
  add: (r) => set((s) => ({ requests: { ...s.requests, [r.id]: r } })),
  resolve: (id) => set((s) => {
    const { [id]: _gone, ...requests } = s.requests
    const { [id]: _sent, ...sending } = s.sending
    return { requests, sending }
  }),
  snapshot: (rs) => set({ requests: Object.fromEntries(rs.map((r) => [r.id, r])), sending: {} }),
  markSending: (id) => set((s) => ({ sending: { ...s.sending, [id]: true } })),
}))

/** Oldest first — the one that has been blocking longest is answered first. */
export function pendingApprovals(s: Pick<PermissionsState, 'requests'>): ApprovalRequest[] {
  return Object.values(s.requests).sort((a, b) => a.askedAt - b.askedAt)
}

/** Who is asking, in a few words: "opencode job b656" or "Her thinking". */
export function approvalWho(r: ApprovalRequest): string {
  if (r.who) return r.who
  return r.job ? `${r.job.agent} job ${r.job.id.replace(/^job_/, '').slice(0, 4)}` : 'Her thinking'
}
