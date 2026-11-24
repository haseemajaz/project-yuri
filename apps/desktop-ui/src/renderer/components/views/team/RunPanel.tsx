import { useEffect, useMemo, useState } from 'react'
import { useBrainTasksStore } from '../../../stores/brainTasks'
import { useSpecialistsStore } from '../../../stores/specialists'
import { usePermissionsStore } from '../../../stores/permissions'
import { useAgentWatchStore } from '../../../stores/agent-watch'
import { useSpendStore } from '../../../stores/spend'
import { useSettingsStore } from '../../../stores/settings'
import { isCancellable, stageLabel, taskElapsed, waitingLine } from '../../../lib/brain-progress'
import { levelLabel, modelDisplayName } from '../../../lib/team/specialist-ui'
import { reasonTypeLabel } from '../../../lib/team/decisions'
import { Icon } from '../../ui'

export interface RunPanelProps {
  taskId: string
  onClose: () => void
  onSend: (msg: Record<string, unknown>) => void
  onOpenEditSpecialist?: (specialistId: string) => void
  titleId?: string
}

export default function RunPanel({
  taskId,
  onClose,
  onSend,
  onOpenEditSpecialist,
  titleId,
}: RunPanelProps) {
  const tasks = useBrainTasksStore((s) => s.tasks)
  const specialists = useSpecialistsStore((s) => s.specialists)
  const liveDecisions = useSpecialistsStore((s) => s.liveDecisions)
  const requests = usePermissionsStore((s) => s.requests)
  const markSending = usePermissionsStore((s) => s.markSending)
  const questions = useAgentWatchStore((s) => s.questions)
  const spendState = useSpendStore((s) => s.state)
  const thinkerModels = useSettingsStore((s) => s.thinkerModels)

  const task = tasks.find((t) => t.taskId === taskId)
  const runDecisions = liveDecisions.filter((row) => row.runId === task?.jobId || row.runId === task?.taskId)

  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const modelLabel =
    (task?.model ? modelDisplayName(thinkerModels?.agents, task.agent, task.model) : '') ||
    'the model'

  const specialist = task?.specialistId
    ? specialists.find((s) => s.id === task.specialistId)
    : undefined

  // Pending approval cards for this session
  const pendingApproval = useMemo(() => {
    if (!task?.sessionId) return null
    return Object.values(requests).find((r) => r.sessionId === task.sessionId)
  }, [requests, task?.sessionId])

  // Pending questions for this session
  const pendingQuestion = useMemo(() => {
    if (!task?.sessionId) return null
    return Object.values(questions).find((q) => q.sessionId === task.sessionId)
  }, [questions, task?.sessionId])

  // Cost from spend_state
  const costUsd = useMemo(() => {
    if (!spendState) return null
    const topMatch = spendState.today.top.find(
      (item) => item.refId === task?.jobId || item.refId === taskId
    )
    if (topMatch) return `$${topMatch.costUsd.toFixed(2)}`
    return '—'
  }, [spendState, task?.jobId, taskId])

  if (!task) return null

  const title = specialist ? specialist.name : task.kind === 'think' ? "Yuri's brain" : task.title || task.kind
  const agentDisplay = task.agent === 'claude' ? 'Claude Code' : task.agent === 'agy' ? 'Antigravity' : task.agent === 'codex' ? 'Codex' : task.agent

  const handleStop = () => {
    onSend({ type: 'cancel_brain_task', taskId: task.taskId })
  }

  const handleReplyApproval = (reqId: string, reply: 'once' | 'reject') => {
    markSending(reqId)
    onSend({ type: 'permission_reply', id: reqId, reply })
  }

  const handleReplyQuestion = (qId: string, text: string) => {
    onSend({ type: 'agent_question_reply', id: qId, answers: [text] })
  }

  return (
    <aside className="sidepanel tm-side" data-open="true" aria-label="Run sidepanel">
      <header className="sidepanel-head">
        <div>
          <span className="sidepanel-badge">
            {agentDisplay} · {task.model ? modelDisplayName(thinkerModels?.agents, task.agent, task.model) : 'model'}
            {task.toolUseCount !== undefined && <> · {task.toolUseCount} tools</>}
            {task.tokens !== undefined && <> · {task.tokens.toLocaleString()} tokens</>}
          </span>
          <h3 id={titleId}>{title}</h3>
          <p className="sidepanel-sub">{task.title || title}</p>
        </div>
        <button
          type="button"
          className="iconbtn"
          onClick={onClose}
          aria-label="Close"
        >
          <Icon name="close" size={14} />
        </button>
      </header>

      <div className="sidepanel-actions" style={{ display: 'flex', gap: 8, padding: '8px 18px' }}>
        {isCancellable(task) && (
          <button type="button" className="btn danger" onClick={handleStop}>
            Stop
          </button>
        )}
        {specialist && onOpenEditSpecialist && (
          <button
            type="button"
            className="btn"
            onClick={() => onOpenEditSpecialist(specialist.id)}
          >
            Edit specialist
          </button>
        )}
      </div>

      <div className="sidepanel-body scrollarea" style={{ padding: '0 18px 18px' }}>
        {pendingApproval && (
          <div className="tm-ask">
            <div className="flabel">Needs your OK</div>
            <div className="tm-asktxt">{pendingApproval.action}</div>
            {pendingApproval.target && (
              <pre className="approval-target" style={{ margin: '6px 0', fontSize: 11, background: 'var(--bg)', padding: 6, borderRadius: 4 }}>
                {pendingApproval.target}
              </pre>
            )}
            <div className="frow" style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button
                type="button"
                className="btn primary"
                onClick={() => handleReplyApproval(pendingApproval.id, 'once')}
              >
                Allow once
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => handleReplyApproval(pendingApproval.id, 'reject')}
              >
                Reject
              </button>
            </div>
          </div>
        )}

        {pendingQuestion && (
          <div className="tm-ask q">
            <div className="flabel">Asks you</div>
            <div className="tm-asktxt">{pendingQuestion.title}</div>
            {pendingQuestion.detail && (
              <p style={{ fontSize: 11.5, margin: '4px 0' }}>{pendingQuestion.detail}</p>
            )}
            <div className="frow" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn primary"
                onClick={() => handleReplyQuestion(pendingQuestion.id, 'Yes')}
              >
                Send answer
              </button>
            </div>
          </div>
        )}

        <dl className="tm-facts">
          <div>
            <dt>Stage</dt>
            <dd>{stageLabel(task)}</dd>
          </div>
          <div>
            <dt>Elapsed</dt>
            <dd>{taskElapsed(task, now)}</dd>
          </div>
          <div>
            <dt>Cost</dt>
            <dd>{costUsd}</dd>
          </div>
          <div>
            <dt>Permission</dt>
            <dd>{specialist ? levelLabel(specialist.permission) : 'Standard'}</dd>
          </div>
        </dl>

        {runDecisions.length > 0 && <section className="tm-run-decisions" aria-label="Live decisions">
          <div className="flabel">Live decisions</div>
          {runDecisions.map((row) => (
            <div className="tm-run-decision" key={row.id}>
              Yuri {row.decision === 'allow' ? 'allowed' : row.decision === 'deny' ? 'declined' : 'sent to you'} <code>{row.target}</code> · {reasonTypeLabel[row.reasonType]}
            </div>
          ))}
        </section>}

        <div className="flabel" style={{ marginTop: 12 }}>Live transcript</div>
        <pre className="mlog tm-log" role="log" aria-label="Live transcript">
          {task.log.length > 0
            ? task.log
                .map(
                  (l) =>
                    `${new Date(l.at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}  ${l.text}`
                )
                .join('\n')
            : waitingLine(task, modelLabel, now)}
        </pre>
      </div>
    </aside>
  )
}
