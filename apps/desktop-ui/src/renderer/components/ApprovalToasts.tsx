import { approvalWho, pendingApprovals, toastOptions, usePermissionsStore, type ApprovalReply, type ApprovalRequest } from '../stores/permissions'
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
 * Shown in every window; whichever answers first wins, and the daemon clears
 * the rest (it also clears one answered in the opencode window itself).
 */
export default function ApprovalToasts({ onReply, onOpen }: Props) {
  const state = usePermissionsStore()
  const list = pendingApprovals(state)
  if (list.length === 0) return null

  const answer = (r: ApprovalRequest, reply: ApprovalReply) => {
    state.markSending(r.id)
    onReply(r.id, reply)
  }

  return (
    <div className="toasts approvals" aria-live="polite">
      {list.map((r) => {
        const busy = !!state.sending[r.id]
        return (
          <div key={r.id} className="toast approval" role="alertdialog" aria-labelledby={`appr-${r.id}`}>
            <Icon name="alert" />
            <div className="toast-main">
              <div className="toast-title" id={`appr-${r.id}`}>Approval needed</div>
              <div className="toast-detail"><b>{approvalWho(r)}</b> {r.action}</div>
              {r.target && <div className="approval-target mono selectable">{r.target}</div>}
              {r.job?.task && <div className="approval-task" title={r.job.task}>{r.job.task}</div>}
              <div className="approval-actions">
                <button type="button" className="btn primary" disabled={busy} onClick={() => answer(r, 'once')}>Allow once</button>
                {toastOptions(r).always && (
                  <button
                    type="button" className="btn" disabled={busy} onClick={() => answer(r, 'always')}
                    title={r.always.length ? `From now on, allow: ${r.always.join(', ')}` : 'Allow this kind of request from now on'}
                  >
                    Always
                  </button>
                )}
                <button type="button" className="btn danger" disabled={busy} onClick={() => answer(r, 'reject')}>Deny</button>
                {/* Yuri's own requests and the user's own agents have no opencode session to open. */}
                {toastOptions(r).openSession && (
                  <button type="button" className="btn" onClick={() => onOpen(r.sessionId, r.directory)} title="See the session in opencode" aria-label="Open the session in opencode">
                    <Icon name="external" size={12} />
                  </button>
                )}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
