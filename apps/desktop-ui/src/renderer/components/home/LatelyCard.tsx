import { useMemo } from 'react'
import { useJobsStore } from '../../stores/jobs'
import { useUIStore } from '../../stores/ui'
import { useRoutinesStore } from '../../stores/routines'
import { lately } from '../../lib/home/lately'
import { whenText } from '../../lib/home/time'

/** The last three things that came out: routine results and finished jobs. */
export default function LatelyCard({ now }: { now: number }) {
  const routines = useRoutinesStore((s) => s.routines)
  const jobsMap = useJobsStore((s) => s.jobs)
  const setView = useUIStore((s) => s.setView)
  const items = useMemo(() => lately({ routines, jobs: Object.values(jobsMap) }), [routines, jobsMap])

  return (
    <article className="gcard">
      <div className="ghead">
        <b>Lately</b>
        <button type="button" className="more" onClick={() => setView('routines')}>All outputs</button>
      </div>
      {items.length === 0 ? (
        <div className="gempty">Nothing finished yet.</div>
      ) : (
        <div className="shelf">
          {items.map((it) => (
            <div className="out" key={`${it.kind}:${it.id}`}>
              <div className="k">{it.kind}</div>
              <div className="ti" title={it.title}>{it.title}</div>
              <div className="wh">{whenText(it.when, now)}</div>
            </div>
          ))}
        </div>
      )}
    </article>
  )
}
