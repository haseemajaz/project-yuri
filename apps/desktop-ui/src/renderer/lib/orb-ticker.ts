import { FRAME_MS } from './orb'
import { MINI_ORB_FPS } from './specialist-orb'
import { isWindowVisible, onWindowVisibilityChange } from './visibility'

type Tick = (t: number, dtFrames: number) => void

const subscribers = new Set<Tick>()
let raf = 0
let last = 0
let unsubscribeVisibility: (() => void) | null = null

/**
 * One frame loop for every mini orb, so ten orbs cost one requestAnimationFrame, and none of it runs while the
 * window cannot be seen (the hidden tray window included — see lib/visibility.ts).
 */
export function subscribeOrbTick(fn: Tick): () => void {
  subscribers.add(fn)
  if (subscribers.size === 1) start()
  return () => {
    subscribers.delete(fn)
    if (subscribers.size === 0) stop()
  }
}

function frame(now: number) {
  raf = requestAnimationFrame(frame)
  if (now - last < 1000 / MINI_ORB_FPS - 1) return
  // Clamped like Yuri's loop: after a pause the gap is arbitrary and would snap every orb.
  const dtFrames = last ? Math.min((now - last) / FRAME_MS, 4) : 1
  last = now
  const t = now / FRAME_MS
  for (const fn of subscribers) fn(t, dtFrames)
}

function start() {
  unsubscribeVisibility = onWindowVisibilityChange((visible) => {
    cancelAnimationFrame(raf)
    last = 0
    if (visible) raf = requestAnimationFrame(frame)
  })
  if (isWindowVisible()) raf = requestAnimationFrame(frame)
}

function stop() {
  cancelAnimationFrame(raf)
  raf = 0
  last = 0
  unsubscribeVisibility?.()
  unsubscribeVisibility = null
}
