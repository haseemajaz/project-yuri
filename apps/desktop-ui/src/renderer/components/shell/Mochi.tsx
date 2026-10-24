import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import {
  drift, easeFor, step, target, FRAME_MS, ORB_FPS, ORB_FPS_DISCONNECTED, type Target,
} from '../../lib/orb'
import {
  canBlink, doubleBlink, hearing, lookAt, mochiMood, mochiSize, nextBlinkMs, peachScene, tracksPointer, wander,
  CLASSIC_FRAME, DONE_MS, PEACH_FRAME, POKE_MS, type MochiMood,
} from '../../lib/mochi'
import { publishPresence, readPresence } from '../../lib/presence'
import { isWindowVisible, onWindowVisibilityChange } from '../../lib/visibility'
import MochiPeachArt from './MochiPeachArt'

/**
 * Mochi: Yuri as a soft companion instead of a particle cloud (Settings →
 * Appearance). She sits exactly where the orb would, glides to the same corner
 * when a view opens, and publishes the same CSS variables, so the rest of the
 * stage cannot tell which body is on screen.
 *
 * The motion is split so no two sources fight over one transform:
 *
 *   .m-hop      the mood's gesture (a hop, a wobble, a head tilt) — CSS
 *   .m-breathe  breathing, at a pace set by the mood — CSS
 *   .m-squash   live loudness, hover and press — CSS from variables JS writes
 *   .m-look     where her face points (the pointer, or a slow wander) — JS
 *   .m-gaze     the mood's own glance (thinking looks up at her cloud) — CSS
 *
 * The frame loop only moves the box and writes a handful of variables; every
 * shape change is a CSS animation keyed off `data-mood`, so a mood change is a
 * cross-fade rather than a cut. Decisions live in lib/mochi.ts.
 */
interface MochiProps {
  /** A view or the composer has the stage; she glides to the top-right corner. */
  engaged?: boolean
  mode?: 'stage' | 'mini'
  /** Which art: classic Mochi, or Mochi Peach (the mascot-showcase set, with
   *  a scene per thing she is doing — see lib/mochi.ts `peachScene`). */
  variant?: 'classic' | 'peach'
  /** A mood chosen by the caller (the notch companion) instead of the one derived from presence. */
  mood?: MochiMood | null
}

/** The box's edge in CSS px before scaling. Larger than she usually is, so the
 *  scale is mostly a reduction and the vector re-rasters crisp. */
const BOX = 640

export default function Mochi({ engaged = false, mode = 'stage', variant = 'classic', mood: moodOverride = null }: MochiProps) {
  const overrideRef = useRef<MochiMood | null>(moodOverride)
  overrideRef.current = moodOverride
  const rootRef = useRef<HTMLDivElement>(null)
  const engagedRef = useRef(engaged)
  engagedRef.current = mode === 'mini' ? false : engaged

  // Shared between the loop, the blink timer and the pointer handlers. Plain
  // refs, not state: none of it should re-render anything.
  const moodRef = useRef<MochiMood>('sleeping')
  const pokedUntil = useRef(0)
  const pokeFlip = useRef(false)

  useEffect(() => {
    const root = rootRef.current
    const host = root?.parentElement
    if (!root || !host) return

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const peach = variant === 'peach'
    const geometry = peach ? PEACH_FRAME : CLASSIC_FRAME

    let w = 0, h = 0
    let hostRect = host.getBoundingClientRect()
    const size = () => {
      w = host.clientWidth
      h = host.clientHeight
      hostRect = host.getBoundingClientRect()
    }
    size()
    window.addEventListener('resize', size)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(size) : null
    ro?.observe(host)

    // The pointer, in host coordinates; null once it has left the window.
    let pointer: { x: number; y: number; at: number } | null = null
    const onMove = (e: globalThis.PointerEvent) => {
      pointer = { x: e.clientX - hostRect.left, y: e.clientY - hostRect.top, at: performance.now() }
    }
    const onLeave = () => { pointer = null }
    window.addEventListener('pointermove', onMove, { passive: true })
    document.documentElement.addEventListener('pointerleave', onLeave)

    const home = (): Target =>
      mode === 'mini'
        ? { x: w / 2, y: h / 2, r: Math.min(w, h) * 0.36 }
        : target(w, h, engagedRef.current, true)

    let pos: Target | null = null
    let look = { x: 0, y: 0 }
    let amp = 0
    let heard = false
    let t = 0, raf = 0, origin = 0, last = 0
    let fps = ORB_FPS
    // Peach's Complete scene: held for DONE_MS after the last running tool ends.
    let prevTools = 0
    let doneUntil = 0
    let scene = ''

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (now - last < 1000 / fps - 1) return
      tick(now)
    }

    const tick = (now: number) => {
      if (!origin) { origin = now; last = now - FRAME_MS }
      // Clamped, as in the orb: after a pause the gap is arbitrarily large.
      const dtFrames = Math.min((now - last) / FRAME_MS, 4)
      last = now
      t = (now - origin) / FRAME_MS

      const to = home()
      pos = pos ? step(pos, to, easeFor(dtFrames)) : to

      const p = readPresence()
      if (mode === 'stage') publishPresence(host.style, pos, w, h, engagedRef.current)

      // Fast attack, slow release, dt-corrected — the orb's envelope, so both
      // bodies react to a voice at the same speed.
      amp += (p.level - amp) * easeFor(dtFrames, p.level > amp ? 0.5 : 0.08)
      heard = p.display !== 'speaking' && hearing(heard, amp)

      const mood = overrideRef.current ?? mochiMood({
        display: p.display, busy: p.busy, hasError: p.hasError,
        hearing: heard, poked: now < pokedUntil.current,
      })
      if (mood !== moodRef.current) {
        moodRef.current = mood
        root.dataset.mood = mood
      }
      if (peach) {
        if (prevTools > 0 && p.tools === 0) doneUntil = now + DONE_MS
        prevTools = p.tools
        const next = peachScene(mood, {
          tools: p.tools, approvals: p.approvals, reminders: p.reminders, justDone: now < doneUntil,
        })
        if (next !== scene) { scene = next; root.dataset.scene = next }
      }
      root.dataset.muted = String(p.muted)
      root.dataset.engaged = String(engagedRef.current)

      // Eyes on the pointer while it is live (4s), else a slow look about.
      const fresh = pointer && now - pointer.at < 4000
      const want = !tracksPointer(mood) ? { x: 0, y: 0 }
        : fresh ? lookAt(pos.x, pos.y, pos.r, pointer!.x, pointer!.y)
        : reduced ? { x: 0, y: 0 } : wander(t)
      const le = easeFor(dtFrames, 0.12)
      look = { x: look.x + (want.x - look.x) * le, y: look.y + (want.y - look.y) * le }

      // Scaled from the box's top-left corner, so centring it means offsetting
      // by half the SCALED edge — a translate(-50%) would use the unscaled one.
      const dr = reduced ? { dx: 0, dy: 0 } : drift(t, pos.r)
      const edge = mochiSize(pos.r, geometry)
      const left = pos.x + dr.dx - edge * geometry.cx
      const top = pos.y + dr.dy - edge * geometry.cy
      root.style.transform =
        `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0) ` +
        `scale(${(edge / BOX).toFixed(4)})`
      root.style.setProperty('--amp', amp.toFixed(3))
      root.style.setProperty('--lx', look.x.toFixed(2))
      root.style.setProperty('--ly', look.y.toFixed(2))


      fps = p.display === 'disconnected' ? ORB_FPS_DISCONNECTED : ORB_FPS
    }

    // Same contract as the orb: nothing runs for a window nobody can see —
    // the frame loop stops, and the CSS animations are paused with it.
    const visibility = (visible: boolean) => {
      cancelAnimationFrame(raf)
      root.dataset.paused = String(!visible)
      if (visible) raf = requestAnimationFrame(frame)
    }
    const unsubscribe = onWindowVisibilityChange(visibility)
    // Placed once now, whatever the visibility: unlike the orb's canvas, which
    // is simply empty until it draws, an unplaced Mochi is a full-size box in
    // the top-left corner — the first thing seen when a hidden window opens.
    tick(performance.now())
    visibility(isWindowVisible())

    // Blinks on a jittered timer rather than a CSS loop: a CSS animation can
    // only blink on a beat, and a beat reads as mechanical.
    let blinkTimer = 0
    const blink = (then?: () => void) => {
      root.dataset.blink = 'true'
      blinkTimer = window.setTimeout(() => {
        root.dataset.blink = 'false'
        then?.()
      }, 130)
    }
    const scheduleBlink = () => {
      blinkTimer = window.setTimeout(() => {
        if (canBlink(moodRef.current) && root.dataset.paused !== 'true') {
          if (doubleBlink(Math.random())) {
            blink(() => { blinkTimer = window.setTimeout(() => blink(scheduleBlink), 140) })
          } else blink(scheduleBlink)
        } else scheduleBlink()
      }, nextBlinkMs(Math.random()))
    }
    scheduleBlink()

    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(blinkTimer)
      window.removeEventListener('resize', size)
      window.removeEventListener('pointermove', onMove)
      document.documentElement.removeEventListener('pointerleave', onLeave)
      ro?.disconnect()
      unsubscribe()
    }
  }, [mode, variant])

  const poke = () => {
    const root = rootRef.current
    if (!root || engagedRef.current) return
    pokedUntil.current = performance.now() + POKE_MS
    // Two identical keyframes under two names: switching between them is the
    // only way to restart a CSS animation that is already running, so a second
    // poke mid-hop hops again instead of being ignored.
    pokeFlip.current = !pokeFlip.current
    root.dataset.poke = pokeFlip.current ? 'a' : 'b'
  }
  const press = (on: boolean) => {
    rootRef.current?.style.setProperty('--press', on ? '1' : '0')
  }
  const onPointerDown = (e: PointerEvent) => {
    if (engagedRef.current) return
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    press(true)
  }
  const onPointerUp = () => { press(false); poke() }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); poke() }
  }
  const hover = (on: boolean) => { if (rootRef.current) rootRef.current.dataset.hover = String(on) }

  const interactive = !(mode === 'stage' && engaged)

  return (
    <div
      ref={rootRef}
      className={`mochi mochi-${mode} mochi-${variant}`}
      data-mood="sleeping"
      style={{ width: BOX, height: BOX }}
    >
      <div className="mochi-aura" aria-hidden="true" />
      {variant === 'peach' ? (
        <MochiPeachArt
          body={{
            interactive,
            onPointerDown,
            onPointerUp,
            onPointerCancel: () => press(false),
            onPointerEnter: () => hover(true),
            onPointerLeave: () => { hover(false); press(false) },
            onKeyDown: onKey,
          }}
        />
      ) : (
        <svg className="mochi-svg" viewBox="0 0 512 512">
          <defs>
            <radialGradient id="mochi-body" cx="44%" cy="32%" r="68%" fx="38%" fy="24%">
              <stop offset="0%" className="m-stop-hi" />
              <stop offset="58%" className="m-stop-mid" />
              <stop offset="88%" className="m-stop-low" />
              <stop offset="100%" className="m-stop-rim" />
            </radialGradient>
            <linearGradient id="mochi-belly" x1="50%" y1="70%" x2="50%" y2="100%">
              <stop offset="0%" className="m-stop-clear" />
              <stop offset="100%" className="m-stop-shade" />
            </linearGradient>
            <linearGradient id="mochi-sheen" x1="50%" y1="0%" x2="50%" y2="100%">
              <stop offset="0%" className="m-stop-sheen" />
              <stop offset="100%" className="m-stop-clear" />
            </linearGradient>
            <filter id="mochi-glow" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="5" result="b" />
              <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
          </defs>

          <ellipse className="m-shadow" cx="256" cy="458" rx="150" ry="18" aria-hidden="true" />

          <g className="m-hop">
            <g className="m-breathe">
              <g className="m-squash">
                <path
                  className="m-body"
                  d="M 256 70 C 382 70 480 178 480 292 C 480 376 438 438 356 440
                     C 292 441.5 220 441.5 156 440 C 74 438 32 376 32 292
                     C 32 178 130 70 256 70 Z"
                  role={interactive ? 'button' : 'presentation'}
                  aria-label={interactive ? 'Poke Yuri' : undefined}
                  tabIndex={interactive ? 0 : -1}
                  onPointerDown={onPointerDown}
                  onPointerUp={onPointerUp}
                  onPointerCancel={() => press(false)}
                  onPointerEnter={() => hover(true)}
                  onPointerLeave={() => { hover(false); press(false) }}
                  onKeyDown={onKey}
                />
                <g aria-hidden="true">
                  <path
                    className="m-belly"
                    d="M 52 320 C 75 400 140 440 256 440 C 372 440 437 400 460 320
                       C 424 416 350 436 256 436 C 162 436 88 416 52 320 Z"
                  />
                  <path
                    className="m-sheen"
                    d="M 120 135 C 165 95 210 85 256 85 C 302 85 347 95 392 135
                       C 320 108 192 108 120 135 Z"
                  />

                  <g className="m-look">
                    <g className="m-gaze">
                      <g className="m-cheeks">
                        <ellipse cx="110" cy="275" rx="18" ry="9" />
                        <ellipse cx="402" cy="275" rx="18" ry="9" />
                      </g>

                      {/* Eyes, one set per expression; data-mood picks which shows.
                          Her own face is the reference art's content squint: a
                          long sweeping lid with two creases at the inner corner. */}
                      <g className="m-v m-line m-eyes-squint">
                        <g className="m-eye">
                          <path className="m-lid" d="M 92 237 C 148 240, 198 258, 222 271" />
                          <path className="m-crease" d="M 194 240 L 228 261" />
                          <path className="m-crease" d="M 194 273 L 214 282" />
                        </g>
                        <g className="m-eye">
                          <path className="m-lid" d="M 420 237 C 364 240, 314 258, 290 271" />
                          <path className="m-crease" d="M 318 240 L 284 261" />
                          <path className="m-crease" d="M 318 273 L 298 282" />
                        </g>
                      </g>
                      <g className="m-v m-line m-eyes-happy">
                        <path className="m-lid" d="M 112 272 C 140 236, 190 236, 214 268" />
                        <path className="m-lid" d="M 400 272 C 372 236, 322 236, 298 268" />
                      </g>
                      <g className="m-v m-line m-eyes-closed">
                        <path className="m-lid" d="M 104 252 C 140 280, 192 282, 220 262" />
                        <path className="m-lid" d="M 408 252 C 372 280, 320 282, 292 262" />
                      </g>
                      {/* Squeezed shut, > <, as she stirs awake. */}
                      <g className="m-v m-line m-eyes-squeeze">
                        <path className="m-lid" d="M 132 236 L 214 264 L 132 290" />
                        <path className="m-lid" d="M 380 236 L 298 264 L 380 290" />
                      </g>
                      {/* Confused: one lid lifted in surprise, one still squinting. */}
                      <g className="m-v m-line m-eyes-confused">
                        <path className="m-lid" d="M 108 250 C 140 222, 196 226, 220 254" />
                        <path className="m-lid" d="M 420 248 C 364 251, 314 262, 290 272" />
                        <path className="m-crease" d="M 318 252 L 286 264" />
                      </g>

                      {/* Mouths, likewise. Idle wears none, as in the reference. */}
                      <path className="m-v m-line m-mouth-hmm" d="M 246 306 L 268 302" />
                      <path className="m-v m-line m-mouth-sleep" d="M 248 304 Q 256 309 264 304" />
                      <path className="m-v m-line m-mouth-wavy" d="M 236 306 q 7 -7 14 0 t 14 0 t 14 0" />
                      <circle className="m-v m-line m-mouth-o" cx="256" cy="306" r="7" />
                      <path className="m-v m-mouth-grin" d="M 234 296 Q 256 330 278 296 Z" />
                      <g className="m-v m-mouth-talk">
                        <ellipse className="m-mouth-hole" cx="256" cy="306" rx="15" ry="12" />
                        <ellipse className="m-tongue" cx="256" cy="313" rx="8" ry="4.5" />
                      </g>
                    </g>
                  </g>
                </g>
              </g>
            </g>

            {/* Props: one cluster per mood, all hidden unless theirs is current. */}
            <g aria-hidden="true">
              <g className="m-prop m-prop-zzz">
                <text className="m-z m-z1" x="352" y="168">Z</text>
                <text className="m-z m-z2" x="352" y="168">z</text>
                <text className="m-z m-z3" x="352" y="168">z</text>
              </g>

              <g className="m-prop m-prop-spinner">
                <circle className="m-spin-track" cx="256" cy="36" r="20" />
                <circle className="m-spin-arc" cx="256" cy="36" r="20" filter="url(#mochi-glow)" />
              </g>

              {/* Thinking: a cloud up to her right, joined to her head by two
                  trailing puffs, with three dots inside taking turns. */}
              <g className="m-prop m-prop-cloud">
                <circle className="m-puff m-puff1" cx="392" cy="118" r="7" />
                <circle className="m-puff m-puff2" cx="414" cy="94" r="11" />
                <g className="m-cloud">
                  <path
                    className="m-cloud-body"
                    d="M 412 66 a 20 20 0 0 1 2 -38 a 26 26 0 0 1 44 -18 a 24 24 0 0 1 42 4
                       a 22 22 0 0 1 30 30 a 20 20 0 0 1 -14 34 a 22 22 0 0 1 -40 4
                       a 22 22 0 0 1 -38 -4 a 16 16 0 0 1 -26 -12 Z"
                  />
                  <circle className="m-think-dot m-think-dot1" cx="446" cy="46" r="5.5" />
                  <circle className="m-think-dot m-think-dot2" cx="468" cy="46" r="5.5" />
                  <circle className="m-think-dot m-think-dot3" cx="490" cy="46" r="5.5" />
                </g>
              </g>

              {/* Sound: rings move IN while she listens and OUT while she speaks. */}
              <g className="m-prop m-prop-waves">
                <g className="m-waves-l">
                  <path className="m-wave m-wave1" d="M 22 236 C 8 252 8 280 22 296" />
                  <path className="m-wave m-wave2" d="M 2 220 C -20 248 -20 284 2 312" />
                </g>
                <g className="m-waves-r">
                  <path className="m-wave m-wave1" d="M 490 236 C 504 252 504 280 490 296" />
                  <path className="m-wave m-wave2" d="M 510 220 C 532 248 532 284 510 312" />
                </g>
              </g>

              <g className="m-prop m-prop-marks">
                <g className="m-mark m-mark-q">
                  <circle cx="396" cy="128" r="24" />
                  <text x="396" y="138">?</text>
                </g>
                <g className="m-mark m-mark-ex">
                  <circle cx="122" cy="146" r="17" />
                  <text x="122" y="154">!</text>
                </g>
              </g>

              <g className="m-prop m-prop-sparkles">
                <path className="m-spark m-spark1" d="M 92 150 l 6 16 l 16 6 l -16 6 l -6 16 l -6 -16 l -16 -6 l 16 -6 z" />
                <path className="m-spark m-spark2" d="M 420 120 l 5 13 l 13 5 l -13 5 l -5 13 l -5 -13 l -13 -5 l 13 -5 z" />
                <path className="m-spark m-spark3" d="M 436 300 l 4 10 l 10 4 l -10 4 l -4 10 l -4 -10 l -10 -4 l 10 -4 z" />
                <path className="m-heart" d="M 256 40 c -8 -14 -30 -10 -30 6 c 0 14 18 24 30 34 c 12 -10 30 -20 30 -34 c 0 -16 -22 -20 -30 -6 z" />
              </g>
            </g>
          </g>
        </svg>
      )}
    </div>
  )
}
