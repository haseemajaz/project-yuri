import { useEffect, useLayoutEffect, useState } from 'react'
import { useConnectionStore } from '../../stores/connection'
import { useSetupStore } from '../../stores/setup'
import { BOOT_STEPS, bootView } from '../../lib/boot'

/** How long the fade-out runs before the overlay leaves the DOM (matches `.boot` in index.html). */
const FADE_MS = 400

/**
 * The boot screen, from the window's first paint until Yuri can show something real.
 *
 * index.html paints a static copy before any script loads; this takes over in the same
 * frame (same markup and classes, styles inline in index.html) so the steps can follow
 * the dashboard loading, the daemon link and its join snapshot. Then it fades out, or,
 * stalled, says so and lets the user go on to the dashboard (which has its own
 * "can't reach" states).
 */
export default function BootScreen({ dashboardMounted }: { dashboardMounted: boolean }) {
  const link = useConnectionStore((s) => s.link)
  const daemonReported = useSetupStore((s) => s.daemonReported)
  // performance.timeOrigin = when this window started loading, not when React got here.
  const [now, setNow] = useState(() => Date.now())
  const [skipped, setSkipped] = useState(false)
  const [gone, setGone] = useState(false)
  const [stalledBefore, setStalledBefore] = useState(false)

  const view = bootView({ dashboardMounted, link, daemonReported, elapsedMs: now - performance.timeOrigin, stalledBefore })
  const leaving = view.done || skipped

  useEffect(() => {
    if (view.stalled) setStalledBefore(true)
  }, [view.stalled])

  // Replace the static copy in the same commit as this one paints.
  useLayoutEffect(() => {
    document.getElementById('boot')?.remove()
  }, [])

  // A clock only for the "taking longer than usual" message.
  useEffect(() => {
    if (leaving || view.stalled) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [leaving, view.stalled])

  useEffect(() => {
    if (!leaving) return
    const t = window.setTimeout(() => setGone(true), FADE_MS)
    return () => window.clearTimeout(t)
  }, [leaving])

  if (gone) return null
  return (
    <div
      className={`boot${leaving ? ' boot-out' : ''}${view.stalled ? ' boot-stalled' : ''}`}
      role="status"
      aria-live="polite"
      aria-busy={!leaving}
    >
      <div className="boot-orb" aria-hidden="true" />
      <div className="boot-name">YURI</div>
      <ol className="boot-steps" aria-hidden="true">
        {BOOT_STEPS.map((label, i) => (
          <li key={label} className={i < view.step ? 'done' : i === view.step ? 'on' : undefined}>{i + 1}</li>
        ))}
      </ol>
      <div className="boot-detail">{view.detail}</div>
      {view.stalled && !leaving && (
        <button type="button" className="boot-go" onClick={() => setSkipped(true)}>
          Continue anyway
        </button>
      )}
    </div>
  )
}
