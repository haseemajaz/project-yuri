import { useEffect, useState } from 'react'
import { clock12, dayLabel } from '../../lib/home/time'

/** The local time and date at the top of Home's left column; it ticks every second, unlike the cards. */
export default function HomeClock() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const secs = String(new Date(now).getSeconds()).padStart(2, '0')
  // "4:10:07 PM": clock12 gives "4:10 PM", seconds go before the meridiem.
  const [hm, ampm] = clock12(now).split(' ')
  return (
    <div className="hclock" role="timer" aria-label="Local time">
      <span className="t">{hm}:{secs} {ampm}</span>
      <span className="d">{dayLabel(now)}<br />{Intl.DateTimeFormat().resolvedOptions().timeZone}</span>
    </div>
  )
}
