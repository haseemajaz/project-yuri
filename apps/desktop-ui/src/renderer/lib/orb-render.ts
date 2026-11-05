import {
  easeFor, look, seeds, shapePoint, ORB_HUE, ORB_HUE_MUTED,
  type OrbState,
} from './orb'

/**
 * The orb's particles: where each one is, and how a frame of them is drawn.
 *
 * Split from the component (components/shell/Orb.tsx) so the component owns
 * only the canvas and the frame loop, and so this can be driven outside React —
 * the particles hold their own position between frames, which is what lets a
 * state change MORPH (each particle eases toward its home in the new shape)
 * rather than cut.
 */

export function rgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ]
}

/** How fast particles travel to a new shape, per 60Hz frame. Slow enough that
 *  the morph is watched rather than missed; fast enough that a short answer is
 *  not over before she has finished becoming the speaking blob. */
const MORPH = 0.06
/** Alpha is quantised into this many levels so a frame is a handful of fills
 *  rather than one fillStyle string per particle — at ~4000 particles, building
 *  those strings was most of the frame. */
const LEVELS = 10

export interface OrbFrame {
  x: number; y: number; r: number
  state: OrbState
  /** Live loudness, 0..1, already enveloped by the caller. */
  amp: number
  /** Time in 60Hz frame units, and the frames elapsed since the last draw. */
  t: number; dtFrames: number
  muted: boolean
  /** Draw in this colour instead of the state's own (a specialist's orb): the shape and motion still say
   *  what it is doing, the colour says who it is. */
  hue?: string
}

export function createOrbRenderer(n: number) {
  const sd = seeds(n)
  // Current model-space position of every particle, seeded on the sphere so the
  // first frame is already her rather than a cloud collapsing in from zero.
  const cur = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) shapePoint('sphere', sd[i], 0, 0, cur, i * 3)
  const tgt = new Float32Array(3)

  // Per-level batches of screen rects (x, y, size), reused every frame.
  const bx = Array.from({ length: LEVELS }, () => new Float32Array(n * 3))
  const bn = new Int32Array(LEVELS)

  // Everything that changes with state is eased, never switched, so nothing
  // pops: colour and how rim-lit she is.
  const col = rgb(ORB_HUE)
  let rim = 1
  // Rotation is ACCUMULATED from spin, not computed as t * spin: with the
  // latter, any change of spin rate would jump her to a different angle.
  let rot = 0
  // How settled she is in the current shape, 0..1. A morph is an eased lerp,
  // but an eased lerp toward a target that keeps MOVING (the ribbons stream,
  // the blob heaves) never arrives — it trails by speed/ease, which smeared the
  // ribbons into a fog. So the lerp tightens as the morph completes until each
  // particle is effectively pinned to its home.
  let shape = 'sphere'
  let settle = 1

  function draw(cx: CanvasRenderingContext2D, f: OrbFrame) {
    const l = look(f.state, f.t, f.amp)
    const e = easeFor(f.dtFrames, MORPH)
    if (l.shape !== shape) { shape = l.shape; settle = 0 }
    settle = Math.min(1, settle + f.dtFrames / 75)
    const ep = e + (1 - e) * settle * settle * 0.85

    // Muted drains her toward grey rather than dimming her: at full strength
    // she would be a grey ball, and she is still Yuri while muted.
    const [hr, hg, hb] = rgb(f.hue ?? l.hue)
    const [mr, mg, mb] = rgb(ORB_HUE_MUTED)
    const k = f.muted ? 0.72 : 0
    col[0] += (hr + (mr - hr) * k - col[0]) * e
    col[1] += (hg + (mg - hg) * k - col[1]) * e
    col[2] += (hb + (mb - hb) * k - col[2]) * e
    // Ribbons are lit by depth alone; the sphere and the blob are lit at their
    // limb, which is what turns a disc of dots into a ball.
    rim += ((l.shape === 'ribbons' ? 0 : 1) - rim) * e
    rot += l.spin * f.dtFrames

    const alpha = f.muted ? l.alpha * 0.62 : l.alpha
    const R = f.r * l.scale
    const r0 = Math.round(col[0]), g0 = Math.round(col[1]), b0 = Math.round(col[2])

    // A wide, faint halo, so she sits in her own light rather than pasted onto
    // the page, and it brightens with her voice.
    const halo = cx.createRadialGradient(f.x, f.y, f.r * 0.2, f.x, f.y, f.r * 1.9)
    halo.addColorStop(0, `rgba(${r0},${g0},${b0},${(0.07 + f.amp * 0.06).toFixed(3)})`)
    halo.addColorStop(0.55, `rgba(${r0},${g0},${b0},0.025)`)
    halo.addColorStop(1, `rgba(${r0},${g0},${b0},0)`)
    cx.fillStyle = halo
    cx.beginPath()
    cx.arc(f.x, f.y, f.r * 1.9, 0, Math.PI * 2)
    cx.fill()

    const ca = Math.cos(rot), sa = Math.sin(rot)
    const ct = Math.cos(0.42), stl = Math.sin(0.42)   // fixed axial tilt
    bn.fill(0)

    for (let i = 0; i < n; i++) {
      const p = sd[i]
      const o = i * 3
      shapePoint(l.shape, p, f.t, l.deform, tgt, 0)
      cur[o] += (tgt[0] - cur[o]) * ep
      cur[o + 1] += (tgt[1] - cur[o + 1]) * ep
      cur[o + 2] += (tgt[2] - cur[o + 2]) * ep

      const x = cur[o], y = cur[o + 1], z = cur[o + 2]
      const x1 = x * ca - z * sa
      const z1 = x * sa + z * ca
      const y1 = y * ct - z1 * stl
      const z2 = y * stl + z1 * ct
      // Weak perspective (d = 1.9) so the near face reads as nearer without the
      // cloud looking like a fisheye lens.
      const kp = 1.9 / (1.9 - z2 * 0.55)
      const sx = f.x + x1 * R * kp
      const sy = f.y + y1 * R * kp

      // Depth keys both brightness and size: that pairing is what makes a flat
      // scatter of squares read as a solid. The far side keeps a real floor so
      // she reads as distant rather than dim.
      const depth = (z2 + 1) / 2
      let a = 0.5 + depth * 0.7
      // Limb lighting: brightest where the surface turns away from the viewer.
      // Measured on the direction, not the position, so the dust inside the
      // shell lights the same as the skin it sits under.
      const edge = 1 - Math.abs(z2) / (Math.hypot(x1, y1, z2) || 1)
      a *= 1 - rim + rim * (0.3 + 1.5 * edge * edge * edge)
      const px = 1 + depth * 1.1

      a *= alpha
      if (a <= 0.02) continue
      const lv = Math.min(LEVELS - 1, Math.floor(Math.min(1, a) * LEVELS))
      const b = bx[lv]
      const j = bn[lv]++ * 3
      b[j] = sx; b[j + 1] = sy; b[j + 2] = px
    }

    // Additive: where particles overlap — the limb, a ribbon folding back on
    // itself — they glow brighter, which is the look this whole form depends on.
    const prevOp = cx.globalCompositeOperation
    cx.globalCompositeOperation = 'lighter'
    for (let lv = 0; lv < LEVELS; lv++) {
      const c = bn[lv]
      if (!c) continue
      const b = bx[lv]
      cx.fillStyle = `rgba(${r0},${g0},${b0},${((lv + 0.5) / LEVELS).toFixed(3)})`
      cx.beginPath()
      for (let j = 0; j < c * 3; j += 3) cx.rect(b[j], b[j + 1], b[j + 2], b[j + 2])
      cx.fill()
    }
    cx.globalCompositeOperation = prevOp
  }

  return { draw }
}
