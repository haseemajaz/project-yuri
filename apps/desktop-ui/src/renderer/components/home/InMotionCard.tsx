import { useEffect, useMemo, useState } from 'react'
import { useJobsStore, visibleJobs } from '../../stores/jobs'
import { useAgentWatchStore } from '../../stores/agent-watch'
import { useBrainTasksStore } from '../../stores/brainTasks'
import { useSpecialistsStore } from '../../stores/specialists'
import { useRunDrawerStore } from '../../stores/runDrawer'
import { specialistHex } from '../../lib/team/specialist-ui'
import { inMotion, type MotionRow } from '../../lib/home/in-motion'
import { isCancellable, isFinished, stageLabel, taskElapsed, type BrainProgress } from '../../lib/brain-progress'

const TAG: Record<MotionRow['tag'], { label: string; cls: string }> = {
  running: { label: 'Running', cls: 'tag run' },
  waiting: { label: 'Waiting on you', cls: 'tag attn' },
  idle: { label: 'Idle', cls: 'tag' },
  done: { label: 'Done', cls: 'tag' },
  failed: { label: 'Failed', cls: 'tag bad' },
}

/** One of her own runs: stage chip, elapsed, model label, the latest log line. */
function BrainRow({ row, task, now, onSend }: {
  row: MotionRow
  task: BrainProgress
  now: number
  onSend: (msg: Record<string, unknown>) => void
}) {
  const last = task.log[task.log.length - 1]?.text
  const finished = isFinished(task)
  const spec = useSpecialistsStore((s) => (task.specialistId ? s.specialists.find((sp) => sp.id === task.specialistId) : undefined))
  const hue = spec ? specialistHex(spec.color) : undefined
  return (
    <li className={`mrow brain${finished ? ' fin' : ''}`} data-stage={task.stage}>
      {/* A specialist's run wears its colour; the animated orbs live only around Yuri and on Team → Live. */}
      <span className="av" data-tone={row.tag} data-sp={hue ? true : undefined} style={hue ? ({ '--sp': hue } as React.CSSProperties) : undefined}>
        {row.initials}
      </span>
      <div>
        <button type="button" className="mmain" onClick={() => useRunDrawerStore.getState().open(task.taskId)}>
          <span className="name">{row.name}</span>
          <span className="sub">
            <span className="stg">{stageLabel(task)}</span>
            {' · '}{taskElapsed(task, now)}{task.model ? ` · ${task.model}` : ''}
          </span>
          {last && <span className="sub last">{last}</span>}
        </button>
      </div>
      <span className="mside">
        <span className={TAG[row.tag].cls}>{TAG[row.tag].label}</span>
        {isCancellable(task) && (
          <button type="button" className="mcancel" aria-label={`Cancel ${row.name}`} onClick={() => onSend({ type: 'cancel_brain_task', taskId: task.taskId })}>
            Cancel
          </button>
        )}
      </span>
    </li>
  )
}

/** Her running tasks (with live progress) and the user's own live agent sessions, waiting ones first. */
export default function InMotionCard({ now, onSend }: { now: number; onSend: (msg: Record<string, unknown>) => void }) {
  const jobsMap = useJobsStore((s) => s.jobs)
  const dismissed = useJobsStore((s) => s.dismissed)
  const sessions = useAgentWatchStore((s) => s.sessions)
  const brain = useBrainTasksStore((s) => s.tasks)
  const specialists = useSpecialistsStore((s) => s.specialists)
  // Elapsed time moves each second, but only while one of her tasks runs.
  const [tick, setTick] = useState(() => Date.now())
  const live = brain.some((t) => !isFinished(t))
  useEffect(() => {
    if (!live) return
    const id = setInterval(() => setTick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [live])
  const clock = Math.max(now, tick)
  const rows = useMemo(
    () => inMotion({ jobs: visibleJobs({ jobs: jobsMap, dismissed }), sessions, now: clock, brain, specialists }),
    [jobsMap, dismissed, sessions, clock, brain, specialists],
  )

  return (
    <article className="gcard">
      <div className="ghead"><b>In motion</b>{rows.length > 0 && <span>· {rows.length}</span>}</div>
      {rows.length === 0 ? (
        <div className="gempty">Nothing running right now.</div>
      ) : (
        <ul className="motion">
          {rows.map((r) => r.progress ? (
            <BrainRow key={r.id} row={r} task={r.progress} now={clock} onSend={onSend} />
          ) : (
            <li className="mrow" key={r.id}>
              <span className="av" data-tone={r.tag}>{r.initials}</span>
              <div>
                <div className="name">{r.name}</div>
                {r.sub && <div className="sub">{r.sub}</div>}
              </div>
              <span className={TAG[r.tag].cls}>{TAG[r.tag].label}</span>
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}
