import { useMemo } from 'react'
import { useRoutinesStore } from '../../stores/routines'
import { useSpendStore } from '../../stores/spend'
import { useUIStore } from '../../stores/ui'
import { routinesToday } from '../../lib/home/routines-today'
import { fmtUsd } from '../../lib/spend'

/** Today's routine runs as a timeline, with "now" marked between what ran and what is to come. */
export default function RoutinesTodayCard({ now }: { now: number }) {
  const routines = useRoutinesStore((s) => s.routines)
  const spend = useSpendStore((s) => s.state)
  const setView = useUIStore((s) => s.setView)
  const rows = useMemo(() => routinesToday({ routines, now }), [routines, now])

  const active = routines.filter((r) => r.enabled).length
  const paused = routines.length - active
  // Only what routine runs reported; with no routine rows there is nothing to say.
  const weekRows = spend?.week.bySource.filter((s) => s.source === 'routine') ?? []
  const week = weekRows.length > 0 ? weekRows.reduce((n, s) => n + s.costUsd, 0) : null

  return (
    <article className="gcard">
      <div className="ghead">
        <b>Routines today</b>
        <button type="button" className="more" onClick={() => setView('routines')}>Week</button>
      </div>
      <ul className="runs">
        {rows.map((r) => (
          <li className={r.tone === 'now' ? 'run now' : 'run'} key={`${r.tone}:${r.name}:${r.at}`}>
            <span className="t">{r.time}</span>
            <span className="n" data-tone={r.tone} />
            <div>
              <div className="name">{r.name}</div>
              {r.status && <div className="st">{r.status}</div>}
            </div>
          </li>
        ))}
      </ul>
      {routines.length > 0 && (
        <div className="gfoot">
          <span>{active} active{paused > 0 ? ` · ${paused} paused` : ''}</span>
          {week !== null && <span>this week {fmtUsd(week)}</span>}
        </div>
      )}
    </article>
  )
}
