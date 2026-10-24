import { approvalWho, pendingApprovals, toastOptions, usePermissionsStore, type ApprovalReply, type ApprovalRequest } from '../stores/permissions'
import { bulkReplies, groupApprovals, type ApprovalGroup } from '../lib/approval-groups'
import { useBulkGate } from '../lib/use-bulk-gate'
import { Icon } from './ui'

interface Props {
  onReply: (id: string, reply: ApprovalReply) => void
  onOpen: (sessionId: string, directory: string) => void
}

/**
 * opencode approvals, as toasts that stay until answered. A session that asks
 * is PAUSED — a background job reading the user's project from its own folder
 * used to sit there until it timed out, because nothing could see the question.
 *
 * One toast per asking session (lib/approval-groups.ts): an agent that asks for
 * several things at once gets ONE card listing each of them, each row with its
 * own answers, and Allow all / Reject all BELOW the list — enabled only once the
 * whole list has been in view, and answering exactly the rows shown then
 * (lib/bulk-gate.ts). Rows leave as they resolve.
 *
 * Shown in every window; whichever answers first wins, and the daemon clears
 * the rest (it also clears one answered in the opencode window itself).
 */
export default function ApprovalToasts({ onReply, onOpen }: Props) {
  const state = usePermissionsStore()
  const groups = groupApprovals(pendingApprovals(state))
  if (groups.length === 0) return null

  const answer = (r: ApprovalRequest, reply: ApprovalReply) => {
    state.markSending(r.id)
    onReply(r.id, reply)
  }
  const answerAll = (g: ApprovalGroup, reply: 'once' | 'reject', snapshot: readonly string[]) => {
    for (const m of bulkReplies(g, reply, state.sending, snapshot)) {
      state.markSending(m.id)
      onReply(m.id, m.reply)
    }
  }

  return (
    <div className="toasts approvals" aria-live="polite">
      {groups.map((g) => g.requests.length === 1
        ? <SingleApproval key={g.key} r={g.requests[0]} busy={!!state.sending[g.requests[0].id]} onAnswer={answer} onOpen={onOpen} />
        : <GroupApproval key={g.key} g={g} sending={state.sending} onAnswer={answer} onAnswerAll={answerAll} onOpen={onOpen} />)}
    </div>
  )
}

function OpenButton({ r, onOpen }: { r: ApprovalRequest; onOpen: Props['onOpen'] }) {
  // Yuri's own requests and the user's own agents have no opencode session to open.
  if (!toastOptions(r).openSession) return null
  return (
    <button type="button" className="btn" onClick={() => onOpen(r.sessionId, r.directory)} title="See the session in opencode" aria-label="Open the session in opencode">
      <Icon name="external" size={12} />
    </button>
  )
}

function AlwaysButton({ r, busy, onAnswer, describedBy }: {
  r: ApprovalRequest
  busy: boolean
  onAnswer: (r: ApprovalRequest, reply: ApprovalReply) => void
  describedBy?: string
}) {
  if (!toastOptions(r).always) return null
  return (
    <button
      type="button" className="btn" disabled={busy} onClick={() => onAnswer(r, 'always')} aria-describedby={describedBy}
      title={r.always.length ? `From now on, allow: ${r.always.join(', ')}` : 'Allow this kind of request from now on'}
    >
      Always
    </button>
  )
}

function SingleApproval({ r, busy, onAnswer, onOpen }: {
  r: ApprovalRequest
  busy: boolean
  onAnswer: (r: ApprovalRequest, reply: ApprovalReply) => void
  onOpen: Props['onOpen']
}) {
  return (
    <div className="toast approval" role="alertdialog" aria-labelledby={`appr-${r.id}`}>
      <Icon name="alert" />
      <div className="toast-main">
        <div className="toast-title" id={`appr-${r.id}`}>Approval needed</div>
        <div className="toast-detail"><b>{approvalWho(r)}</b> {r.action}</div>
        {r.target && <div className="approval-target mono selectable">{r.target}</div>}
        {r.job?.task && <div className="approval-task" title={r.job.task}>{r.job.task}</div>}
        <div className="approval-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={() => onAnswer(r, 'once')}>Allow once</button>
          <AlwaysButton r={r} busy={busy} onAnswer={onAnswer} />
          <button type="button" className="btn danger" disabled={busy} onClick={() => onAnswer(r, 'reject')}>Deny</button>
          <OpenButton r={r} onOpen={onOpen} />
        </div>
      </div>
    </div>
  )
}

function GroupApproval({ g, sending, onAnswer, onAnswerAll, onOpen }: {
  g: ApprovalGroup
  sending: Record<string, true>
  onAnswer: (r: ApprovalRequest, reply: ApprovalReply) => void
  onAnswerAll: (g: ApprovalGroup, reply: 'once' | 'reject', snapshot: readonly string[]) => void
  onOpen: Props['onOpen']
}) {
  const titleId = `appr-g-${g.requests[0].id}`
  const gate = useBulkGate<HTMLOListElement>(g.requests.map((r) => r.id))
  const open = gate.ids.filter((id) => !sending[id])
  const bulkOff = !gate.enabled || open.length === 0
  const hintId = `appr-bulk-hint-${g.requests[0].id}`
  return (
    <div className="toast approval approval-group" role="alertdialog" aria-labelledby={titleId}>
      <Icon name="alert" />
      <div className="toast-main">
        <div className="toast-title" id={titleId}>{g.requests.length} approvals needed</div>
        <div className="toast-detail"><b>{g.who}</b> is waiting on each of these</div>
        {g.task && <div className="approval-task" title={g.task}>{g.task}</div>}
        <ol className="approval-rows" ref={gate.listRef} onScroll={gate.onScroll}>
          {g.requests.map((r) => {
            const busy = !!sending[r.id]
            const descId = `appr-t-${r.id}`
            return (
              <li key={r.id} className="approval-row">
                <div className="approval-row-action" id={r.target ? undefined : descId}>{r.action}</div>
                {r.target && <div className="approval-target mono selectable" id={descId}>{r.target}</div>}
                <div className="approval-actions">
                  <button type="button" className="btn primary" disabled={busy} aria-describedby={descId} onClick={() => onAnswer(r, 'once')}>Allow</button>
                  <AlwaysButton r={r} busy={busy} onAnswer={onAnswer} describedBy={descId} />
                  <button type="button" className="btn danger" disabled={busy} aria-describedby={descId} onClick={() => onAnswer(r, 'reject')}>Reject</button>
                </div>
              </li>
            )
          })}
        </ol>
        {/* Below the list, so they are reached after the rows; once per row, never Always in bulk. */}
        <div className="approval-actions approval-bulk">
          <button type="button" className="btn primary" disabled={bulkOff} aria-describedby={gate.hint ? hintId : undefined} onClick={() => onAnswerAll(g, 'once', gate.ids)}>Allow all {open.length}</button>
          <button type="button" className="btn danger" disabled={bulkOff} aria-describedby={gate.hint ? hintId : undefined} onClick={() => onAnswerAll(g, 'reject', gate.ids)}>Reject all {open.length}</button>
          <OpenButton r={g.requests[0]} onOpen={onOpen} />
          {gate.hint && <span className="approval-bulk-hint" id={hintId}>{gate.hint}</span>}
        </div>
      </div>
    </div>
  )
}
