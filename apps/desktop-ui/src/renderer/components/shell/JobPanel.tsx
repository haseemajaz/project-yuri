import { useEffect, useState } from 'react'
import type { JobView } from '../../stores/jobs'
import { useThinkerStore } from '../../stores/thinker'
import { agentLabel, canOpenInTerminal } from '../../lib/brain-progress'

/** "1m 04s" — a running job's age, or how long a finished one took. */
export function elapsed(job: Pick<JobView, 'startTime' | 'endTime'>, now: number): string {
  const s = Math.max(0, Math.round(((job.endTime ?? now) - job.startTime) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return `${m}m ${String(s % 60).padStart(2, '0')}s`
}

/** The dot colour for a job, in the same tones the rest of the dock uses. */
export function jobTone(status: JobView['status']): 'warn' | 'good' | 'bad' | '' {
  if (status === 'running') return 'warn'
  if (status === 'completed') return 'good'
  if (status === 'failed') return 'bad'
  return ''
}

/**
 * One background agent, live: what it was asked, where it runs, how long it has
 * been going, and everything it has done so far — streamed from the daemon as
 * it happens. The body is the dock's scroll area, so the transcript follows the
 * newest line the same way the conversation does.
 */
export default function JobPanel({ job, onCancel, onOpenOpencode, onOpenTerminal }: {
  job: JobView
  onCancel: (id: string) => void
  /** Open this job's session in the opencode window. */
  onOpenOpencode: (job: JobView) => void
  /** Open this job's session in a new terminal tab, on Yuri's pinned opencode. */
  onOpenTerminal: (job: JobView) => void
}) {
  const terminal = useThinkerStore((s) => (s.terminalFor === job.sessionId ? s.terminal : null))
  const running = job.status === 'running'
  const [now, setNow] = useState(() => Date.now())
  // Tick only while it runs; a finished job's duration is fixed.
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [running])

  const why = job.error
    ?? (job.signal ? `killed by ${job.signal}` : job.exitCode != null && job.exitCode !== 0 ? `exited with code ${job.exitCode}` : undefined)

  return (
    <div className="jobpanel">
      <div className="jobpanel-head">
        <span className={`dotmark ${jobTone(job.status)}`} aria-hidden="true" />
        <b>{agentLabel(job.agent)}</b>
        <span className="jobpanel-status">{job.status} · {elapsed(job, now)}{job.model ? ` · ${job.model}` : ''}</span>
        <span className="jobpanel-actions">
          {job.agent === 'opencode' && job.sessionId && (
            <button type="button" className="btn" onClick={() => onOpenOpencode(job)} title="See the full session, live, in opencode — and talk to it">
              Open in opencode
            </button>
          )}
          {canOpenInTerminal(job) && (
            <button type="button" className="btn" onClick={() => onOpenTerminal(job)} title="Join this session from a new iTerm tab">
              Open in terminal
            </button>
          )}
          {running && (
            <button type="button" className="btn danger" onClick={() => onCancel(job.id)}>
              Cancel
            </button>
          )}
        </span>
      </div>
      {terminal && !terminal.ok && terminal.error && <p className="jobpanel-cwd">{terminal.error}</p>}
      {job.continuedFrom && (
        <p className="jobpanel-cwd mono">continues {job.continuedFrom} in the same session</p>
      )}
      {job.task && <p className="jobpanel-task selectable">{job.task}</p>}
      {job.brief && (
        <details className="jobbrief">
          <summary>Context sent to the agent</summary>
          <pre className="selectable">{job.brief}</pre>
        </details>
      )}
      {job.cwd && <p className="jobpanel-cwd mono selectable">{job.cwd}</p>}
      {job.status === 'failed' && why && <p className="jobpanel-why selectable">{why}</p>}
      {job.output ? (
        <pre className="jobpanel-out selectable">{job.output}</pre>
      ) : (
        <div className="dthread-empty">
          {running ? 'Started — waiting for its first step…' : 'It finished without printing anything.'}
        </div>
      )}
    </div>
  )
}
