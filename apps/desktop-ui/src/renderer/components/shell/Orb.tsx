import { useEffect, useRef } from 'react'
import {
  drift, easeFor, fadeAlpha, look, orbState, pointCount, sphere, step, target,
  FRAME_MS, ORB_FPS, ORB_FPS_DISCONNECTED, ORB_HUE_MUTED, ORB_MAX_DPR, type Target,
} from '../../lib/orb'
import { isWindowVisible, onWindowVisibilityChange } from '../../lib/visibility'
import { useConnectionStore, type DisplayState } from '../../stores/connection'
import { useAudioStore } from '../../stores/audio'
import { useToolsStore } from '../../stores/tools'

/**
 * Yuri herself: a rotating point cloud on a full-stage canvas. Every number
 * comes from lib/orb.ts; this file owns the canvas, the frame loop, and the two
 * things that keep it from burning a laptop battery — a cloud sized to the
 * machine, and a loop that stops when nothing can see it.
 *
 * Nothing here goes through React state. The loop reads the stores with
 * getState() on each frame: `analyserData` updates ~60 times a second, and
 * subscribing to it would re-render the whole stage at that rate.
 */
function rgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ]
}

/** Blend toward the muted hue. Not a hard swap: at 1 she would be a grey ball,
 *  and she is still Yuri while muted — just drained. */
function blend(hex: string, toward: string, k: number): string {
  const [r1, g1, b1] = rgb(hex)
  const [r2, g2, b2] = rgb(toward)
  const mix = (a: number, b: number) => Math.round(a + (b - a) * k)
  return `#${[mix(r1, r2), mix(g1, g2), mix(b1, b2)]
    .map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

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
    const pts = sphere(pointCount(reduced, navigator.hardwareConcurrency || 8))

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
        : target(w, h, engagedRef.current)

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

      const conn = useConnectionStore.getState()
      const audio = useAudioStore.getState()
      const busy = useToolsStore.getState().logs.filter((l) => l.status === 'pending').length

      let display: DisplayState
      if (conn.status === 'disconnected') display = 'disconnected'
      else if (conn.status === 'connecting') display = 'connecting'
      else if (conn.daemonState === 'speaking') display = 'speaking'
      else display = 'listening'

      // Publish her HOME centre as CSS variables so the naming block and the
      // mute ring can be positioned from it. Both used to hard-code the same
      // proportion and drifted apart the moment target() started clamping for
      // the dock. This is the one link that cannot go stale. `engaged` is
      // excluded on purpose — those blocks fade out then, and following her to
      // the corner would drag them along as they went.
      if (mode === 'stage') {
        const st = cv.parentElement?.style
        // Her LIVE position, published every frame — the mute ring is drawn in
        // CSS and has to sit on her while she is still gliding, not where she
        // is about to end up.
        st?.setProperty('--orb-live-x', `${Math.round(pos.x)}px`)
        st?.setProperty('--orb-live-y', `${Math.round(pos.y)}px`)
        st?.setProperty('--orb-live-r', `${Math.round(pos.r)}px`)
        if (!engagedRef.current) {
          const hm = target(w, h, false)
          st?.setProperty('--orb-x', `${Math.round(hm.x)}px`)
          st?.setProperty('--orb-y', `${Math.round(hm.y)}px`)
          st?.setProperty('--orb-r', `${Math.round(hm.r)}px`)
          st?.setProperty('--orb-bottom', `${Math.round(hm.y + hm.r)}px`)
        }
      }

      const st = orbState(display, busy, !!conn.error)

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

      // Live loudness off the analyser the socket already feeds. Muted means
      // the mic is not reaching Yuri, so her cloud must not react to it — but
      // her OWN voice still should, which is what the speaking check preserves.
      const raw = audio.analyserData
      let level = 0
      if (raw.length > 0 && (!audio.micMuted || display === 'speaking')) {
        let peak = 0
        for (let i = 0; i < raw.length; i++) if (raw[i] > peak) peak = raw[i]
        level = Math.min(1, peak / 190)
      }
      // dt-corrected like the glide: an envelope applied 30 times a second
      // instead of 60 would attack and release at half speed, which is audible
      // as her reacting late to her own voice.
      amp += (level - amp) * easeFor(dtFrames, level > amp ? 0.5 : 0.08)

      const l = look(st, t, amp)
      const hue = audio.micMuted ? blend(l.hue, ORB_HUE_MUTED, 0.72) : l.hue
      const alpha = audio.micMuted ? l.alpha * 0.62 : l.alpha
      const { spin, jitter, scale, wave, waveDepth } = l

      // A slow wander, so she is never perfectly still. Applied to the drawn
      // position only — never to `pos` itself, or the lerp would chase the
      // drift and the two would compound into a wobble.
      const dr = reduced ? { dx: 0, dy: 0 } : drift(t, pos.r)
      const cxp = pos.x + dr.dx
      const cyp = pos.y + dr.dy

      // Her core. A uniform shell of points reads as an object; something
      // brighter at the centre reads as a thing with an inside. It breathes
      // with her voice, which is the whole reason it is here.
      const coreR = pos.r * (0.42 + amp * 0.22)
      const g = cx.createRadialGradient(cxp, cyp, 0, cxp, cyp, coreR)
      const [cr0, cg0, cb0] = rgb(hue)
      g.addColorStop(0, `rgba(${cr0},${cg0},${cb0},${(0.16 + amp * 0.2).toFixed(3)})`)
      g.addColorStop(0.55, `rgba(${cr0},${cg0},${cb0},${(0.05 + amp * 0.07).toFixed(3)})`)
      g.addColorStop(1, `rgba(${cr0},${cg0},${cb0},0)`)
      cx.fillStyle = g
      cx.beginPath()
      cx.arc(cxp, cyp, coreR, 0, Math.PI * 2)
      cx.fill()

      const [cr, cg, cb] = rgb(hue)
      const rot = t * spin
      const ca = Math.cos(rot), sa = Math.sin(rot)
      const ct = Math.cos(0.42), stl = Math.sin(0.42)   // fixed axial tilt

      for (let i = 0; i < pts.length; i++) {
        const [x, y, z] = pts[i]
        const x1 = x * ca - z * sa
        const z1 = x * sa + z * ca
        const y1 = y * ct - z1 * stl
        const z2 = y * stl + z1 * ct
        // Weak perspective (d = 1.9) so the near face reads as nearer without
        // the cloud looking like a fisheye lens.
        const k = 1.9 / (1.9 - z2 * 0.55)
        // Turbulence (working) and the speaking ripple are both per-point
        // radial displacements, so they compose into one multiplier. The ripple
        // is phased BY DEPTH, which is what makes it read as a wave travelling
        // out through the cloud rather than the whole sphere throbbing.
        let disp = 1
        if (jitter) disp += Math.sin(t * 0.05 + i * 0.7) * jitter
        if (wave) disp += Math.sin(waveDepth - z2 * 3.2) * wave
        const sx = cxp + x1 * pos.r * k * disp * scale
        const sy = cyp + y1 * pos.r * k * disp * scale
        // Depth keys both brightness and size: that pairing is what makes a
        // flat scatter of squares read as a sphere. The far side keeps a real
        // floor rather than fading to nothing, so she reads as distant rather
        // than dim.
        const depth = (z2 + 1) / 2
        const a = alpha * (0.45 + depth * 0.55)
        const px = 0.85 + depth * 1.25
        cx.fillStyle = `rgba(${cr},${cg},${cb},${a.toFixed(3)})`
        cx.fillRect(sx, sy, px, px)
      }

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
