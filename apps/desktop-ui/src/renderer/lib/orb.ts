/**
 * The orb's geometry and state derivation, ported from yuri-code
 * (frontend/lib/orb.ts) and kept pure so it can be unit-tested. The component
 * (components/shell/Orb.tsx) owns only the canvas and the animation frame;
 * every number it draws with comes from here.
 *
 * The orb is Yuri, singular. There is never one per window and never a
 * background constellation.
 */

/** One frame at 60Hz, in ms. The orb's motion is written in frame units
 *  (`look(state, t)` is all `Math.sin(t * k)`), so this is the conversion
 *  between wall-clock time and that unit. Driving `t` from the clock rather
 *  than from a frame counter is what keeps her speed identical on a 60Hz panel
 *  and a 120Hz one — counted frames made her spin twice as fast on ProMotion,
 *  and would have halved her speed the moment we capped the frame rate. */
export const FRAME_MS = 1000 / 60

/** The orb renders at 30fps, not at the display's rate. She is an ambient
 *  background presence, and her cost is paint and compositing of a full-stage
 *  canvas — halving the rate halves that, which is the single biggest lever on
 *  a canvas this size. The motion is dt-corrected, so this changes how smooth
 *  she is, never how fast. */
export const ORB_FPS = 30
/** Disconnected she has nothing to react to, so she costs even less. */
export const ORB_FPS_DISCONNECTED = 15

/** Device-pixel ceiling for her canvas. She is ~6000 translucent 1-2px squares;
 *  at DPR 2 a full-stage canvas is ~4.1 megapixels re-rastered and re-uploaded
 *  every frame, and the extra subpixel precision is invisible on squares this
 *  small. 1.5 is ~44% fewer pixels than 2. */
export const ORB_MAX_DPR = 1.5

/** How opaque the per-frame background wash should be.
 *
 *  The canvas is faded rather than cleared, so motion leaves a wake:
 *  `persistence(state)` of the previous frame survives each 60Hz frame. Once
 *  the frame rate is capped or a frame is late, "per frame" stops meaning a
 *  fixed amount of time, so the survival fraction has to be raised to the
 *  number of 60Hz frames that actually elapsed — otherwise a 30fps orb trails
 *  twice as long as a 60fps one. */
export function fadeAlpha(state: OrbState, dtFrames: number): number {
  return 1 - Math.pow(persistence(state), dtFrames)
}

/** The lerp constant corrected for elapsed time, for the same reason: an eased
 *  lerp applied half as often glides half as fast. */
export function easeFor(dtFrames: number, ease = EASE): number {
  return 1 - Math.pow(1 - ease, dtFrames)
}

/** How much of the way to the target each frame moves. The motion is an eased
 *  lerp rather than a CSS transition: a transition animates between two
 *  committed values, so a target that moves mid-flight restarts it. Lerping
 *  every frame toward a live target is what makes her read as alive. */
export const EASE = 0.075

/** Corner size in flat px, deliberately NOT a viewport proportion: in the
 *  corner she is chrome, and chrome should not grow with the window. */
export const CORNER = { dx: 92, y: 130, r: 54 }

export type OrbState = 'idle' | 'listening' | 'working' | 'waiting' | 'speaking'
export type Target = { x: number; y: number; r: number }

/** The dock's footprint on the right of the stage (its width plus its margins).
 *  She is never allowed to sit behind it: on a wide window the design's
 *  proportion already clears it, but at ~850px the same proportion puts a third
 *  of her underneath, and a presence you cannot see is not a presence. */
export const DOCK_W = 468
/** Breathing room between her edge and the dock. */
const GAP = 24

/** Below this stage width the Home card column narrows from 304px to 272px. */
export const HOME_COMPACT_BELOW = 1180

/** The Home dashboard's footprint on the left of the stage: its margin, the
 *  card column and a gap. At rest she lives in the span between this and the
 *  dock, so the cards never sit on top of her. */
export function homeInset(w: number): number {
  return 26 + (w < HOME_COMPACT_BELOW ? 272 : 304) + 24
}

/** Where the orb wants to be. `engaged` means something has taken the stage —
 *  a view, or the composer with focus — and she yields it. `dashboard` is the
 *  Home layout: at rest she is centred in the span the card column and the dock
 *  leave free, a little above middle so the 24h ring has room beneath. */
/** While her runs are out (`runs` > 0) she draws in a little, so the orbs of the work she sent out have room
 *  around her and are not lost against her limb. The corner is already small and does not shrink. */
export const WITH_RUNS_SCALE = 0.74

export function target(w: number, h: number, engaged: boolean, dashboard = false, runs = 0): Target {
  if (engaged) return { x: w - CORNER.dx, y: CORNER.y, r: CORNER.r }
  const k = runs > 0 ? WITH_RUNS_SCALE : 1
  if (dashboard) {
    const inset = homeInset(w)
    const free = w - DOCK_W - inset
    return { x: inset + free / 2, y: h * 0.42, r: Math.max(40, Math.min(h * 0.22, free * 0.36) * k) }
  }
  const free = Math.max(w - DOCK_W, w * 0.5)
  const r = Math.min(Math.min(w, h) * 0.26, free * 0.42) * k
  // Genuinely centred wherever it fits. The clamp shifts her left rather than
  // let the dock cover her, so on a narrow window she is off-centre instead of
  // hidden; being visible beats being symmetrical.
  return { x: Math.min(w * 0.5, Math.max(free - r - GAP, r + GAP)), y: h * 0.47, r }
}

/** One lerp step. Position and radius move together — a separate radius easing
 *  makes her arrive at the corner still growing. */
export function step(pos: Target, to: Target, ease = EASE): Target {
  return {
    x: pos.x + (to.x - pos.x) * ease,
    y: pos.y + (to.y - pos.y) * ease,
    r: pos.r + (to.r - pos.r) * ease,
  }
}

/** A Fibonacci sphere: even coverage without the pole clustering of a lat/long
 *  grid, which reads as a seam when the cloud rotates. */
export function sphere(n: number): [number, number, number][] {
  const out: [number, number, number][] = []
  const ga = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    const y = n === 1 ? 0 : 1 - (i / (n - 1)) * 2
    const r = Math.sqrt(Math.max(0, 1 - y * y))
    const th = ga * i
    out.push([Math.cos(th) * r, y, Math.sin(th) * r])
  }
  return out
}

/** Yuri's colours on the canvas — one per thing she can be doing, so the
 *  state can be read from colour alone, in peripheral vision, before the shape
 *  has finished morphing. Each one is a design token (styles/base.css), not a
 *  new colour:
 *
 *    ORB_HUE           listening / idle — `--warn` (#d8b07a), warm sand
 *    ORB_HUE_THINKING  thinking — `--plan` (#93a6c9), the slate the app already
 *                      uses for planned work, and the one cool colour, so work
 *                      in flight never reads as either half of a conversation
 *    ORB_HUE_SPEAKING  speaking — `--acc` (#dd8a6a), Yuri's own terracotta
 *
 *  Each is lifted brighter AND more saturated than its token, and deliberately
 *  so — additive blending pushes overlapping points toward white, so a token
 *  at its own chroma washes out to grey at the limb. And the orb is
 *  thousands of translucent 1px squares with per-point depth attenuation, so
 *  the same hex that reads as warm terracotta on a solid button reads as muddy
 *  brown in a point cloud. The tokens stay the colours for chrome; these are
 *  what those colours have to become to survive the renderer. */
export const ORB_HUE = '#f0bd78'
export const ORB_HUE_THINKING = '#86a4ee'
export const ORB_HUE_SPEAKING = '#ff8f66'
/** The waiting pulse runs a touch warmer, so "something needs you" is a
 *  temperature change and not only a brightness one. */
export const ORB_HUE_WAITING = '#ffb281'
/** Muted: she is still there, still listening for the button, but she cannot
 *  hear you. Drained of her warmth rather than dimmed, so muted never reads as
 *  merely idle. */
export const ORB_HUE_MUTED = '#9a9186'

/** The form her particles gather into. Every particle has a home in every
 *  shape (see `shapePoint`), and the renderer eases each one toward its home in
 *  the current shape, so a state change is a morph rather than a cut. */
export type OrbShape = 'sphere' | 'ribbons' | 'blob'

/** How each state looks. `amp` is live loudness in 0..1.
 *
 *  Each state gets a distinct FORM, not just a different speed or colour,
 *  because speed alone is not legible on a rotating point cloud:
 *
 *    idle       a dim amber sphere, slowly breathing — at rest, not switched off
 *    listening  a soft amber shell of dust that TIGHTENS as the user speaks —
 *               leaning in
 *    working    the sphere unravels into tangled violet ribbons that stream and
 *               twist — thought in motion
 *    speaking   a dense pink rim-lit blob whose surface heaves with her own
 *               voice, so the sound looks like it comes from her
 *    waiting    a strong slow pulse; the one state that costs the user time, so
 *               the one that should catch peripheral vision
 *
 *  `deform` is the blob's surface displacement and is zero outside speaking. */
export function look(state: OrbState, t: number, amp = 0): {
  hue: string; alpha: number; spin: number; scale: number
  shape: OrbShape; deform: number
} {
  // NaN has to be caught explicitly: Math.max(0, Math.min(1, NaN)) is NaN,
  // which propagates into every coordinate and draws nothing at all — she would
  // simply vanish.
  const a = Number.isFinite(amp) ? Math.max(0, Math.min(1, amp)) : 0
  const still = { shape: 'sphere' as OrbShape, deform: 0 }

  if (state === 'waiting') {
    // Brightness and a slight squash on the same phase, so the pulse reads even
    // where colour does not.
    const pulse = Math.sin(t * 0.045)
    return {
      ...still, hue: ORB_HUE_WAITING, alpha: 0.82 + pulse * 0.18,
      spin: 0.0028, scale: 1 + pulse * 0.035,
    }
  }

  if (state === 'speaking') {
    return {
      hue: ORB_HUE_SPEAKING, shape: 'blob',
      // Floored, so a quiet passage does not make her vanish mid-sentence.
      alpha: 0.86 + a * 0.14,
      spin: 0.005,
      scale: 1 + a * 0.08,
      // Floored too: even between words the surface keeps a slow heave, so
      // she still reads as mid-sentence rather than as a ball that froze.
      deform: 0.03 + a * 0.07,
    }
  }

  if (state === 'listening') {
    return {
      ...still, hue: ORB_HUE, alpha: 0.8 + a * 0.2, spin: 0.004,
      // Contracts where speaking swells — the opposite gesture, so the two can
      // never be mistaken for each other.
      scale: 1 - a * 0.07,
    }
  }

  if (state === 'working') {
    return { ...still, hue: ORB_HUE_THINKING, shape: 'ribbons', alpha: 1, spin: 0.006, scale: 1 }
  }

  // idle: small and slow, but motion — she should not read as a frozen image.
  return {
    ...still, hue: ORB_HUE, alpha: 0.7, spin: 0.0028,
    scale: 1 + Math.sin(t * 0.016) * 0.02,
  }
}

/** A small seeded PRNG (mulberry32). The cloud's scatter has to be the same on
 *  every mount and in every test, and Math.random cannot be seeded. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let r = Math.imul(a ^ (a >>> 15), 1 | a)
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

/** Everything that makes one particle itself, fixed at mount.
 *
 *  `d*` is its direction on the sphere; `fuzz` how far inside the surface it
 *  sits (the shell is a volume of dust, not a skin); `rib`/`u`/`v` its place on
 *  a ribbon (which one, how far along, how far across); `s` a free 0..1 phase. */
export interface Seed {
  dx: number; dy: number; dz: number
  fuzz: number
  rib: number; u: number; v: number
  s: number
}

/** Tangled ribbons, each a closed Lissajous loop. Small coprime frequencies so
 *  the loops cross each other rather than nest; distinct drift rates (`w`) so
 *  the tangle keeps re-knotting itself and never visibly repeats. */
export const RIBBONS: { f: [number, number, number]; p: [number, number, number]; w: [number, number, number] }[] = [
  { f: [1, 2, 1], p: [0.0, 1.1, 0.4], w: [0.0042, 0.0031, 0.0037] },
  { f: [2, 1, 3], p: [1.7, 0.3, 2.2], w: [0.0033, 0.0047, 0.0026] },
  { f: [1, 3, 2], p: [3.1, 2.4, 1.0], w: [0.0039, 0.0024, 0.0044] },
  { f: [3, 2, 1], p: [0.6, 4.0, 3.3], w: [0.0028, 0.0036, 0.0049] },
]
/** Half-width of a ribbon, in radii. */
export const RIBBON_WIDTH = 0.075
/** How fast particles stream along their ribbon, in loops per frame. */
export const RIBBON_FLOW = 0.0011

export function seeds(n: number, seed = 0x59757269): Seed[] {
  const r = rng(seed)
  // Each direction is nudged off the Fibonacci lattice by about one particle
  // spacing: on a dense rim-lit skin the lattice's spiral rows show through as
  // a visible grid, where dust should read as grain.
  const j = 1.6 * Math.sqrt(4 * Math.PI / Math.max(1, n))
  return sphere(n).map(([x, y, z]) => {
    const nx = x + (r() - 0.5) * j, ny = y + (r() - 0.5) * j, nz = z + (r() - 0.5) * j
    const nl = Math.hypot(nx, ny, nz) || 1
    const dx = nx / nl, dy = ny / nl, dz = nz / nl
    const q = r()
    // Squared, so most dust sits near the surface and thins toward the
    // middle — that falloff is what makes a shell read as round.
    const fuzz = -0.2 * q * q + 0.03 * r()
    const across = r() * 2 - 1
    return {
      dx, dy, dz, fuzz,
      rib: Math.floor(r() * RIBBONS.length) % RIBBONS.length,
      u: r(),
      // Pushed toward the edges: a ribbon whose edges are denser than its
      // middle reads as a surface with a twist, not as a fat line.
      v: Math.sign(across) * Math.pow(Math.abs(across), 0.6),
      s: r(),
    }
  })
}

/** Where particle `p` lives in `shape` at time `t`, written into `out[o..o+2]`
 *  in unit-radius model space. Written into a buffer rather than returned,
 *  because this runs for every particle on every frame. */
export function shapePoint(
  shape: OrbShape, p: Seed, t: number, deform: number,
  out: Float32Array | number[], o = 0,
): void {
  if (shape === 'ribbons') {
    const R = RIBBONS[p.rib]
    const th = (p.u + t * RIBBON_FLOW) * Math.PI * 2
    const ax = R.f[0] * th + R.p[0] + t * R.w[0]
    const ay = R.f[1] * th + R.p[1] + t * R.w[1]
    const az = R.f[2] * th + R.p[2] + t * R.w[2]
    // The curve and its tangent, analytically.
    const cx = Math.sin(ax), cy = Math.sin(ay), cz = Math.cos(az)
    let tx = R.f[0] * Math.cos(ax), ty = R.f[1] * Math.cos(ay), tz = -R.f[2] * Math.sin(az)
    const tl = Math.hypot(tx, ty, tz) || 1
    tx /= tl; ty /= tl; tz /= tl
    // Across-the-ribbon axis: tangent x up, falling back to x where the tangent
    // is vertical and that cross product vanishes.
    let wx = -tz, wy = 0, wz = tx
    const wl = Math.hypot(wx, wz)
    if (wl < 1e-3) { wx = 1; wz = 0 } else { wx /= wl; wz /= wl }
    // Binormal, so the ribbon can twist about its own tangent.
    const bx = ty * wz - tz * wy, by = tz * wx - tx * wz, bz = tx * wy - ty * wx
    const tw = th * 1.5 + t * 0.006 + p.rib
    const c = Math.cos(tw) * p.v * RIBBON_WIDTH, s = Math.sin(tw) * p.v * RIBBON_WIDTH
    // Flattened vertically: the tangle is wider than it is tall, which keeps it
    // reading as one object in the orb's footprint rather than a scribble.
    out[o] = cx * 0.85 + wx * c + bx * s
    out[o + 1] = cy * 0.52 + wy * c + by * s
    out[o + 2] = cz * 0.7 + wz * c + bz * s
    return
  }

  let rad: number
  if (shape === 'blob') {
    // Low-frequency, so the surface heaves like a body rather than ripples like
    // water; two terms on unrelated axes and rates, so it never settles into a
    // visible loop.
    const n = Math.sin(3 * p.dx + t * 0.045) * Math.cos(2 * p.dy - t * 0.037)
      + 0.6 * Math.sin(2 * p.dz + 3 * p.dy + t * 0.061)
    // A thin skin: the blob is a dense surface, the sphere a volume of dust.
    rad = 1 + p.fuzz * 0.2 + n * deform
  } else {
    // A faint per-particle shimmer, so the dust twinkles rather than sits.
    rad = 1 + p.fuzz + Math.sin(t * 0.05 + p.s * 40) * 0.012
  }
  out[o] = p.dx * rad
  out[o + 1] = p.dy * rad
  out[o + 2] = p.dz * rad
}

/** Her state, in priority order.
 *
 *  `error` outranks everything: it is the only condition that costs the user
 *  time by going unnoticed. Then her own speech, then the user's, then work in
 *  flight. Mute is NOT a state here — she keeps whatever she was doing and the
 *  renderer desaturates her, because muted-and-thinking and muted-and-idle are
 *  genuinely different things and collapsing them would hide one. */
export function orbState(
  display: 'disconnected' | 'connecting' | 'listening' | 'speaking' | 'watching',
  busyTools: number,
  hasError: boolean,
): OrbState {
  if (hasError) return 'waiting'
  if (display === 'speaking') return 'speaking'
  if (busyTools > 0) return 'working'
  if (display === 'connecting') return 'working'
  // The user talking is worth showing. Without it she looks identical whether
  // she is hearing them or ignoring them, which is the least reassuring thing a
  // listening interface can do.
  if (display === 'listening' || display === 'watching') return 'listening'
  return 'idle'
}

/** Points to draw. The full cloud is 6000 — the ribbons and the rim-lit blob
 *  only read as surfaces when they are dense; a device that told us it prefers
 *  reduced motion, or one without the pixel budget, gets the cheaper cloud
 *  rather than a stuttering one. */
export function pointCount(reducedMotion: boolean, cores: number): number {
  if (reducedMotion) return 900
  return cores <= 4 ? 2400 : 6000
}

/** A slow wander of her centre, in pixels, so she is never perfectly still.
 *
 *  Two incommensurable frequencies per axis, so the path never visibly loops —
 *  a repeating drift reads as an animation, which is the opposite of the
 *  intended effect. Amplitude is a fraction of her radius rather than a fixed
 *  pixel count, so she drifts the same *relative* amount in the corner as at
 *  centre. Deliberately tiny: the difference between a photograph and a held
 *  breath, not something the user can point at. */
export function drift(t: number, radius: number): { dx: number; dy: number } {
  const a = radius * 0.028
  return {
    dx: (Math.sin(t * 0.0043) + Math.sin(t * 0.0011) * 0.6) * a,
    dy: (Math.cos(t * 0.0037) + Math.sin(t * 0.0009) * 0.6) * a,
  }
}

/** How much of the previous frame survives into this one, 0..1.
 *
 *  The canvas is faded rather than cleared, so motion leaves a wake — the glide
 *  to the corner becomes a comet, and her breathing has a soft edge instead of
 *  a hard one. Speaking holds a longer trail because that is when she is most
 *  alive; `waiting` holds almost none, because a pulse meant to catch the eye
 *  needs crisp edges to do it. */
export function persistence(state: OrbState): number {
  if (state === 'speaking') return 0.55
  if (state === 'waiting') return 0.15
  if (state === 'working') return 0.45
  return 0.35
}
