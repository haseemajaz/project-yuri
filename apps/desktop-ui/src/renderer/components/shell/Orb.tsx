import { useEffect, useRef } from 'react'
import {
  drift, easeFor, fadeAlpha, orbState, pointCount, step, target,
  FRAME_MS, ORB_FPS, ORB_FPS_DISCONNECTED, ORB_MAX_DPR, type Target,
} from '../../lib/orb'
import { createOrbRenderer } from '../../lib/orb-render'
import { publishPresence, readPresence } from '../../lib/presence'
import { isWindowVisible, onWindowVisibilityChange } from '../../lib/visibility'
import { useBrainTasksStore } from '../../stores/brainTasks'
import { isFinished } from '../../lib/brain-progress'

/** Her runs still out (read per frame, like the other stores, so the loop never subscribes). */
const runningRuns = () => useBrainTasksStore.getState().tasks.filter((t) => !isFinished(t) || t.stage === 'blocked').length

/**
 * Yuri herself: a particle cloud on a full-stage canvas that morphs between a
 * form per state — amber dust while she listens, violet ribbons while she
 * thinks, a pink rim-lit blob while she speaks. Every number comes from
 * lib/orb.ts and the particles live in lib/orb-render.ts; this file owns the
 * canvas, the frame loop, and the two things that keep it from burning a laptop
 * battery — a cloud sized to the machine, and a loop that stops when nothing
 * can see it.
 *
 * Nothing here goes through React state. The loop reads the stores with
 * getState() on each frame: `analyserData` updates ~60 times a second, and
 * subscribing to it would re-render the whole stage at that rate.
 */
interface OrbProps {
  /** Something has taken the stage (a view is open, or the composer has focus)
   *  and she yields it, gliding to the top-right corner. Ignored in mini mode. */
  engaged?: boolean
  /** `stage` fills the window and publishes her position as CSS variables for
   *  the naming block; `mini` just centres her in whatever box it is given. */
  mode?: 'stage' | 'mini'
  className?: string
}

export default function Orb({ engaged = false, mode = 'stage', className = '' }: OrbProps) {
  const cvRef = useRef<HTMLCanvasElement>(null)

  // The loop reads its one React-owned input through a ref rather than
  // restarting on every change: a loop that tore down and rebuilt itself would
  // drop the eased position mid-flight and snap her to the new target.
  const engagedRef = useRef(engaged)
  engagedRef.current = mode === 'mini' ? false : engaged

  useEffect(() => {
    const cv = cvRef.current
    const cx = cv?.getContext('2d')
    if (!cv || !cx) return

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    // The canvas is FADED rather than cleared each frame, so motion leaves a
    // wake. That needs the page's own background colour, read from the token so
    // it cannot drift from it — a hardcoded hex here would show up as a faint
    // rectangle the day --bg changes.
    const bg = (getComputedStyle(document.documentElement)
      .getPropertyValue('--bg') || '#1a1917').trim()
    const orb = createOrbRenderer(pointCount(reduced, navigator.hardwareConcurrency || 8))

    let w = 0, h = 0
    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, ORB_MAX_DPR)
      w = cv.clientWidth
      h = cv.clientHeight
      cv.width = Math.max(1, Math.round(w * dpr))
      cv.height = Math.max(1, Math.round(h * dpr))
      cx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    size()
    window.addEventListener('resize', size)
    // The stage resizes without the window doing so (the rail wraps, a view
    // opens), and a canvas sized only on window resize goes blurry then.
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(size) : null
    ro?.observe(cv)

    // Her home in mini mode: dead centre, sized to the smaller side.
    const home = (): Target =>
      mode === 'mini'
        ? { x: w / 2, y: h / 2, r: Math.min(w, h) * 0.36 }
        : target(w, h, engagedRef.current, true, runningRuns())

    // null until the first frame: seeding at the target rather than at the
    // origin stops her flying in from the top-left corner on every mount.
    let pos: Target | null = null
    let t = 0
    let raf = 0
    // Clock-driven, not frame-counted: see FRAME_MS. `last` gates the frame
    // rate and `origin` anchors t, both in rAF's own timebase.
    let origin = 0
    let last = 0
    // Read at the end of each drawn frame, so the cap can follow her state
    // without the gate having to touch the stores on skipped frames.
    let fps = ORB_FPS
    // Fast attack, slow release — the envelope that makes loudness read as
    // voice rather than as noise.
    let amp = 0

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)

      if (!origin) { origin = now; last = now - FRAME_MS }
      // A 1ms tolerance: vsync never lands exactly on the budget, and an exact
      // comparison drops every other frame into the next interval, which turns
      // a 30fps cap into 20fps on a 60Hz panel.
      if (now - last < 1000 / fps - 1) return
      // Clamped: after a pause (hidden window, a stalled main thread) the gap
      // is arbitrarily large, and an uncorrected one would snap her across the
      // stage and wipe her wake in a single step.
      const dtFrames = Math.min((now - last) / FRAME_MS, 4)
      last = now
      t = (now - origin) / FRAME_MS

      const to = home()
      pos = pos ? step(pos, to, easeFor(dtFrames)) : to

      const { display, busy, hasError, muted, level } = readPresence()

      if (mode === 'stage') publishPresence(cv.parentElement?.style, pos, w, h, engagedRef.current)

      const st = orbState(display, busy, hasError)

      // Fade, don't clear: the previous frame decays instead of vanishing, so
      // the glide to the corner draws a comet and her breathing has a soft
      // edge. `reduced` opts out entirely — a persistent trail is motion, and
      // someone who asked for less of it means this too.
      if (reduced) {
        cx.clearRect(0, 0, w, h)
      } else {
        cx.globalAlpha = fadeAlpha(st, dtFrames)
        cx.fillStyle = bg
        cx.fillRect(0, 0, w, h)
        cx.globalAlpha = 1
      }

      // dt-corrected like the glide: an envelope applied 30 times a second
      // instead of 60 would attack and release at half speed, which is audible
      // as her reacting late to her own voice.
      amp += (level - amp) * easeFor(dtFrames, level > amp ? 0.5 : 0.08)

      // A slow wander, so she is never perfectly still. Applied to the drawn
      // position only — never to `pos` itself, or the lerp would chase the
      // drift and the two would compound into a wobble.
      const dr = reduced ? { dx: 0, dy: 0 } : drift(t, pos.r)
      orb.draw(cx, {
        x: pos.x + dr.dx, y: pos.y + dr.dy, r: pos.r,
        state: st, amp, t, dtFrames, muted,
      })

      fps = display === 'disconnected' ? ORB_FPS_DISCONNECTED : ORB_FPS
    }

    // 1500 points a frame is not a background cost worth paying. `document.hidden`
    // alone does not cover it: the tray window is created with `show: false` and
    // never shown, and Chromium calls that 'visible', so this loop ran all
    // session against a window nobody could see. isWindowVisible() folds in
    // main's answer, which is the only one that knows.
    const visibility = (visible: boolean) => {
      cancelAnimationFrame(raf)
      if (visible) raf = requestAnimationFrame(frame)
    }
    const unsubscribe = onWindowVisibilityChange(visibility)
    if (isWindowVisible()) raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', size)
      ro?.disconnect()
      unsubscribe()
    }
  }, [mode])

  return <canvas ref={cvRef} className={className || 'orb-canvas'} aria-hidden="true" />
}
