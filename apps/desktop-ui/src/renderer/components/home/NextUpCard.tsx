import { useMemo } from 'react'
import { useCalendarStore } from '../../stores/calendar'
import { useUIStore } from '../../stores/ui'
import { nextUp } from '../../lib/home/next-up'
import { clock12, dayLabel } from '../../lib/home/time'
import type { CalendarEvent } from '../../lib/home/types'

const whereText = (e: CalendarEvent) => [e.where, e.people ? `${e.people} ${e.people === 1 ? 'person' : 'people'}` : ''].filter(Boolean).join(' · ')

/** The next thing on today's calendar, and up to two after it; tomorrow's first when today is done. */
export default function NextUpCard({ now, onSend }: { now: number; onSend: (msg: Record<string, unknown>) => void }) {
  const glance = useCalendarStore((s) => s.glance)
  const setView = useUIStore((s) => s.setView)
  const ok = glance?.status === 'ok'
  const events = ok ? glance.events : null
  const { next, later, inText, tomorrow } = useMemo(() => nextUp(events ?? [], now), [events, now])

  return (
    <article className="gcard">
      <div className="ghead"><b>Next up</b><span>· {tomorrow ? 'Tomorrow' : dayLabel(now)}</span></div>
      {glance?.status === 'error' ? (
        <div className="next">
          <div className="where">Couldn&apos;t read your calendar.</div>
          <button type="button" className="hbtn connect" onClick={() => onSend({ type: 'get_calendar_glance' })}>
            Try again
          </button>
        </div>
      ) : !ok ? (
        <div className="next">
          <button type="button" className="hbtn hbtn-pri connect" onClick={() => setView('integrations')}>
            Connect Google Calendar
          </button>
        </div>
      ) : next ? (
        <>
          <div className="next">
            <div className="when">{clock12(next.start)}<small>{inText}</small></div>
            <div className="what">{next.title}</div>
            {whereText(next) && <div className="where">{whereText(next)}</div>}
          </div>
          {later.length > 0 && (
            <ul className="later">
              {later.map((e) => <li key={e.id}><span className="t">{clock12(e.start)}</span>{e.title}</li>)}
            </ul>
          )}
        </>
      ) : (
        <div className="next"><div className="where">Nothing else on your calendar today.</div></div>
      )}
    </article>
  )
}
