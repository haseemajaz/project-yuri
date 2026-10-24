import { useMemo } from 'react'
import { useJobsStore, visibleJobs } from '../../stores/jobs'
import { useAgentWatchStore } from '../../stores/agent-watch'
import { inMotion, type MotionRow } from '../../lib/home/in-motion'

const TAG: Record<MotionRow['tag'], { label: string; cls: string }> = {
  running: { label: 'Running', cls: 'tag run' },
  waiting: { label: 'Waiting on you', cls: 'tag attn' },
  idle: { label: 'Idle', cls: 'tag' },
}

/** Her running jobs and the user's own live agent sessions, waiting ones first. */
export default function InMotionCard({ now }: { now: number }) {
  const jobsMap = useJobsStore((s) => s.jobs)
  const dismissed = useJobsStore((s) => s.dismissed)
  const sessions = useAgentWatchStore((s) => s.sessions)
  const rows = useMemo(
    () => inMotion({ jobs: visibleJobs({ jobs: jobsMap, dismissed }), sessions, now }),
    [jobsMap, dismissed, sessions, now],
  )

  return (
    <article className="gcard">
      <div className="ghead"><b>In motion</b>{rows.length > 0 && <span>· {rows.length}</span>}</div>
      {rows.length === 0 ? (
        <div className="gempty">Nothing running right now.</div>
      ) : (
        <ul className="motion">
          {rows.map((r) => (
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
