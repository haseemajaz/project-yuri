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

/** Device-pixel ceiling for her canvas. She is ~1500 translucent 1-2px squares;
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

/** Where the orb wants to be. `engaged` means something has taken the stage —
 *  a view, or the composer with focus — and she yields it. */
export function target(w: number, h: number, engaged: boolean): Target {
  if (engaged) return { x: w - CORNER.dx, y: CORNER.y, r: CORNER.r }
  const free = Math.max(w - DOCK_W, w * 0.5)
  const r = Math.min(Math.min(w, h) * 0.26, free * 0.42)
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

/** Yuri's colour on the canvas.
 *
 *  Brighter than the `--acc` token (#dd8a6a) the rest of the UI uses, and
 *  deliberately so: the orb is ~1500 translucent 1px squares with per-point
 *  depth attenuation, so the same hex that reads as warm terracotta on a solid
 *  button reads as muddy brown in a point cloud. The token stays the accent for
 *  chrome; this is what that accent has to become to survive the renderer. */
export const ORB_HUE = '#ffb489'
/** The waiting pulse runs a touch warmer, so "something needs you" is a
 *  temperature change and not only a brightness one. */
export const ORB_HUE_WAITING = '#ffb281'
/** Muted: she is still there, still listening for the button, but she cannot
 *  hear you. Drained of her warmth rather than dimmed, so muted never reads as
 *  merely idle. */
export const ORB_HUE_MUTED = '#9a9186'

/** How each state looks. `amp` is live loudness in 0..1.
 *
 *  Each state gets a distinct KIND of motion, not just a different speed,
 *  because speed alone is not legible on a rotating point cloud:
 *
 *    idle       slow breathing — at rest, not switched off
 *    listening  the cloud TIGHTENS as the user speaks — leaning in
 *    speaking   it SWELLS with her own voice, with a ripple travelling outward,
 *               so the sound looks like it comes from her
 *    working    fast spin plus turbulence — churning
 *    waiting    a strong slow pulse; the one state that costs the user time, so
 *               the one that should catch peripheral vision
 */
export function look(state: OrbState, t: number, amp = 0): {
  hue: string; alpha: number; spin: number; jitter: number; scale: number
  wave: number; waveDepth: number
} {
  // NaN has to be caught explicitly: Math.max(0, Math.min(1, NaN)) is NaN,
  // which propagates into every coordinate and draws nothing at all — she would
  // simply vanish.
  const a = Number.isFinite(amp) ? Math.max(0, Math.min(1, amp)) : 0
  const still = { jitter: 0, wave: 0, waveDepth: 0 }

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
      hue: ORB_HUE,
      // Floored, so a quiet passage does not make her vanish mid-sentence.
      alpha: 0.86 + a * 0.14,
      spin: 0.0075, jitter: 0,
      scale: 1 + a * 0.18,
      wave: 0.03 + a * 0.06, waveDepth: t * 0.11,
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
    return { ...still, hue: ORB_HUE, alpha: 1, spin: 0.0125, jitter: 0.02, scale: 1 }
  }

  // idle: small and slow, but motion — she should not read as a frozen image.
  return {
    ...still, hue: ORB_HUE, alpha: 0.88, spin: 0.0028,
    scale: 1 + Math.sin(t * 0.016) * 0.02,
  }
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

/** Points to draw. The full cloud is 1500; a device that told us it prefers
 *  reduced motion, or one without the pixel budget, gets the cheaper cloud
 *  rather than a stuttering one. */
export function pointCount(reducedMotion: boolean, cores: number): number {
  if (reducedMotion) return 500
  return cores <= 4 ? 600 : 1500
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
